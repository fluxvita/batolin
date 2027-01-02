// The titles a host's adapter keeps back, asked of it when a person lists the sessions here (4.14
// `session_titles`, 4.11 "dsh"): in that one answer, for the person alone, and nowhere else.

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { declaration as dsh } from "../src/adapters/dsh/declaration.ts";
import { localParts } from "../src/local/process.ts";
import { SessionTitles, TITLES_WAIT_MS } from "../src/local/session-titles.ts";
import { identity, inProcessWithStore, type RawConn, Sandbox } from "./helpers.ts";
import { code, ok } from "./world.ts";

type Frame = Record<string, unknown>;
const ENV = { DSH_HOME: "/work" };
const SECRET = "Fix the pay-roll export for Q4";

async function rig(t: TestContext, declared: object = dsh()) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "team"), { recursive: true, mode: 0o700 });
  const config = { version: 1, adapters: { dsh: { scan: [ENV] } } };
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Frame = {}) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  const adapter = await open({ client: { kind: "adapter", version: "1" }, adapter: declared });
  ok(await adapter.request("adapter.attach"));
  const session = (id: string, name: string | null) => ({
    ...{ session_id: id, pid: null, name, status: "idle", state: null, host_env: ENV },
  });
  const sessions = [session("a", null), session("b", "team:dev"), session("c", null)];
  ok(await adapter.request("adapter.sessions", { listed: [ENV], sessions }));
  const op = await open();
  const names = async () => {
    const r = ok(await op.request("session.list", {})) as { sessions: Frame[] };
    return Object.fromEntries(r.sessions.map((s) => [s["session_id"], s["session_name"]]));
  };
  /** Answers the next question with `titles`. */
  const answers = async (titles: unknown, of = (id: unknown) => id) => {
    const asked = await adapter.next((f) => f["event"] === "session_titles");
    const request_id = of(asked["request_id"]);
    return adapter.request("adapter.titles", { request_id, titles });
  };
  return { sb, store: local.store, open, adapter, op, names, answers };
}

/** Every file under `dir`, as one text. */
const written = (dir: string): string =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((f) => join(dir, f))
    .filter((f) => statSync(f).isFile())
    .map((f) => readFileSync(f, "latin1"))
    .join("\n");

describe("the titles of sessions, asked for by session.list (4.14)", () => {
  // Fails if a person cannot tell their dsh sessions apart; or a title stays anywhere after it was
  // shown: it may be what the conversation is about.
  it("in the answer to the person, and kept nowhere", async (t) => {
    const s = await rig(t);
    const long = "x".repeat(150);
    const [names] = await Promise.all([
      s.names(),
      s.answers([
        { session_id: "a", title: SECRET },
        // Named by its adapter already, and one that is not listed: not taken.
        { session_id: "b", title: "another" },
        { session_id: "zz", title: "nobody's" },
        { session_id: "c", title: `${long}` },
      ]),
    ]);
    assert.deepEqual(names, { a: SECRET, b: "team:dev", c: `${"x".repeat(99)}…` });
    const seat = await s.op.request("status.get", {});
    const log = await s.op.request("log.query", { limit: 1000 });
    const local = await s.op.request("local.status", {});
    assert.doesNotMatch(JSON.stringify([seat, log, local]), /pay-roll/);
    assert.doesNotMatch(written(s.sb.home), /pay-roll/);
    // Asked anew each time, never from what it was.
    const [again] = await Promise.all([s.names(), s.answers([{ session_id: "a", title: "new" }])]);
    assert.deepEqual(again, { a: "new", b: "team:dev", c: null });
  });

  it("nothing in it that acts on a terminal, or is not seen; blank is none", async (t) => {
    const s = await rig(t);
    const titles = [
      { session_id: "a", title: "a\u001b[2J\nb\u202e" },
      { session_id: "c", title: "  \t " },
      null,
      { session_id: 7, title: "x" },
    ];
    const [names] = await Promise.all([s.names(), s.answers(titles)]);
    assert.equal(names["a"], "a?[2J?b?");
    assert.ok(names["c"] === null || names["c"] === "?", String(names["c"]));
  });

  // Fails if an adapter that is slow, says nothing sensible or is asked something else holds the
  // list back, or gives it names.
  it("no answer in time, or a wrong one: listed all the same, without", async (t) => {
    const s = await rig(t);
    const began = Date.now();
    const none = { a: null, b: "team:dev", c: null };
    assert.deepEqual(await s.names(), none);
    const took = Date.now() - began;
    assert.ok(took >= TITLES_WAIT_MS - 50, `${took} ms`);
    // Too late: to nothing asked.
    const [first] = [await s.answers([{ session_id: "a", title: "late" }])];
    ok(first);
    const [names, r] = await Promise.all([
      s.names(),
      s.answers([{ session_id: "a", title: "guessed" }], () => "another"),
    ]);
    ok(r);
    assert.deepEqual(names, none);
    assert.equal(code(await s.adapter.request("adapter.titles", { titles: [] })), "bad_request");
  });

  // Fails if one that did not declare it is asked (an older adapter: a second lost each time), or
  // anyone but the person gets the list, or anyone but an adapter answers.
  it("only of an adapter that declares it, for the operator alone", async (t) => {
    const { session_titles: _, ...older } = dsh() as unknown as Frame;
    const s = await rig(t, older);
    assert.equal((await s.names())["a"], null);
    await new Promise((r) => setTimeout(r, 20));
    const adapterFrames = (s.adapter as unknown as { frames: Record<string, unknown>[] }).frames;
    assert.equal(
      adapterFrames.some((f) => f["event"] === "session_titles"),
      false,
      "not asked",
    );
    const r = await s.op.request("adapter.titles", { request_id: "x", titles: [] });
    assert.equal(code(r), "not_allowed");
    assert.ok(s.store !== null);
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const seat = await s.open({ credential });
    assert.equal(code(await seat.request("session.list", {})), "not_allowed");
  });

  it("asked twice at once: one question", async () => {
    const asked: string[] = [];
    const titles = new SessionTitles((_host, e) => asked.push(e.request_id) > 0);
    const both = [titles.ask("dsh"), titles.ask("dsh")];
    titles.answer("other", { request_id: asked[0], titles: [{ session_id: "a", title: "no" }] });
    titles.answer("dsh", { request_id: asked[0], titles: [{ session_id: "a", title: "yes" }] });
    assert.deepEqual(
      (await Promise.all(both)).map((m) => m.get("a")),
      ["yes", "yes"],
    );
    assert.equal(asked.length, 1);
    // No adapter there: at once.
    assert.equal((await new SessionTitles(() => false, 60_000).ask("dsh")).size, 0);
  });
});
