// What a person has to confirm, with two hubs (decision 0043, #529): submitted to the hub it is about,
// signed for that hub with the key this computer has there; asked after there; and what is remembered
// of the person's word, of each hub apart.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { thumbprint } from "../src/device-key.ts";
import { Store } from "../src/local/store/store.ts";
import { assertNotRoot, LAN_PIN, Sandbox } from "./helpers.ts";
import { hubsOver, type TestHub, twoHubs } from "./two-hubs.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

const ID = "P".repeat(22);
const NETWORK = LAN_PIN.network_id;

/** A local process with alpha on the first hub and beta on the second, a LAN hub. */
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
  const { a, b, store } = two;
  two.joined(a, "alpha");
  two.joined(b, "beta");
  for (const h of [a, b]) store.cloudLines.of(h.hub).claim(`net-${h.hub}`, h.device);
  two.joined(a, "alpha");
  two.joined(b, "beta");
  writeCloudFile(b.dir, {
    ...{ origin: "https://b.example", device_id: b.device, device_name: "box" },
    ...LAN_PIN,
  });
  a.answer = () => ({
    ok: true,
    result: { proposal_id: ID, confirm_url: "https://a.example/confirm/p", state: "pending" },
  });
  b.answer = () => ({
    ok: true,
    result: { proposal_id: ID, confirm_url: null, state: "pending" },
  });
  for (const h of [a, b]) h.sent.length = 0;
  const op = await w.open();
  const propose = (kind: string, params: object) => op.request("cloud.propose", { kind, params });
  /** What each was sent since, in short; and forgotten. */
  const heard = () =>
    [a, b].map((h) => {
      const all = h.sent.map((s) => (s.op === "proposal.submit" ? submission(s.params) : s.op));
      h.sent.length = 0;
      return all;
    });
  return { ...w, ...two, op, propose, heard };
}

/** What a submission says, and whose key it is signed with. */
function submission({ proposal }: Record<string, unknown>) {
  const [head, body] = String(proposal)
    .split(".", 2)
    .map((p) => JSON.parse(Buffer.from(p, "base64url").toString()));
  return `${body.kind} for ${body.aud} by ${thumbprint(head.jwk)}`;
}

describe("proposals with two hubs", () => {
  // Fails if one about a line goes to the other hub, or is signed with its key or for it: that hub
  // could hand it on, or would refuse what the person asked of theirs.
  it("about a line: to its hub, signed for that one", async (t) => {
    const s = await serve(t);
    const by = (h: TestHub, kind: string) =>
      `${kind} for ${h === s.a ? "https://a.example" : `lan:${NETWORK}`} by ${h.device}`;
    for (const kind of [
      "invite.create",
      "invite.revoke",
      "invite.open",
      "collaborator.remove",
      "line.remove",
    ]) {
      ok(await s.propose(kind, { line: "beta" }), kind);
      assert.deepEqual(s.heard(), [[], [by(s.b, kind)]], kind);
      ok(await s.propose(kind, { line: "alpha" }), kind);
      assert.deepEqual(s.heard(), [[by(s.a, kind)], []], kind);
      assert.equal(code(await s.propose(kind, { line: "gamma" })), "not_joined");
      assert.deepEqual(s.heard(), [[], []], `${kind}: of a line on neither, nobody is asked`);
    }
  });

  // Fails if the lines of a device at one hub are set at the other, or by a list made of both's; or
  // if what is asked for there is taken for asked for at the other.
  it("device.lines: the hub of the lines it was made against", async (t) => {
    const s = await serve(t);
    const { device } = s.b;
    const lines = (base: string[], now: string[]) =>
      s.propose("device.lines", { device, base, lines: now });
    ok(await lines(["beta"], ["beta", "delta"]));
    assert.deepEqual(s.heard(), [[], [`device.lines for lan:${NETWORK} by ${device}`]]);
    const { asked } = s.store.cloudLines;
    assert.deepEqual(
      [asked.agreed("net-second", "delta"), asked.agreed("net-", "delta")],
      [true, false],
    );
    // One of the device's that this computer is not on says nothing of the hub.
    ok(await lines(["elsewhere", "beta"], ["beta"]));
    assert.deepEqual(
      s.heard().map((all) => all.length),
      [0, 1],
    );
    assert.equal(code(await lines(["alpha", "beta"], ["beta"])), "bad_request");
    assert.deepEqual(s.heard(), [[], []]);
  });

  // Fails if what became of a proposal is asked of a hub that never had it: it would be told gone.
  it("asked after where it was submitted; one not submitted here, at the first", async (t) => {
    const s = await serve(t);
    ok(await s.propose("invite.create", { line: "beta" }));
    s.heard();
    ok(await s.op.request("cloud.proposal", { proposal_id: ID }));
    assert.deepEqual(s.heard(), [[], ["proposal.get"]]);
    const control = (operation: string, params: object) =>
      s.op.request("cloud.control", { operation, params });
    ok(await control("proposal.show", { proposal_id: ID }));
    ok(await control("line.contents", { line: "beta" }));
    assert.deepEqual(s.heard(), [[], ["proposal.show", "line.contents"]]);
    ok(await s.op.request("cloud.proposal", { proposal_id: "Q".repeat(22) }));
    ok(await s.propose("line.create", { name: "new", rules: "{}" }));
    assert.deepEqual(s.heard()[1], []);
  });

  // Fails if whose collaborators a line has is told with this person's name at the other hub.
  it("collaborator.list: who this person is on the line's own hub", async (t) => {
    const s = await serve(t);
    s.store.cloudLines.of("").setSelfUser("corp:joseph");
    s.store.cloudLines.of("second").setSelfUser("lan:joe");
    const self = async (line: string) =>
      ok(await s.op.request("collaborator.list", { line }))["self"];
    assert.deepEqual([await self("alpha"), await self("beta")], ["corp:joseph", "lan:joe"]);
    s.b.up = false;
    const stale = async (line: string) =>
      ok(await s.op.request("collaborator.list", { line }))["stale"];
    assert.deepEqual([await stale("alpha"), await stale("beta")], [false, true]);
  });
});

describe("a person's word for lines, of two hubs", () => {
  // Fails if a hello of one hub makes the other a new one: a line it then has this computer take part
  // in would not be told of (0.5.1).
  it("each is known apart; leaving one, or joining it anew, says nothing of the other", (t) => {
    const { asked } = twoHubs(t).store.cloudLines;
    asked.greeted("net-a");
    asked.greeted("net-b");
    asked.given("net-a", ["one"]);
    asked.given("net-b", ["two"]);
    assert.deepEqual([asked.notTold("net-a"), asked.notTold("net-b")], [["one"], ["two"]]);
    asked.told("net-b", ["one", "two"]);
    assert.deepEqual([asked.notTold("net-a"), asked.notTold("net-b")], [["one"], []]);
    asked.registered("net-a", "net-a", ["mine"]);
    asked.registered("net-b", "net-b", ["ours"]);
    const agreed = () => [asked.agreed("net-a", "mine"), asked.agreed("net-b", "ours")];
    assert.deepEqual(agreed(), [true, true]);
    asked.greeted("net-b");
    assert.deepEqual(agreed(), [true, false]);
    asked.left("net-b");
    assert.deepEqual(agreed(), [true, false]);
    assert.deepEqual(asked.notTold("net-a"), ["one"]);
    // Another hub in the place of the first: nothing of that goes on.
    asked.registered("net-c", "net-a", ["mine"]);
    assert.deepEqual(
      [asked.agreed("net-a", "mine"), asked.agreed("net-c", "mine")],
      [false, false],
    );
  });

  // Fails if what batolin 0.5.1 to 0.6 kept, one hub's alone, is lost or cannot be read.
  it("as it was kept for one hub", (t) => {
    const { store: path } = new Sandbox(t).paths;
    Store.open(path, { fullfsync: false }).close();
    const raw = new DatabaseSync(path);
    const kept = {
      ...{ asked: [], refused: [], given: [], known: "net-a" },
      before: { link: "net-a", lines: ["mine"] },
    };
    raw
      .prepare("INSERT INTO local_settings (key, value) VALUES ('lines_asked', ?)")
      .run(JSON.stringify(kept));
    raw.close();
    const store = Store.open(path, { fullfsync: false });
    t.after(() => store.close());
    const { asked } = store.cloudLines;
    assert.equal(asked.agreed("net-a", "mine"), true);
    asked.given("net-a", ["one"]);
    asked.greeted("net-b");
    assert.deepEqual([asked.notTold("net-a"), asked.agreed("net-a", "mine")], [["one"], true]);
  });
});
