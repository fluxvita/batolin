import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { INBOX_DEFAULT, INBOX_MAX, MARK_MAX } from "../src/local/person-inbox.ts";
import { FOR_PERSON } from "../src/local/store/for-person.ts";
import { MIGRATIONS } from "../src/local/store/schema.ts";
import { Store, type StoredMessage } from "../src/local/store/store.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { ulid } from "../src/ulid.ts";
import { assertNotRoot, until } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

// What the seats wrote to the person here (4.14 person.inbox, person.mark, local.status `for_you`,
// decision 0055): over every line, and what the person read, answered or let be.

const TAKES: Capabilities = { push: [], take: ["turn", "passive"], confirms: false };
const ME = "person.local";

interface Item {
  message: StoredMessage;
  read: boolean;
  answered: boolean;
  dismissed: boolean;
}

async function rig(t: TestContext, extra: Parameters<typeof world>[2] = {}) {
  const w = await world(t, undefined, extra);
  const dev = await w.seat("dev", TAKES);
  const op = await w.open();
  const say = async (body: string, more: object = {}) =>
    ok(await dev.request("msg.publish", { subject: ME, body, ...more }))["id"] as string;
  const ask = (body: string) => say(body, { mark: "question" });
  const answer = async (reply_to: string) =>
    ok(await op.request("msg.publish", { subject: "seat.dev", body: "yes", reply_to }))[
      "id"
    ] as string;
  const page = async (more: Record<string, unknown> = {}) =>
    ok(await op.request("person.inbox", more)) as unknown as {
      messages: Item[];
      next: string | null;
    };
  const bodies = async (more: Record<string, unknown> = {}) =>
    (await page(more)).messages.map((i) => i.message.body);
  const mark = (ids: unknown, as: unknown) => op.request("person.mark", { message_ids: ids, as });
  const forYou = async () => ok(await op.request("local.status", {}))["for_you"];
  /** Kept as the relay, or the seat's own computer, brings it: to `subject`, on a shared line. */
  let n = 0;
  const kept = (subject: string, body: string, mark: "question" | null = null) => {
    n += 1;
    const id = ulid(Date.now() + n);
    w.store.accept({
      ...{ id, line: "team", ts: new Date(Date.now() + n).toISOString(), subject },
      from: { kind: "seat", name: "far", instance: "1.1" },
      ...{ origin: "session", deliver: "turn", reply_to: null, refs: [], body, sig: null },
      ...(mark === null ? {} : { mark }),
    } as StoredMessage);
    return id;
  };
  return { w, dev, op, say, ask, answer, page, bodies, mark, forYou, kept };
}

describe("person.inbox", () => {
  // Fails if a message to the person is not there whole, newest first; one between seats is; or
  // what waits for an answer is not told from the rest.
  it("what the seats wrote to the person; what waits for an answer", async (t) => {
    const r = await rig(t);
    await r.say("the tests are green", { mark: "done" });
    const q = await r.ask("merge it?");
    await r.dev.request("msg.publish", { subject: "seat.dev", body: "to myself" });
    const { messages, next } = await r.page();
    assert.deepEqual(
      messages.map((i) => [i.message.body, i.message.mark, i.read, i.answered, i.dismissed]),
      [
        ["merge it?", "question", false, false, false],
        ["the tests are green", "done", false, false, false],
      ],
    );
    assert.deepEqual(
      [messages[0]?.message.line, messages[0]?.message.from.kind],
      ["default", "seat"],
    );
    assert.equal(next, null);
    assert.deepEqual(
      (await r.page({ waiting: true })).messages.map((i) => i.message.id),
      [q],
    );
    assert.deepEqual(await r.forYou(), { unread: 2, questions: 1 });
  });

  // Fails if an answered question still waits, or is not read; one whose answer did not arrive does
  // not wait again; or a second answer that did does not count.
  it("answered: read, and waits no more, unless the answer did not arrive", async (t) => {
    const r = await rig(t);
    const q = await r.ask("merge it?");
    const first = await r.answer(q);
    const state = async () => {
      const [i] = (await r.page()).messages;
      return [i?.read, i?.answered, (await r.page({ waiting: true })).messages.length];
    };
    assert.deepEqual(await state(), [true, true, 0]);
    for (const type of ["rejected", "not_sent", "expired"] as const) {
      r.w.store.appendEvent({
        ts: new Date().toISOString(),
        type,
        line: "default",
        message_id: first,
      });
      assert.deepEqual(await state(), [true, false, 1], type);
      const again = await r.answer(q);
      assert.deepEqual(await state(), [true, true, 0], "another one did");
      r.w.store.appendEvent({
        ts: new Date().toISOString(),
        type,
        line: "default",
        message_id: again,
      });
    }
    assert.deepEqual(await r.forYou(), { unread: 0, questions: 1 });
  });

  // Fails if an answer that was dropped while it waited here, its seat unregistered before its session
  // had it, still counts; or one the session had does not any more. (The rules here never drop one:
  // a seat's own inbox is not theirs to close. Those of another computer refuse it: `rejected`.)
  it("an answer dropped while it waited: the question waits again", async (t) => {
    const gone = await rig(t);
    await gone.answer(await gone.ask("merge it?"));
    assert.deepEqual(await gone.forYou(), { unread: 0, questions: 0 });
    ok(await gone.op.request("seat.unregister", { seat: "dev" }));
    assert.deepEqual(await gone.forYou(), { unread: 0, questions: 1 });
    const r = await rig(t);
    const q = await r.ask("merge it?");
    const id = await r.answer(q);
    ok(await r.dev.request("inbox.take", { at: "turn_start" }));
    const dropped = { type: "expired" as const, line: "default", seat: "dev", message_id: id };
    r.w.store.appendEvent({ ts: new Date().toISOString(), ...dropped });
    assert.deepEqual(await r.forYou(), { unread: 0, questions: 0 }, "it had it");
  });

  // Fails if pages overlap, leave one out, or go on for ever; or what is asked wrongly is taken.
  it("page by page", async (t) => {
    const r = await rig(t);
    for (let i = 0; i < 5; i++) await r.say(`m${i}`);
    const first = await r.page({ limit: 2 });
    assert.deepEqual([first.messages.length, first.next], [2, first.messages[1]?.message.id]);
    const second = await r.page({ limit: 2, before: first.next });
    const third = await r.page({ limit: 2, before: second.next });
    const all = [first, second, third].flatMap((p) => p.messages.map((i) => i.message.body));
    assert.deepEqual([all, third.next], [["m4", "m3", "m2", "m1", "m0"], null]);
    assert.equal(INBOX_DEFAULT <= INBOX_MAX, true);
    for (const bad of [
      { limit: 0 },
      { limit: INBOX_MAX + 1 },
      { before: "x" },
      { waiting: "yes" },
    ]) {
      assert.equal(
        code(await r.op.request("person.inbox", bad)),
        "bad_request",
        JSON.stringify(bad),
      );
    }
  });

  // Fails if one page is more than a frame takes.
  it("a page is cut at the frame's limit", async (t) => {
    const r = await rig(t, { frameBytes: 500_000 });
    const body = "x".repeat(200_000);
    for (let i = 0; i < 8; i++) await r.say(`${i}${body}`);
    const seen: string[] = [];
    let before: string | null | undefined;
    let pages = 0;
    do {
      const p = await r.page({ limit: 200, ...(before === undefined ? {} : { before }) });
      seen.push(...p.messages.map((i) => i.message.body.slice(0, 1)));
      before = p.next;
      pages += 1;
    } while (before !== null);
    assert.deepEqual(seen, ["7", "6", "5", "4", "3", "2", "1", "0"]);
    assert.ok(pages > 1, String(pages));
  });
});

describe("person.mark", () => {
  // Fails if what is read still counts, a question only read waits no more, or one let be does.
  it("read; no answer needed", async (t) => {
    const r = await rig(t);
    const [a, b] = [await r.ask("a?"), await r.ask("b?")];
    ok(await r.mark([a], "read"));
    assert.deepEqual(await r.forYou(), { unread: 1, questions: 2 });
    ok(await r.mark([b], "dismissed"));
    assert.deepEqual(await r.forYou(), { unread: 0, questions: 1 });
    assert.deepEqual(await r.bodies({ waiting: true }), ["a?"]);
  });

  // Fails if one that is not the person's is taken, or any of the others noted then; or a list that
  // is none.
  it("one that is not theirs: none noted", async (t) => {
    const r = await rig(t);
    const mine = await r.say("for you");
    const other = ok(await r.op.request("msg.publish", { subject: "seat.dev", body: "x" }))["id"];
    for (const id of [other, ulid(Date.now())]) {
      assert.equal(code(await r.mark([mine, id], "read")), "not_found");
    }
    assert.deepEqual(await r.forYou(), { unread: 1, questions: 0 });
    const many = Array.from({ length: MARK_MAX + 1 }, () => mine);
    for (const [ids, as] of [
      [[], "read"],
      [many, "read"],
      ["x", "read"],
      [["x"], "read"],
      [[mine], "done"],
    ]) {
      assert.equal(code(await r.mark(ids, as)), "bad_request");
    }
  });
});

describe("whose they are (0055)", () => {
  // Fails if a seat, a session's, may read the person's list or note what they read.
  it("an operator's only", async (t) => {
    const r = await rig(t);
    const id = await r.say("for you");
    assert.equal(code(await r.dev.request("person.inbox", {})), "not_allowed");
    const marked = await r.dev.request("person.mark", { message_ids: [id], as: "read" });
    assert.equal(code(marked), "not_allowed");
    assert.equal(ok(await r.dev.request("local.status", {}))["for_you"], undefined);
  });

  // Fails if what waits is lost when the device leaves the hub; another account's is shown to who
  // the device is of now, by its address or on another hub where the name is the same; or those of
  // this computer alone are not shown to whoever it is.
  it("by the account they were to, not by the address now", async (t) => {
    const r = await rig(t);
    const lines = r.w.store.cloudLines;
    await r.say("here only");
    lines.claim("net-1", "D1", "https://192.0.2.1:7443");
    lines.setSelfUser("lan:julian");
    const q = r.kept("person.lan_3ajulian", "julian's?", "question");
    assert.deepEqual(await r.bodies(), ["julian's?", "here only"]);
    lines.clear();
    assert.deepEqual(await r.bodies(), ["julian's?", "here only"], "left the hub");
    assert.deepEqual(await r.forYou(), { unread: 2, questions: 1 });
    lines.claim("net-1", "D2", "https://192.0.2.1:7443");
    assert.deepEqual(await r.bodies(), ["here only"], "not said yet whose it is");
    lines.setSelfUser("lan:maria");
    r.kept("person.lan_3amaria", "maria's");
    assert.deepEqual(await r.bodies(), ["maria's", "here only"], "another account");
    assert.equal(code(await r.mark([q], "read")), "not_found");
    lines.claim("net-2", "D3", "https://192.0.2.2:7443");
    lines.setSelfUser("lan:julian");
    assert.deepEqual(await r.bodies(), ["here only"], "another hub's julian");
    lines.claim("net-1", "D4", "https://192.0.2.1:7443");
    lines.setSelfUser("lan:julian");
    assert.deepEqual(await r.bodies(), ["julian's?", "here only"], "back");
  });

  // Fails if messages kept while the hub was known by its address go when it is by its network.
  it("a hub known by its address before", async (t) => {
    const r = await rig(t);
    const lines = r.w.store.cloudLines;
    const at = "https://192.0.2.1:7443";
    lines.claim(at, "D1");
    lines.setSelfUser("lan:julian");
    r.kept("person.lan_3ajulian", "before");
    lines.claim("net-1", "D1", at);
    assert.deepEqual(await r.bodies(), ["before"]);
  });

  // Fails if what became of a message outlives it: its retention over, or its line removed.
  it("gone with the message", async (t) => {
    const r = await rig(t);
    const rows = () => {
      const db = new DatabaseSync(join(r.w.sb.home, "local.db"), { readOnly: true });
      const n = ["for_person", "person_answers"].map(
        (x) => db.prepare(`SELECT count(*) AS n FROM ${x}`).get()?.["n"],
      );
      db.close();
      return n;
    };
    await r.answer(await r.ask("a?"));
    assert.deepEqual(rows(), [1, 1]);
    r.w.store.transaction(() => r.w.store.messaging.removeFinishedMessages(1000, "9999"));
    assert.deepEqual(rows(), [0, 0]);
    await r.answer(await r.ask("b?"));
    r.w.store.lineRemovals.begin("default", null);
    r.w.store.lineRemovals.advance("default", "let_go");
    r.w.store.clearLine("default");
    assert.deepEqual(rows(), [0, 0], "its line removed");
  });

  // Fails if messages kept by an earlier batolin are not there after the upgrade, or come as new or
  // as waiting.
  it("kept before this was noted: there, read, waiting for nothing", async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-inbox-")));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    chmodSync(dir, 0o700);
    const path = join(dir, "local.db");
    const from = MIGRATIONS.indexOf(FOR_PERSON);
    const raw = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, from)) raw.exec(m);
    raw.exec(`PRAGMA user_version = ${from}`);
    const put = raw.prepare(
      `INSERT INTO messages (id, line, ts, subject, from_kind, from_name, origin, deliver, refs, body, mark)
       VALUES (?, 'team', '2026-01-01T00:00:00Z', ?, ?, 'dev', 'session', 'turn', '[]', ?, 'question')`,
    );
    put.run(ulid(1), "person.local", "seat", "here");
    put.run(ulid(2), "person.lan_3ajulian", "seat", "shared");
    put.run(ulid(3), "seat.dev", "seat", "between seats");
    raw.close();
    chmodSync(path, 0o600);
    const store = Store.open(path);
    t.after(() => store.close());
    const bodies = () =>
      store.forPerson.page({ waiting: false, limit: 9 }).map((i) => store.getMessage(i.id)?.body);
    assert.deepEqual(bodies(), ["shared", "here"]);
    assert.deepEqual(store.forPerson.counts(), { unread: 0, questions: 0 });
    store.cloudLines.claim("net-1", "D1");
    store.cloudLines.setSelfUser("lan:maria");
    assert.deepEqual(bodies(), ["here"]);
  });
});

describe("for_you, followed (4.14 local.follow)", () => {
  // Fails if a change is not pushed to who follows: a message come, read, answered.
  it("pushed as it changes", async (t) => {
    const r = await rig(t);
    const seen: unknown[] = [];
    const follower = await r.w.open();
    const reply = await follower.request("local.follow", {});
    const { id } = reply;
    void (async () => {
      for (;;) {
        const f = await follower
          .next((x) => x["stream"] === id && x["event"] === "status", 8000)
          .catch(() => null);
        if (f === null) return;
        const now = (f["status"] as Record<string, unknown>)["for_you"];
        if (now !== undefined) seen.push(now);
      }
    })();
    const last = () => JSON.stringify(seen.at(-1));
    await until(() => last() === '{"unread":0,"questions":0}');
    const q = await r.ask("merge it?");
    await until(() => last() === '{"unread":1,"questions":1}');
    ok(await r.mark([q], "read"));
    await until(() => last() === '{"unread":0,"questions":1}');
    await r.answer(q);
    await until(() => last() === '{"unread":0,"questions":0}');
  });
});
