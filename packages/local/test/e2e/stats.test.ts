import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { Stats } from "../../src/local/stats.ts";
import { connect, testDeclaration } from "../helpers.ts";
import { devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { HOST } from "./root.ts";

// `batolin stats` (4.13, #897) of messages that did go: batolin's processes as they are in use, with
// the time it keeps a message for others to go along (4.6), and an adapter of this test's that has
// a session, says whether that is in a turn, and takes what is pushed.

/** A made-up process, past what a computer gives (2^22). */
const PID = 5_000_000;

// Fails if a message to a free seat is not seen to go at batolin's own speed; if one kept for a turn
// to end is taken for a slow one; if one that waited while its session was closed counts as either;
// if the page does not say so; or if a session may ask.
it("messages that went: to a free seat, after a turn, to a session closed meanwhile", {
  skip: NOT_AMONG_FEW,
  timeout: 90_000,
}, async (t) => {
  const all = devices(t);
  const box = all.device("box");
  await box.ok(["line", "init", "team"]);
  const adapter = await connect(box.home, {
    client: { kind: "adapter", version: "0" },
    adapter: testDeclaration(HOST),
  });
  t.after(() => adapter.close());
  const taken: string[] = [];
  await adapter.stream("adapter.attach", {}, (e) => {
    if (e.event === "deliver") taken.push(String(e["text"]));
  });
  const its = { session_id: "s-fe", pid: PID, host_env: {} };
  let instance = "";
  let seq = Date.now();
  const report = async (host_status: "idle" | "busy") => {
    seq = Math.max(Date.now(), seq + 1);
    await adapter.request("seat.report", {
      ...{ line: "team", seat: "fe", instance, seq, observed: { host_status } },
    });
  };
  const opened = async () => {
    await adapter.request("adapter.sessions", {
      listed: [{}],
      sessions: [{ ...its, name: "team:fe", status: "idle", state: null }],
    });
    const r = (await adapter.request("adapter.claim", {
      ...{ ...its, line: "team", seat: "fe" },
      capabilities: { push: ["now", "turn"], confirms: false },
    })) as { instance: string };
    instance = r.instance;
    await report("idle");
  };
  const says = (text: string) => taken.some((x) => x.includes(text));
  const send = (text: string) =>
    box.ok(["send", "fe", "-", "--as-person", "--line", "team"], { input: text });
  /** The turn it began, over. */
  const turn = async () => {
    await report("busy");
    await wait(1_100);
    await report("idle");
    await idle();
  };
  /** Seen to be idle: a while after its host says so, where no turn's end is told. */
  const idle = () =>
    all.wait("fe idle", async () => {
      const [fe] = await box.json<{ state: string }[]>(["status", "team"]);
      return fe?.state === "idle" ? true : null;
    });

  await opened();
  await idle();
  await send("to a free seat");
  await all.wait("the first in", async () => (says("to a free seat") ? true : null));
  await turn();
  await report("busy");
  await send("in the middle of a turn");
  await wait(3_000);
  assert.equal(says("in the middle of a turn"), false, "kept for the turn to end");
  await report("idle");
  await all.wait("the second in", async () => (says("in the middle of a turn") ? true : null));
  await turn();
  await adapter.request("adapter.exited", { line: "team", seat: "fe", instance });
  await send("while it was closed");
  await wait(1_000);
  await opened();
  await all.wait("the third in", async () => (says("while it was closed") ? true : null));

  const s = await box.json<Stats>(["stats", "team"]);
  assert.equal(s.gather_ms, 1_500);
  const [fe] = s.seats;
  assert.ok(fe !== undefined && s.seats.length === 1);
  assert.deepEqual([fe.seat, fe.received, fe.sent, fe.unclear], ["fe", 3, 0, 0]);
  assert.deepEqual(fe.otherwise, { not_open: 1, failed: 0, limited: 0 });
  assert.deepEqual([fe.free.n, fe.turn.n], [1, 1]);
  const [free, turns] = [fe.free.half ?? 0, fe.turn.half ?? 0];
  assert.ok(free >= 1_400 && free < 10_000, `free: ${free}`);
  assert.ok(turns >= 3_000 && turns > free, `for a turn: ${turns}`);
  assert.deepEqual(s.pairs, [
    { from: { kind: "person", name: null }, to: { kind: "seat", name: "fe" }, n: 3 },
  ]);
  const page = (await box.ok(["stats", "team", "--since", "1h"])).stdout;
  assert.match(page, /^line team, the last 1 hour, seats on this computer$/m);
  assert.match(page, /^fe: 1 more was not timed: 1 waited for its session to be open$/m);
  assert.match(page, /^who wrote to whom: you → fe 3$/m);
  for (const [argv, why] of [
    [["stats", "--since", "soon"], /--since is a number and m, h or d/],
    [["stats", "team", "--line", "ops"], /team is given, and --line ops/],
  ] as const) {
    const r = await box.cli([...argv]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, why);
  }
  all.done();
});
