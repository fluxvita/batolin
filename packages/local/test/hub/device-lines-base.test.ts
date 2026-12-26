import assert from "node:assert/strict";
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
import { NETWORK } from "./lan-rig.ts";

// device.lines with base (5.10, decision 0029): performed only while the device's lines are
// still the ones it was made against, as a set; otherwise failed (lines_changed), nothing changed.

const RULES = '{"version": 1}';

/** A LAN hub's store with julian's two devices; Proposals and the control plane over it. */
function store(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-lines-base-")));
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

describe("device.lines's base (0029)", () => {
  // Fails if a device.lines with no base, or a base that is not a list of line names, is taken.
  it("base required, a list of line names", (t) => {
    const s = store(t);
    s.control.inTransaction((ops) => ops.createLine(s.user, { name: "team", rules: RULES }));
    for (const params of [
      { device: s.box, lines: ["team"] },
      { device: s.box, lines: ["team"], base: "team" },
      { device: s.box, lines: ["team"], base: ["no such"] },
    ]) {
      assert.throws(
        () =>
          s.proposals.create({ kind: "device.lines", params } as never, {
            user: s.user,
            device: s.box,
          }),
        (e: unknown) => e instanceof ControlError && e.code === "bad_request",
        JSON.stringify(params),
      );
    }
  });

  // Fails if one made against the lines as they are is not performed (the base compared as a
  // set: its order is not the device's), or one whose lines changed since is performed, or
  // changes anything, or fails with another reason; or one made before base (none) is performed.
  it("performed while the lines are its base; otherwise failed, nothing changed", (t) => {
    const s = store(t);
    for (const name of ["a", "b", "c"]) {
      s.control.inTransaction((ops) => ops.createLine(s.user, { name, rules: RULES }));
    }
    s.control.inTransaction((ops) => ops.setDeviceLines(s.box, ["a", "b"]));
    const make = (lines: string[], base: string[]) =>
      s.proposals.create(
        { kind: "device.lines", params: { device: s.box, lines, base } },
        { user: s.user, device: s.box },
      ).proposal_id;
    const stale = make(["a"], ["a", "b"]);
    const fresh = make(["a", "b", "c"], ["b", "a"]);
    assert.equal(s.proposals.confirm(s.user, fresh).ok, true);
    assert.deepEqual(s.linesOf(s.box), ["a", "b", "c"]);
    // The lines changed since stale was made: it would have left c silently.
    const r = s.proposals.confirm(s.user, stale);
    assert.equal(r.ok, false);
    assert.deepEqual(
      [(r as { state?: string }).state, (r as { reason?: string }).reason],
      ["failed", "lines_changed"],
    );
    assert.deepEqual(s.linesOf(s.box), ["a", "b", "c"], "nothing changed");
    // One stored without base (made before it was added): failed the same way.
    const old = make(["a"], ["a", "b", "c"]);
    const row = s.db.prepare("SELECT content FROM proposals WHERE id = ?").get(old) as {
      content: string;
    };
    const content = JSON.parse(row.content) as { params: Record<string, unknown> };
    delete content.params["base"];
    s.db.prepare("UPDATE proposals SET content = ? WHERE id = ?").run(JSON.stringify(content), old);
    const o = s.proposals.confirm(s.user, old);
    assert.deepEqual(
      [(o as { state?: string }).state, (o as { reason?: string }).reason],
      ["failed", "lines_changed"],
    );
    assert.deepEqual(s.linesOf(s.box), ["a", "b", "c"]);
  });
});

describe("device.lines's base: a superset, and none on a device in no line (0029)", () => {
  // Fails if a base that holds every line the device takes part in and one more passes (the
  // sizes not compared: every line now is in it).
  it("a base that is a strict superset: lines_changed", (t) => {
    const s = store(t);
    for (const name of ["a", "b", "c"]) {
      s.control.inTransaction((ops) => ops.createLine(s.user, { name, rules: RULES }));
    }
    s.control.inTransaction((ops) => ops.setDeviceLines(s.box, ["a", "b"]));
    const { proposal_id: id } = s.proposals.create(
      { kind: "device.lines", params: { device: s.box, lines: ["a"], base: ["a", "b", "c"] } },
      { user: s.user, device: s.box },
    );
    const r = s.proposals.confirm(s.user, id) as { ok: boolean; state?: string; reason?: string };
    assert.deepEqual([r.ok, r.state, r.reason], [false, "failed", "lines_changed"]);
    assert.deepEqual(s.linesOf(s.box), ["a", "b"], "nothing changed");
  });

  // Fails if a proposal stored without base passes on a device that takes part in no line (a
  // missing base taken for an empty one).
  it("no base, the device in no line: lines_changed", (t) => {
    const s = store(t);
    s.control.inTransaction((ops) => ops.createLine(s.user, { name: "a", rules: RULES }));
    const { proposal_id: id } = s.proposals.create(
      { kind: "device.lines", params: { device: s.box, lines: ["a"], base: [] } },
      { user: s.user, device: s.box },
    );
    const row = s.db.prepare("SELECT content FROM proposals WHERE id = ?").get(id) as {
      content: string;
    };
    const content = JSON.parse(row.content) as { params: Record<string, unknown> };
    delete content.params["base"];
    s.db.prepare("UPDATE proposals SET content = ? WHERE id = ?").run(JSON.stringify(content), id);
    const r = s.proposals.confirm(s.user, id) as { ok: boolean; state?: string; reason?: string };
    assert.deepEqual([r.ok, r.state, r.reason], [false, "failed", "lines_changed"]);
    assert.deepEqual(s.linesOf(s.box), [], "nothing changed");
  });
});

describe("device.lines's confirm page (0029)", () => {
  // Fails if the page does not say what the device will join and leave against its base, and
  // that its names are unregistered on a line it leaves.
  it("will join, will leave, names unregistered", () => {
    const page = confirmPage(
      {
        proposal_id: "p",
        kind: "device.lines",
        initiator: { user: "lan:julian", device: "d", device_name: "box" },
        created: 1_800_000_000,
        exp: 1_800_000_900,
        params: { device: "D".repeat(43), device_name: "box", lines: ["a", "c"], base: ["a", "b"] },
      },
      "en",
    ).join("\n");
    assert.match(page, /takes part in exactly: "?a"?, "?c"?/);
    assert.match(page, /will join: "?c"?/);
    assert.match(page, /will leave: "?b"? \(its names on each are unregistered\)/);
  });
});
