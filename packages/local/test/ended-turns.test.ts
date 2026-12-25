import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { declaration } from "../src/adapters/dsh/declaration.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { EndedTurns } from "../src/local/ended-turns.ts";
import type { Store } from "../src/local/store/store.ts";
import { assertNotRoot, type RawConn, sleep, until } from "./helpers.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

// `turn_ended` in the run log (4.14, for the page: 4.13): the turn that took a person's message
// ended in the ordinary way, and the seat did not answer it.

const raw = (store: Store) => (store as unknown as { db: DatabaseSync }).db;
let seq = 1_000_000;
const settle = () => sleep(50);
const ended = (store: Store) => store.events().filter((e) => e.type === "turn_ended");

async function setup(t: TestContext, o: { transcript?: boolean } = {}) {
  const w = await world(t);
  const adapter = await w.sb.raw();
  t.after(() => adapter.close());
  const said = { ...declaration(), transcript: o.transcript ?? true };
  const client = { kind: "adapter", version: "0" };
  assert.equal((await adapter.helloReply({ client, adapter: said }))["ok"], true);
  let conn: RawConn;
  /** A session in the seat, in the place of the one before. */
  const instance = async () => {
    w.store.identities.newInstance("default", "dev", "operator", DEFAULT_SEAT_CAPABILITIES, {
      ...{ host: "dsh", sessionId: "s1", hostPid: null, hostStart: null },
    });
    const { credential } = w.store.identities.issueCredential("seat", "default", "dev");
    conn = await w.open({ credential });
    return conn;
  };
  const dev = await instance();
  const op = await w.open();
  /** What the host shows of the session in the seat now, as its adapter reports it. */
  const shows = async (host_status: string) =>
    ok(
      await adapter.request("seat.report", {
        ...{ seq: ++seq, line: "default", seat: "dev", observed: { host_status } },
        instance: w.store.identities.seat("default", "dev")?.instance?.instance,
      }),
    );
  /** What the session's own hook says. */
  const hook = async (observed: Record<string, unknown>) =>
    ok(await conn.request("seat.report", { seq: ++seq, observed }));
  /** A turn begins, or ends in the ordinary way: the hook says it, then the host shows it. */
  const host = async (status: "busy" | "idle") => {
    await hook(status === "busy" ? { turn: "start" } : { turn: "end", background_tasks: 0 });
    await shows(status);
  };
  const state = () => w.local.states?.view("default", "dev")?.state;
  await host("idle");
  /** Written by the person; handed over as the push path records it. */
  const write = async (more: Record<string, unknown> = {}, handed = true) => {
    const r = ok(await op.request("msg.publish", { subject: "seat.dev", body: "x", ...more }));
    const id = r["id"] as string;
    if (handed) push(id);
    return id;
  };
  const push = (id: string) =>
    raw(w.store)
      .prepare(
        `UPDATE deliveries SET stage = 'handed', mode_used = 'turn', awaits_ack = 0, turn_seen = 0,
           handed_at = ?, handed_busy = 0 WHERE message_id = ?`,
      )
      .run(new Date().toISOString(), id);
  const answer = async (reply_to: string | null, more: Record<string, unknown> = {}) =>
    ok(
      await dev.request("msg.publish", {
        ...{ subject: "person.local", body: "y", ...(reply_to === null ? {} : { reply_to }) },
        ...more,
      }),
    )["id"] as string;
  const turn = async () => {
    await host("busy");
    await host("idle");
    await settle();
  };
  const log = () => ended(w.store).map((e) => e.message_id);
  return { w, dev, op, instance, host, shows, hook, state, write, push, answer, turn, log };
}

describe("a turn that ended without an answer (4.14 turn_ended)", () => {
  // Fails if it is written while the seat is still at work or idle from before, more than once, or
  // without what the page finds the message and the conversation by.
  it("once, when the turn that took the message ends", async (t) => {
    const s = await setup(t);
    const id = await s.write();
    await s.host("idle");
    await s.host("busy");
    await settle();
    assert.deepEqual(s.log(), []);
    await s.host("idle");
    await until(() => s.log().length > 0);
    await s.turn();
    const [event, ...more] = ended(s.w.store);
    assert.deepEqual(more, []);
    const { instance } = s.w.store.identities.seat("default", "dev")?.instance ?? {};
    assert.deepEqual(
      [event?.line, event?.seat, event?.message_id, event?.instance, event?.subject],
      ["default", "dev", id, instance, "seat.dev"],
    );
    // As the page asks for it.
    const got = ok(await s.op.request("log.query", { types: ["turn_ended"], seat: "dev" }));
    assert.equal((got["events"] as unknown[]).length, 1);
  });

  // Fails if one answer stands for the whole batch, or what the seat writes of itself does.
  it("several in one turn: each by itself; only reply_to answers", async (t) => {
    const s = await setup(t);
    const [a, b, c] = [await s.write(), await s.write(), await s.write()];
    await s.host("busy");
    await s.answer(a);
    await s.answer(b, { mark: "progress" });
    await s.answer(null);
    await s.host("idle");
    await until(() => s.log().length > 0);
    await settle();
    assert.deepEqual(s.log(), [c]);
    // Answered later: what was written stays, the page looks at reply_to.
    await s.answer(c);
    await s.turn();
    assert.deepEqual(s.log(), [c]);
  });

  it("an answer that did not arrive is none", async (t) => {
    const s = await setup(t);
    const id = await s.write();
    await s.host("busy");
    const lost = await s.answer(id);
    s.w.store.appendEvent({
      ...{ ts: new Date().toISOString(), type: "rejected", line: "default", message_id: lost },
    });
    await s.host("idle");
    await until(() => s.log().length > 0);
    assert.deepEqual(s.log(), [id]);
  });

  // Fails if a session that waits for an approval, or stopped on an error or a limit, is said to have
  // ended its turn; or nothing is written once it went on and ended it.
  for (const how of ["an approval", "an error"] as const)
    it(`stopped by ${how}: not then; once it went on and ended`, async (t) => {
      const s = await setup(t);
      const id = await s.write();
      await s.host("busy");
      if (how === "an approval") await s.shows("waiting");
      else {
        const error = { error: "limit", host_error: "usage_limit" };
        await s.hook({ turn: "end", background_tasks: 0, ...error });
        await s.shows("idle");
      }
      await settle();
      assert.equal(s.state(), "blocked");
      assert.deepEqual(s.log(), []);
      await s.turn();
      await until(() => s.log().length > 0);
      assert.deepEqual(s.log(), [id]);
    });

  // Fails if the idle state it was in when it read the message counts as the end of a turn.
  it("read while idle: the turn after it", async (t) => {
    const s = await setup(t);
    const id = await s.write({}, false);
    ok(await s.dev.request("msg.get", { message_id: id }));
    await s.shows("idle");
    await settle();
    assert.deepEqual(s.log(), []);
    await s.turn();
    assert.deepEqual(s.log(), [id]);
  });

  // Fails if a message that never got into the session is said to have had a turn there.
  it("a host that confirms: once it has, and never when it did not", async (t) => {
    const s = await setup(t);
    const [id, lost] = [await s.write(), await s.write()];
    raw(s.w.store).prepare("UPDATE deliveries SET awaits_ack = 1").run();
    await s.turn();
    assert.deepEqual(s.log(), []);
    ok(await s.dev.request("inbox.ack", { ids: [id], stage: "confirmed" }));
    raw(s.w.store)
      .prepare("UPDATE deliveries SET stage = 'unconfirmed' WHERE message_id = ?")
      .run(lost);
    await s.shows("idle");
    await until(() => s.log().length > 0);
    await s.turn();
    assert.deepEqual(s.log(), [id]);
  });

  // Fails if another session in the seat, whose turn it was not, ends it.
  it("the session gone, or not known to have had it: never", async (t) => {
    const s = await setup(t);
    await s.write();
    await s.host("busy");
    await s.instance();
    await s.host("busy");
    await s.host("idle");
    await settle();
    const lost = await s.write();
    raw(s.w.store)
      .prepare("UPDATE deliveries SET stage = 'unconfirmed' WHERE message_id = ?")
      .run(lost);
    await s.host("busy");
    await s.host("idle");
    await settle();
    assert.deepEqual(s.log(), []);
  });

  it("a host with no conversation to show: nothing", async (t) => {
    const s = await setup(t, { transcript: false });
    await s.write();
    await s.turn();
    assert.deepEqual(s.log(), []);
  });

  it("a person's message only, not another seat's", async (t) => {
    const s = await setup(t);
    const orch = await s.w.seat("orch");
    const r = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }));
    s.push(r["id"] as string);
    await s.turn();
    assert.deepEqual(s.log(), []);
  });

  // Fails if a turn that this process did not see begin is judged by it (nobody knows how it went
  // on), or one that began since is not, though its message waited from before.
  it("over a restart: only a turn that began since", async (t) => {
    const s = await setup(t);
    const [during, waiting] = [await s.write(), await s.write({}, false)];
    await s.host("busy");
    await sleep(5);
    // As the next local process makes one: what the one here wrote is told apart by its count.
    const next = new EndedTurns({
      store: s.w.store,
      view: (line, seat) => s.w.local.states?.view(line, seat) ?? null,
      hasTranscript: () => true,
    });
    await s.host("idle");
    await until(() => s.log().length > 0);
    next.lookAt("default", "dev");
    assert.deepEqual(s.log(), [during], "once, by the one that saw it begin");
    s.push(waiting);
    await s.host("busy");
    await s.host("idle");
    await until(() => s.log().length > 1);
    next.lookAt("default", "dev");
    assert.deepEqual(s.log(), [during, waiting, waiting], "the next one judges this one");
  });
});
