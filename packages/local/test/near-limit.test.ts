import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { DEFAULT_RULES } from "@fluxvita/batolin-protocol/rules.ts";
import { EXIT } from "../src/cli/command.ts";
import { dayCheck } from "../src/cli/commands/doctor.ts";
import { row } from "../src/cli/commands/status.ts";
import { main } from "../src/cli/main.ts";
import type { Store } from "../src/local/store/store.ts";
import { CountedUsage } from "../src/local/usage.ts";
import { nearStep, sentNotes } from "../src/near-limit.ts";
import { seatRow } from "../src/ui/page/model.js";
import { assertNotRoot } from "./helpers.ts";
import { GH, ok, world } from "./world.ts";

// Times in sentences are this computer's (4.13).
process.env["TZ"] = "UTC";

assertNotRoot();

// A usage limit running out, said before it is used up and once it is (4.10): by status, doctor,
// the page, and to whoever sends.

const AT = "2026-12-02T03:04:05.000Z";
const day = (left: number, max = 1000) => ({ limit: "line_day", left, max, resets_at: AT });
const hour = (left: number) => ({ limit: "seat_hour", left, max: 30, resets_at: AT });

// Fails if a step begins too early or too late, or is taken from an older local process's
// answer, which does not say the limit, or from a limit of 0.
it("the two steps", () => {
  const steps = [201, 200, 1, 0].map((left) => nearStep({ left, max: 1000 }));
  assert.deepEqual(steps, [null, "near", "near", "used_up"]);
  assert.equal(nearStep({ left: 0 }), null);
  assert.equal(nearStep({ left: 0, max: 0 }), null);
});

describe("what a sender is told", () => {
  const to = (limited_by: string | null, seat = "dev") => ({ seat, mode: "passive", limited_by });
  // Fails if plenty left is spoken of, the message held back is not said to be accepted and to
  // wake no one, with the limit and when it ends, or the day is said twice.
  it("what is left; whom it does not wake, and until when", () => {
    assert.deepEqual(sentNotes({ deliveries: [to(null)] }, "ops"), []);
    assert.deepEqual(sentNotes({ deliveries: [to(null)], near_limit: day(90) }, "ops"), [
      "this computer has 90 of 1000 wake-ups left today on line ops",
    ]);
    assert.deepEqual(
      sentNotes({ deliveries: [to("line_day"), to("line_day", "qa")], near_limit: day(0) }, "ops"),
      [
        "accepted, but it does not wake dev, qa: this computer has used all 1000 wake-ups of the " +
          `last 24 hours on line ops; the earliest of them comes back at 2026-12-02 03:04, the others after it`,
      ],
    );
    const both = sentNotes({ deliveries: [to("sender_seat_hour")], near_limit: day(5) }, "ops");
    assert.equal(both.length, 2);
    assert.match(
      both[0] ?? "",
      /^accepted, but it does not wake dev: .*sender_seat_hour.*within the hour/,
    );
    assert.match(sentNotes({ deliveries: [to("seat_hour")] }, "ops")[0] ?? "", /\(seat_hour\)/);
    // A queue that is full is no wake-up spent: the message did not go in.
    const full = { seat: "dev", mode: null, limited_by: "queue_messages" };
    assert.deepEqual(sentNotes({ deliveries: [full] }, "ops"), []);
  });
});

// Fails if doctor says nothing or the wrong level, leaves out what is left, when it comes back
// or how to raise it, or says it once for each seat.
it("doctor: info when nearly used up, a warning once it is; once for the line", () => {
  const of = (left: number) =>
    dayCheck("en", "ops", [{ usage: null }, { usage: [day(left)] }, { usage: [day(left)] }]);
  assert.deepEqual(of(900), []);
  const [near, used] = [of(100), of(0)];
  assert.deepEqual(
    [near.length, near[0]?.level, used.length, used[0]?.level],
    [1, "info", 1, "warning"],
  );
  assert.match(near[0]?.message ?? "", /100 of 1000 .*comes back at 2026-12-02.*limits\.line_day/);
  assert.match(
    used[0]?.message ?? "",
    /used all 1000 .*comes back at 2026-12-02.*limits\.line_day/,
  );
});

// Fails if a seat's hour running out is not in its row's note, or the page does not mark it.
it("a seat's hour: in status's note and on the page", () => {
  const o = (left: number) => ({
    ...{ line: "ops", seat: "dev", state: "idle", since: AT, instance: "1.1" },
    usage: [hour(left)],
  });
  assert.equal(row(o(20), "en").at(-1), "");
  assert.equal(row(o(6), "en").at(-1), "6 of 30 wake-ups left this hour");
  assert.match(
    row(o(0), "en").at(-1) ?? "",
    /^all 30 wake-ups of the last hour used; the earliest .*2026/,
  );
  assert.equal(row(o(6), "en")[6], "seat_hour 6", "the cell stays short");
  const page = (left: number) => new Map(seatRow(o(left)).cells).get("usage");
  assert.deepEqual([20, 6, 0].map(page), [
    "seat_hour 20 of 30 left",
    "seat_hour 6 of 30 left (nearly used up)",
    "seat_hour 0 of 30 left (used up)",
  ]);
});

describe("through a local process", () => {
  async function setup(t: TestContext, spent: number) {
    const rules = { ...DEFAULT_RULES, limits: { line_day: 10 } };
    const w = await world(
      t,
      { version: 1, sources: GH, limits: { line_day: 10 } },
      (store: Store) => ({
        usage: new CountedUsage({ store, rules: { rules: () => ({ rules, refusal: "" }) } }),
      }),
    );
    const dev = await w.seat("dev", { push: ["now", "turn"], take: [], confirms: false });
    await w.seat("orch");
    for (let i = 0; i < spent; i++) w.store.usage.record("default", "other", [], false);
    const env = { BATOLIN_HOME: w.sb.home } as NodeJS.ProcessEnv;
    const { credential } = w.store.identities.issueCredential("seat", "default", "orch");
    const cli = async (argv: string[], e = env) => {
      const [stdout, stderr] = [new PassThrough(), new PassThrough()];
      const code = await main(argv, {
        env: e,
        stdin: Readable.from([Buffer.from("hi")]),
        stdout,
        stderr,
      });
      return { code, out: String(stdout.read() ?? ""), err: String(stderr.read() ?? "") };
    };
    return { w, dev, cli, orch: { ...env, BATOLIN_CREDENTIAL: credential } };
  }

  // Fails if msg.publish leaves near_limit out from 80 % on or gives it before, send does not
  // say it on standard error (standard output is as before), or status does not say it once.
  it("send and status say it", async (t) => {
    const plenty = await setup(t, 7);
    const quiet = await plenty.cli(["send", "dev", "-"], plenty.orch);
    assert.deepEqual([quiet.code, quiet.err], [EXIT.ok, ""]);
    const few = await setup(t, 8);
    const near = await few.cli(["send", "dev", "--json", "-"], few.orch);
    assert.equal(near.code, EXIT.ok, near.err);
    const { limit, left, max } = JSON.parse(near.out).near_limit;
    assert.deepEqual({ limit, left, max }, { limit: "line_day", left: 2, max: 10 });
    assert.equal(
      near.err,
      "batolin: this computer has 2 of 10 wake-ups left today on line default\n",
    );
    assert.equal((await few.cli(["status"])).out.match(/2 of 10 wake-ups left today/g)?.length, 1);
    // Nobody here gets it: it spends no wake-up of this computer.
    const nobody = await few.cli(["send", "t.team.empty", "-"], few.orch);
    assert.deepEqual([nobody.code, nobody.err], [EXIT.ok, ""]);
    const none = await setup(t, 10);
    const held = await none.cli(["send", "dev", "-"], none.orch);
    assert.match(held.out, /^\S+\ndev: accepted, it sees it at its next turn\n$/);
    assert.match(
      held.err,
      /^batolin: accepted, but it does not wake dev: .*all 10 .*comes back at/,
    );
  });

  // Fails if the reply to a message taken for one published before has near_limit: nothing was
  // delivered for it.
  it("a duplicate has none", async (t) => {
    const few = await setup(t, 8);
    ok(await few.dev.request("sub.add", { subject: "t.gh.>" }));
    const gh = await few.w.source("gh");
    const publish = async () =>
      ok(await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "1" }));
    const [first, again] = [await publish(), await publish()];
    assert.deepEqual([first["duplicate"], "near_limit" in first], [false, true]);
    assert.deepEqual([again["duplicate"], "near_limit" in again], [true, false]);
  });
});

// Fails if a seat (by batolin reply, or a host's tool: both say these) is not told that its answer to
// its person stays on this computer.
it("an answer kept here: said", () => {
  assert.match(sentNotes({ kept_here: true }, "ops").join(), /kept on this computer only/);
  assert.deepEqual(sentNotes({ kept_here: false }, "ops"), []);
});
