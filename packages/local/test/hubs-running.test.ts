// Two registrations in one local process (decision 0043, #529): both connections begun and ended with
// it, what waits at either counted, and what became of a proposal told to the hub it was of.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { assertNotRoot, LAN_PIN, until } from "./helpers.ts";
import { hubsOver, type TestHub } from "./two-hubs.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

const ID = "P".repeat(22);

/** A local process with alpha on the first hub and beta on the second. */
async function serve(t: TestContext) {
  let two!: ReturnType<typeof hubsOver>;
  const calls: string[] = [];
  const w = await world(t, { version: 1 }, (store) => {
    two = hubsOver(t, store);
    two.hubs.each((h) => {
      for (const what of ["start", "stop"] as const) {
        const real = h.cloud[what].bind(h.cloud);
        h.cloud[what] = () => {
          calls.push(`${what} ${h.hub}`);
          real();
        };
      }
    });
    const { hubs } = two;
    const { cloudNames, declaredSeats, existingSeats, declaredHolds, cloudSync, leaving } = hubs;
    const { confirmable, waitingInvites, lanInbox } = hubs;
    return {
      ...{ hubs, cloudNames, declaredSeats, existingSeats, declaredHolds, cloudSync, leaving },
      ...{ confirmable, waitingInvites, lanInbox, cloud: two.a.parts.cloud },
    };
  });
  for (const [h, line] of [
    [two.a, "alpha"],
    [two.b, "beta"],
  ] as const) {
    two.store.cloudLines.of(h.hub).claim(`net-${h.hub}`, h.device);
    two.joined(h, line);
  }
  const op = await w.open();
  const status = async () =>
    ok(await op.request("local.status", {}))["cloud"] as Record<string, unknown>;
  return { ...w, ...two, op, status, calls };
}

describe("a local process with two registrations", () => {
  // Fails if one of the connections is not begun with the process, or goes on after it.
  it("both connections begun and ended with it", async (t) => {
    const s = await serve(t);
    assert.deepEqual(s.calls, ["start ", "start second"]);
    s.local.stop();
    assert.deepEqual(s.calls.slice(2), ["stop ", "stop second"]);
  });

  // Fails if the lines of the person's own that either hub lists go unsaid, or what a hub had this
  // computer take part in.
  it("local.status: what either lists and was not agreed to, what either gave", async (t) => {
    const s = await serve(t);
    const { asked } = s.store.cloudLines;
    for (const [link, mine, given] of [
      ["net-", "one", "three"],
      ["net-second", "two", "four"],
    ] as const) {
      asked.greeted(link);
      asked.refuse(link, [mine]);
      asked.given(link, [given]);
    }
    const now = await s.status();
    assert.deepEqual(
      [now["not_asked"], now["given"]],
      [
        ["one", "two"],
        ["four", "three"],
      ],
    );
    ok(await s.op.request("cloud.told", { lines: ["three", "four"] }));
    assert.deepEqual((await s.status())["given"], []);
  });

  // Fails if what waits at one hub is not counted, one that is not known makes nothing of the other's,
  // or a decision at one hub is taken for one at the other.
  it("what waits for this person, at both; and once it is decided, at its own", async (t) => {
    const s = await serve(t);
    const waiting = { a: ["1".repeat(22)], b: [ID, "2".repeat(22)] };
    const listed = (ids: string[]) =>
      ids.map((proposal_id) => ({ proposal_id, may_confirm: true, expires_at: Date.now() + 1e6 }));
    const lan = (h: TestHub, ids: () => string[]) => {
      writeCloudFile(h.dir, {
        ...{ origin: `https://${h.hub || "a"}.example`, device_id: h.device, device_name: "box" },
        ...LAN_PIN,
      });
      h.answer = (op) =>
        ({
          ok: true,
          result:
            op === "proposal.list"
              ? listed(ids())
              : { state: "confirmed", proposal_id: ID, confirm_url: null },
        }) as never;
      h.parts.cloud.connect();
      // Another hub than before in its place: its lines are taken part in anew.
      s.joined(h, h === s.a ? "alpha" : "beta");
      h.parts.confirmable.refresh();
    };
    assert.equal((await s.status())["confirmable"], null);
    lan(s.b, () => waiting.b);
    await until(() => s.hubs.confirmable.count() === 2);
    lan(s.a, () => waiting.a);
    await until(() => s.hubs.confirmable.count() === 3);
    assert.equal((await s.status())["confirmable"], 3);
    ok(await s.op.request("cloud.propose", { kind: "invite.create", params: { line: "beta" } }));
    for (const h of [s.a, s.b]) h.sent.length = 0;
    const params = { proposal_id: ID, nonce: "n", signature: "s" };
    ok(await s.op.request("cloud.control", { operation: "proposal.confirm", params }));
    assert.equal(s.b.parts.confirmable.count(), 1, "at once, whatever its hub lists still");
    await until(() => s.b.sent.some((x) => x.op === "proposal.list"));
    assert.deepEqual(
      s.a.sent.map((x) => x.op),
      [],
      "the other is not asked again",
    );
  });
});
