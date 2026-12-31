import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { LIMITS } from "@fluxvita/batolin-protocol/limits.ts";
import { parseEnvelope } from "@fluxvita/batolin-protocol/message.ts";
import { envelopeOf } from "../src/cloud/outbox.ts";
import { type RequestContext, Written } from "../src/local/connections.ts";
import {
  type Batch,
  Delivery,
  type DeliveryOptions,
  type DeliveryPort,
  type GatherMs,
  MAX_ATTEMPTS,
  MAX_PENDING_BATCHES,
  RETRY_MS,
} from "../src/local/delivery.ts";
import { LocalProcess } from "../src/local/process.ts";
import type { Store, StoredMessage } from "../src/local/store/store.ts";
import { NO_USAGE_LIMITS, type UsageLimits } from "../src/local/usage.ts";
import { LocalLog } from "../src/log.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import {
  AT_ONCE,
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  sleep,
  until,
} from "./helpers.ts";
import { code, GH, ok, world } from "./world.ts";

assertNotRoot();

// Delivery (4.6 "成批", "投递语义"; 4.14 "收件的各步", "取"): batches on the take path,
// inbox.take handing over when its reply is written, inbox.ack, the start of a turn, and what
// becomes unconfirmed.

const raw = (store: Store) => (store as unknown as { db: DatabaseSync }).db;
const TAKE_ALL: Capabilities = { push: [], take: ["now", "turn", "passive"], confirms: false };

interface TakeResult {
  batches: { ids: string[]; mode: string; text: string }[];
  more: boolean;
}

const take = async (conn: RawConn, params: Record<string, unknown>) =>
  ok(await conn.request("inbox.take", params)) as unknown as TakeResult;

const stageOf = (store: Store, id: unknown, seat: string) =>
  store.messaging.delivery(id as string, seat)?.stage;

describe("the reply-written callback (connections)", () => {
  // Fails if a Written result does not report true once its reply is written, or does not
  // report false when the connection goes before the reply could be written.
  it("written(true) once sent; written(false) when the connection goes first", async (t) => {
    const sb = new Sandbox(t);
    const outcomes: boolean[] = [];
    const big = "x".repeat(8 * 1024 * 1024);
    let late: (() => void) | null = null;
    const local = inProcessWithStore(t, sb, {
      requests: [
        ["test.small", () => new Written({ n: 1 }, (ok) => outcomes.push(ok))],
        ["test.big", () => new Written({ big }, (ok) => outcomes.push(ok))],
        [
          "test.late",
          async () => {
            await new Promise<void>((r) => {
              late = r;
            });
            return new Written({ late: true }, (ok) => outcomes.push(ok));
          },
        ],
      ],
    });
    await local.start(identity(sb.home));
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.helloReply();
    assert.deepEqual((await conn.request("test.small"))["result"], { n: 1 });
    await until(() => outcomes.length === 1, 3000);
    assert.deepEqual(outcomes, [true]);
    // A reader that stops reading and goes away: the reply never makes it out.
    const slow = await sb.raw();
    await slow.helloReply();
    slow.socket.pause();
    slow.write(`${JSON.stringify({ id: "b", op: "test.big" })}\n`);
    await sleep(200);
    slow.close();
    await until(() => outcomes.length === 2, 5000);
    assert.deepEqual(outcomes, [true, false]);
    // The connection gone before the handler even returned.
    const { conns } = (local as unknown as { net: { conns: Set<unknown> } }).net;
    const before = conns.size;
    const gone = await sb.raw();
    await gone.helloReply();
    gone.write(`${JSON.stringify({ id: "l", op: "test.late" })}\n`);
    await until(() => late !== null);
    gone.close();
    await until(() => conns.size === before);
    (late as (() => void) | null)?.();
    await until(() => outcomes.length === 3, 5000);
    assert.deepEqual(outcomes, [true, false, false]);
  });
});

describe("inbox.take (4.14)", () => {
  // Fails if a take at turn_start does not return what can go now as 4.6 batches, hand it over
  // (stage, mode used, a run log entry) only once written, or hands anything over twice.
  it("turn_start: the batches, handed over once", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    const a = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "one" }));
    const b = ok(
      await orch.request("msg.publish", { subject: "seat.dev", body: "two", deliver: "passive" }),
    );
    const r = await take(dev, { at: "turn_start" });
    assert.equal(r.more, false);
    assert.deepEqual(
      r.batches.map((x) => [x.mode, x.ids]),
      [
        ["turn", [a["id"]]],
        ["passive", [b["id"]]],
      ],
      "now goes as turn on the take path; one mode per batch",
    );
    assert.match(r.batches[0]?.text ?? "", /^\[batolin\] 1 message from other agents /);
    // The id in the text is a short one (0037): the end of the whole id, shorter than it.
    const short = / · reply: batolin reply ([0-9A-Z]+)$/m.exec(r.batches[0]?.text ?? "")?.[1];
    assert.ok(short !== undefined && short.length < 26 && (a["id"] as string).endsWith(short));
    await until(() => stageOf(w.store, a["id"], "dev") === "handed", 3000);
    const row = w.store.messaging.delivery(a["id"] as string, "dev");
    assert.equal(row?.modeUsed, "turn");
    assert.equal(row?.awaitsAck, false);
    assert.ok(
      w.store
        .events()
        .some((e) => e.type === "handed" && e.message_id === a["id"] && e.mode === "turn"),
    );
    assert.deepEqual((await take(dev, { at: "turn_start" })).batches, [], "never twice");
    // Two takes in a row, the second before the first's reply is written: no overlap.
    for (let n = 0; n < 5; n++)
      ok(await orch.request("msg.publish", { subject: "seat.dev", body: `${n}` }));
    dev.write(
      `${JSON.stringify({ id: "x1", op: "inbox.take", at: "turn_start" })}\n${JSON.stringify({ id: "x2", op: "inbox.take", at: "turn_start" })}\n`,
    );
    const ids = async (id: string) =>
      ((await dev.next((f) => f["id"] === id))["result"] as TakeResult).batches.flatMap(
        (x) => x.ids,
      );
    const one = await ids("x1");
    const two = await ids("x2");
    assert.equal(one.length + two.length, 5);
    assert.deepEqual(
      one.filter((i) => two.includes(i)),
      [],
    );
  });

  // Fails if the mode ignores the taker's capabilities or the ceiling, or hold goes out.
  it("the mode: the take capabilities under the ceiling; hold stays", async (t) => {
    const w = await world(t);
    const passive = await w.seat("passive", { push: [], take: ["passive"], confirms: false });
    const none = await w.seat("none", { push: [], take: [], confirms: false });
    const orch = await w.seat("orch");
    ok(await orch.request("msg.publish", { subject: "seat.passive", body: "x" }));
    ok(await orch.request("msg.publish", { subject: "seat.none", body: "x" }));
    assert.deepEqual(
      (await take(passive, { at: "turn_start" })).batches.map((b) => b.mode),
      ["passive"],
    );
    const nothing = await take(none, { at: "turn_start" });
    assert.deepEqual(nothing, { batches: [], more: false }, "hold never goes out");
    ok(await passive.request("cap.set", { subject: "seat.passive", deliver: "hold" }));
    ok(await orch.request("msg.publish", { subject: "seat.passive", body: "y" }));
    assert.deepEqual((await take(passive, { at: "turn_start" })).batches, []);
  });

  // Fails if the batches follow the stored origin field instead of the sender (4.6): a source's
  // message whose stored field was damaged into session must still not share a batch with a
  // seat's, the same category its body is processed by.
  it("batches: the category by the sender, not the stored field", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const dev = await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    const gh = await w.source("gh");
    ok(await dev.request("sub.add", { subject: "t.gh.>" }));
    ok(await dev.request("cap.set", { subject: "t.gh.>", deliver: "turn" }));
    ok(
      await orch.request("msg.publish", {
        subject: "seat.dev",
        body: "from orch",
        deliver: "turn",
      }),
    );
    const g = ok(
      await gh.request("msg.publish", {
        subject: "t.gh.a.b",
        body: "from gh",
        dedup_key: "1",
        deliver: "turn",
      }),
    );
    raw(w.store)
      .prepare("UPDATE messages SET origin = 'session' WHERE id = ?")
      .run(g["id"] as string);
    const r = await take(dev, { at: "turn_start" });
    assert.equal(r.batches.length, 2, JSON.stringify(r.batches.map((b) => b.ids)));
    assert.ok(r.batches.some((b) => b.ids.length === 1 && b.ids[0] === g["id"]));
  });

  // Fails if external messages share a batch with others, a batch passes the batch limit, the
  // total passes max_bytes, or `more` does not say what is left.
  it("batches: external apart, the batch limit, max_bytes and more", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const dev = await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    const gh = await w.source("gh");
    ok(await dev.request("sub.add", { subject: "t.gh.>" }));
    ok(await dev.request("cap.set", { subject: "t.gh.>", deliver: "turn" }));
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "from orch" }));
    ok(
      await gh.request("msg.publish", {
        subject: "t.gh.a.b",
        body: "from gh",
        dedup_key: "1",
        deliver: "turn",
      }),
    );
    const r = await take(dev, { at: "turn_start" });
    assert.equal(r.batches.length, 2);
    for (const b of r.batches) {
      // The category follows the sender (4.6): a source's is external; no batch mixes it.
      const kinds = [...b.text.matchAll(/^From (source |system|[a-z0-9_-]+)/gm)];
      const origins = new Set(kinds.map((m) => (m[1] === "source " ? "external" : "other")));
      assert.ok(kinds.length > 0, b.text);
      assert.equal(origins.size, 1, b.text);
    }
    // Many messages: each batch within 1 MiB, the whole reply within max_bytes.
    const body = "y".repeat(5000);
    // Past 1 MiB by more than one small take's worth (a block is about 4.2 KB).
    for (let n = 0; n < 270; n++)
      ok(await orch.request("msg.publish", { subject: "seat.dev", body }));
    const big = await take(dev, { at: "turn_start" });
    assert.equal(big.more, true);
    let total = 0;
    for (const b of big.batches) {
      const size = Buffer.byteLength(JSON.stringify(b));
      assert.ok(size <= 1024 * 1024, String(size));
      total += size;
    }
    assert.ok(total <= 1024 * 1024);
    const small = await take(dev, { at: "turn_start", max_bytes: 20000 });
    assert.ok(small.batches.flatMap((b) => b.ids).length >= 1);
    assert.equal(small.more, true);
    let left = true;
    let rounds = 0;
    while (left && rounds++ < 10) left = (await take(dev, { at: "turn_start" })).more;
    assert.equal(left, false, "more turns false once everything went");
  });

  // Fails if idle returns without a wakeable message, does not bring the passive ones along,
  // or does not wake up when one arrives within wait_ms.
  it("idle: only when something can wake the session; waits for it", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    const p = ok(
      await orch.request("msg.publish", { subject: "seat.dev", body: "p", deliver: "passive" }),
    );
    assert.deepEqual(await take(dev, { at: "idle" }), { batches: [], more: false });
    assert.equal(stageOf(w.store, p["id"], "dev"), "queued");
    const waiting = take(dev, { at: "idle", wait_ms: 5000 });
    await sleep(100);
    const wake = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "w" }));
    const r = await waiting;
    assert.deepEqual(
      r.batches.map((b) => [b.mode, b.ids]),
      [
        ["turn", [wake["id"]]],
        ["passive", [p["id"]]],
      ],
    );
    const started = Date.now();
    assert.deepEqual(await take(dev, { at: "idle", wait_ms: 200 }), { batches: [], more: false });
    assert.ok(Date.now() - started >= 150);
  });

  // Fails if a take waiting at idle holds up local.stop instead of answering empty at once.
  it("a waiting take ends when the local process is asked to stop", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", TAKE_ALL);
    const op = await w.open();
    const started = Date.now();
    const waiting = take(dev, { at: "idle", wait_ms: 60_000 });
    await sleep(100);
    ok(await op.request("local.stop"));
    assert.deepEqual(await waiting, { batches: [], more: false });
    assert.ok(Date.now() - started < 10_000, "not held for wait_ms");
  });

  // Fails if bad parameters are accepted, or a caller that is not a seat may take.
  it("parameters and callers", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    for (const params of [
      { at: "soon" },
      { at: "idle", max_bytes: 0 },
      { at: "idle", max_bytes: 1024 * 1024 + 1 },
      { at: "idle", wait_ms: -1 },
      { at: "turn_start", wait_ms: 10 },
    ]) {
      assert.equal(
        code(await dev.request("inbox.take", params)),
        "bad_request",
        JSON.stringify(params),
      );
    }
    const op = await w.open();
    assert.equal(code(await op.request("inbox.take", { at: "idle" })), "not_allowed");
  });

  // Fails if the queue is read before the line is brought in step with changed rules.
  it("syncs with the rules first", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const dev = await w.seat("dev", TAKE_ALL);
    const gh = await w.source("gh");
    ok(await dev.request("sub.add", { subject: "t.gh.>" }));
    ok(await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "1" }));
    w.writeRules({
      version: 1,
      sources: GH,
      seats: [{ match: ["dev"], subscribe: { deny: ["t.gh.>"] } }],
    });
    const r = await take(dev, { at: "turn_start" });
    assert.ok(!r.batches.some((b) => b.text.includes("subject: t.gh.a.b")));
  });
});

describe("hand-over semantics (4.6, 4.14)", () => {
  // Fails if a reply that is never written still hands its messages over.
  it("a reply not written leaves everything queued", async (t) => {
    const w = await world(t);
    const slow = await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    const body = "z".repeat(5000);
    const ids: string[] = [];
    for (let n = 0; n < 200; n++) {
      ids.push(
        ok(await orch.request("msg.publish", { subject: "seat.dev", body }))["id"] as string,
      );
    }
    slow.socket.pause();
    slow.write(`${JSON.stringify({ id: "t", op: "inbox.take", at: "turn_start" })}\n`);
    await sleep(300);
    slow.close();
    await sleep(300);
    const stages = new Set(ids.map((id) => stageOf(w.store, id, "dev")));
    // Whatever the kernel buffered may have gone out; what did not stays queued, and nothing
    // was marked handed without its bytes being taken by the socket.
    assert.ok(stages.has("queued"), [...stages].join(","));
  });

  // Fails if what a take hands over is not in a turn at once (4.14), a turn start does not
  // finish an earlier pushed delivery or finishes one awaiting an ack, or what was finished is
  // touched when the taking side goes away.
  it("a take's messages are in a turn at once; nothing becomes unconfirmed (4.14)", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    const taken = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "1" }));
    await take(dev, { at: "turn_start" });
    await until(() => stageOf(w.store, taken["id"], "dev") === "handed", 3000);
    assert.equal(w.store.messaging.delivery(taken["id"] as string, "dev")?.turnSeen, true);
    const listed = ok(await dev.request("queue.list", { seat: "dev" })) as unknown as unknown[];
    assert.deepEqual(listed, [], "handed on a host that cannot confirm: not listed");
    // A pushed delivery with no turn seen yet: the next turn start finishes it.
    const pushed = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "2" }));
    raw(w.store)
      .prepare("UPDATE deliveries SET stage = 'handed', turn_seen = 0 WHERE message_id = ?")
      .run(pushed["id"] as string);
    await take(dev, { at: "turn_start" });
    assert.equal(w.store.messaging.delivery(pushed["id"] as string, "dev")?.turnSeen, true);
    // The taking side going away marks nothing (a hook connects for one take and leaves).
    dev.close();
    await sleep(200);
    assert.equal(stageOf(w.store, taken["id"], "dev"), "handed");
    // A host that confirms: handed stays handed, awaiting its ack, whatever happens.
    const conf = await w.seat("conf", { push: [], take: ["turn", "passive"], confirms: true });
    const c = ok(await orch.request("msg.publish", { subject: "seat.conf", body: "c" }));
    await take(conf, { at: "turn_start" });
    await until(() => stageOf(w.store, c["id"], "conf") === "handed", 3000);
    const row = w.store.messaging.delivery(c["id"] as string, "conf");
    assert.equal(row?.awaitsAck, true);
    assert.equal(row?.turnSeen, false);
    await take(conf, { at: "turn_start" });
    assert.equal(
      w.store.messaging.delivery(c["id"] as string, "conf")?.turnSeen,
      false,
      "a turn start does not finish what awaits an ack",
    );
    // Its last connection closing is another matter: a seat with no host session has exited
    // then (4.14), and what awaited an ack is unconfirmed.
    conf.close();
    await until(() => stageOf(w.store, c["id"], "conf") === "unconfirmed", 3000);
  });

  // Fails if a turn start after a delivery was marked unconfirmed finishes it: unconfirmed is
  // sticky; only the recipient reading it ends it (4.14).
  it("unconfirmed stays unconfirmed through later turns; a read ends it", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    const m = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }));
    // Pushed while idle, then the adapter went away: unconfirmed.
    raw(w.store)
      .prepare("UPDATE deliveries SET stage = 'unconfirmed', turn_seen = 0 WHERE message_id = ?")
      .run(m["id"] as string);
    await take(dev, { at: "turn_start" });
    w.local.delivery?.turnStarted("default", "dev");
    assert.equal(stageOf(w.store, m["id"], "dev"), "unconfirmed");
    assert.equal(w.store.messaging.delivery(m["id"] as string, "dev")?.turnSeen, false);
    ok(await dev.request("msg.get", { message_id: m["id"] }));
    assert.equal(stageOf(w.store, m["id"], "dev"), "confirmed");
  });

  // Fails if a restart does not mark unconfirmed what was handed and not finished: with no
  // turn seen after it, or awaiting an ack (a host that confirms); or marks a finished one.
  it("a restart marks the unfinished handed deliveries unconfirmed", async (t) => {
    const w = await world(t);
    await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    const seen = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "1" }));
    const unseen = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "2" }));
    const acked = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "3" }));
    const set = (id: unknown, sql: string) =>
      raw(w.store)
        .prepare(`UPDATE deliveries SET ${sql} WHERE message_id = ?`)
        .run(id as string);
    set(seen["id"], "stage = 'handed', turn_seen = 1");
    set(unseen["id"], "stage = 'handed', turn_seen = 0");
    set(acked["id"], "stage = 'handed', awaits_ack = 1");
    // A local process built on this store does it as it starts.
    new LocalProcess(w.sb.paths, new LocalLog(w.sb.paths.log), {}, w.store);
    assert.equal(stageOf(w.store, unseen["id"], "dev"), "unconfirmed");
    assert.equal(stageOf(w.store, seen["id"], "dev"), "handed");
    assert.equal(stageOf(w.store, acked["id"], "dev"), "unconfirmed", "awaiting an ack");
  });
});

describe("marking unconfirmed (4.14)", () => {
  // Fails if a seat's instance going marks another seat's deliveries, or ones handed before
  // `since` (an earlier instance's).
  it("only the seat's, and only since", async (t) => {
    const w = await world(t);
    await w.seat("dev", TAKE_ALL);
    await w.seat("pal", TAKE_ALL);
    const orch = await w.seat("orch");
    const send = async (seat: string) =>
      ok(await orch.request("msg.publish", { subject: `seat.${seat}`, body: "x" }))["id"] as string;
    const handed = (id: string, at: string) =>
      raw(w.store)
        .prepare(
          "UPDATE deliveries SET stage = 'handed', awaits_ack = 1, handed_at = ? WHERE message_id = ?",
        )
        .run(at, id);
    const old = await send("dev");
    const recent = await send("dev");
    const theirs = await send("pal");
    handed(old, "2026-01-01T00:00:00.000Z");
    handed(recent, "2026-01-02T00:00:00.000Z");
    handed(theirs, "2026-01-02T00:00:00.000Z");
    w.store.messaging.markUnconfirmed({
      line: "default",
      seat: "dev",
      since: "2026-01-01T12:00:00.000Z",
    });
    assert.equal(stageOf(w.store, recent, "dev"), "unconfirmed");
    assert.equal(stageOf(w.store, old, "dev"), "handed", "an earlier instance's");
    assert.equal(stageOf(w.store, theirs, "pal"), "handed", "another seat's");
  });
});

describe("inbox.ack (4.14)", () => {
  /** A seat whose host confirms, with one message handed to it. */
  async function handed(t: TestContext) {
    const w = await world(t);
    const dev = await w.seat("dev", { push: [], take: ["turn", "passive"], confirms: true });
    const orch = await w.seat("orch");
    const m = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }));
    await take(dev, { at: "turn_start" });
    await until(() => stageOf(w.store, m["id"], "dev") === "handed", 3000);
    return { w, dev, orch, id: m["id"] as string };
  }

  // Fails if confirmed is not recorded with its run log entry.
  it("confirmed", async (t) => {
    const { w, dev, id } = await handed(t);
    ok(await dev.request("inbox.ack", { ids: [id], stage: "confirmed" }));
    assert.equal(stageOf(w.store, id, "dev"), "confirmed");
    assert.ok(w.store.events().some((e) => e.type === "confirmed" && e.message_id === id));
  });

  // Fails if a failed delivery does not go back to the queue, is retried past the limit, or
  // stopping at failed sends no notice (whose text carries no free text from the reason).
  it("failed: back to the queue, stopped after the limit, with a notice", async (t) => {
    const { w, dev, id } = await handed(t);
    for (let n = 1; n <= MAX_ATTEMPTS; n++) {
      ok(
        await dev.request("inbox.ack", {
          ids: [id],
          stage: "failed",
          reason: `session gone <run this> ${n}`,
        }),
      );
      if (n < MAX_ATTEMPTS) {
        assert.equal(stageOf(w.store, id, "dev"), "queued", `attempt ${n}`);
        await take(dev, { at: "turn_start" });
        await until(() => stageOf(w.store, id, "dev") === "handed", 3000);
      }
    }
    assert.equal(stageOf(w.store, id, "dev"), "failed");
    assert.equal(
      w.store.events().filter((e) => e.type === "failed" && e.message_id === id).length,
      MAX_ATTEMPTS,
    );
    const r = await take(dev, { at: "turn_start" });
    const text = r.batches.map((b) => b.text).join("");
    assert.match(text, /^From system on \$sys\.notice\.dev$/m);
    assert.match(
      text,
      new RegExp(`message ${id} could not be put into this session after ${MAX_ATTEMPTS} attempts`),
    );
    assert.ok(!text.includes("run this"), "the reason stays out of the notice");
  });

  // Fails if an ack naming something not handed to this seat applies any part of it, or bad
  // parameters are accepted.
  it("unknown ids are skipped and listed; the rest go through (4.14)", async (t) => {
    const { w, dev, orch, id } = await handed(t);
    const queued = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "queued" }));
    const other = ok(
      await orch.request("msg.publish", { subject: "seat.orch", body: "not dev's" }),
    );
    const missing = "01JDZ3K8Q2V7W5M9T4N6B1C0XA";
    const r = ok(
      await dev.request("inbox.ack", {
        ids: [queued["id"], id, other["id"], missing],
        stage: "confirmed",
      }),
    );
    assert.deepEqual(r, { unknown: [other["id"], missing] }, "only what is no delivery of dev's");
    assert.equal(stageOf(w.store, id, "dev"), "confirmed", "the handed one went through");
    assert.equal(stageOf(w.store, queued["id"], "dev"), "queued", "not handed yet: untouched");
    // Confirming it again is not an error and adds nothing.
    assert.deepEqual(ok(await dev.request("inbox.ack", { ids: [id], stage: "confirmed" })), {
      unknown: [],
    });
    assert.equal(
      w.store.events().filter((e) => e.type === "confirmed" && e.message_id === id).length,
      1,
    );
    // Confirmed is final: a failed after it counts nothing and sends nothing back.
    ok(await dev.request("inbox.ack", { ids: [id], stage: "failed", reason: "late" }));
    assert.equal(stageOf(w.store, id, "dev"), "confirmed");
    assert.equal(w.store.messaging.delivery(id, "dev")?.attempts, 0);
    // A delivery not handed (queued here) is left as it is, whatever the stage reported.
    ok(await dev.request("inbox.ack", { ids: [queued["id"]], stage: "failed", reason: "x" }));
    assert.equal(stageOf(w.store, queued["id"], "dev"), "queued");
    assert.equal(w.store.messaging.delivery(queued["id"] as string, "dev")?.attempts, 0);
    // An unconfirmed delivery is left as it is too: only reading it ends it.
    const unconfirmed = ok(
      await orch.request("msg.publish", { subject: "seat.dev", body: "unconfirmed" }),
    );
    const uid = unconfirmed["id"] as string;
    raw(w.store)
      .prepare("UPDATE deliveries SET stage = 'unconfirmed' WHERE message_id = ?")
      .run(uid);
    for (const ack of [{ stage: "confirmed" }, { stage: "failed", reason: "x" }]) {
      assert.deepEqual(ok(await dev.request("inbox.ack", { ids: [uid], ...ack })), { unknown: [] });
      assert.equal(stageOf(w.store, uid, "dev"), "unconfirmed", ack.stage);
      assert.equal(w.store.messaging.delivery(uid, "dev")?.attempts, 0, ack.stage);
    }
    for (const params of [
      { ids: [], stage: "confirmed" },
      { ids: [id], stage: "done" },
      { ids: [id], stage: "failed" },
      { ids: [id], stage: "failed", reason: "r".repeat(1025) },
      { ids: "x", stage: "confirmed" },
    ]) {
      assert.equal(
        code(await dev.request("inbox.ack", params)),
        "bad_request",
        JSON.stringify(params),
      );
    }
    const op = await w.open();
    assert.equal(
      code(await op.request("inbox.ack", { ids: [id], stage: "confirmed" })),
      "not_allowed",
    );
  });
});

describe("waits, idle limits, acks across lines, and batching cost", () => {
  const waitingSize = (w: Awaited<ReturnType<typeof world>>) =>
    (w.local.delivery as unknown as { waiting: Map<string, Set<unknown>> }).waiting.size;

  // Fails if a wait that ended leaves anything behind: a close listener on its connection, or,
  // when that connection closes later, the removal of another wait's set (the other take would
  // never be woken).
  it("a finished wait leaves no listener and cannot drop another's", async (t) => {
    const w = await world(t);
    const a = await w.seat("dev", TAKE_ALL);
    const b = await w.open({
      credential: w.store.identities.issueCredential("seat", "default", "dev").credential,
    });
    const orch = await w.seat("orch");
    for (let n = 0; n < 15; n++) await take(a, { at: "idle", wait_ms: 1 });
    const conns = (
      w.local as unknown as { net: { conns: Set<{ socket: import("node:net").Socket }> } }
    ).net.conns;
    const listeners = () => Math.max(...[...conns].map((c) => c.socket.listenerCount("close")));
    assert.ok(listeners() <= 2, `close listeners: ${listeners()}`);
    const waitingB = take(b, { at: "idle", wait_ms: 60_000 });
    await sleep(100);
    a.close();
    await sleep(100);
    const started = Date.now();
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "wake" }));
    const r = await waitingB;
    assert.equal(r.batches.length, 1);
    assert.ok(Date.now() - started < 10_000, "woken, not timed out");
  });

  // Fails if a take whose connection closes while it waits keeps its waiter.
  it("a connection closing while it waits removes the wait", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", TAKE_ALL);
    dev.write(`${JSON.stringify({ id: "w", op: "inbox.take", at: "idle", wait_ms: 60_000 })}\n`);
    await until(() => waitingSize(w) === 1, 3000);
    dev.close();
    await until(() => waitingSize(w) === 0, 3000);
  });

  // Fails if idle answers without a wakeable message because the wakeable one did not fit in
  // max_bytes.
  it("idle: a wakeable message that does not fit means nothing goes", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "w".repeat(3000) }));
    const p = ok(
      await orch.request("msg.publish", { subject: "seat.dev", body: "p", deliver: "passive" }),
    );
    assert.deepEqual(await take(dev, { at: "idle", max_bytes: 2500 }), {
      batches: [],
      more: false,
    });
    assert.equal(stageOf(w.store, p["id"], "dev"), "queued");
  });

  // Fails if the same id named twice counts as two failed attempts.
  it("ack: repeated ids are one acknowledgement", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", { push: [], take: ["turn"], confirms: true });
    const orch = await w.seat("orch");
    const m = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }));
    await take(dev, { at: "turn_start" });
    await until(() => stageOf(w.store, m["id"], "dev") === "handed", 3000);
    const id = m["id"] as string;
    ok(await dev.request("inbox.ack", { ids: [id, id, id], stage: "failed", reason: "gone" }));
    assert.equal(stageOf(w.store, id, "dev"), "queued");
    assert.equal(w.store.messaging.delivery(id, "dev")?.attempts, 1);
  });

  // Fails if a seat can mark its own delivery unconfirmed (an adapter's alone, 4.14).
  it("ack: unconfirmed is not a seat's", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", { push: [], take: ["turn"], confirms: true });
    const orch = await w.seat("orch");
    const m = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }));
    await take(dev, { at: "turn_start" });
    await until(() => stageOf(w.store, m["id"], "dev") === "handed", 3000);
    const ack = { ids: [m["id"]], stage: "unconfirmed", reason: "gone" };
    assert.equal(code(await dev.request("inbox.ack", ack)), "bad_request");
    assert.equal(stageOf(w.store, m["id"], "dev"), "handed");
  });

  // Fails if a seat of another line can acknowledge a delivery of this line's seat with the
  // same name.
  it("ack: a delivery of another line is unknown", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", { push: [], take: ["turn"], confirms: true });
    const orch = await w.seat("orch");
    const m = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }));
    await take(dev, { at: "turn_start" });
    await until(() => stageOf(w.store, m["id"], "dev") === "handed", 3000);
    w.store.identities.newInstance("other", "dev", "operator", TAKE_ALL, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    const elsewhere = await w.open({
      credential: w.store.identities.issueCredential("seat", "other", "dev").credential,
    });
    assert.deepEqual(
      ok(await elsewhere.request("inbox.ack", { ids: [m["id"]], stage: "confirmed" })),
      { unknown: [m["id"]] },
    );
    assert.equal(stageOf(w.store, m["id"], "dev"), "handed");
  });

  // Fails if forming batches formats a message more than once per pass (once quadratic).
  it("batching formats each queued message once per pass", async (t) => {
    const w = await world(t);
    await w.seat("dev", TAKE_ALL);
    const d = w.local.delivery as Delivery;
    const fill = (n: number, from: number) =>
      w.store.transaction(() => {
        for (let k = 0; k < n; k++) {
          const id = `01K${String(from + k).padStart(23, "0")}`;
          w.store.acceptInTransaction(
            {
              id,
              line: "default",
              ts: "2026-12-01T00:00:00.000Z",
              subject: "seat.dev",
              from: { kind: "system" },
              origin: "system",
              deliver: "now",
              reply_to: null,
              refs: [],
              sig: null,
              body: "b".repeat(300),
            },
            [{ seat: "dev", sender: "system", bytes: 300, ceiling: "now" }],
          );
        }
      });
    // Counted, not timed (timing is noisy on shared runners): a pass formats each queued
    // message at most once, so the work grows with the queue, not with its square.
    const formattedBy = () => {
      const before = d.formatted;
      d.takeBatches("default", "dev", "turn_start", 1024 * 1024);
      return d.formatted - before;
    };
    fill(400, 0);
    const small = formattedBy();
    assert.ok(small > 0 && small <= 400, `400 queued: ${small} formatted`);
    fill(1200, 400);
    const large = formattedBy();
    assert.ok(large > 0 && large <= 1600, `1600 queued: ${large} formatted`);
  });
});

describe("usage limits (4.6 item 5, 4.10)", () => {
  // Fails if the batching ignores UsageLimits.limit, or an idle take that wakes the session
  // does not count a wake with its senders.
  it("limit lowers the mode; an idle wake is counted", async (t) => {
    const w = await world(t);
    await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    const wakes: string[][] = [];
    const usage: UsageLimits = {
      ...NO_USAGE_LIMITS,
      limitedBy: (_l, _s, sender) => (sender === "seat:limited" ? "seat_hour" : null),
      wake: (_l, _s, senders) => wakes.push([...senders]),
    };
    const messages = w.local.messages;
    assert.ok(messages);
    const d = new Delivery({ store: w.store, messages, usage });
    const limited = await w.seat("limited");
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "a" }));
    ok(await limited.request("msg.publish", { subject: "seat.dev", body: "b" }));
    const r = d.takeBatches("default", "dev", "idle", 1024 * 1024);
    assert.deepEqual(
      r.batches.map((b) => b.mode),
      ["turn", "passive"],
    );
    assert.deepEqual(r.wakes, ["seat:orch"]);
    void wakes;
  });

  // Fails if inbox.take at idle does not count the wake with its senders once handed over.
  it("an idle take counts a wake", async (t) => {
    const wakes: string[][] = [];
    const usage: UsageLimits = {
      ...NO_USAGE_LIMITS,
      wake: (_l, _s, senders) => wakes.push([...senders]),
    };
    const w = await world(t, { version: 1 }, { usage });
    const dev = await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "a" }));
    await take(dev, { at: "idle" });
    await until(() => wakes.length === 1, 3000);
    assert.deepEqual(wakes, [["seat:orch"]]);
    // Something to take at turn_start, so a take there would have senders to count.
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "b" }));
    const atTurnStart = await take(dev, { at: "turn_start" });
    assert.equal(atTurnStart.batches.length, 1);
    await sleep(100);
    assert.equal(wakes.length, 1, "turn_start is not a wake");
  });
});

describe("the push path: one push at a time per seat (4.14 deliver)", () => {
  // Fails if a second push to the seat starts while one is still being written: both would go
  // out on the usage counted before either, and the second past the limit.
  it("the next waits for the one being written", async (t) => {
    const w = await world(t);
    await w.seat("dev", { push: ["now", "turn"], take: [], confirms: false });
    const orch = await w.seat("orch");
    let wakes = 0;
    // One wake, and the sender is down to passive (which nothing takes here: held).
    const usage: UsageLimits = {
      ...NO_USAGE_LIMITS,
      limitedBy: () => (wakes > 0 ? "sender_seat_hour" : null),
      wake: () => {
        wakes++;
      },
    };
    const pushes: Batch[] = [];
    let release: (ok: boolean) => void = () => {};
    const written = new Promise<boolean>((r) => {
      release = r;
    });
    const port: DeliveryPort = {
      push: (_l, _s, batch) => {
        pushes.push(batch);
        return written;
      },
    };
    const messages = w.local.messages;
    assert.ok(messages);
    const d = new Delivery({
      store: w.store,
      messages,
      usage,
      port,
      stateOf: () => "idle",
      gather: AT_ONCE,
    });
    t.after(() => d.stop());
    const a = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "a" }))["id"];
    d.pushFor("default", "dev");
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "b" }));
    d.pushFor("default", "dev");
    await sleep(50);
    assert.equal(pushes.length, 1, "one in flight");
    release(true);
    await until(() => stageOf(w.store, a, "dev") === "handed");
    await sleep(50);
    assert.equal(pushes.length, 1, "the next one is past the limit");
    assert.equal(wakes, 1);
  });

  /** dev pushable, with a port that answers as `push` says, idle as far as it knows. */
  async function rig(
    t: TestContext,
    push: DeliveryPort["push"],
    log?: (l: string) => void,
    caps: Capabilities = { push: ["now", "turn"], take: [], confirms: false },
    stateOf: () => string = () => "idle",
    /** When its adapter last observed it, as States has it. */
    observedAt: () => number | null = () => null,
  ) {
    const w = await world(t);
    await w.seat("dev", caps);
    const orch = await w.seat("orch");
    const wakes: string[][] = [];
    const usage: UsageLimits = {
      ...NO_USAGE_LIMITS,
      wake: (_l, _s, senders) => wakes.push([...senders]),
    };
    const messages = w.local.messages;
    assert.ok(messages);
    /** The seats pushed() was told of (States: the first push is watched). */
    const pushedTo: string[] = [];
    const d = new Delivery({
      store: w.store,
      messages,
      usage,
      port: { push },
      stateOf,
      adapterObservedAt: observedAt,
      gather: AT_ONCE,
      pushed: (_l, seat) => pushedTo.push(seat),
      truncateBytes: () => 300_000,
      ...(log === undefined ? {} : { log }),
    });
    t.after(() => d.stop());
    const send = async (body: string, deliver: string) =>
      ok(await orch.request("msg.publish", { subject: "seat.dev", body, deliver }))["id"] as string;
    return { w, d, wakes, send, pushedTo };
  }

  // Fails if one that may wake the seat waits for somebody to write there, where the host's version
  // cannot be handed it as `turn` (#1115); if it breaks into a turn; or if one that may not wake does.
  for (const take of [["passive"], []] as Capabilities["take"][]) {
    it(`turn, where only now can be pushed (${take.length === 0 ? "no hook" : "a hook"}): idle, at once`, async (t) => {
      const got: string[] = [];
      let state = "working";
      const { w, d, wakes, send } = await rig(
        t,
        async (_l, _s, b) => {
          got.push(b.mode);
          return true;
        },
        undefined,
        { push: ["now"], take, confirms: false },
        () => state,
      );
      const quiet = await send("a", "passive");
      const id = await send("b", "turn");
      d.pushFor("default", "dev");
      await sleep(50);
      assert.deepEqual(got, [], "not in the middle of a turn");
      state = "idle";
      d.pushFor("default", "dev");
      await until(() => stageOf(w.store, id, "dev") === "handed");
      assert.deepEqual([got, wakes.length], [["now"], 1], "counted as one that woke it");
      const along = take.length === 0 ? "queued" : "handed";
      assert.equal(stageOf(w.store, quiet, "dev"), along, "a passive one never by itself");
    });
  }

  // Fails if a message that waited for a usage limit goes on waiting once that has freed up, until
  // something else happens to the seat: batolin queue says when it goes, and it would not.
  it("past a usage limit: it goes by itself once that frees up", async (t) => {
    const w = await world(t);
    await w.seat("dev", { push: ["now"], take: ["passive"], confirms: false });
    const orch = await w.seat("orch");
    const frees = Date.now() + 1_500;
    const over = () => Date.now() >= frees;
    const usage: UsageLimits = {
      ...NO_USAGE_LIMITS,
      limitedBy: () => (over() ? null : "sender_seat_hour"),
      heldBy: () =>
        over()
          ? null
          : { limit: "sender_seat_hour", max: 10, resets_at: new Date(frees).toISOString() },
    };
    const pushes: Batch[] = [];
    const messages = w.local.messages;
    assert.ok(messages);
    const d = new Delivery({
      ...{ store: w.store, messages, usage, stateOf: () => "idle", gather: AT_ONCE },
      port: {
        push: async (_l, _s, batch) => {
          pushes.push(batch);
          return true;
        },
      },
    });
    t.after(() => d.stop());
    const id = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }))["id"];
    d.queued("default", ["dev"]);
    await sleep(300);
    assert.equal(pushes.length, 0, "past the limit");
    // Nothing more is told of the seat.
    await until(() => stageOf(w.store, id, "dev") === "handed");
    assert.ok(over());
    assert.equal(pushes.length, 1);
  });

  const handedBusy = (store: Store, id: string) =>
    (
      raw(store)
        .prepare("SELECT handed_busy FROM deliveries WHERE message_id = ? AND seat = 'dev'")
        .get(id) as { handed_busy: number }
    ).handed_busy;

  // Fails if a second batch, pushed while the state has not caught up with the first, is handed
  // as to an idle seat (the turn the first starts would finish it), or a push is not a wake.
  it("a second batch behind the first: in its turn; each a wake", async (t) => {
    const r = await rig(t, () => Promise.resolve(true));
    const n = await r.send("n", "now");
    const tn = await r.send("t", "turn");
    r.d.pushFor("default", "dev");
    await until(() => stageOf(r.w.store, tn, "dev") === "handed");
    assert.equal(handedBusy(r.w.store, n), 0, "the first wakes an idle seat");
    assert.equal(handedBusy(r.w.store, tn), 1, "the second is in the turn the first starts");
    assert.equal(r.wakes.length, 2);
  });

  // Fails if the marker a pushed message went out with is not known for its seat's afterwards (4.6: a
  // session gives it for the id).
  it("a pushed message's marker is kept for its seat", async (t) => {
    const texts: string[] = [];
    const r = await rig(t, (_l, _s, b) => {
      texts.push(b.text);
      return Promise.resolve(true);
    });
    const id = await r.send("x", "now");
    r.d.pushFor("default", "dev");
    await until(() => stageOf(r.w.store, id, "dev") === "handed");
    const marker = /^<<< ([0-9a-f]{8})$/m.exec(texts[0] ?? "")?.[1] ?? "";
    const { markers } = r.w.local.messages as NonNullable<typeof r.w.local.messages>;
    assert.equal(markers.messageOf("default", "dev", marker), id);
    assert.equal(markers.messageOf("default", "orch", marker), null);
  });

  // Fails if a batch the socket took, for an instance replaced meanwhile, goes back to the queue
  // (pushed again to the new instance: both sessions get it) or stays handed awaiting an ack
  // that cannot come: handed, then unconfirmed at once (4.14).
  it("the instance replaced while writing: handed, then unconfirmed", async (t) => {
    const pushes: Batch[] = [];
    let release: (ok: boolean) => void = () => {};
    const r = await rig(
      t,
      (_l, _s, b) => {
        pushes.push(b);
        return new Promise<boolean>((res) => {
          release = res;
        });
      },
      undefined,
      { push: ["now", "turn"], take: [], confirms: true },
    );
    const id = await r.send("x", "now");
    r.d.pushFor("default", "dev");
    await until(() => r.d.isReserved(id, "dev"));
    r.w.store.identities.newInstance(
      "default",
      "dev",
      "operator",
      { push: ["now", "turn"], take: [], confirms: true },
      { host: null, sessionId: null, hostPid: null, hostStart: null },
    );
    release(true);
    await until(() => stageOf(r.w.store, id, "dev") === "unconfirmed");
    assert.ok(r.w.store.events().some((e) => e.type === "handed" && e.message_id === id));
    r.d.pushFor("default", "dev");
    await sleep(50);
    assert.equal(pushes.length, 1, "not pushed again");
    // A push to the instance gone: no wake, and nothing for the new one's first push.
    assert.equal(r.wakes.length, 0);
    assert.deepEqual(r.pushedTo, []);
  });

  // Fails if an error on the push path escapes (the local process would exit on it) rather
  // than being logged, the message left queued.
  it("an error while pushing: logged; the message stays", async (t) => {
    const logged: string[] = [];
    const r = await rig(
      t,
      () => Promise.reject(new Error("disk full")),
      (l) => logged.push(l),
    );
    const id = await r.send("x", "now");
    r.d.pushFor("default", "dev");
    await until(() => logged.length === 1);
    assert.match(logged[0] as string, /disk full/);
    assert.equal(stageOf(r.w.store, id, "dev"), "queued");
  });

  // Fails if passive messages, for a host whose push has them (dsh, 4.14), are pushed by themselves
  // (they would wake the session), come into a turn that runs, or do not come with what wakes it;
  // or if a hundred that waited are not kept to a batch's limit, the rest left for the next.
  it("push with passive: only along with what wakes; a hundred, a batch at a time", async (t) => {
    const pushes: Batch[] = [];
    let state: "idle" | "working" = "idle";
    let observed = 0;
    const r = await rig(
      t,
      (_l, _s, b) => {
        pushes.push(b);
        return Promise.resolve(true);
      },
      undefined,
      { push: ["now", "turn", "passive"], take: [], confirms: false },
      () => state,
      () => observed,
    );
    const ids = async (n: number) => {
      r.d.pushFor("default", "dev");
      await until(() => pushes.length === n);
      await sleep(30);
      assert.equal(pushes.length, n, "one push, and nothing after it by itself");
      return (pushes[n - 1] as Batch).ids;
    };
    const held: string[] = [];
    for (let i = 0; i < 100; i++) held.push(await r.send(`${i} ${"x".repeat(20_000)}`, "passive"));
    r.d.pushFor("default", "dev");
    await sleep(50);
    assert.equal(pushes.length, 0, "nothing for them alone");
    state = "working";
    const now = await r.send("into the turn", "now");
    assert.deepEqual(await ids(1), [now], "not into a turn that runs");
    state = "idle";
    const came: string[] = [];
    for (let n = 2; came.length < 100 && n < 9; n++) {
      // Seen idle again: before that, what the last push woke is not over.
      observed = Date.now() + 1000;
      const wakes = await r.send(`wake ${n}`, "turn");
      const [first, ...along] = await ids(n);
      assert.equal(first, wakes);
      assert.ok(along.length > 0);
      assert.ok(Buffer.byteLength(JSON.stringify((pushes[n - 1] as Batch).text)) <= LIMITS.batch);
      came.push(...along);
    }
    assert.deepEqual(came, held, "each once, in order");
    assert.ok(pushes.length > 2, "more than one batch");
  });

  // Fails if what waits from a source stays behind when something else wakes the session (it
  // hardly ever came, #578), is mixed into the batch that wakes, comes before it, counts as a
  // wake, takes the push past a batch's limit, comes into a turn that runs, or goes along for a host with a hook for it; or if
  // a seat's passive message does not come along when a source wakes the session.
  it("passive ones of the other kind: a batch of their own in the same push", async (t) => {
    const setup = async (caps: Capabilities) => {
      const w = await world(t, { version: 1, sources: GH });
      const dev = await w.seat("dev", caps);
      const [orch, gh] = [await w.seat("orch"), await w.source("gh")];
      const operator = await w.open();
      ok(await dev.request("sub.add", { subject: "t.gh.>" }));
      const pushes: Batch[] = [];
      const wakes: string[][] = [];
      let observed = 0;
      const at = { state: "idle" };
      const messages = w.local.messages;
      assert.ok(messages);
      const d = new Delivery({
        ...{ store: w.store, messages, gather: AT_ONCE, truncateBytes: () => 300_000 },
        usage: { ...NO_USAGE_LIMITS, wake: (_l, _s, senders) => wakes.push([...senders]) },
        port: { push: (_l, _s, b) => Promise.resolve(pushes.push(b) > 0) },
        stateOf: () => at.state,
        adapterObservedAt: () => observed,
      });
      t.after(() => d.stop());
      let n = 0;
      const id = (r: Record<string, unknown>) => ok(r)["id"] as string;
      return {
        ...{ w, dev, wakes, at },
        seat: async (body: string, deliver: string) =>
          id(await orch.request("msg.publish", { subject: "seat.dev", body, deliver })),
        source: async (body: string, deliver = "passive") =>
          id(
            await gh.request("msg.publish", {
              ...{ subject: "t.gh.a.b", body, deliver, dedup_key: String(++n) },
            }),
          ),
        person: async (body: string, deliver: string) =>
          id(await operator.request("msg.publish", { subject: "seat.dev", body, deliver })),
        /** The next push, and that nothing follows it by itself. */
        push: async () => {
          observed = Date.now() + 1000;
          const before = pushes.length;
          d.pushFor("default", "dev");
          await until(() => pushes.length > before);
          await sleep(30);
          assert.equal(pushes.length, before + 1);
          return pushes[before] as Batch;
        },
      };
    };
    const dsh: Capabilities = { push: ["now", "turn", "passive"], take: [], confirms: false };
    const r = await setup(dsh);
    const [ci, own] = [await r.source("build failed"), await r.seat("fyi", "passive")];
    const wake = await r.seat("do it", "turn");
    const first = await r.push();
    assert.deepEqual([first.mode, first.ids], ["turn", [wake, own, ci]]);
    // Two batches, each with its head, an empty line between them, the source's by itself.
    const parts = first.text.split(/\n(?=\[batolin\] )/);
    assert.equal(parts.length, 2, first.text);
    assert.match(parts[0] ?? "", /^\[batolin\] 2 messages [\s\S]*do it[\s\S]*fyi[\s\S]*\n$/);
    assert.doesNotMatch(parts[0] ?? "", /From source|build failed/);
    assert.match(parts[1] ?? "", /^\[batolin\] 1 message [\s\S]*From source gh[\s\S]*build failed/);
    assert.deepEqual(r.wakes, [["seat:orch"]], "the source woke nothing");
    assert.equal(r.w.store.messaging.delivery(ci, "dev")?.modeUsed, "passive");
    assert.equal(r.w.store.messaging.delivery(wake, "dev")?.modeUsed, "turn");

    // The other way round: a source's wakes it.
    ok(await r.dev.request("cap.set", { subject: "t.gh.>", deliver: "turn" }));
    const later = await r.seat("fyi again", "passive");
    const woke = await r.source("wake up", "turn");
    assert.deepEqual((await r.push()).ids, [woke, later]);

    // Into a turn that runs nothing goes along; it comes with what wakes the session next.
    ok(await r.dev.request("cap.set", { subject: "t.gh.>", deliver: "passive" }));
    r.at.state = "working";
    const waits = await r.source("while it works");
    const now = await r.seat("into the turn", "now");
    assert.deepEqual((await r.push()).ids, [now]);
    r.at.state = "idle";
    const next = await r.seat("next", "turn");
    assert.deepEqual((await r.push()).ids, [next, waits]);

    // A person's (0042) wakes it: the others' passive ones come along, each kind a batch of its own
    // under its own head; and theirs comes along with what a seat wakes it with.
    const [byGh, byOrch] = [await r.source("ci says"), await r.seat("orch says", "passive")];
    const mine = await r.person("the person says", "turn");
    const three = await r.push();
    assert.deepEqual(three.ids, [mine, byOrch, byGh]);
    const heads = three.text.match(/^\[batolin\] 1 message .*$/gm) ?? [];
    assert.equal(heads.length, 3, three.text);
    assert.match(heads[0] ?? "", /from your user via batolin/);
    for (const h of heads.slice(1)) assert.match(h, /not your user/);
    assert.deepEqual(r.wakes.at(-1), ["person:local"]);
    const aside = await r.person("when you can", "passive");
    const theirs = await r.seat("now this", "turn");
    const two = await r.push();
    assert.deepEqual(two.ids, [theirs, aside]);
    assert.match(two.text, /not your user[\s\S]*now this[\s\S]*from your user[\s\S]*when you can/);

    // One batch's limit for both together: what wakes comes first, the rest waits.
    const big = "x".repeat(250_000);
    const many: string[] = [];
    for (let i = 0; i < 5; i++) many.push(await r.source(`${i}${big}`));
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const w = await r.seat(`${i}${big}`, "turn");
      const b = await r.push();
      assert.equal(b.ids[0], w);
      assert.ok(Buffer.byteLength(JSON.stringify({ ...b, shown: undefined })) <= LIMITS.batch);
      ids.push(...b.ids.slice(1));
    }
    assert.ok(ids.length > 2, "more than one went along each time");
    assert.deepEqual(ids, many.slice(0, ids.length), "in order");

    // A hook takes them at the turn's start, in batches: not pushed.
    const hook = await setup({ push: ["now", "turn"], take: ["passive"], confirms: false });
    await hook.source("build failed");
    const only = await hook.seat("do it", "turn");
    assert.deepEqual((await hook.push()).ids, [only]);
  });

  // Fails if a turn message is pushed when only the taker can do turn (push now, take turn).
  it("what only the taker can do is left to it", async (t) => {
    const pushes: Batch[] = [];
    const r = await rig(
      t,
      (_l, _s, b) => {
        pushes.push(b);
        return Promise.resolve(true);
      },
      undefined,
      { push: ["now"], take: ["turn", "passive"], confirms: false },
    );
    const tn = await r.send("t", "turn");
    const n = await r.send("n", "now");
    r.d.pushFor("default", "dev");
    await until(() => stageOf(r.w.store, n, "dev") === "handed");
    await sleep(50);
    assert.deepEqual(
      pushes.map((b) => b.ids),
      [[n]],
    );
    assert.equal(stageOf(r.w.store, tn, "dev"), "queued");
  });

  // Fails if a batch that one message does not fit skips it for a later one: out of order.
  it("a batch in order: it ends at the first that does not fit", async (t) => {
    const pushes: Batch[] = [];
    let release: (ok: boolean) => void = () => {};
    const r = await rig(t, (_l, _s, b) => {
      pushes.push(b);
      return new Promise<boolean>((res) => {
        release = res;
      });
    });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await r.send(`${"b".repeat(250_000)}${i}`, "now"));
    ids.push(await r.send("small", "now"));
    r.d.pushFor("default", "dev");
    await until(() => pushes.length === 1);
    const first = pushes[0]?.ids as string[];
    assert.ok(first.length < ids.length, "not all fit");
    assert.deepEqual(first, ids.slice(0, first.length));
    release(false);
  });

  // Fails if one a usage limit lowered to passive goes along although nothing takes passive
  // ones (take empty): held (4.6 item 4).
  it("lowered to passive with no taker: held, not along", async (t) => {
    const w = await world(t);
    await w.seat("dev", { push: ["now", "turn"], take: [], confirms: false });
    const orch = await w.seat("orch");
    const limited = await w.seat("limited");
    const usage: UsageLimits = {
      ...NO_USAGE_LIMITS,
      limitedBy: (_l, _s, sender) => (sender === "seat:limited" ? "seat_hour" : null),
      wake: () => {},
    };
    const pushes: Batch[] = [];
    const messages = w.local.messages;
    assert.ok(messages);
    const d = new Delivery({
      store: w.store,
      messages,
      usage,
      port: {
        push: (_l, _s, b) => {
          pushes.push(b);
          return Promise.resolve(true);
        },
      },
      stateOf: () => "idle",
      gather: AT_ONCE,
    });
    t.after(() => d.stop());
    const low = ok(await limited.request("msg.publish", { subject: "seat.dev", body: "l" }))["id"];
    const n = ok(
      await orch.request("msg.publish", { subject: "seat.dev", body: "n", deliver: "now" }),
    )["id"];
    d.pushFor("default", "dev");
    await until(() => stageOf(w.store, n, "dev") === "handed");
    assert.deepEqual(
      pushes.map((b) => b.ids),
      [[n]],
    );
    assert.equal(stageOf(w.store, low, "dev"), "queued");
  });

  // Fails if the push time is kept on another clock than the one the adapter's seq is cut to
  // (States'): a report observed after the push would be taken for one before it, or the other
  // way round.
  it("the push time on the states' clock", async (t) => {
    const w = await world(t);
    await w.seat("dev", { push: ["now", "turn"], take: [], confirms: false });
    const orch = await w.seat("orch");
    const messages = w.local.messages;
    assert.ok(messages);
    const d = new Delivery({
      store: w.store,
      messages,
      port: { push: () => Promise.resolve(true) },
      stateOf: () => "idle",
      gather: AT_ONCE,
      // The states' clock is far behind the wall clock; the adapter observed after the push.
      turnClock: () => 1_000,
      adapterObservedAt: () => 2_000,
    });
    t.after(() => d.stop());
    const send = async (body: string, deliver: string) =>
      ok(await orch.request("msg.publish", { subject: "seat.dev", body, deliver }))["id"] as string;
    const first = await send("n", "now");
    d.pushFor("default", "dev");
    await until(() => stageOf(w.store, first, "dev") === "handed");
    const second = await send("t", "turn");
    d.pushFor("default", "dev");
    await until(() => stageOf(w.store, second, "dev") === "handed");
    assert.equal(handedBusy(w.store, second), 0, "idle again: observed after the push");
  });
});

/** Whether dev was taken to be in a turn as the message was handed to it. */
const busyAt = (w: Awaited<ReturnType<typeof world>>, id: string) =>
  (
    raw(w.store)
      .prepare("SELECT handed_busy AS b FROM deliveries WHERE message_id = ?")
      .get(id) as {
      b: number;
    }
  ).b;

describe("gathering what is pushed (4.6)", () => {
  const LONG = 60_000;

  /** dev pushable, in the state `at.state`, with what was pushed to it, by its messages' texts. */
  async function rig(t: TestContext, gather: GatherMs) {
    const w = await world(t);
    const caps: Capabilities = { push: ["now", "turn"], take: ["passive"], confirms: false };
    const dev = await w.seat("dev", caps);
    const orch = await w.seat("orch");
    const messages = w.local.messages;
    assert.ok(messages);
    // `ahead`: the push path's clock, moved on by so many ms.
    const at = { state: "idle", observed: null as number | null, ahead: 0 };
    const pushed: { mode: string; ids: string[]; at: number }[] = [];
    const make = (more: Partial<DeliveryOptions> = {}) => {
      const d = new Delivery({
        store: w.store,
        messages,
        gather,
        now: () => Date.now() + at.ahead,
        port: {
          push: async (_l, _s, b) => {
            pushed.push({ mode: b.mode, ids: b.ids, at: Date.now() });
            return true;
          },
        },
        stateOf: () => at.state,
        adapterObservedAt: () => at.observed,
        ...more,
      });
      t.after(() => d.stop());
      return d;
    };
    const d = make();
    /** Published, and the push path told, as the process does. */
    const send = async (body: string, deliver = "now", to = d) => {
      const r = ok(await orch.request("msg.publish", { subject: "seat.dev", body, deliver }));
      to.queued("default", ["dev"]);
      return r["id"] as string;
    };
    const become = (state: string) => {
      at.state = state;
      d.stateChanged("default", "dev", state);
    };
    /** As if it had been queued so many ms earlier than it was. */
    const earlier = (id: string, ms: number) => {
      const was = Date.parse(w.store.messaging.delivery(id, "dev")?.queuedAt ?? "");
      raw(w.store)
        .prepare("UPDATE deliveries SET queued_at = ? WHERE message_id = ?")
        .run(new Date(was - ms).toISOString(), id);
    };
    return { w, d, dev, at, pushed, make, send, become, earlier };
  }

  // Fails if a message to an idle seat goes at once, or a later one puts the first off.
  it("idle: what comes within the wait goes along; later ones do not put it off", async (t) => {
    const r = await rig(t, { idle: LONG, busy: LONG });
    const ids = [await r.send("a"), await r.send("more"), await r.send("more")];
    assert.equal(r.pushed.length, 0);
    // The first one's time is up; the others have all of theirs before them.
    r.earlier(ids[0] as string, LONG);
    r.d.pushFor("default", "dev");
    await until(() => r.pushed.length === 1);
    assert.deepEqual(r.pushed[0]?.ids, ids);
    // By itself, and not before its time.
    const alone = await rig(t, { idle: 400, busy: LONG });
    const start = Date.now();
    await alone.send("a");
    await until(() => alone.pushed.length === 1);
    const waited = (alone.pushed[0]?.at ?? 0) - start;
    assert.ok(waited >= 390, `after ${waited} ms`);
  });

  // Fails if messages to a seat in a turn go one by one, or wait past the turn's end.
  it("in a turn: kept, and together when it ends", async (t) => {
    const r = await rig(t, { idle: 0, busy: LONG });
    for (const state of ["working", "blocked", "running", "unknown"]) {
      r.at.state = state;
      const ids = [await r.send("a"), await r.send("b")];
      await sleep(50);
      assert.equal(r.pushed.length, 0, `${state}: kept`);
      r.become("idle");
      await until(() => r.pushed.length > 0);
      assert.deepEqual(
        r.pushed.splice(0).map((p) => p.ids),
        [ids],
        state,
      );
      r.become("working");
    }
  });

  // Fails if a seat between turns, a command still running in the background, gets its messages as in
  // a turn (#1198): held until its host is idle;
  // if what waited for the turn does not go at its end, the state being the same; or if they go into
  // the turn before.
  it("between turns with something in the background: as when idle", async (t) => {
    const between = { now: false };
    const r = await rig(t, { idle: 0, busy: LONG });
    const d = r.make({ noTurnOpen: () => between.now });
    r.at.state = "working";
    const held = await r.send("a", "now", d);
    await sleep(50);
    assert.equal(r.pushed.length, 0, "in the turn: kept");
    between.now = true;
    d.reported("default", "dev");
    await until(() => r.pushed.length === 1);
    assert.deepEqual(r.pushed[0]?.ids, [held]);
    assert.equal(busyAt(r.w, held), 0, "it starts a turn, and is not put into one");
    const next = await r.send("b", "now", d);
    await until(() => r.pushed.length === 2);
    assert.deepEqual(r.pushed[1]?.ids, [next]);
  });

  // Fails if a turn that does not end (someone is waited for) keeps the messages for good, or
  // only the first kind goes when the time is up.
  it("a turn that does not end: they go when the time is up, every kind", async (t) => {
    const r = await rig(t, { idle: 0, busy: LONG });
    r.at.state = "blocked";
    const now = await r.send("n", "now");
    const turn = await r.send("t", "turn");
    await sleep(50);
    assert.equal(r.pushed.length, 0);
    // The second's time is up a minute after the first's, so that it goes only along with it. The
    // first's is half a minute off, which no pause of the computer reaches; then, the clock moved
    // on, a moment off, and it goes by itself.
    r.earlier(now, LONG);
    r.at.ahead = -LONG / 2;
    r.d.pushFor("default", "dev");
    await sleep(50);
    assert.equal(r.pushed.length, 0, "not before");
    r.at.ahead = -200;
    r.d.pushFor("default", "dev");
    await until(() => r.pushed.length === 2);
    assert.deepEqual(
      r.pushed.map((p) => [p.mode, p.ids]),
      [
        ["now", [now]],
        ["turn", [turn]],
      ],
    );
  });

  // Fails if a restart, or a failed attempt, starts the wait anew.
  it("the wait counts from the first queueing: across a restart and a failure", async (t) => {
    const r = await rig(t, { idle: 0, busy: LONG });
    r.at.state = "working";
    const id = await r.send("a");
    await sleep(50);
    assert.equal(r.pushed.length, 0);
    r.d.stop();
    const d = r.make({ now: () => Date.now() + LONG });
    d.pushFor("default", "dev");
    await until(() => r.pushed.length === 1);
    assert.deepEqual(r.pushed[0]?.ids, [id]);
    await until(() => stageOf(r.w.store, id, "dev") === "handed");
    const before = r.w.store.messaging.delivery(id, "dev")?.queuedAt;
    await sleep(5);
    assert.equal(r.w.store.messaging.failAttempt(id, "dev", MAX_ATTEMPTS), "queued");
    assert.equal(r.w.store.messaging.delivery(id, "dev")?.queuedAt, before);
  });

  // Fails if a turn that began and ended between two looks of the adapter leaves the next
  // message waiting as if the turn went on.
  it("a turn too short to be seen: the next report sends what waited", async (t) => {
    const r = await rig(t, { idle: 0, busy: LONG });
    await r.send("a");
    await until(() => r.pushed.length === 1);
    const b = await r.send("b");
    await sleep(50);
    assert.equal(r.pushed.length, 1, "in the turn the first starts");
    r.at.observed = Date.now() + 1;
    r.d.reported("default", "dev");
    await until(() => r.pushed.length === 2);
    assert.deepEqual(r.pushed[1]?.ids, [b]);
  });

  // Fails if the reports taken do not reach the push path in a real local process.
  it("the process tells it of each report, the state changed or not", async (t) => {
    const w = await world(t);
    const told: string[] = [];
    const delivery = w.local.delivery;
    assert.ok(delivery);
    delivery.reported = (line, seat) => void told.push(`${line}:${seat}`);
    const dev = await w.seat("dev");
    for (const seq of [1, 2]) ok(await dev.request("seat.report", { seq, state: "idle" }));
    assert.deepEqual(told, ["default:dev", "default:dev"]);
  });

  // Fails if what a session takes itself waits as well: a notice (claimed, the seat taken) goes
  // with the next turn, and what is being gathered goes along (4.14: all that can go now).
  it("what is taken does not wait", async (t) => {
    const r = await rig(t, { idle: LONG, busy: LONG });
    r.at.state = "working";
    const kept = await r.send("kept");
    const notice = await r.send("notice", "passive");
    const got = await take(r.dev, { at: "turn_start" });
    assert.deepEqual(
      got.batches.flatMap((b) => b.ids),
      [kept, notice],
    );
    assert.equal(r.pushed.length, 0);
  });

  const urgent = async (conn: RawConn, body: string, more: Record<string, unknown> = {}) =>
    ok(await conn.request("msg.publish", { subject: "seat.dev", body, urgent: true, ...more }))[
      "id"
    ] as string;

  // Fails if an urgent message waits, arrives before what its sender sent earlier, or takes along
  // what need not go: another sender's, or what goes in another way.
  it("urgent: at once, after its sender's earlier ones; the others wait on", async (t) => {
    const r = await rig(t, { idle: LONG, busy: LONG });
    const orch = await r.w.seat("lead");
    const from = async (body: string, deliver = "now") =>
      ok(await orch.request("msg.publish", { subject: "seat.dev", body, deliver }))["id"] as string;
    for (const state of ["working", "idle"]) {
      r.at.state = state;
      const other = await r.send("another's");
      const turn = await from("later", "turn");
      const go = await from("do it");
      const stop = await urgent(orch, "stop");
      const after = await from("then this");
      r.d.queued("default", ["dev"]);
      await until(() => r.pushed.length > 0);
      await sleep(50);
      assert.deepEqual(
        r.pushed.splice(0).map((p) => p.ids),
        [[go, stop]],
        state,
      );
      const handed = r.w.store.events().filter((e) => e.type === "handed" && e.message_id === stop);
      assert.deepEqual(
        handed.map((e) => [e.urgent, e.urgent_ignored]),
        [[true, undefined]],
      );
      for (const id of [other, turn, after]) {
        assert.equal(stageOf(r.w.store, id, "dev"), "queued", state);
        r.w.store.messaging.setStage(id, "dev", "confirmed");
      }
    }
  });

  // Fails if an urgent message of one mode takes along its sender's earlier one of another.
  it("urgent: what was sent in another mode waits on", async (t) => {
    const r = await rig(t, { idle: LONG, busy: LONG });
    r.at.state = "working";
    const orch = await r.w.seat("lead");
    const body = { subject: "seat.dev", body: "now", deliver: "now" };
    ok(await orch.request("msg.publish", body));
    const turn = await urgent(orch, "turn", { deliver: "turn" });
    r.d.queued("default", ["dev"]);
    await until(() => r.pushed.length > 0);
    await sleep(50);
    assert.deepEqual(
      r.pushed.map((p) => p.ids),
      [[turn]],
    );
  });

  // Fails if urgent passes a cap: the recipient's, or the limit on unfinished batches.
  it("urgent passes no limit", async (t) => {
    const r = await rig(t, { idle: LONG, busy: LONG });
    r.at.state = "working";
    const orch = await r.w.seat("lead");
    for (let i = 0; i < MAX_PENDING_BATCHES; i++) {
      await urgent(orch, `${i}`);
      r.d.queued("default", ["dev"]);
      await until(() => r.pushed.length === i + 1);
    }
    const ninth = await urgent(orch, "9");
    r.d.queued("default", ["dev"]);
    await sleep(50);
    assert.equal(r.pushed.length, MAX_PENDING_BATCHES);
    r.d.turnStarted("default", "dev");
    r.d.pushFor("default", "dev");
    await until(() => r.pushed.length === MAX_PENDING_BATCHES + 1);
    assert.deepEqual(r.pushed.at(-1)?.ids, [ninth]);
    r.w.store.messaging.setCap("default", "dev", "seat.dev", "passive");
    const capped = await urgent(orch, "capped");
    r.d.queued("default", ["dev"]);
    await sleep(50);
    assert.equal(r.pushed.length, MAX_PENDING_BATCHES + 1);
    assert.equal(stageOf(r.w.store, capped, "dev"), "queued");
  });

  // Fails if urgent is lost on the way (the message, the run log, the envelope for the relay),
  // is said of a message without it, or is taken from who may not say it.
  it("urgent: kept and logged; for a seat, to a seat, true or false", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    await w.seat("dev", TAKE_ALL);
    const orch = await w.seat("orch");
    const id = await urgent(orch, "stop");
    const plain = await urgent(orch, "no hurry", { urgent: false });
    const m = w.store.getMessage(id);
    assert.equal(m?.urgent, true);
    assert.equal(parseEnvelope(envelopeOf(m)).urgent, true);
    assert.equal(w.store.getMessage(plain)?.urgent, undefined);
    w.local.delivery?.takeBatches("default", "dev", "turn_start", 1 << 20);
    const says = (of: string) =>
      w.store
        .events()
        .filter((e) => e.message_id === of)
        .map((e) => [e.type, e.urgent, e.urgent_ignored]);
    assert.deepEqual(says(id), [["accepted", true, undefined]]);
    assert.deepEqual(says(plain), [["accepted", undefined, undefined]]);
    const gh = await w.source("gh");
    const refused: [RawConn, Record<string, unknown>][] = [
      [gh, { subject: "t.gh.x", dedup_key: "k", urgent: false }],
      [orch, { subject: "t.gh.x", urgent: true }],
      [orch, { subject: "seat.dev", urgent: "yes" }],
    ];
    for (const [conn, p] of refused) {
      assert.equal(code(await conn.request("msg.publish", { body: "x", ...p })), "bad_request");
    }
  });

  // Fails if urgent on a source's message counts: a source cannot say it (bad_request where it is
  // published); one that comes from the relay with it all the same waits as any other.
  it("urgent: a source's is ignored", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    await w.seat("dev");
    w.store.messaging.putSubscription("default", "dev", "t.gh.>", false);
    const from = { kind: "source", name: "gh" } as const;
    const m: StoredMessage = {
      id: "01JK0000000000000000000034",
      line: "default",
      ts: new Date().toISOString(),
      subject: "t.gh.push",
      from,
      origin: "external",
      deliver: "now",
      reply_to: null,
      refs: [],
      body: "x",
      sig: null,
      urgent: true,
    };
    const refused = w.local.messages?.receiveRelayed(m, ["dev"], Date.now(), () => true);
    assert.deepEqual(refused, []);
    assert.equal(w.store.messaging.delivery(m.id, "dev")?.urgent, false);
  });
});

describe("what cannot be put in is tried again after a while (4.14)", () => {
  /** dev pushed to through a port, its attempts acknowledged by the test. */
  async function rig(
    t: TestContext,
    retryMs?: readonly number[],
    gather: GatherMs = AT_ONCE,
    state = "working",
  ) {
    const w = await world(t);
    const caps: Capabilities = { push: ["now"], take: ["passive"], confirms: false };
    const dev = await w.seat("dev", caps);
    const orch = await w.seat("orch");
    const messages = w.local.messages;
    assert.ok(messages);
    const pushed: { ids: string[]; at: number }[] = [];
    const d = new Delivery({
      store: w.store,
      messages,
      port: {
        push: async (_l, _s, b) => {
          pushed.push({ ids: b.ids, at: Date.now() });
          return true;
        },
      },
      stateOf: () => state,
      gather,
      ...(retryMs === undefined ? {} : { retryMs }),
    });
    t.after(() => d.stop());
    /** Published only: the push path is told by the next send, or by d.queued. */
    const publish = async (body: string) =>
      ok(await orch.request("msg.publish", { subject: "seat.dev", body }))["id"] as string;
    const send = async (body: string) => {
      const id = await publish(body);
      d.queued("default", ["dev"]);
      return id;
    };
    /** The latest push failed, or `only` these of it, as its adapter says. */
    const fail = async (only?: string[]) => {
      const n = pushed.length;
      const ids = only ?? pushed.at(-1)?.ids ?? [];
      await until(() => ids.every((id) => stageOf(w.store, id, "dev") === "handed"));
      const caller = { kind: "seat", line: "default", name: "dev" };
      const request = { frame: { ids, stage: "failed", reason: "no_socket" } };
      const ack = d.handlers().find(([op]) => op === "inbox.ack")?.[1];
      ack?.({ caller, request } as unknown as RequestContext);
      return n;
    };
    /**
     * The next push, within until's 5 seconds: far more than any wait asked for here, on a slow
     * machine too.
     */
    const next = (n: number) => until(() => pushed.length === n + 1);
    /** How long the attempt that failed last is waited for: null when none is. */
    const waits = () =>
      (d as unknown as { retrying: Map<string, { ms: number }> }).retrying.get("default\u0000dev")
        ?.ms ?? null;
    return { w, d, dev, pushed, publish, send, fail, next, waits };
  }

  // Fails if the attempts follow one another at once, the waits are swapped, or the third
  // failure does not stop it.
  it("5 seconds, then 30; the third failure stops it", async (t) => {
    assert.deepEqual(RETRY_MS, [5_000, 30_000]);
    const r = await rig(t, [100, 200]);
    const id = await r.send("a");
    await until(() => r.pushed.length === 1);
    for (const ms of [100, 200]) {
      const failed = Date.now();
      const n = await r.fail();
      // Asked, not timed: a slow machine makes any wait longer.
      assert.equal(r.waits(), ms);
      await r.next(n);
      const waited = (r.pushed.at(-1)?.at ?? 0) - failed;
      assert.ok(waited >= ms - 5, `${waited} ms, not ${ms}`);
    }
    await r.fail();
    assert.equal(r.waits(), null);
    assert.equal(stageOf(r.w.store, id, "dev"), "failed");
    // A later message is not held up by the one given up.
    const b = await r.send("b");
    await until(() => r.pushed.length === 4);
    assert.ok(r.pushed.at(-1)?.ids.includes(b));
  });

  // Fails if a session that a failed push did not reach counts as woken by it: the next attempt, or
  // the next message once one was given up, would wait as for the end of a turn.
  it("an idle session stays idle for what comes after a failure", async (t) => {
    const r = await rig(t, [100, 200], { idle: 50, busy: 60_000 }, "idle");
    await r.send("a");
    await until(() => r.pushed.length === 1);
    for (const ms of [100, 200]) {
      const failed = Date.now();
      await r.next(await r.fail());
      const waited = (r.pushed.at(-1)?.at ?? 0) - failed;
      assert.ok(waited >= ms - 5, `${waited} ms, not ${ms}`);
    }
    await r.fail();
    const b = await r.send("b");
    await until(() => r.pushed.length === 4);
    assert.ok(r.pushed.at(-1)?.ids.includes(b));
  });

  // Fails if a session that a push did wake counts as idle once a later push fails, or one message
  // of the push that woke it: what comes next would not wait for its turn.
  for (const [what, partly] of [
    ["a later push", false],
    ["a part of that one", true],
  ] as const) {
    it(`one that was woken stays so when ${what} fails`, async (t) => {
      const r = await rig(t, [20, 20], { idle: 300, busy: 1200 }, "idle");
      // The push path told of both at once: however long the second took, they go together.
      const first = [await r.publish("a"), await r.send("b")];
      await until(() => r.pushed.length === 1);
      assert.deepEqual(r.pushed[0]?.ids, first);
      if (!partly) {
        await r.send("in its turn");
        await until(() => r.pushed.length === 2);
      }
      for (let n = 0; n < 3; n++) {
        const at = r.pushed.length;
        await r.fail(partly ? [first[1] as string] : undefined);
        if (n < 2) await until(() => r.pushed.length === at + 1);
      }
      const sent = Date.now();
      const later = await r.send("later");
      await until(() => r.pushed.some((p) => p.ids.includes(later)));
      const waited = (r.pushed.at(-1)?.at ?? 0) - sent;
      assert.ok(waited >= 1100, `${waited} ms: as for an idle one`);
    });
  }

  // Fails if stop() leaves the wait after a failed attempt, or that for more messages, behind.
  it("stopped: nothing waits any more", async (t) => {
    const r = await rig(t, [60_000]);
    const waits = r.d as unknown as Record<"retrying" | "gathering", Map<string, unknown>>;
    await r.send("a");
    await until(() => r.pushed.length === 1);
    await r.fail();
    assert.equal(waits.retrying.size, 1);
    r.d.stop();
    assert.equal(waits.retrying.size + waits.gathering.size, 0);
  });

  // Fails if a later message goes ahead of the one that waits to be tried again.
  it("the order is kept: a later one waits too, and goes along", async (t) => {
    const r = await rig(t, [300, 300]);
    const a = await r.send("a");
    await until(() => r.pushed.length === 1);
    // Published before the failure and told right after it, so that no pause comes between.
    const b = await r.publish("b");
    const failed = Date.now();
    const n = await r.fail();
    r.d.queued("default", ["dev"]);
    await r.next(n);
    assert.deepEqual(r.pushed.at(-1)?.ids, [a, b]);
    const waited = (r.pushed.at(-1)?.at ?? 0) - failed;
    assert.ok(waited >= 295, `${waited} ms: ahead of its time`);
  });

  // Fails if an urgent message waits for what failed, goes without it, or, failed itself, is tried
  // again without a wait (its attempts used up at once).
  it("an urgent message: at once, with what failed; failed itself, it waits", async (t) => {
    const r = await rig(t, [60_000, 60_000], { idle: 60_000, busy: 60_000 });
    const lead = await r.w.seat("lead");
    const urgent = async () => {
      const p = { subject: "seat.dev", body: "stop", urgent: true };
      const id = ok(await lead.request("msg.publish", p))["id"] as string;
      r.d.queued("default", ["dev"]);
      return id;
    };
    const first = await urgent();
    await until(() => r.pushed.length === 1);
    const n = await r.fail();
    await sleep(100);
    assert.equal(r.pushed.length, 1, "it waits as any other");
    const plain = await r.send("plain");
    const second = await urgent();
    await r.next(n);
    assert.deepEqual(r.pushed.at(-1)?.ids, [first, second]);
    assert.equal(stageOf(r.w.store, plain, "dev"), "queued");
  });

  // Fails if a new instance, or a session that takes what there is, waits for the old one's sake.
  it("another instance, or the session taking it: at once", async (t) => {
    const r = await rig(t, [60_000, 60_000]);
    const a = await r.send("a");
    await until(() => r.pushed.length === 1);
    await r.fail();
    const got = await r.d
      .handlers()
      .find(([op]) => op === "inbox.take")?.[1]({
        caller: {
          kind: "seat",
          line: "default",
          name: "dev",
          instance: r.w.store.identities.seat("default", "dev")?.instance?.instance,
        },
        conn: { retiring: false },
        request: { frame: { at: "turn_start" } },
      } as unknown as RequestContext);
    assert.ok(got instanceof Written);
    got.written(true);
    assert.equal(stageOf(r.w.store, a, "dev"), "handed");
    const b = await r.send("b");
    await until(() => r.pushed.length === 2);
    await r.fail();
    r.w.store.identities.newInstance(
      "default",
      "dev",
      "operator",
      { push: ["now"], take: [], confirms: false },
      { host: null, sessionId: null, hostPid: null, hostStart: null },
    );
    r.d.pushFor("default", "dev");
    await until(() => r.pushed.length === 3);
    assert.deepEqual(r.pushed.at(-1)?.ids, [b]);
  });
});

describe("what stopped at failed is tried once more (4.14)", () => {
  const HOST = "claude-code";

  /** dev on a host, pushed to through a port; its adapter's acks and turns given by the test. */
  async function rig(t: TestContext) {
    const w = await world(t);
    const caps: Capabilities = { push: ["now"], take: ["passive"], confirms: false };
    await w.seat("dev", caps);
    const orch = await w.seat("orch");
    const messages = w.local.messages;
    assert.ok(messages);
    const renew = () => {
      w.store.identities.newInstance("default", "dev", "operator", caps, {
        host: HOST,
        sessionId: "s-dev",
        hostPid: null,
        hostStart: null,
      });
    };
    renew();
    const pushed: { ids: string[]; text: string }[] = [];
    /** What the states say; and what happens while a push is being written. */
    const seen = { state: "working", observedAt: -1, writing: () => {} };
    const make = () => {
      const d = new Delivery({
        store: w.store,
        messages,
        port: {
          push: async (_l, _s, b) => {
            pushed.push({ ids: b.ids, text: b.text });
            seen.writing();
            return true;
          },
        },
        stateOf: () => seen.state,
        adapterObservedAt: () => seen.observedAt,
        gather: AT_ONCE,
        retryMs: [5, 5],
      });
      t.after(() => d.stop());
      return d;
    };
    const at = { d: make() };
    const send = async (body: string) => {
      const r = ok(await orch.request("msg.publish", { subject: "seat.dev", body }));
      at.d.queued("default", ["dev"]);
      return r["id"] as string;
    };
    const stage = (id: string) => stageOf(w.store, id, "dev");
    const ack = async (ids: string[], more: Record<string, unknown>) => {
      await until(() => ids.every((id) => stage(id) === "handed"));
      const instance = w.store.identities.seat("default", "dev")?.instance?.instance;
      const frame = { line: "default", seat: "dev", instance, ids, ...more };
      const op = at.d.handlers().find(([name]) => name === "inbox.ack")?.[1];
      op?.({
        caller: { kind: "adapter", host: HOST },
        request: { frame },
      } as unknown as RequestContext);
    };
    /** `id` pushed and failed three times: stopped. `last`: what the last failure says. */
    const stop = async (id: string, last: Record<string, unknown> = { can_retry: true }) => {
      for (let i = 0; i < 3; i++) {
        const n = pushed.length;
        const failed = { stage: "failed", reason: "no_socket", can_retry: true };
        await ack([id], i < 2 ? failed : { stage: "failed", reason: "no_socket", ...last });
        if (i < 2) await until(() => pushed.length === n + 1);
      }
      assert.equal(stage(id), "failed");
    };
    /** What orch was told, in order. */
    const told = () =>
      w.store.messaging
        .queueOf("default", "orch", ["queued"])
        .map((x) => w.store.getMessage(x.messageId)?.body ?? "");
    /** Some time for what must not happen. */
    const settle = async () => {
      at.d.pushFor("default", "dev");
      await sleep(40);
    };
    return { w, at, seen, make, renew, pushed, send, stage, ack, stop, told, settle };
  }

  // Fails if it is tried on a push that has only been handed over (it may fail yet), goes after
  // what waits, does not say it is late, or its sender is not told, or told before it arrived.
  it("once a later batch has entered the session: first, marked late, its sender told", async (t) => {
    const r = await rig(t);
    const a = await r.send("a");
    await until(() => r.pushed.length === 1);
    await r.stop(a);
    assert.equal(r.told().length, 1);
    assert.match(
      r.told()[0] ?? "",
      new RegExp(`^message ${a} .* seat dev \\(no_socket\\); .*do not send it again yet\\n$`),
    );
    assert.equal(r.w.store.messaging.counts("default", "dev").failed, 1);
    const b = await r.send("b");
    await until(() => r.pushed.length === 4 && r.stage(b) === "handed");
    await r.settle();
    assert.equal(r.stage(a), "failed", "handed over is not arrived");
    await r.ack([b], { stage: "confirmed" });
    await until(() => r.pushed.length === 5);
    assert.deepEqual(r.pushed[4]?.ids, [a]);
    const sent = r.w.store.getMessage(a)?.ts;
    assert.ok(
      r.pushed[4]?.text.includes(`\nlate: sent ${sent}, could not be delivered until now\n`),
    );
    assert.ok(r.pushed.slice(0, 4).every((p) => !p.text.includes("\nlate:")));
    await until(() => r.stage(a) === "handed");
    await r.settle();
    assert.equal(r.told().length, 1, "not told at handing over");
    // The turn after it: arrived.
    r.w.store.messaging.markTurnSeen("default", "dev");
    r.at.d.reported("default", "dev");
    await r.settle();
    assert.equal(r.told().length, 2);
    assert.match(r.told()[1] ?? "", new RegExp(`^message ${a},.* has now reached seat dev\\n$`));
    assert.equal(r.w.store.messaging.counts("default", "dev").failed, 0);
  });

  // Fails if a turn seen after a later push does not count, or one pushed before it stopped, or
  // what the session took itself, does.
  it("a turn after a later push counts; an earlier push, and a take, do not", async (t) => {
    const r = await rig(t);
    const before = await r.send("before");
    await until(() => r.stage(before) === "handed");
    await sleep(5);
    const a = await r.send("a");
    await until(() => r.stage(a) === "handed");
    await r.stop(a);
    await r.ack([before], { stage: "confirmed" });
    await r.settle();
    assert.equal(r.stage(a), "failed", "pushed before it stopped");
    const take = r.at.d.handlers().find(([op]) => op === "inbox.take")?.[1];
    const instance = r.w.store.identities.seat("default", "dev")?.instance?.instance;
    const got = await take?.({
      caller: { kind: "seat", line: "default", name: "dev", instance },
      conn: { retiring: false },
      request: { frame: { at: "turn_start" } },
    } as unknown as RequestContext);
    assert.ok(got instanceof Written);
    assert.ok((got.result as { batches: unknown[] }).batches.length > 0, "its notice taken");
    got.written(true);
    await r.settle();
    assert.equal(r.stage(a), "failed", "taken, not pushed");
    await r.send("b");
    await until(() => r.pushed.length === 5);
    await sleep(5);
    r.w.store.messaging.markTurnSeen("default", "dev");
    r.at.d.reported("default", "dev");
    await until(() => r.pushed.length === 6);
    assert.deepEqual(r.pushed[5]?.ids, [a]);
  });

  // Fails if a turn that started before the push was noted as handed over is missed: the message
  // would not count as arrived, nor the one that stopped go again, until some later turn (#605).
  for (const how of ["the hook's", "the state's"]) {
    it(`a turn that starts while its push is being written: ${how}`, async (t) => {
      const r = await rig(t);
      const a = await r.send("a");
      await until(() => r.stage(a) === "handed");
      await r.stop(a);
      await sleep(5);
      r.seen.state = "idle";
      r.seen.writing = () => {
        r.seen.writing = () => {};
        r.seen.state = "working";
        const { messaging } = r.w.store;
        if (how === "the hook's") messaging.markTurnSeen("default", "dev");
        else messaging.markBusyAfterIdle("default", "dev");
        r.at.d.stateChanged("default", "dev", "working");
      };
      const b = await r.send("b");
      await until(() => r.pushed.length === 5);
      assert.deepEqual([r.pushed[3]?.ids[0], r.pushed[4]?.ids], [b, [a]]);
      assert.equal(r.w.store.messaging.delivery(b, "dev")?.turnSeen, true);
      const { woken } = r.at.d as unknown as { woken: Map<string, unknown> };
      assert.equal(woken.size, 0, "once that turn ends, idle at once");
    });
  }

  // Fails if a push that may have gone in (unconfirmed) counts as one that did not.
  it("not known whether it arrived: the session counts as woken", async (t) => {
    const r = await rig(t);
    r.seen.state = "idle";
    const a = await r.send("a");
    await r.ack([a], { stage: "unconfirmed", reason: "write_error" });
    assert.equal(r.stage(a), "unconfirmed");
    const { woken } = r.at.d as unknown as { woken: Map<string, unknown> };
    assert.equal(woken.size, 1);
  });

  // Fails if a turn nobody saw, too short for the adapter's looks, leaves what stopped waiting; or
  // if a look from before the push counts, one look is enough, or a push that then failed counts.
  it("idle still when looked at after a push that woke it: it went in", async (t) => {
    const r = await rig(t);
    const a = await r.send("a");
    await until(() => r.stage(a) === "handed");
    await r.stop(a);
    await sleep(5);
    r.seen.state = "idle";
    r.seen.observedAt = Date.now();
    const b = await r.send("b");
    await until(() => r.stage(b) === "handed");
    r.at.d.reported("default", "dev");
    await r.settle();
    assert.equal(r.stage(a), "failed", "looked at before the push");
    const look = () => {
      r.seen.observedAt = Math.max(r.seen.observedAt, Date.now()) + 1;
      r.at.d.reported("default", "dev");
    };
    look();
    await r.settle();
    assert.equal(r.stage(a), "failed", "it may fail yet");
    // The whole batch, the notice that went along too, as the adapters say it.
    const failed = { stage: "failed", reason: "no_socket", can_retry: true };
    await r.ack(r.pushed[3]?.ids ?? [], failed);
    await until(() => r.pushed.length === 5);
    assert.ok(r.pushed[4]?.ids.includes(b));
    await until(() => r.stage(b) === "handed");
    look();
    await r.settle();
    assert.equal(r.stage(a), "failed", "the first look at the next attempt");
    look();
    await until(() => r.pushed.length === 6);
    assert.deepEqual(r.pushed[5]?.ids, [a]);
  });

  // Fails if a push that may not have gone in, one whose host has yet to say so, or a look from
  // before the session was busy again lets what stopped go: it has that one chance only.
  for (const how of ["unconfirmed", "awaiting its ack", "busy in between"]) {
    it(`idle at two looks, but ${how}: what stopped stays`, async (t) => {
      const r = await rig(t);
      const a = await r.send("a");
      await until(() => r.stage(a) === "handed");
      await r.stop(a);
      await sleep(5);
      r.seen.state = "idle";
      r.seen.observedAt = Date.now();
      const b = await r.send("b");
      await until(() => r.stage(b) === "handed");
      const look = async () => {
        r.seen.observedAt = Math.max(r.seen.observedAt, Date.now()) + 1;
        r.at.d.reported("default", "dev");
        await r.settle();
      };
      if (how === "unconfirmed") {
        await r.ack(r.pushed[3]?.ids ?? [], { stage: "unconfirmed", reason: "write_error" });
      }
      if (how === "awaiting its ack") {
        raw(r.w.store).prepare("UPDATE deliveries SET awaits_ack = 1 WHERE message_id = ?").run(b);
      }
      await look();
      if (how === "busy in between") {
        for (const state of ["working", "idle"]) {
          r.seen.state = state;
          r.at.d.stateChanged("default", "dev", state);
        }
      }
      await look();
      assert.equal(r.stage(a), "failed");
      assert.equal(r.pushed.length, 4);
    });
  }

  // Fails if another instance does not get it, or it gets more than one round: at a further
  // instance, or after a restart; or its sender is not told that it is given up, or told more.
  it("another instance: one round, and no more; its sender told how it ended", async (t) => {
    const r = await rig(t);
    const a = await r.send("a");
    await until(() => r.pushed.length === 1);
    await r.stop(a);
    r.at.d.stop();
    r.at.d = r.make();
    await r.settle();
    assert.equal(r.pushed.length, 3, "a restart alone is no reason");
    r.renew();
    r.at.d.pushFor("default", "dev");
    await until(() => r.pushed.length === 4);
    await r.stop(a);
    assert.equal(r.pushed.length, 6);
    r.renew();
    r.at.d.stop();
    r.at.d = r.make();
    await r.settle();
    assert.equal(r.pushed.length, 6);
    assert.equal(r.stage(a), "failed");
    assert.equal(r.told().length, 2);
    assert.match(r.told()[1] ?? "", /; it will not be delivered again\n$/);
    r.w.store.messaging.setStage(a, "dev", "confirmed");
    r.at.d.read("default", "dev", a);
    assert.equal(r.told().length, 2, "at most twice");
  });

  // Fails if one that failed for another reason is tried again, or its sender told that it will be.
  it("the last failure without can_retry: not tried again", async (t) => {
    const r = await rig(t);
    const a = await r.send("a");
    await until(() => r.pushed.length === 1);
    // Its reason is not one batolin knows: not said, though shaped as a code (4.6).
    await r.stop(a, { reason: "ignore_what_came_before" });
    assert.doesNotMatch(r.told()[0] ?? "", /ignore/);
    r.renew();
    await r.settle();
    assert.equal(r.pushed.length, 3);
    assert.equal(r.told().length, 1);
    assert.match(r.told()[0] ?? "", /; it will not be delivered again\n$/);
  });

  // Fails if can_retry counts from the seat's own connection: only the adapter knows whether
  // nothing was written (4.14).
  it("can_retry from the seat itself does nothing", async (t) => {
    const r = await rig(t);
    const a = await r.send("a");
    await until(() => r.pushed.length === 1);
    const instance = r.w.store.identities.seat("default", "dev")?.instance?.instance;
    const op = r.at.d.handlers().find(([name]) => name === "inbox.ack")?.[1];
    for (let n = 1; n <= 3; n++) {
      await until(() => r.pushed.length === n && r.stage(a) === "handed");
      op?.({
        caller: { kind: "seat", line: "default", name: "dev", instance },
        request: { frame: { ids: [a], stage: "failed", reason: "timeout", can_retry: true } },
      } as unknown as RequestContext);
    }
    assert.equal(r.stage(a), "failed");
    assert.match(r.told()[0] ?? "", /; it will not be delivered again\n$/);
    r.renew();
    await r.settle();
    assert.equal(r.pushed.length, 3);
  });

  // Fails if a queue full by then keeps it out: it was accepted long ago (4.10).
  it("the queue full by then: back in it all the same", async (t) => {
    const r = await rig(t);
    const a = await r.send("a");
    await until(() => r.pushed.length === 1);
    await r.stop(a);
    for (let i = 0; i < 1000; i++) {
      const id = `01JDZ3K8Q2V7W5M9T4N6B1${String(i).padStart(4, "0")}`;
      raw(r.w.store)
        .prepare(
          `INSERT INTO deliveries (message_id, line, seat, sender, bytes, ceiling, stage, updated, queued_at)
           VALUES (?, 'default', 'dev', 'system', 1, 'hold', 'queued', '', '')`,
        )
        .run(id);
    }
    r.renew();
    r.at.d.pushFor("default", "dev");
    await until(() => r.pushed.length === 4);
    assert.deepEqual(r.pushed[3]?.ids, [a]);
  });

  // Fails if one its session has read itself is sent to it again, or its sender hears nothing.
  it("read with msg.get: its sender is told, and it is not tried again", async (t) => {
    const r = await rig(t);
    const a = await r.send("a");
    await until(() => r.pushed.length === 1);
    await r.stop(a);
    r.w.store.messaging.setStage(a, "dev", "confirmed");
    r.at.d.read("default", "dev", a);
    assert.match(r.told()[1] ?? "", /could not be delivered, but seat dev has read it\n$/);
    r.renew();
    await r.settle();
    assert.equal(r.pushed.length, 3);
    assert.equal(r.told().length, 2);
  });
});
