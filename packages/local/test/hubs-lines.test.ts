// A line on one of two hubs taken part in, left, pulled, described, its rules changed (decision 0043,
// #529): at its own hub, signed with the key this computer has there; the other hears nothing of it.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { deviceKey, thumbprint } from "../src/device-key.ts";
import { assertNotRoot, until } from "./helpers.ts";
import { hubsOver, type TestHub, twoHubs } from "./two-hubs.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

const AT = "2026-12-29T08:00:00.000Z";

/** A local process with alpha on the first hub and beta on the second. */
async function serve(t: TestContext) {
  let two!: ReturnType<typeof hubsOver>;
  const w = await world(t, { version: 1 }, (store) => {
    two = hubsOver(t, store);
    const { hubs } = two;
    const { cloudNames, declaredSeats, existingSeats, declaredHolds, cloudSync, leaving } = hubs;
    return {
      ...{ hubs, cloudNames, declaredSeats, existingSeats, declaredHolds, cloudSync, leaving },
      cloud: two.a.parts.cloud,
    };
  });
  two.joined(two.a, "alpha");
  two.joined(two.b, "beta");
  const { home } = w.sb;
  // Where the process looks for the first registration: a key that is neither's.
  writeCloudFile(home, {
    ...{ origin: "https://neither.example", device_id: deviceKey(home).thumbprint },
    device_name: "box",
  });
  const each = [
    { h: two.a, other: two.b, line: "alpha", origin: "https://a.example" },
    { h: two.b, other: two.a, line: "beta", origin: "https://b.example" },
  ];
  for (const h of [two.a, two.b]) h.sent.length = 0;
  const of = (h: TestHub, op: string) => h.sent.filter((s) => s.op === op).map((s) => s.params);
  return { ...w, ...two, home, each, of, op: await w.open() };
}

/** What a submission says, and the thumbprint of the key it is signed with. */
function submission(proposal: unknown) {
  const [head, body] = String(proposal)
    .split(".", 2)
    .map((p) => JSON.parse(Buffer.from(p, "base64url").toString()));
  return { key: thumbprint(head.jwk), aud: body.aud, kind: body.kind, line: body.params.line };
}

describe("a line of one of two hubs", () => {
  // Fails if a change of rules goes to the other hub, or is signed with another key than the one
  // this computer has at the line's, or for another hub: whoever has it could use it there.
  it("rules.push: to its hub, signed for that hub with the key there", async (t) => {
    const s = await serve(t);
    for (const { h, other, line, origin } of s.each) {
      h.answer = () => ({
        ok: true,
        result: { proposal_id: "P".repeat(22), confirm_url: `${origin}/confirm/p` },
      });
      const dir = join(s.home, "lines", line);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, "rules.json"), '{"version": 1}\n', { mode: 0o600 });
      s.store.cloudLines.setDraft(line, { base: "rv-1" });
      const before = other.sent.length;
      const made = ok(await s.op.request("rules.push", { line }));
      assert.equal(made["confirm_url"], `${origin}/confirm/p`);
      const [sent, ...more] = s.of(h, "proposal.submit").map((p) => submission(p["proposal"]));
      assert.deepEqual(more, []);
      assert.deepEqual(sent, { key: h.device, aud: origin, kind: "line.rules", line });
      assert.equal(other.sent.length, before, `${line}: the other is not asked`);
    }
  });

  // Fails if a line's words are asked of, or changed at, the other hub.
  it("line.describe: at its hub", async (t) => {
    const s = await serve(t);
    for (const { h, line } of s.each) {
      h.answer = (_op, p) => ({
        ok: true,
        result: { title: p["title"] ?? null, about: null, by: "box", at: AT },
      });
      ok(await s.op.request("line.describe", { line, title: `of ${line}` }));
    }
    const asked = (h: TestHub) => s.of(h, "line.describe").map((p) => p["line"]);
    assert.deepEqual([...new Set(asked(s.a))], ["alpha"]);
    assert.deepEqual([...new Set(asked(s.b))], ["beta"]);
  });

  // Fails if a line is left at the other hub, is still taken part in here, or takes one of the other
  // hub's with it; or if it is not known any more whose it was before the hub was told.
  it("cloud.leave: its hub alone, now or once it is back", async (t) => {
    const s = await serve(t);
    s.b.parts.cloudSync.disconnected();
    const left = ok(await s.op.request("cloud.leave", { line: "beta" }));
    assert.deepEqual(left, { line: "beta", told: false });
    assert.deepEqual(s.store.cloudLines.joined(), ["alpha"]);
    assert.deepEqual(
      [s.a, s.b].map((h) => h.parts.leaving.has("beta")),
      [false, true],
    );
    assert.deepEqual([s.hubs.leaving.has("beta"), s.hubs.leaving.has("alpha")], [true, false]);
    assert.equal(s.hubs.on("beta")?.hub, "second");
    assert.deepEqual(s.of(s.a, "device.lines.leave"), []);
    assert.equal(code(await s.op.request("cloud.leave", { line: "gamma" })), "not_joined");
  });
});

describe("taken part in at two hubs", () => {
  // Fails if a pull is asked of the other hub, or a line that is gone from its hub stays, or takes
  // one of the other's with it.
  it("pulled from its own; gone from its own", async (t) => {
    const two = twoHubs(t);
    two.joined(two.a, "alpha");
    two.joined(two.b, "beta");
    const pulls = (h: TestHub) =>
      h.sent.filter((s) => s.op === "sync.pull").map((s) => s.params["lines"]);
    for (const h of [two.a, two.b]) await two.connect(h);
    for (const h of [two.a, two.b]) h.sent.length = 0;
    // What it answers is not a snapshot: whom it is asked of is looked at.
    await two.hubs.cloudSync.pull("beta").catch(() => {});
    assert.deepEqual([pulls(two.a), pulls(two.b)], [[], [["beta"]]]);
    await assert.rejects(two.hubs.cloudSync.pull("gamma"), { code: "not_joined" });
    two.hubs.cloudSync.gone("beta");
    assert.deepEqual(two.store.cloudLines.joined(), ["alpha"]);
    two.hubs.cloudSync.gone("alpha");
    assert.deepEqual(two.store.cloudLines.joined(), []);
  });
});

describe("which hub, when the line is on none of them yet", () => {
  /** Each lists these, of which this computer has lines of its own. */
  const listed = (t: TestContext, a: string[], b: string[]) => {
    const two = twoHubs(t);
    two.store.cloudLines.lineHere = () => true;
    for (const [h, lines] of [
      [two.a, a],
      [two.b, b],
    ] as const) {
      const its = two.store.cloudLines.of(h.hub);
      its.claim(`net-${h.hub}`, h.device);
      its.asked.refuse(its.link() as string, [...lines]);
    }
    return two;
  };

  // Fails if a line of this computer's own is left at, or has take part in, a hub that never listed
  // it, for lack of knowing which one did.
  it("listed by one: that one; by both, or by none: neither is picked", (t) => {
    const two = listed(t, ["mine", "both"], ["ours", "both"]);
    const hub = (line: string) => two.hubs.listing(line)?.hub ?? null;
    assert.deepEqual(["mine", "ours", "both", "none"].map(hub), ["", "second", null, null]);
    two.hubs.leaving.add("ours");
    assert.deepEqual(
      [two.a, two.b].map((h) => h.parts.leaving.has("ours")),
      [false, true],
    );
    for (const line of ["both", "none"]) {
      assert.throws(() => two.hubs.leaving.add(line), { code: "not_joined" });
      assert.equal(two.hubs.cloudSync.agree(line), false);
    }
    assert.deepEqual(
      [two.a, two.b].flatMap((h) => h.parts.leaving.lines()),
      ["ours"],
    );
  });

  // Fails if one hub's leaves that cannot be read go unsaid because the other's can.
  it("what is wrong with the leaves of either is said", (t) => {
    const two = listed(t, [], []);
    writeFileSync(join(two.b.dir, "leaving.json"), "{", { mode: 0o600 });
    assert.match(String(two.hubs.leaving.problem()), /^leaving\.json cannot be read/);
    assert.equal(two.a.parts.leaving.problem(), null);
  });
});

describe("a line shared, its words sent once it is there", () => {
  // Fails if the hub that knows nothing of the share, connected first, has it forgotten; if the words
  // go to it; or if they do not go at all.
  it("asked of the hub it was submitted to, and sent there", async (t) => {
    const two = twoHubs(t);
    const { lineDescriptions } = two.store;
    lineDescriptions.set("ours", { title: "Ours", about: null, by: null, at: AT });
    lineDescriptions.shared("p".repeat(22), "ours", "second");
    two.a.answer = (op) =>
      op === "proposal.get"
        ? { ok: false, error: { code: "not_found", message: "none" } }
        : { ok: true, result: {} };
    two.b.answer = (op, p) =>
      op === "proposal.get"
        ? { ok: true, result: { state: "confirmed" } }
        : {
            ok: true,
            result:
              "title" in p
                ? { title: p["title"], about: null, by: "box", at: AT }
                : { title: null, about: null },
          };
    await two.connect(two.a);
    assert.deepEqual(lineDescriptions.shares("second").length, 1, "still waited for");
    two.joined(two.b, "ours");
    await two.connect(two.b, ["ours"]);
    const words = (h: TestHub) =>
      h.sent.filter((s) => s.op === "line.describe" && "title" in s.params).map((s) => s.params);
    await until(() => words(two.b).length === 1);
    assert.deepEqual(words(two.b), [{ line: "ours", title: "Ours", about: null }]);
    assert.deepEqual(words(two.a), []);
    assert.ok(!two.a.sent.some((s) => s.op === "proposal.get"), "never asked of the other");
    // To be sent again, the other hub back first: it is not its line.
    lineDescriptions.decided("q".repeat(22), "ours");
    await two.connect(two.a);
    assert.deepEqual(lineDescriptions.toSend(), ["ours"]);
    const heard = two.a.sent.filter((s) => JSON.stringify(s.params).includes("ours"));
    assert.deepEqual(heard, [], "not so much as its name");
  });
});
