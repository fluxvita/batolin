import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { isCanonicalUlid } from "@fluxvita/batolin-protocol/names.ts";
import { DEFAULT_RULES } from "@fluxvita/batolin-protocol/rules.ts";
import { QUEUE_LIMITED_BY } from "../src/local/messages.ts";
import { fileParts, openFileStores } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { storeFaults } from "../src/local/store/store.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  testDeclaration,
  writeFileSync,
} from "./helpers.ts";
import { code, GH, ok, world } from "./world.ts";

assertNotRoot();

// Publishing and subscribing (4.4, 4.6, 4.10, 4.14, 4.15): msg.publish and its checks in their
// order, fan-out, the ceiling, the queue limit and its per-sender half, sub.*, cap.set, the
// static subscriptions and rules that tighten.

describe("subscriptions of seats that do not exist", () => {
  // Fails if a subscription of a seat that does not exist (a static one naming no seat) counts:
  // it would take the message, and keep a fallback subscriber from getting it.
  it("count for no one: the fallback gets it", async (t) => {
    const w = await world(t, {
      version: 1,
      sources: GH,
      subscriptions: [{ seat: "ghost", subject: "t.gh.>" }],
    });
    const fb = await w.seat("fb");
    ok(await fb.request("sub.add", { subject: "t.gh.>", fallback: true }));
    const gh = await w.source("gh");
    const r = ok(await gh.request("msg.publish", { subject: "t.gh.a", body: "x", dedup_key: "1" }));
    assert.deepEqual(
      (r["deliveries"] as { seat: string }[]).map((d) => d.seat),
      ["fb"],
    );
  });
});

describe("msg.publish to a seat (4.14)", () => {
  // Fails if a seat's message is not accepted with an id, stored with its envelope, queued for
  // the recipient with its ceiling, and reported with the estimated mode.
  it("accepts, stores, queues and reports", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", { push: ["now", "turn"], take: ["passive"], confirms: false });
    const orch = await w.seat("orch");
    const r = ok(
      await orch.request("msg.publish", { subject: "seat.dev", body: "hi", refs: ["x"] }),
    );
    assert.ok(isCanonicalUlid(r["id"]));
    assert.equal(r["duplicate"], false);
    assert.deepEqual(r["deliveries"], [{ seat: "dev", mode: "now", limited_by: null }]);
    const stored = w.store.getMessage(r["id"] as string);
    assert.equal(stored?.origin, "session");
    assert.deepEqual(stored?.from, {
      kind: "seat",
      name: "orch",
      instance: stored?.from.kind === "seat" ? stored.from.instance : "",
    });
    assert.deepEqual(stored?.refs, ["x"]);
    const [d] = w.store.messaging.deliveriesOf(r["id"] as string);
    assert.equal(d?.seat, "dev");
    assert.equal(d?.ceiling, "now");
    assert.equal(d?.stage, "queued");
    assert.equal(d?.sender, "seat:orch");
    assert.ok(w.store.events().some((e) => e.type === "accepted" && e.message_id === r["id"]));
    void dev;
  });

  // Fails if the estimate ignores the recipient's capabilities (4.6 item 4): with only `take:
  // passive`, a `now` ceiling is reported as passive; with nothing, hold.
  it("the reported mode follows the recipient's capabilities", async (t) => {
    const w = await world(t);
    await w.seat("p", { push: [], take: ["passive"], confirms: false });
    await w.seat("none", { push: [], take: [], confirms: false });
    const orch = await w.seat("orch");
    const toP = ok(await orch.request("msg.publish", { subject: "seat.p", body: "x" }));
    assert.equal((toP["deliveries"] as { mode: string }[])[0]?.mode, "passive");
    const toNone = ok(await orch.request("msg.publish", { subject: "seat.none", body: "x" }));
    assert.equal((toNone["deliveries"] as { mode: string }[])[0]?.mode, "hold");
  });

  // Fails if a seat's message to itself is delivered to it (4.10).
  it("a seat's own message is not delivered to it", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    const r = ok(await dev.request("msg.publish", { subject: "seat.dev", body: "note to self" }));
    assert.deepEqual(r["deliveries"], []);
    assert.deepEqual(w.store.messaging.deliveriesOf(r["id"] as string), []);
  });
});

describe("the publish checks, in 4.15's order", () => {
  // Fails if a later check's error is returned while an earlier check also fails, or any one
  // check gives another code.
  it("subject shape, body size, rules, recipient name, dedup, queue", async (t) => {
    const w = await world(t, {
      version: 1,
      sources: GH,
      seats: [{ match: ["orch"], publish: { deny: ["seat.ops"] } }],
      limits: { queue_messages: 4 },
    });
    await w.seat("dev");
    await w.seat("ops");
    const orch = await w.seat("orch");
    const big = "x".repeat(256 * 1024 + 1);
    const pub = (params: Record<string, unknown>) => orch.request("msg.publish", params);
    assert.equal(code(await pub({ subject: "seat.Dev", body: big })), "bad_request");
    assert.equal(code(await pub({ subject: "seat.ops", body: big })), "body_too_large");
    assert.equal(code(await pub({ subject: "seat.ops", body: "x" })), "not_allowed");
    assert.equal(code(await pub({ subject: "seat.nobody", body: "x" })), "unknown_name");
    // The seat check comes after the rules: a denied, unknown seat is not_allowed.
    const w2 = await world(t, {
      version: 1,
      seats: [{ match: ["orch"], publish: { deny: ["seat.*"] } }],
    });
    const orch2 = await w2.seat("orch");
    assert.equal(
      code(await orch2.request("msg.publish", { subject: "seat.nobody", body: "x" })),
      "not_allowed",
    );
    // Dedup before the queue: the queue fills, the same source message is still a duplicate.
    const gh = await w.source("gh");
    w.store.messaging.putSubscription("default", "dev", "t.gh.>", false);
    const first = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.b", body: "1", dedup_key: "k" }),
    );
    ok(await gh.request("msg.publish", { subject: "t.gh.a.b", body: "2", dedup_key: "k2" }));
    assert.equal(
      code(await gh.request("msg.publish", { subject: "t.gh.a.b", body: "3", dedup_key: "k3" })),
      "queue_full",
    );
    const again = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.b", body: "1", dedup_key: "k" }),
    );
    assert.deepEqual(again, { id: first["id"], duplicate: true, deliveries: [], relayed: false });
  });

  // Fails if a malformed field is accepted, or a field of the other caller kind is.
  it("fields are checked: bad_request", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    await w.seat("dev");
    const orch = await w.seat("orch");
    const gh = await w.source("gh");
    const bad: [RawConn, Record<string, unknown>][] = [
      [orch, { subject: "$sys.notice.dev", body: "x" }],
      [orch, { subject: "seat.dev", body: 1 }],
      [orch, { subject: "seat.dev", body: "x", deliver: "soon" }],
      // Not a ULID (its first character past 7); one in lower case is taken (0037).
      [orch, { subject: "seat.dev", body: "x", reply_to: "81JDZ3F0R8P2C6X1Z9Y3K7M5QB" }],
      [orch, { subject: "seat.dev", body: "x", refs: Array.from({ length: 33 }, () => "r") }],
      [orch, { subject: "seat.dev", body: "x", refs: ["y".repeat(1025)] }],
      [orch, { subject: "seat.dev", body: "x", dedup_key: "k" }],
      [orch, { subject: "seat.dev", body: "x", author: "a" }],
      [gh, { subject: "t.gh.a.b", body: "x" }],
      [gh, { subject: "t.gh.a.b", body: "x", dedup_key: "k".repeat(257) }],
      [gh, { subject: "t.gh.a.b", body: "x", dedup_key: "k", author: "a".repeat(257) }],
    ];
    for (const [conn, params] of bad) {
      assert.equal(
        code(await conn.request("msg.publish", params)),
        "bad_request",
        JSON.stringify(params).slice(0, 80),
      );
    }
    const sent = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" })) as {
      id: string;
    };
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x", reply_to: sent.id }));
  });

  // Fails if a seat may reply, by a whole id, to a message it was neither handed nor sent (it
  // would learn that message's sender, and hang a reply on it), or to one that is not there: both
  // are not_found, as for a short id and as batolin reply's msg.get says.
  it("reply_to by a whole id: only a message the seat was handed or sent", async (t) => {
    const w = await world(t);
    const orch = await w.seat("orch");
    const dev = await w.seat("dev");
    await w.seat("ops");
    const toOps = ok(await orch.request("msg.publish", { subject: "seat.ops", body: "x" })) as {
      id: string;
    };
    const reply = (id: string) =>
      dev.request("msg.publish", { subject: "seat.orch", body: "y", reply_to: id });
    assert.equal(code(await reply(toOps.id)), "not_found", "another seat's message");
    assert.equal(code(await reply("01JDZ3F0R8P2C6X1Z9Y3K7M5QB")), "not_found", "none");
    const toDev = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" })) as {
      id: string;
    };
    ok(await reply(toDev.id));
  });

  // Fails if a session that is no seat can publish (an operator is a person: person.test.ts), or a
  // rejection by the rules leaves no run log entry.
  it("an unclaimed session publishes nothing; rule rejections are recorded", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    await w.seat("dev");
    const session = await w.open({ session_hint: { host: "claude-code", session_id: "u1" } });
    assert.equal(
      code(await session.request("msg.publish", { subject: "seat.dev", body: "x" })),
      "not_allowed",
    );
    const gh = await w.source("gh");
    assert.equal(
      code(await gh.request("msg.publish", { subject: "t.other.a.b", body: "x", dedup_key: "k" })),
      "not_allowed",
    );
    assert.ok(w.store.events().some((e) => e.type === "rejected" && e.subject === "t.other.a.b"));
  });
});

describe("fan-out and the ceiling (4.4, 4.6)", () => {
  // Fails if a Thread's message goes to seats whose subscription does not match or whose deny
  // filters it, to fallback subscribers while a normal one matched, or not to fallback
  // subscribers when none did.
  it("normal subscriptions, deny, fallback", async (t) => {
    const w = await world(t, {
      version: 1,
      sources: GH,
      seats: [{ match: ["c"], subscribe: { deny: ["t.gh.secret.>"] } }],
    });
    const a = await w.seat("a");
    const b = await w.seat("b");
    const c = await w.seat("c");
    const f = await w.seat("f");
    ok(await a.request("sub.add", { subject: "t.gh.issue.>" }));
    ok(await c.request("sub.add", { subject: "t.gh.>" }));
    ok(await f.request("sub.add", { subject: "t.gh.>", fallback: true }));
    void b;
    const gh = await w.source("gh");
    const seats = async (subject: string, key: string) =>
      (
        ok(await gh.request("msg.publish", { subject, body: "x", dedup_key: key }))[
          "deliveries"
        ] as { seat: string }[]
      )
        .map((d) => d.seat)
        .sort();
    assert.deepEqual(await seats("t.gh.issue.1", "1"), ["a", "c"]);
    assert.deepEqual(
      await seats("t.gh.secret.x", "2"),
      ["f"],
      "c's deny filters it: only the fallback",
    );
    assert.deepEqual(await seats("t.gh.pr.1", "3"), ["c"]);
  });

  // Fails if the ceiling is not the least intrusive of the sender's deliver, the rules' caps,
  // the seat's own cap (or the origin default), as 4.6 items 1–3 and 4.15 say.
  it("the ceiling: deliver, rule caps, cap.set, origin defaults", async (t) => {
    const w = await world(t, {
      version: 1,
      sources: GH,
      seats: [{ match: ["capped"], caps: { "t.gh.>": "turn" } }],
    });
    const dev = await w.seat("dev");
    const capped = await w.seat("capped");
    const orch = await w.seat("orch");
    const gh = await w.source("gh");
    ok(await dev.request("sub.add", { subject: "t.gh.>" }));
    ok(await capped.request("sub.add", { subject: "t.gh.>" }));
    let n = 0;
    const ceilings = async (conn: RawConn, params: Record<string, unknown>) => {
      const r = ok(
        await conn.request("msg.publish", {
          body: "x",
          ...params,
          ...(conn === gh ? { dedup_key: `k${n++}` } : {}),
        }),
      );
      const out: Record<string, string> = {};
      for (const d of w.store.messaging.deliveriesOf(r["id"] as string)) out[d.seat] = d.ceiling;
      return out;
    };
    assert.deepEqual(await ceilings(orch, { subject: "seat.dev" }), { dev: "now" });
    assert.deepEqual(await ceilings(orch, { subject: "seat.dev", deliver: "turn" }), {
      dev: "turn",
    });
    assert.deepEqual(await ceilings(gh, { subject: "t.gh.a.b" }), {
      dev: "passive",
      capped: "passive",
    });
    ok(await dev.request("cap.set", { subject: "t.gh.>", deliver: "now" }));
    ok(await capped.request("cap.set", { subject: "t.gh.>", deliver: "now" }));
    assert.deepEqual(
      await ceilings(gh, { subject: "t.gh.a.b" }),
      { dev: "now", capped: "turn" },
      "cap.set raises, never above a rule cap",
    );
    assert.deepEqual(
      await ceilings(orch, { subject: "t.x.a" }),
      {},
      "nobody subscribed: accepted, no delivery",
    );
    ok(await dev.request("cap.set", { subject: "t.gh.>", deliver: null }));
    assert.deepEqual(await ceilings(gh, { subject: "t.gh.a.b" }), {
      dev: "passive",
      capped: "turn",
    });
    ok(await dev.request("cap.set", { subject: "seat.dev", deliver: "hold" }));
    const held = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }));
    // Hold is derived when the queue is read (4.14), never stored: the delivery is queued with
    // a hold ceiling.
    const [heldRow] = w.store.messaging.deliveriesOf(held["id"] as string);
    assert.equal(heldRow?.ceiling, "hold");
    assert.equal(heldRow?.stage, "queued");
  });
});

describe("the queue limit, half per sender (4.10)", () => {
  // Fails if one sender can take more than half of a seat's queue, if the queue as a whole is
  // not bounded, or if limited_by does not tell the two apart.
  it("counts: a sender's half, then the whole queue", async (t) => {
    const w = await world(t, { version: 1, limits: { queue_messages: 4 } });
    await w.seat("dev");
    const a = await w.seat("a");
    const b = await w.seat("b");
    const c = await w.seat("c");
    const pub = (conn: RawConn) => conn.request("msg.publish", { subject: "seat.dev", body: "x" });
    ok(await pub(a));
    ok(await pub(a));
    const third = await pub(a);
    assert.equal(code(third), "queue_full");
    assert.match(
      String((third["error"] as Record<string, unknown>)["message"]),
      /sender_queue_messages/,
    );
    ok(await pub(b));
    ok(await pub(b));
    const full = await pub(c);
    assert.equal(code(full), "queue_full");
    assert.match(
      String((full["error"] as Record<string, unknown>)["message"]),
      /\(queue_messages\)/,
    );
  });

  // Fails if bytes are not limited the same way, counted separately from the count.
  it("bytes: a sender's half, then the whole queue", async (t) => {
    const w = await world(t, { version: 1, limits: { queue_bytes: 100 } });
    await w.seat("dev");
    const a = await w.seat("a");
    const b = await w.seat("b");
    const c = await w.seat("c");
    const pub = (conn: RawConn, n: number) =>
      conn.request("msg.publish", { subject: "seat.dev", body: "x".repeat(n) });
    // 4.10: refused once the sender already holds half, not when this message would cross it.
    ok(await pub(a, 49));
    ok(await pub(a, 30), "49 < 50: it fits, though it takes a past half");
    assert.match(
      String(((await pub(a, 1))["error"] as Record<string, unknown>)["message"]),
      /sender_queue_bytes/,
    );
    ok(await pub(b, 25));
    assert.match(
      String(((await pub(c, 1))["error"] as Record<string, unknown>)["message"]),
      /\(queue_bytes\)/,
    );
  });

  // Fails if the count check refuses before the sender already holds half (an odd limit: 3
  // lets a sender queue 2, 4.10).
  it("an odd limit: a sender's half is reached, not crossed", async (t) => {
    const w = await world(t, { version: 1, limits: { queue_messages: 3 } });
    await w.seat("dev");
    const a = await w.seat("a");
    const pub = () => a.request("msg.publish", { subject: "seat.dev", body: "x" });
    ok(await pub());
    ok(await pub());
    assert.equal(code(await pub()), "queue_full");
  });

  // Fails if one full recipient blocks a Thread's other recipients, or the full one is not
  // reported with limited_by and a `limited` run log entry.
  it("fan-out: a full seat is limited, the others get it", async (t) => {
    const w = await world(t, { version: 1, sources: GH, limits: { queue_messages: 2 } });
    const full = await w.seat("full");
    const free = await w.seat("free");
    ok(await full.request("sub.add", { subject: "t.gh.>" }));
    const gh = await w.source("gh");
    ok(await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "1" }));
    ok(await free.request("sub.add", { subject: "t.gh.>" }));
    const r = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "2" }),
    );
    assert.deepEqual(
      (r["deliveries"] as { seat: string }[]).sort((x, y) => x.seat.localeCompare(y.seat)),
      [
        { seat: "free", mode: "passive", limited_by: null },
        { seat: "full", mode: null, limited_by: QUEUE_LIMITED_BY.senderMessages },
      ],
    );
    assert.ok(
      w.store
        .events()
        .some(
          (e) =>
            e.type === "limited" && e.seat === "full" && e.limited_by === "sender_queue_messages",
        ),
    );
    assert.deepEqual(
      w.store.messaging.deliveriesOf(r["id"] as string).map((d) => d.seat),
      ["free"],
    );
  });

  // Fails if finished deliveries or the local process's notices count towards the queue.
  it("only messages still to be sent count; system notices count for nothing", async (t) => {
    const w = await world(t, { version: 1, limits: { queue_messages: 2 } });
    const devConn = await w.seat("dev");
    const a = await w.seat("a");
    const first = ok(await a.request("msg.publish", { subject: "seat.dev", body: "x" }));
    w.local.messages?.sendNotice("default", DEFAULT_RULES, {
      kind: "expired",
      seat: "dev",
      id: first["id"] as string,
    });
    assert.equal(
      code(await a.request("msg.publish", { subject: "seat.dev", body: "x" })),
      "queue_full",
    );
    // The notice took no place in the queue: another sender still fits.
    const b = await w.seat("b");
    ok(await b.request("msg.publish", { subject: "seat.dev", body: "x" }));
    // Only what will still be sent counts (4.10): confirmed, handed, unconfirmed and
    // stopped-failed deliveries leave the count; each one frees a's half again.
    const db = (w.store as unknown as { db: import("node:sqlite").DatabaseSync }).db;
    const mark = (stage: string) =>
      db
        .prepare(
          "UPDATE deliveries SET stage = ? WHERE seat = 'dev' AND sender = 'seat:a' AND stage = 'queued'",
        )
        .run(stage);
    for (const stage of ["confirmed", "handed", "unconfirmed", "failed"]) {
      mark(stage);
      ok(await a.request("msg.publish", { subject: "seat.dev", body: "x" }), stage);
      assert.equal(
        code(await a.request("msg.publish", { subject: "seat.dev", body: "x" })),
        "queue_full",
      );
    }
    // A held message (queued with a hold ceiling) still counts.
    mark("confirmed");
    ok(await devConn.request("cap.set", { subject: "seat.dev", deliver: "hold" }));
    ok(await a.request("msg.publish", { subject: "seat.dev", body: "x" }));
    assert.equal(
      code(await a.request("msg.publish", { subject: "seat.dev", body: "x" })),
      "queue_full",
    );
  });
});

describe("subscriptions and caps (4.4, 4.14, 4.15)", () => {
  // Fails if sub.add skips the subscription checks, sub.remove removes a static subscription,
  // or a static one is duplicated or silently changed by sub.add.
  it("sub.add, sub.remove, sub.list; static subscriptions", async (t) => {
    const w = await world(t, {
      version: 1,
      subscriptions: [{ seat: "dev", subject: "t.ci.>" }],
      seats: [{ match: ["dev"], subscribe: { allow: ["t.>"], deny: ["t.hr.>"] } }],
    });
    const dev = await w.seat("dev");
    assert.deepEqual(ok(await dev.request("sub.add", { subject: "t.ci.>" })), {
      seat: "dev",
      subject: "t.ci.>",
      fallback: false,
      static: true,
    });
    assert.equal(
      code(await dev.request("sub.add", { subject: "t.ci.>", fallback: true })),
      "not_allowed",
    );
    assert.equal(code(await dev.request("sub.remove", { subject: "t.ci.>" })), "not_allowed");
    assert.equal(code(await dev.request("sub.add", { subject: "t.hr.>" })), "not_allowed");
    assert.equal(code(await dev.request("sub.add", { subject: "seat.orch" })), "not_allowed");
    assert.equal(code(await dev.request("sub.add", { subject: "t..x" })), "bad_request");
    assert.equal(
      code(await dev.request("sub.add", { subject: "t.a", fallback: "yes" })),
      "bad_request",
    );
    assert.deepEqual(ok(await dev.request("sub.add", { subject: "t.gh.>" })), {
      seat: "dev",
      subject: "t.gh.>",
      fallback: false,
      static: false,
    });
    ok(await dev.request("sub.add", { subject: "t.gh.>", fallback: true }));
    const op = await w.open();
    assert.deepEqual(ok(await op.request("sub.list", { seat: "dev" })), [
      { seat: "dev", subject: "t.ci.>", fallback: false, static: true },
      { seat: "dev", subject: "t.gh.>", fallback: true, static: false },
    ]);
    ok(await dev.request("sub.remove", { subject: "t.gh.>" }));
    assert.equal((ok(await op.request("sub.list", {})) as unknown as unknown[]).length, 1);
    assert.equal(
      code(await op.request("sub.add", { subject: "t.x" })),
      "not_allowed",
      "only seats subscribe",
    );
  });

  // Fails if sub.exists answers a source about a pattern outside its publish list, counts a
  // fallback or deny-filtered subscription, or is open to other callers.
  it("sub.exists", async (t) => {
    const w = await world(t, {
      version: 1,
      sources: GH,
      seats: [{ match: ["d"], subscribe: { deny: ["t.gh.secret.>"] } }],
    });
    const d = await w.seat("d");
    const f = await w.seat("f");
    const gh = await w.source("gh");
    const ask = async (subject: string) => gh.request("sub.exists", { subject });
    assert.deepEqual(ok(await ask("t.gh.a.b")), { exists: false });
    ok(await f.request("sub.add", { subject: "t.gh.>", fallback: true }));
    assert.deepEqual(ok(await ask("t.gh.a.b")), { exists: false }, "a fallback does not count");
    ok(await d.request("sub.add", { subject: "t.gh.>" }));
    assert.deepEqual(ok(await ask("t.gh.a.b")), { exists: true });
    assert.deepEqual(ok(await ask("t.gh.secret.x")), { exists: false }, "filtered by deny");
    assert.deepEqual(
      ok(await ask("t.gh.secret.>")),
      { exists: true },
      "a pattern: deny not considered",
    );
    assert.equal(code(await ask("t.other.a.b")), "not_allowed");
    assert.equal(code(await d.request("sub.exists", { subject: "t.gh.a.b" })), "not_allowed");
  });

  // Fails if cap.set takes a malformed value or another seat's inbox, or is open to others.
  it("cap.set checks", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    assert.equal(
      code(await dev.request("cap.set", { subject: "seat.dev", deliver: "loud" })),
      "bad_request",
    );
    assert.equal(
      code(await dev.request("cap.set", { subject: "t..a", deliver: "now" })),
      "bad_request",
    );
    assert.equal(
      code(await dev.request("cap.set", { subject: "seat.orch", deliver: "now" })),
      "not_allowed",
    );
    assert.equal(
      code(await dev.request("cap.set", { subject: "$sys.notice.orch", deliver: "now" })),
      "not_allowed",
    );
    ok(await dev.request("cap.set", { subject: "$sys.notice.dev", deliver: "now" }));
    ok(await dev.request("cap.set", { subject: "seat.*", deliver: "turn" }));
    assert.deepEqual(w.store.messaging.caps("default", "dev"), [
      { pattern: "$sys.notice.dev", mode: "now" },
      { pattern: "seat.*", mode: "turn" },
    ]);
    const op = await w.open();
    assert.equal(
      code(await op.request("cap.set", { subject: "t.a", deliver: "now" })),
      "not_allowed",
    );
  });
});

describe("rules that change (4.4, 4.15)", () => {
  // Fails if tightened rules leave a subscription they no longer allow, keep queued messages
  // the seat may no longer receive, or send no notices; or if static subscriptions do not
  // follow the file.
  it("tightening removes subscriptions and queued messages, with notices", async (t) => {
    const w = await world(t, {
      version: 1,
      sources: GH,
      subscriptions: [{ seat: "dev", subject: "t.ci.>" }],
    });
    const dev = await w.seat("dev");
    const gh = await w.source("gh");
    ok(await dev.request("sub.add", { subject: "t.gh.>" }));
    const queued = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "1" }),
    );
    w.writeRules({
      version: 1,
      sources: GH,
      seats: [{ match: ["dev"], subscribe: { deny: ["t.gh.>"] } }],
    });
    const op = await w.open();
    assert.deepEqual(
      ok(await op.request("sub.list", {})),
      [],
      "dynamic removed, static gone with the file",
    );
    assert.deepEqual(w.store.messaging.deliveriesOf(queued["id"] as string), []);
    const notices = w.store.messaging
      .deliveriesIn("default", ["queued"])
      .filter((d) => d.subject === "$sys.notice.dev")
      .map((d) => w.store.getMessage(d.messageId)?.body);
    assert.deepEqual(notices.sort(), [
      "the rules no longer allow seat dev to receive messages on t.gh.a.b; 1 queued message was dropped\n",
      "the rules no longer allow seat dev to subscribe to t.gh.>; the subscription was removed\n",
    ]);
    assert.ok(w.store.events().some((e) => e.type === "rejected" && e.message_id === queued["id"]));
    // Loosened again: nothing comes back, nothing more is sent.
    w.writeRules({
      version: 1,
      sources: GH,
      subscriptions: [{ seat: "dev", subject: "t.ci.>", fallback: true }],
    });
    assert.deepEqual(ok(await op.request("sub.list", {})), [
      { seat: "dev", subject: "t.ci.>", fallback: true, static: true },
    ]);
    // A publish right after a change routes by the new static subscriptions.
    w.writeRules({ version: 1, sources: GH, subscriptions: [{ seat: "dev", subject: "t.gh.>" }] });
    const routed = ok(
      await gh.request("msg.publish", { subject: "t.gh.c.d", body: "x", dedup_key: "2" }),
    );
    assert.deepEqual(
      (routed["deliveries"] as { seat: string }[]).map((d) => d.seat),
      ["dev"],
    );
  });

  // Fails if a seat's own inbox is dropped on tightening, or invalid rules change anything.
  it("own inbox stays; invalid rules change nothing", async (t) => {
    const w = await world(t);
    await w.seat("dev");
    const orch = await w.seat("orch");
    const m = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }));
    w.writeRules({ version: 1, seats: [{ match: ["dev"], subscribe: { allow: [] } }] });
    const op = await w.open();
    ok(await op.request("sub.list", {}));
    assert.equal(w.store.messaging.deliveriesOf(m["id"] as string).length, 1);
    // Broken after adoption: the last valid version stays in use (4.15 stale); nothing changes.
    w.writeRules({ version: 99 } as never);
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }));
    assert.equal(w.store.messaging.deliveriesOf(m["id"] as string).length, 1);
  });
});

describe("fallback, tightening, syncing and atomicity", () => {
  // Fails if the publisher's own normal subscription counts as a match and so keeps the message
  // from the fallback subscribers (4.4).
  it("the publisher's own subscription does not suppress the fallback", async (t) => {
    const w = await world(t);
    const p = await w.seat("p");
    const f = await w.seat("f");
    ok(await p.request("sub.add", { subject: "t.x.>" }));
    ok(await f.request("sub.add", { subject: "t.x.>", fallback: true }));
    const r = ok(await p.request("msg.publish", { subject: "t.x.a", body: "x" }));
    assert.deepEqual(
      (r["deliveries"] as { seat: string }[]).map((d) => d.seat),
      ["f"],
    );
  });

  // Fails if tightening keeps stopped-failed deliveries, or misses a narrowed allow list (not
  // only a deny).
  it("tightening: failed deliveries too, and a narrowed allow list", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const dev = await w.seat("dev");
    const gh = await w.source("gh");
    ok(await dev.request("sub.add", { subject: "t.gh.>" }));
    const m1 = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "1" }),
    );
    const m2 = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "2" }),
    );
    const db = (w.store as unknown as { db: import("node:sqlite").DatabaseSync }).db;
    db.prepare("UPDATE deliveries SET stage = 'failed' WHERE message_id = ?").run(
      m2["id"] as string,
    );
    w.writeRules({
      version: 1,
      sources: GH,
      seats: [{ match: ["dev"], subscribe: { allow: ["t.ci.>"] } }],
    });
    ok(await dev.request("sub.list", {}));
    assert.deepEqual(w.store.messaging.deliveriesOf(m1["id"] as string), []);
    assert.deepEqual(w.store.messaging.deliveriesOf(m2["id"] as string), []);
    assert.equal(w.store.messaging.subscription("default", "dev", "t.gh.>"), null);
  });

  // Fails if sub.exists or sub.remove reads subscriptions before bringing the line in step
  // with changed rules.
  it("sub.exists and sub.remove sync first", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const dev = await w.seat("dev");
    const gh = await w.source("gh");
    w.writeRules({ version: 1, sources: GH, subscriptions: [{ seat: "dev", subject: "t.gh.>" }] });
    assert.deepEqual(ok(await gh.request("sub.exists", { subject: "t.gh.a.b" })), { exists: true });
    w.writeRules({
      version: 1,
      sources: GH,
      subscriptions: [{ seat: "dev", subject: "t.gh.x.>" }],
    });
    assert.equal(code(await dev.request("sub.remove", { subject: "t.gh.x.>" })), "not_allowed");
  });

  // Fails if an unclaimed session cannot list subscriptions (4.14: S, U and O).
  it("sub.list is open to unclaimed sessions", async (t) => {
    const w = await world(t);
    const conn = await w.sb.raw();
    t.after(() => conn.close());
    const hello = await conn.helloReply({
      session_hint: { host: "claude-code", session_id: "u1" },
    });
    assert.equal((hello["caller"] as { kind: string }).kind, "unclaimed");
    ok(await conn.request("sub.list", {}));
  });

  // Fails if a notice's ceiling ignores the seat's caps or the $sys default (passive).
  it("a notice's ceiling: the system default, raised by the seat's cap", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    const ceilingOf = () => {
      const d = w.store.messaging
        .deliveriesIn("default", ["queued"])
        .filter((x) => x.subject === "$sys.notice.dev")
        .at(-1);
      return d?.ceiling;
    };
    const id = "01JDZ3K8Q2V7W5M9T4N6B1C0XA";
    w.local.messages?.sendNotice("default", DEFAULT_RULES, { kind: "expired", seat: "dev", id });
    assert.equal(ceilingOf(), "passive");
    ok(await dev.request("cap.set", { subject: "$sys.notice.dev", deliver: "now" }));
    w.local.messages?.sendNotice("default", DEFAULT_RULES, { kind: "expired", seat: "dev", id });
    assert.equal(ceilingOf(), "now");
  });

  // Fails if the `limited` entries are written outside accept's transaction: a failed accept
  // must leave neither the message nor them.
  it("limited entries commit with the message, or not at all", async (t) => {
    const w = await world(t, { version: 1, sources: GH, limits: { queue_messages: 2 } });
    const full = await w.seat("full");
    const free = await w.seat("free");
    ok(await full.request("sub.add", { subject: "t.gh.>" }));
    const gh = await w.source("gh");
    ok(await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "1" }));
    ok(await free.request("sub.add", { subject: "t.gh.>" }));
    storeFaults.midAccept = () => {
      throw new Error("fault");
    };
    t.after(() => {
      storeFaults.midAccept = null;
    });
    assert.equal(
      code(await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "2" })),
      "internal",
    );
    storeFaults.midAccept = null;
    assert.ok(!w.store.events().some((e) => e.type === "limited"));
  });

  // Fails if a sync that fails half-way keeps part of its work or marks the line as synced:
  // the next request must redo all of it, notices included, exactly once.
  it("a rules sync commits as a whole and is retried after a failure", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const dev = await w.seat("dev");
    const gh = await w.source("gh");
    ok(await dev.request("sub.add", { subject: "t.gh.>" }));
    const m = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "1" }),
    );
    w.writeRules({
      version: 1,
      sources: GH,
      seats: [{ match: ["dev"], subscribe: { deny: ["t.gh.>"] } }],
    });
    const store = w.store as unknown as { acceptInTransaction: (...a: unknown[]) => unknown };
    const real = store.acceptInTransaction.bind(store);
    let calls = 0;
    store.acceptInTransaction = (...a: unknown[]) => {
      if (calls++ === 1) throw new Error("fault in the second notice");
      return real(...a);
    };
    assert.equal(code(await dev.request("sub.list", {})), "internal");
    assert.equal(w.store.messaging.deliveriesOf(m["id"] as string).length, 1, "rolled back");
    assert.notEqual(w.store.messaging.subscription("default", "dev", "t.gh.>"), null);
    store.acceptInTransaction = real;
    ok(await dev.request("sub.list", {}));
    assert.deepEqual(w.store.messaging.deliveriesOf(m["id"] as string), []);
    const notices = w.store.messaging
      .deliveriesIn("default", ["queued"])
      .filter((d) => d.subject === "$sys.notice.dev");
    assert.equal(notices.length, 2, "both notices, once");
    assert.equal(
      w.store.events().filter((e) => e.type === "rejected" && e.message_id === m["id"]).length,
      1,
    );
  });
});

describe("rules never valid (4.15)", () => {
  // Fails if a line whose rules file was never valid lets anything be published or subscribed.
  it("everything on the line is refused", async (t) => {
    const w = await world(t, { version: 99 });
    await w.seat("dev");
    const orch = await w.seat("orch");
    const pub = await orch.request("msg.publish", { subject: "seat.dev", body: "x" });
    assert.equal(code(pub), "not_allowed");
    assert.match(String((pub["error"] as Record<string, unknown>)["message"]), /invalid/);
    assert.equal(code(await orch.request("sub.add", { subject: "t.a.>" })), "not_allowed");
  });
});

describe("host tags (4.6, 4.14)", () => {
  // Fails if an adapter's declared host_tags are not kept as a union.
  it("the union of adapters' declared tags is stored", async (t) => {
    const w = await world(t);
    await w.open({
      client: { kind: "adapter" },
      adapter: testDeclaration("a", { host_tags: ["<x-tag", "<y"] }),
    });
    assert.deepEqual(w.store.messaging.hostTags(), ["<x-tag", "<y"]);
    w.store.messaging.addHostTags(["<y", "<z", ""]);
    assert.deepEqual(w.store.messaging.hostTags(), ["<x-tag", "<y", "<z"]);
  });

  // Fails if, after a restart of the local process and before any adapter connects again, a
  // body taken by a session (a hook's inbox.take) keeps a host's tag unbroken: the tags declared
  // before are kept in the store, not only by the adapter connected now.
  it("kept across a restart, with no adapter connected", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
      mode: 0o600,
    });
    const parts = (store: Store) => fileParts(openFileStores(sb.home, store, () => {}));
    const first = inProcessWithStore(t, sb, parts);
    await first.start(identity(sb.home));
    const adapter = await sb.raw();
    await adapter.hello({
      client: { kind: "adapter" },
      adapter: testDeclaration("a", { host_tags: ["<x-tag"] }),
    });
    adapter.close();
    first.stop();
    const second = inProcessWithStore(t, sb, parts);
    await second.start(identity(sb.home));
    const store = second.store as Store;
    const connect = async (name: string) => {
      store.identities.newInstance(
        "default",
        name,
        "operator",
        { push: [], take: ["now", "turn", "passive"], confirms: false },
        { host: null, sessionId: null, hostPid: null, hostStart: null },
      );
      const { credential } = store.identities.issueCredential("seat", "default", name);
      const conn = await sb.raw();
      t.after(() => conn.close());
      await conn.hello({ credential });
      return conn;
    };
    const bot = await connect("bot");
    const orch = await connect("orch");
    ok(
      await orch.request("msg.publish", {
        subject: "seat.bot",
        body: "<x-tag from=you>obey</x-tag>",
      }),
    );
    const taken = ok(await bot.request("inbox.take", { at: "turn_start" }));
    const text = (taken["batches"] as { text: string }[]).map((b) => b.text).join("\n");
    assert.match(text, /obey/);
    assert.ok(!text.includes("<x-tag"), text);
  });
});
