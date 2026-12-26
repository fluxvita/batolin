import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { confirmPage } from "../../src/cli/confirm-page.ts";
import { ControlError } from "../../src/hub/control/errors.ts";
import { ControlPlane } from "../../src/hub/control/plane.ts";
import { addLanDevice, initNetwork } from "../../src/hub/lan/accounts.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { Proposals } from "../../src/hub/proposals/proposals.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { code, NETWORK, result, rig } from "./lan-rig.ts";

// line.create's joining (5.10, #202): the device that submits it takes part in the line from its
// creation, in the same transaction as the line is created; one made on a page adds no device.

const RULES = '{"version": 1}';

/** A LAN hub's store with julian's two devices; Proposals and the control plane over it. */
function store(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-joining-")));
  chmodSync(dir, 0o700);
  const s = openLanStores(dir);
  t.after(() => {
    s.relay.close();
    s.control.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = s.control;
  const { user } = initNetwork(db, {
    admin: "julian",
    device: { id: "D".repeat(43), name: "box", confirmKey: confirmJwk() },
  });
  addLanDevice(db, { id: "E".repeat(43), user, name: "spare" });
  const control = new ControlPlane({ db, log: () => {} });
  const proposals = new Proposals({ db, origin: `lan:${NETWORK}`, control });
  t.after(() => proposals.close());
  const linesOf = (device: string) =>
    (
      db.prepare("SELECT line FROM device_lines WHERE device = ? ORDER BY line").all(device) as {
        line: string;
      }[]
    ).map((r) => r.line);
  return { db, user, control, proposals, linesOf, box: "D".repeat(43), spare: "E".repeat(43) };
}

describe("line.create's joining (5.10)", () => {
  // Fails if a device's line.create does not name it as joining (with its name then), or the
  // line is created without it taking part, or its other lines are dropped; or another device
  // is added.
  it("from a device: it joins the line, besides its others", (t) => {
    const s = store(t);
    s.control.inTransaction((ops) => ops.createLine(s.user, { name: "first", rules: RULES }));
    s.control.inTransaction((ops) => ops.setDeviceLines(s.box, ["first"]));
    const { proposal_id: id } = s.proposals.create(
      { kind: "line.create", params: { name: "team", rules: RULES } },
      { user: s.user, device: s.box },
    );
    const content = s.proposals.get(id)?.content;
    assert.ok(content?.kind === "line.create");
    assert.deepEqual(content.params.joining, { device: s.box, name: "box" });
    assert.deepEqual(s.linesOf(s.box), ["first"], "proposed, not done");
    assert.equal(s.proposals.confirm(s.user, id).ok, true);
    assert.deepEqual(s.linesOf(s.box), ["first", "team"]);
    assert.deepEqual(s.linesOf(s.spare), [], "no other device");
  });

  // Fails if one made on a page adds a device, or names one.
  it("on a page: joining null, no device added", (t) => {
    const s = store(t);
    const { proposal_id: id } = s.proposals.create(
      { kind: "line.create", params: { name: "team", rules: RULES } },
      { user: s.user, device: null },
    );
    const content = s.proposals.get(id)?.content;
    assert.ok(content?.kind === "line.create");
    assert.equal(content.params.joining, null);
    assert.equal(s.proposals.confirm(s.user, id).ok, true);
    assert.ok(s.db.prepare("SELECT 1 FROM lines WHERE name = 'team'").get());
    assert.deepEqual([s.linesOf(s.box), s.linesOf(s.spare)], [[], []]);
  });

  // Fails if a device can say itself which device joins.
  it("joining given by the device: bad_request", (t) => {
    const s = store(t);
    assert.throws(
      () =>
        s.proposals.create(
          {
            kind: "line.create",
            params: { name: "team", rules: RULES, joining: { device: s.spare, name: "x" } },
          } as never,
          { user: s.user, device: s.box },
        ),
      (e: unknown) => e instanceof ControlError && e.code === "bad_request",
    );
  });

  // Fails if the joining is not in the same transaction as the line: a joining that cannot be
  // done must leave no line created. The submitting device is always the joining one, and a
  // revoked one's proposals are void before they could be confirmed; so the stored content is
  // made to name another device, revoked, while the submitter stays valid.
  it("the joining refused: the proposal failed, the line not created either", (t) => {
    const s = store(t);
    const { proposal_id: id } = s.proposals.create(
      { kind: "line.create", params: { name: "team", rules: RULES } },
      { user: s.user, device: s.box },
    );
    const row = s.db.prepare("SELECT content FROM proposals WHERE id = ?").get(id) as {
      content: string;
    };
    const content = JSON.parse(row.content) as { params: { joining: unknown } };
    content.params.joining = { device: s.spare, name: "spare" };
    s.db.prepare("UPDATE proposals SET content = ? WHERE id = ?").run(JSON.stringify(content), id);
    s.db.prepare("UPDATE devices SET revoked_at = 'now' WHERE id = ?").run(s.spare);
    const r = s.proposals.confirm(s.user, id);
    assert.deepEqual(r, {
      ok: false,
      state: "failed",
      reason: "not_allowed",
      message: (r as { message?: string }).message,
    });
    assert.equal(s.db.prepare("SELECT 1 FROM lines WHERE name = 'team'").get(), undefined);
  });
});

describe("line.create's joining on a LAN hub, end to end (5.10)", () => {
  // Fails if a device's line.create submitted to a LAN hub and confirmed there does not have the
  // device take part in the new line.
  it("submitted, shown with its joining, confirmed: the device takes part", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const iat = Math.floor(Date.now() / 1000);
    const proposal = await r.members.admin.device.submission({
      kind: "line.create",
      params: { name: "team", rules: RULES },
      aud: `lan:${NETWORK}`,
      iat,
      exp: iat + 15 * 60,
      jti: randomBytes(16).toString("base64url"),
    });
    const { proposal_id: id } = result(await ch.ask("proposal.submit", { proposal })) as {
      proposal_id: string;
    };
    const shown = result(await ch.ask("proposal.show", { proposal_id: id }));
    const page = confirmPage(shown["content"] as Record<string, unknown>, "en").join("\n");
    assert.match(page, /the device "box" \(check code [0-9A-Z-]+\), which submitted it, joins it/);
    assert.deepEqual(result(await r.decide(ch, r.members.admin, id, "confirm")), {
      state: "confirmed",
    });
    const db = r.reopen();
    assert.ok(
      db
        .prepare("SELECT 1 FROM device_lines WHERE device = ? AND line = 'team'")
        .get(r.members.admin.device.id),
    );
    // A joining given by the device itself: refused at submission.
    const forged = await r.members.admin.device.submission({
      kind: "line.create",
      params: {
        name: "other",
        rules: RULES,
        joining: { device: r.members.spare.device.id, name: "x" },
      },
      aud: `lan:${NETWORK}`,
      iat,
      exp: iat + 15 * 60,
      jti: randomBytes(16).toString("base64url"),
    });
    assert.equal(code(await ch.ask("proposal.submit", { proposal: forged })), "bad_request");
  });
});
