import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { RequestError } from "../src/client.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import type { HostSession, HostSessions } from "../src/local/host-sessions.ts";
import { DEFAULT_POLICY, type NamePolicy } from "../src/local/policy.ts";
import { fileParts, openFileStores, type Registry } from "../src/local/process.ts";
import {
  ancestors,
  ProcessSnapshots,
  parseProcessTable,
  startsTheTool,
} from "../src/local/proctree.ts";
import {
  connect,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";

// Caller identification (4.2, 4.14 "callers") and registration (4.14 seat.register,
// source.register), against a local process run in-process with its store open, over the
// real socket. Host sessions, the process table and the name policy are fixed per test.

const EUID = process.geteuid?.() ?? 0;

/** A process table: pid → [ppid, start]. All owned by this user unless `uid` is given. */
function table(rows: Record<number, [number, string, number?]>): ProcessSnapshots {
  const text = Object.entries(rows)
    .map(([pid, [ppid, start, uid]]) => `${pid} ${ppid} ${uid ?? EUID} ${start}`)
    .join("\n");
  return new ProcessSnapshots({ read: async () => text });
}

/** A process table that can change between hellos (no caching). */
function mutableTable(rows: Record<number, [number, string, number?]>) {
  let current = rows;
  let clock = 0;
  const text = () =>
    Object.entries(current)
      .map(([pid, [ppid, start, uid]]) => `${pid} ${ppid} ${uid ?? EUID} ${start}`)
      .join("\n");
  return {
    snapshots: new ProcessSnapshots({ now: () => (clock += 5000), read: async () => text() }),
    set(next: Record<number, [number, string, number?]>) {
      current = next;
    },
  };
}

/** Host sessions an adapter would have reported. */
function hosts(list: HostSession[]): HostSessions {
  return {
    byPid: (pid) => list.find((h) => h.pid === pid) ?? null,
    bySessionId: (host, id) => list.find((h) => h.host === host && h.sessionId === id) ?? null,
  };
}

function policy(over: Partial<NamePolicy>): NamePolicy {
  return { ...DEFAULT_POLICY, ...over };
}

async function serve(t: TestContext, extra: Partial<Registry> = {}) {
  const sb = new Sandbox(t);
  const local = inProcessWithStore(t, sb, extra);
  await local.start(identity(sb.home));
  return { sb, local };
}

/**
 * A local process wired to the data directory's files as runLocalProcess wires it (the local
 * configuration and the rules), with `files` written into the data directory first.
 */
async function serveWithFiles(
  t: TestContext,
  files: Record<string, unknown>,
  extra: Partial<Registry> = {},
) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  for (const [path, doc] of Object.entries(files)) {
    writeFileSync(join(sb.home, path), typeof doc === "string" ? doc : JSON.stringify(doc), {
      mode: 0o600,
    });
  }
  const local = inProcessWithStore(t, sb, (store) => ({
    ...fileParts(openFileStores(sb.home, store, () => {})),
    ...extra,
  }));
  await local.start(identity(sb.home));
  return { sb, local };
}

async function hello(
  sb: Sandbox,
  fields: Record<string, unknown> = {},
): Promise<{ conn: RawConn; reply: Record<string, unknown> }> {
  const conn = await sb.raw();
  const reply = await conn.helloReply(fields);
  return { conn, reply };
}

async function callerOf(sb: Sandbox, fields: Record<string, unknown> = {}): Promise<unknown> {
  const { conn, reply } = await hello(sb, fields);
  conn.close();
  return reply["ok"] === true ? reply["caller"] : reply["error"];
}

const errorCode = (r: Record<string, unknown>) =>
  (r["error"] as Record<string, unknown> | undefined)?.["code"];

describe("process table", () => {
  // Fails if lstart (several words) is misread, or a malformed line is taken in.
  it("parses ps output with start times", () => {
    const t = parseProcessTable(
      "  1     0     0 Wed 25 Nov 15:46:35 2026\n  263   1   501 Wed  2 Dec 11:03:10 2026\nnot a line\n",
    );
    assert.deepEqual(t.get(263), {
      ppid: 1,
      uid: 501,
      start: Date.UTC(2026, 11, 2, 11, 3, 10),
      exe: "",
      args: "",
    });
    assert.equal(t.size, 2);
  });

  // Fails if the walk misses the caller itself, runs past init, or loops forever.
  it("walks up to init, and stops at a loop", () => {
    const t = parseProcessTable("10 5 0 a\n5 1 0 b\n1 0 0 c\n20 21 0 d\n21 20 0 e\n");
    assert.deepEqual(ancestors(t, 10), [10, 5]);
    assert.deepEqual(ancestors(t, 20), [20, 21]);
    assert.deepEqual(ancestors(t, 99), []);
  });

  // Fails if each hello runs ps again within the shared second, or a failure is not null.
  it("shares one snapshot per second and reports a failed ps as null", async () => {
    let reads = 0;
    let now = 0;
    const snapshots = new ProcessSnapshots({
      now: () => now,
      read: async () => {
        reads++;
        return "1 0 0 x\n";
      },
    });
    await Promise.all([snapshots.current(), snapshots.current()]);
    now = 999;
    await snapshots.current();
    assert.equal(reads, 1);
    now = 1000;
    await snapshots.current();
    assert.equal(reads, 2);
    const failing = new ProcessSnapshots({ read: () => Promise.reject(new Error("x")) });
    assert.equal(await failing.current(), null);
  });
});

describe("identifying callers (4.2, 4.14)", () => {
  // Fails if a program that says nothing of where it comes from is a person: a session whose
  // host's sandbox lets it reach this socket could then do outside it what only a person may.
  it("no pid, no hint, no credential: a session, and told why it is refused", async (t) => {
    const { sb, local } = await serve(t);
    const none = { pid: undefined };
    const s = await hello(sb, none);
    t.after(() => s.conn.close());
    assert.deepEqual(s.reply["caller"], { kind: "unclaimed", line: "default" });
    const refused = await call(s.conn, "rules.forget", { line: "default" });
    const error = refused["error"] as { code: string; message: string };
    assert.equal(error.code, "not_allowed");
    assert.match(error.message, /is for operators; this connection's hello gave no pid/);
    assert.equal(errorCode(await call(s.conn, "seat.register", { name: "x" })), "bad_request");
    // One that gave its pid and is a session all the same is told nothing of pids.
    const h = { session_hint: { host: "claude-code", session_id: "s9" } };
    const inSession = await hello(sb, h);
    t.after(() => inSession.conn.close());
    const other = await call(inSession.conn, "rules.forget", { line: "default" });
    assert.doesNotMatch((other["error"] as { message: string }).message, /pid/);
    // A credential says who it is by itself.
    const op = await hello(sb);
    t.after(() => op.conn.close());
    const reg = await call(op.conn, "seat.register", { name: "d" });
    const { credential } = reg["result"] as { credential: string };
    assert.equal(((await callerOf(sb, { ...none, credential })) as { kind: string }).kind, "seat");
    // A session's marker does not: anyone can write one down. With a pid that checks out it does.
    local.store?.identities.newInstance("default", "e", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: "claude-code",
      sessionId: "s7",
      hostPid: null,
      hostStart: null,
    });
    const mark = { session_hint: { host: "claude-code", session_id: "s7" } };
    assert.equal(((await callerOf(sb, mark)) as { name?: string }).name, "e");
    for (const pid of [undefined, 2 ** 30]) {
      const c = await hello(sb, { ...mark, pid });
      t.after(() => c.conn.close());
      assert.deepEqual(c.reply["caller"], { kind: "unclaimed", line: "default" }, `pid ${pid}`);
      assert.equal(errorCode(await call(c.conn, "seat.register", { name: "x" })), "bad_request");
      const told = (await call(c.conn, "rules.forget", { line: "default" }))["error"];
      assert.match(
        JSON.stringify(told),
        pid === undefined ? /gave no pid/ : /could not be checked/,
      );
    }
  });

  // Fails if a caller with a pid under no host, no hint and no credential is not the operator of
  // its line.
  it("an operator: nothing points at a host session", async (t) => {
    const { sb } = await serve(t);
    assert.deepEqual(await callerOf(sb), { kind: "operator", line: "default" });
    assert.deepEqual(await callerOf(sb, { line: "ops" }), { kind: "operator", line: "ops" });
  });

  // Fails if the first host session process up the chain does not decide: claimed → that seat,
  // not claimed → an unclaimed session (not the operator, not an outer seat).
  it("walks up from the pid; the first host session process decides", async (t) => {
    const snapshots = table({ 300: [200, "s300"], 200: [100, "s200"], 100: [1, "s100"] });
    const { sb } = await serve(t, {
      snapshots,
      hostSessions: hosts([
        { host: "claude-code", sessionId: "inner", pid: 200, claimed: null },
        {
          host: "claude-code",
          sessionId: "outer",
          pid: 100,
          claimed: { line: "default", seat: "orch", instance: "1.9" },
        },
      ]),
    });
    assert.deepEqual(
      await callerOf(sb, { pid: 300 }),
      { kind: "unclaimed", line: "default" },
      "inner unclaimed session wins",
    );
    assert.deepEqual(await callerOf(sb, { pid: 100 }), {
      kind: "seat",
      line: "default",
      name: "orch",
      instance: "1.9",
    });
  });

  // Fails if a pid that cannot be checked (gone, another user's, ps failing) makes an operator.
  it("an unclaimed session when the pid cannot be checked", async (t) => {
    const { sb } = await serve(t, { snapshots: table({ 400: [1, "x", EUID + 1] }) });
    assert.deepEqual(
      await callerOf(sb, { pid: 400 }),
      { kind: "unclaimed", line: "default" },
      "another user's process",
    );
    assert.deepEqual(
      await callerOf(sb, { pid: 401 }),
      { kind: "unclaimed", line: "default" },
      "no such process",
    );
    const failing = await serve(t, {
      snapshots: new ProcessSnapshots({ read: () => Promise.reject(new Error("ps")) }),
    });
    assert.deepEqual(
      await callerOf(failing.sb, { pid: 400 }),
      { kind: "unclaimed", line: "default" },
      "ps failed",
    );
  });

  // Fails if a session hint is ignored when the process walk finds no host session.
  it("falls back to the session hint", async (t) => {
    const { sb } = await serve(t, {
      snapshots: table({ 500: [1, "x"] }),
      hostSessions: hosts([
        {
          host: "claude-code",
          sessionId: "s1",
          pid: 9999,
          claimed: { line: "default", seat: "dev", instance: "1.3" },
        },
      ]),
    });
    const hint = (id: string) => ({
      pid: 500,
      session_hint: { host: "claude-code", session_id: id },
    });
    assert.deepEqual(await callerOf(sb, hint("s1")), {
      kind: "seat",
      line: "default",
      name: "dev",
      instance: "1.3",
    });
    assert.deepEqual(await callerOf(sb, hint("s2")), { kind: "unclaimed", line: "default" });
  });

  // Fails if frames sent right behind hello are answered before it, or dropped.
  it("answers frames sent together with hello after it", async (t) => {
    const { sb } = await serve(t);
    const conn = await sb.raw();
    t.after(() => conn.close());
    conn.write(
      `${JSON.stringify({ op: "hello", v: 1, client: { kind: "test" } })}\n{"id":"a","op":"nope"}\n`,
    );
    const first = await conn.next();
    assert.equal(first["id"], null, "the hello reply comes first");
    assert.equal(errorCode(await conn.next()), "unknown_op");
  });
});

describe("adapters (4.14)", () => {
  const adapter = { client: { kind: "adapter" }, adapter: testDeclaration("claude-code") };

  // Fails if two adapters of one host are connected at once, or the slot is not freed.
  it("one adapter per host; the next is taken until it leaves", async (t) => {
    const { sb } = await serve(t);
    const first = await hello(sb, adapter);
    assert.deepEqual(first.reply["caller"], { kind: "adapter", host: "claude-code" });
    const second = await hello(sb, adapter);
    assert.equal(errorCode(second.reply), "taken");
    first.conn.close();
    await until(
      async () =>
        (await callerOf(sb, adapter)) !== undefined &&
        errorCode((await hello(sb, adapter)).reply) !== "taken",
      3000,
    );
  });

  // Fails if a command inside a host session can connect as an adapter.
  it("refuses an adapter connection from inside a host session", async (t) => {
    const { sb } = await serve(t);
    const { reply } = await hello(sb, {
      ...adapter,
      session_hint: { host: "claude-code", session_id: "s" },
    });
    assert.equal(errorCode(reply), "not_allowed");
  });
});

/** Sends a request on a connection that said hello, returning the reply. */
async function call(conn: RawConn, op: string, params: Record<string, unknown> = {}) {
  return conn.request(op, params);
}

describe("registering seats (4.14 seat.register)", () => {
  // Fails if a seat may be registered by a reserved name: system (4.3), source (0037).
  it("system and source are not a seat's name", async (t) => {
    const { sb } = await serve(t);
    const { conn } = await hello(sb);
    t.after(() => conn.close());
    for (const name of ["system", "source"]) {
      const r = await call(conn, "seat.register", { name });
      assert.equal((r["error"] as { code: string } | undefined)?.code, "bad_request", name);
      assert.match(JSON.stringify(r), /reserved/);
    }
  });

  // Fails if the operator gets no credential, or the credential does not identify the seat.
  it("the operator registers a seat; its credential identifies it", async (t) => {
    const { sb } = await serve(t);
    const { conn } = await hello(sb);
    t.after(() => conn.close());
    const r = await call(conn, "seat.register", { name: "ops-bot" });
    const result = r["result"] as Record<string, string>;
    assert.equal(result["seat"], "ops-bot");
    assert.match(result["instance"] ?? "", /^1\.\d+$/);
    assert.match(result["credential"] ?? "", /^bt1\./);
    assert.deepEqual(await callerOf(sb, { credential: result["credential"] }), {
      kind: "seat",
      line: "default",
      name: "ops-bot",
      instance: result["instance"],
    });
    assert.equal(
      (await call(conn, "no.such"))["ok"],
      false,
      "the operator's own caller did not change",
    );
  });

  // Fails if re-registering does not rotate the credential even with a live instance, leaves
  // connections on the old one, or answers the old one differently from an unknown one.
  it("the operator re-registering rotates the credential, live instance or not", async (t) => {
    const { sb, local } = await serve(t);
    const { conn } = await hello(sb);
    t.after(() => conn.close());
    const old = (
      (await call(conn, "seat.register", { name: "bot" }))["result"] as Record<string, string>
    )["credential"];
    const holder = await hello(sb, { credential: old });
    assert.equal(holder.reply["ok"], true);
    const fresh = (
      (await call(conn, "seat.register", { name: "bot" }))["result"] as Record<string, string>
    )["credential"];
    assert.notEqual(fresh, old);
    const changed = await holder.conn.next((f) => f["id"] === null, 3000);
    assert.equal(errorCode(changed), "caller_changed");
    await until(() => holder.conn.closed, 3000);
    const messages = [];
    // Revoked; an unknown id; a known id with a wrong secret; not a credential at all.
    const [prefix, id] = (fresh as string).split(".");
    const wrongSecret = `${prefix}.${id}.${"A".repeat(43)}`;
    for (const credential of [old, "bt1.unknown.secret", wrongSecret, "nonsense"]) {
      const { reply } = await hello(sb, { credential });
      assert.equal(errorCode(reply), "bad_credential");
      messages.push((reply["error"] as Record<string, unknown>)["message"]);
    }
    assert.equal(new Set(messages).size, 1, "one message whatever the reason");
    assert.equal(
      local.store?.events().filter((e) => e.type === "rejected").length,
      4,
      "each rejection is in the run log",
    );
    assert.equal((await hello(sb, { credential: fresh })).reply["ok"], true);
  });

  // Fails if an unclaimed session's registration does not bind the session, is not followed by
  // caller_changed after the reply, or later calls of that session are not that seat.
  it("an unclaimed session registers itself; later calls of the session are the seat", async (t) => {
    const { sb } = await serve(t, { snapshots: table({ 700: [600, "p700"], 600: [1, "p600"] }) });
    const session = { pid: 700, session_hint: { host: "claude-code", session_id: "abc" } };
    const { conn, reply } = await hello(sb, session);
    t.after(() => conn.close());
    assert.equal((reply["caller"] as Record<string, unknown>)["kind"], "unclaimed");
    const r = await call(conn, "seat.register", { name: "helper" });
    assert.equal(r["ok"], true, "the reply first");
    assert.equal(errorCode(await conn.next((f) => f["id"] === null, 3000)), "caller_changed");
    const instance = (r["result"] as Record<string, string>)["instance"];
    assert.deepEqual(await callerOf(sb, session), {
      kind: "seat",
      line: "default",
      name: "helper",
      instance,
    });
  });

  // Fails if a session that nothing would recognise again (unknown pid, no hint) can register:
  // any other session could then take the seat over.
  it("refuses a session that sends no session marker and whose pid is unknown", async (t) => {
    const { sb } = await serve(t, { snapshots: table({ 900: [1, "x", EUID + 1] }) });
    const { conn, reply } = await hello(sb, { pid: 900 });
    t.after(() => conn.close());
    assert.equal((reply["caller"] as Record<string, unknown>)["kind"], "unclaimed");
    const r = await call(conn, "seat.register", { name: "lost" });
    assert.equal(errorCode(r), "bad_request");
    assert.match(String((r["error"] as Record<string, unknown>)["message"]), /session_hint/);
  });

  // Fails if the registered part of the seat directory (the rules' SeatDirectory) misses a seat or
  // does not move its revision on registrations and credential changes.
  it("reports registered seats and a revision for the rules", async (t) => {
    const { sb, local } = await serve(t);
    const ids = local.store?.identities;
    assert.ok(ids !== undefined);
    const before = ids.revision;
    assert.equal(ids.isRegistered("default", "bot"), false);
    assert.equal(ids.lineHasSeats("default"), false);
    const op = await hello(sb);
    t.after(() => op.conn.close());
    await call(op.conn, "seat.register", { name: "bot" });
    assert.equal(ids.isRegistered("default", "bot"), true);
    assert.equal(ids.lineHasSeats("default"), true);
    assert.equal(ids.lineHasSeats("ops"), false);
    const afterRegister = ids.revision;
    assert.ok(afterRegister > before);
    await call(op.conn, "seat.register", { name: "bot" });
    assert.ok(ids.revision > afterRegister, "rotation moves it too");
    const beforeInstance = ids.revision;
    ids.newInstance("default", "direct", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    assert.ok(ids.revision > beforeInstance, "a new instance alone moves it");
  });

  // Fails if an unclaimed session can take an operator's seat, or a seat whose instance is
  // live (here: connected under its credential).
  it("an unclaimed session cannot take an operator's seat or a live one", async (t) => {
    const { sb } = await serve(t);
    const op = await hello(sb);
    t.after(() => op.conn.close());
    await call(op.conn, "seat.register", { name: "opseat" });
    const one = { session_hint: { host: "claude-code", session_id: "one" } };
    const s1 = await hello(sb, one);
    t.after(() => s1.conn.close());
    assert.equal(errorCode(await call(s1.conn, "seat.register", { name: "opseat" })), "taken");
    const cred = (
      (await call(s1.conn, "seat.register", { name: "shared" }))["result"] as Record<string, string>
    )["credential"];
    const live = await hello(sb, { ...one, credential: cred });
    t.after(() => live.conn.close());
    assert.equal(live.reply["ok"], true);
    const s2 = await hello(sb, { session_hint: { host: "claude-code", session_id: "two" } });
    t.after(() => s2.conn.close());
    assert.equal(errorCode(await call(s2.conn, "seat.register", { name: "shared" })), "taken");
  });

  // Fails if a seat whose previous instance was a session and is gone cannot be taken over by
  // another session, or the old credential survives the takeover.
  it("another session takes over a seat whose session instance is gone", async (t) => {
    const { sb } = await serve(t);
    const s1 = await hello(sb, { session_hint: { host: "claude-code", session_id: "first" } });
    const r1 = await call(s1.conn, "seat.register", { name: "worker" });
    const cred1 = (r1["result"] as Record<string, string>)["credential"];
    s1.conn.close();
    await until(() => s1.conn.closed, 3000);
    const s2 = await hello(sb, { session_hint: { host: "claude-code", session_id: "second" } });
    t.after(() => s2.conn.close());
    const r2 = await call(s2.conn, "seat.register", { name: "worker" });
    assert.equal(r2["ok"], true, JSON.stringify(r2));
    const second = r2["result"] as Record<string, string>;
    assert.notEqual(
      second["instance"],
      (r1["result"] as Record<string, string>)["instance"],
      "a new instance",
    );
    assert.equal(
      errorCode((await hello(sb, { credential: cred1 })).reply),
      "bad_credential",
      "old credential revoked",
    );
    assert.deepEqual(
      await callerOf(sb, { session_hint: { host: "claude-code", session_id: "second" } }),
      { kind: "seat", line: "default", name: "worker", instance: second["instance"] },
    );
    assert.deepEqual(
      await callerOf(sb, { session_hint: { host: "claude-code", session_id: "first" } }),
      { kind: "unclaimed", line: "default" },
      "the first session is no longer that seat",
    );
  });

  // Fails if names that must not be registered get through: declared seats and source names
  // for everyone, names the rules do not allow, admin names for sessions only.
  it("refuses names the policy reserves", async (t) => {
    const { sb } = await serve(t, {
      policy: policy({
        isDeclared: (_l, n) => n === "declared",
        sourceListed: (_l, n) => n === "github",
        nameAllowed: (_l, n) => n !== "forbidden",
        hasAdmin: (_l, n) => n === "boss",
      }),
    });
    const op = await hello(sb);
    t.after(() => op.conn.close());
    const sess = await hello(sb, { session_hint: { host: "claude-code", session_id: "z" } });
    t.after(() => sess.conn.close());
    for (const name of ["declared", "github", "forbidden"]) {
      assert.equal(
        errorCode(await call(op.conn, "seat.register", { name })),
        "not_allowed",
        `operator: ${name}`,
      );
      assert.equal(
        errorCode(await call(sess.conn, "seat.register", { name })),
        "not_allowed",
        `session: ${name}`,
      );
    }
    assert.equal(
      errorCode(await call(sess.conn, "seat.register", { name: "boss" })),
      "not_allowed",
    );
    assert.equal(
      (await call(op.conn, "seat.register", { name: "boss" }))["ok"],
      true,
      "the operator may",
    );
    assert.equal(
      errorCode(await call(op.conn, "seat.register", { name: "Bad Name" })),
      "bad_request",
    );
  });

  // Fails if a session takes a name under a wildcard seat of the local configuration (4.2, 4.8:
  // such a name is the wildcard seat's to register), or the operator cannot, or a session cannot
  // take a name under no prefix.
  it("a name under a local wildcard seat: not a session's", async (t) => {
    const { sb } = await serveWithFiles(t, {
      "config.json": {
        version: 1,
        seats: [
          {
            name: { prefix: "dev" },
            kind: "claude-code",
            run: "on_message",
            start: { argv: ["claude"], cwd: "/srv" },
          },
        ],
      },
    });
    const op = await hello(sb);
    t.after(() => op.conn.close());
    const sess = await hello(sb, { session_hint: { host: "claude-code", session_id: "z" } });
    t.after(() => sess.conn.close());
    const refused = await call(sess.conn, "seat.register", { name: "dev009" });
    assert.equal(errorCode(refused), "not_allowed");
    assert.match(
      String((refused["error"] as { message: string }).message),
      /falls under the wildcard seat dev of the local configuration/,
    );
    assert.equal((await call(sess.conn, "seat.register", { name: "qa1" }))["ok"], true);
    assert.equal((await call(op.conn, "seat.register", { name: "dev010" }))["ok"], true);
  });

  // Fails if a seat or a source can register seats.
  it("only operators and unclaimed sessions register seats", async (t) => {
    const { sb } = await serve(t);
    const op = await hello(sb);
    t.after(() => op.conn.close());
    const cred = (
      (await call(op.conn, "seat.register", { name: "s" }))["result"] as Record<string, string>
    )["credential"];
    const seat = await hello(sb, { credential: cred });
    t.after(() => seat.conn.close());
    assert.equal(
      errorCode(await call(seat.conn, "seat.register", { name: "other" })),
      "not_allowed",
    );
    assert.deepEqual(DEFAULT_SEAT_CAPABILITIES, {
      push: [],
      take: ["now", "turn", "passive"],
      confirms: false,
    });
  });
});

describe("credentials (4.14)", () => {
  // Fails if a valid credential carried into another host session is accepted, or downgraded
  // to another caller kind instead of refused.
  it("refuses a valid credential in another host session", async (t) => {
    const { sb, local } = await serve(t);
    const op = await hello(sb);
    t.after(() => op.conn.close());
    const cred = (
      (await call(op.conn, "seat.register", { name: "harness" }))["result"] as Record<
        string,
        string
      >
    )["credential"];
    const { reply } = await hello(sb, {
      credential: cred,
      session_hint: { host: "claude-code", session_id: "nested" },
    });
    assert.equal(errorCode(reply), "bad_credential");
    assert.equal(local.store?.events().at(-1)?.type, "rejected");
  });

  // Fails if a seat's credential can name another line.
  it("refuses a credential with another line", async (t) => {
    const { sb } = await serve(t);
    const op = await hello(sb);
    t.after(() => op.conn.close());
    const cred = (
      (await call(op.conn, "seat.register", { name: "x" }))["result"] as Record<string, string>
    )["credential"];
    assert.equal(
      errorCode((await hello(sb, { credential: cred, line: "ops" })).reply),
      "bad_request",
    );
    assert.equal((await hello(sb, { credential: cred, line: "default" })).reply["ok"], true);
  });
});

describe("registering sources (4.14 source.register)", () => {
  // Fails if a source the rules do not list gets a credential, a non-operator can register
  // one, or the credential does not identify the source.
  it("only the operator, only for sources the rules list", async (t) => {
    const { sb } = await serve(t, { policy: policy({ sourceListed: (_l, n) => n === "github" }) });
    const op = await hello(sb);
    t.after(() => op.conn.close());
    assert.equal(
      errorCode(await call(op.conn, "source.register", { name: "gitlab" })),
      "not_allowed",
    );
    const r = await call(op.conn, "source.register", { name: "github" });
    const cred = (r["result"] as Record<string, string>)["credential"];
    assert.deepEqual(await callerOf(sb, { credential: cred }), {
      kind: "source",
      line: "default",
      name: "github",
    });
    const sess = await hello(sb, { session_hint: { host: "claude-code", session_id: "q" } });
    t.after(() => sess.conn.close());
    assert.equal(
      errorCode(await call(sess.conn, "source.register", { name: "github" })),
      "not_allowed",
    );
  });

  // Fails if sources can be registered at all with no rules file (4.1: none are written).
  it("no rules file: no source can register", async (t) => {
    const { sb } = await serve(t);
    const op = await hello(sb);
    t.after(() => op.conn.close());
    assert.equal(
      errorCode(await call(op.conn, "source.register", { name: "github" })),
      "not_allowed",
    );
  });
});

describe("identification edge cases", () => {
  // Fails if a process started after the shared snapshot is taken for one whose pid cannot be
  // checked (with the real ps): scripts and hooks start fresh processes all the time.
  it("identifies a process newer than the shared snapshot (real ps)", async (t) => {
    const { sb } = await serve(t);
    assert.deepEqual(await callerOf(sb, { pid: process.pid }), {
      kind: "operator",
      line: "default",
    });
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    t.after(() => child.kill("SIGKILL"));
    assert.deepEqual(await callerOf(sb, { pid: child.pid as number }), {
      kind: "operator",
      line: "default",
    });
  });

  // Fails if an unverifiable pid also switches off the hint: a credential (or an adapter)
  // pointed at another session by the hint alone must still be refused.
  it("compares the hint even when the pid cannot be checked", async (t) => {
    const { sb } = await serve(t, { snapshots: table({ 1: [0, "init"] }) });
    const op = await hello(sb);
    t.after(() => op.conn.close());
    const cred = (
      (await call(op.conn, "seat.register", { name: "h" }))["result"] as Record<string, string>
    )["credential"];
    const elsewhere = { pid: 424242, session_hint: { host: "claude-code", session_id: "other" } };
    assert.equal(
      errorCode((await hello(sb, { credential: cred, ...elsewhere })).reply),
      "bad_credential",
    );
    const adapter = { client: { kind: "adapter" }, adapter: testDeclaration("claude-code") };
    assert.equal(errorCode((await hello(sb, { ...adapter, ...elsewhere })).reply), "not_allowed");
  });

  // Fails if two adapter hellos arriving together can both get in.
  it("lets one of two simultaneous adapters in", async (t) => {
    // A slow ps: both hellos wait on the same snapshot and resume together.
    const slow = new ProcessSnapshots({
      read: () =>
        new Promise((r) => setTimeout(() => r(`1 0 ${EUID} init\n50 1 ${EUID} a\n`), 100)),
    });
    const { sb } = await serve(t, { snapshots: slow });
    const adapter = {
      client: { kind: "adapter" },
      adapter: testDeclaration("claude-code"),
      pid: 50,
    };
    const [a, b] = await Promise.all([hello(sb, adapter), hello(sb, adapter)]);
    t.after(() => {
      a.conn.close();
      b.conn.close();
    });
    assert.deepEqual([a.reply["ok"], b.reply["ok"]].sort(), [false, true]);
  });

  // Fails if a ps failure degrades silently: each of the three cases must leave a run log entry.
  it("records each check that degraded because ps failed", async (t) => {
    let clock = 0;
    let broken = false;
    const { sb, local } = await serve(t, {
      snapshots: new ProcessSnapshots({
        now: () => (clock += 5_000),
        read: async () => {
          if (broken) throw new Error("ps");
          return "1 0 0 x";
        },
      }),
    });
    const op = await hello(sb);
    t.after(() => op.conn.close());
    const cred = (
      (await call(op.conn, "seat.register", { name: "d" }))["result"] as Record<string, string>
    )["credential"];
    broken = true;
    const before = local.store?.events().filter((e) => e.type === "degraded").length ?? 0;
    assert.equal(
      (await hello(sb, { pid: 7, credential: cred })).reply["ok"],
      true,
      "the credential still identifies",
    );
    assert.equal(
      (await hello(sb, { pid: 7, client: { kind: "adapter" }, adapter: testDeclaration("x") }))
        .reply["ok"],
      false,
      "an adapter does not: whose it is cannot be told",
    );
    assert.deepEqual(await callerOf(sb, { pid: 7 }), { kind: "unclaimed", line: "default" });
    assert.equal(
      (local.store?.events().filter((e) => e.type === "degraded").length ?? 0) - before,
      3,
    );
    assert.ok(
      local.store
        ?.events()
        .filter((e) => e.type === "degraded")
        .every((e) => e.reason === "process_lookup_failed"),
      "reason process_lookup_failed",
    );
  });

  // A host session the adapter lists (unclaimed) at pid 600; the caller runs below it at 700.
  const listed = hosts([{ host: "claude-code", sessionId: "sx", pid: 600, claimed: null }]);

  // Fails if a session that registered is not recognised by its recorded host process (pid and
  // start time) when it calls again without a hint.
  it("recognises a registered session by its host process, without a hint", async (t) => {
    const procs = mutableTable({
      700: [600, "Wed Dec  2 10:00:00 2026"],
      600: [1, "Wed Dec  2 09:00:00 2026"],
    });
    const { sb } = await serve(t, { snapshots: procs.snapshots, hostSessions: listed });
    const s = await hello(sb, { pid: 700 });
    t.after(() => s.conn.close());
    const r = await call(s.conn, "seat.register", { name: "bypid" });
    const instance = (r["result"] as Record<string, string>)["instance"];
    assert.deepEqual(await callerOf(sb, { pid: 700 }), {
      kind: "seat",
      line: "default",
      name: "bypid",
      instance,
    });
    // The same pid, started at another time: another process that reused it.
    procs.set({ 700: [600, "Wed Dec  2 11:00:00 2026"], 600: [1, "Wed Dec  2 10:30:00 2026"] });
    assert.deepEqual(await callerOf(sb, { pid: 700 }), { kind: "unclaimed", line: "default" });
  });

  // Fails if a seat whose recorded host process still runs counts as having no live instance.
  it("keeps a session's seat live while its host process runs", async (t) => {
    const procs = mutableTable({
      700: [600, "Wed Dec  2 10:00:00 2026"],
      600: [1, "Wed Dec  2 09:00:00 2026"],
    });
    const { sb } = await serve(t, { snapshots: procs.snapshots, hostSessions: listed });
    const s = await hello(sb, { pid: 700 });
    await call(s.conn, "seat.register", { name: "alive" });
    s.conn.close();
    await until(() => s.conn.closed, 3000);
    const other = await hello(sb, { session_hint: { host: "claude-code", session_id: "another" } });
    t.after(() => other.conn.close());
    assert.equal(errorCode(await call(other.conn, "seat.register", { name: "alive" })), "taken");
    procs.set({ 1: [0, "init"] }); // the host process is gone
    assert.equal((await call(other.conn, "seat.register", { name: "alive" }))["ok"], true);
  });

  // Fails if only the registering connection of a session is retired, not its other ones.
  it("retires every connection of the session that registered", async (t) => {
    const { sb } = await serve(t);
    const session = { session_hint: { host: "claude-code", session_id: "multi" } };
    const first = await hello(sb, session);
    const second = await hello(sb, session);
    t.after(() => {
      first.conn.close();
      second.conn.close();
    });
    await call(first.conn, "seat.register", { name: "multi" });
    assert.equal(
      errorCode(await second.conn.next((f) => f["id"] === null, 3000)),
      "caller_changed",
    );
  });

  // Fails if the operator replacing a session's seat leaves connections identified by the
  // session (not by credential) on the old instance.
  it("retires a session's connections when the operator takes its seat", async (t) => {
    const { sb } = await serve(t);
    const session = { session_hint: { host: "claude-code", session_id: "ss" } };
    const s = await hello(sb, session);
    await call(s.conn, "seat.register", { name: "swap" });
    const again = await hello(sb, session);
    t.after(() => again.conn.close());
    assert.equal((again.reply["caller"] as Record<string, unknown>)["kind"], "seat");
    const op = await hello(sb);
    t.after(() => op.conn.close());
    assert.equal((await call(op.conn, "seat.register", { name: "swap" }))["ok"], true);
    assert.equal(errorCode(await again.conn.next((f) => f["id"] === null, 3000)), "caller_changed");
  });

  // Fails if a session-registered seat's credential is accepted in another session.
  it("refuses a session seat's credential in another session", async (t) => {
    const { sb } = await serve(t);
    const s = await hello(sb, { session_hint: { host: "claude-code", session_id: "home" } });
    const cred = (
      (await call(s.conn, "seat.register", { name: "home" }))["result"] as Record<string, string>
    )["credential"];
    const ok = await hello(sb, {
      credential: cred,
      session_hint: { host: "claude-code", session_id: "home" },
    });
    t.after(() => ok.conn.close());
    assert.equal(ok.reply["ok"], true, "in its own session");
    const away = await hello(sb, {
      credential: cred,
      session_hint: { host: "claude-code", session_id: "away" },
    });
    assert.equal(errorCode(away.reply), "bad_credential");
  });
});

describe("wiring with the rules and the local configuration", () => {
  // Fails if an invalid local configuration lets sessions register, or blocks the operator
  // (4.15: only sessions' registrations and adapters' claims are refused).
  it("an invalid config.json refuses sessions' registrations, not the operator's", async (t) => {
    const { sb } = await serve(t, { configInvalid: () => true });
    const sess = await hello(sb, { session_hint: { host: "claude-code", session_id: "c" } });
    t.after(() => sess.conn.close());
    const r = await call(sess.conn, "seat.register", { name: "s" });
    assert.equal(errorCode(r), "not_allowed");
    assert.match(String((r["error"] as Record<string, unknown>)["message"]), /config\.json/);
    const op = await hello(sb);
    t.after(() => op.conn.close());
    assert.equal((await call(op.conn, "seat.register", { name: "o" }))["ok"], true);
  });

  // Fails if the seats declared in config.json do not reach the seat directory the callers
  // consult: a declared seat is the launcher's, so nobody registers it (4.2, 4.15).
  it("a seat declared in config.json cannot be registered, by the operator either", async (t) => {
    const declared = {
      line: "default",
      name: "dev",
      kind: "claude-code",
      run: "always",
      start: { argv: ["claude"], cwd: "/srv" },
    };
    const { sb } = await serveWithFiles(t, { "config.json": { version: 1, seats: [declared] } });
    const op = await hello(sb);
    t.after(() => op.conn.close());
    const r = await call(op.conn, "seat.register", { name: "dev" });
    assert.equal(errorCode(r), "not_allowed");
    assert.match(String((r["error"] as Record<string, unknown>)["message"]), /declared/);
    assert.equal((await call(op.conn, "seat.register", { name: "other" }))["ok"], true);
  });

  // Fails if an invalid config.json at startup is not what decides configInvalid in the wired
  // process, or if it blocks the operator too (4.15).
  it("config.json invalid at startup: a session's registration is refused, the operator's is not", async (t) => {
    const { sb } = await serveWithFiles(
      t,
      { "config.json": '{"version": 1, "seats": [}' },
      { snapshots: table({ 400: [1, "x", EUID + 1] }) },
    );
    const sess = await hello(sb, {
      pid: 400,
      session_hint: { host: "claude-code", session_id: "c" },
    });
    t.after(() => sess.conn.close());
    assert.equal((sess.reply["caller"] as Record<string, unknown>)["kind"], "unclaimed");
    const r = await call(sess.conn, "seat.register", { name: "s" });
    assert.equal(errorCode(r), "not_allowed");
    assert.match(String((r["error"] as Record<string, unknown>)["message"]), /config\.json/);
    const op = await hello(sb);
    t.after(() => op.conn.close());
    assert.equal((await call(op.conn, "seat.register", { name: "o" }))["ok"], true);
  });

  // Fails if the local process does not apply the rules file to names and sources (the
  // NamePolicy of the rules store, wired in runLocalProcess).
  it("the local process applies the rules file to registration", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    writeFileSync(
      join(sb.home, "lines", "default", "rules.json"),
      JSON.stringify({
        version: 1,
        names: ["allowed"],
        sources: { github: { publish: ["t.github.acme.>"] } },
      }),
      { mode: 0o600 },
    );
    await sb.hello();
    const client = await connect(sb.home, { autospawn: false });
    t.after(() => client.close());
    await assert.rejects(client.request("seat.register", { name: "other" }), (e: unknown) => {
      return e instanceof RequestError && e.code === "not_allowed";
    });
    const seat = (await client.request("seat.register", { name: "allowed" })) as Record<
      string,
      string
    >;
    assert.equal(seat["seat"], "allowed");
    const source = (await client.request("source.register", { name: "github" })) as Record<
      string,
      string
    >;
    assert.match(source["credential"] ?? "", /^bt1\./);
    await assert.rejects(client.request("seat.register", { name: "github" }), (e: unknown) => {
      return e instanceof RequestError && e.code === "not_allowed";
    });
  });
});

describe("the current line (4.13, 4.14 line.use)", () => {
  /** Sends `op` on a new connection with these hello fields; the reply. */
  async function ask(sb: Sandbox, fields: Record<string, unknown>, op: string, params = {}) {
    const { conn, reply } = await hello(sb, fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    const r = await conn.request(op, params);
    conn.close();
    return r;
  }

  // Fails if line.use does not set where an operator's hello without a line goes (kept in the
  // store, so across a restart), an operator naming a line is not on it, an unclaimed session
  // without a line is not still on default, line.use takes a bad name, or refuses a session.
  it("an operator without a line is on it; an unclaimed session stays on default", async (t) => {
    // 400: another user's process (cannot be checked); 300: inside a host session here.
    const { sb, local } = await serve(t, {
      snapshots: table({ 400: [1, "x", EUID + 1], 300: [200, "s300"], 200: [1, "s200"] }),
      hostSessions: hosts([{ host: "claude-code", sessionId: "s", pid: 200, claimed: null }]),
    });
    assert.deepEqual(await callerOf(sb), { kind: "operator", line: "default" }, "never set");
    assert.equal((await ask(sb, {}, "line.use", { line: "proj" }))["ok"], true);
    assert.deepEqual(await callerOf(sb), { kind: "operator", line: "proj" });
    assert.deepEqual(await callerOf(sb, { line: "other" }), { kind: "operator", line: "other" });
    assert.deepEqual(await callerOf(sb, { pid: 400 }), { kind: "unclaimed", line: "default" });
    assert.deepEqual(
      await callerOf(sb, { pid: 300 }),
      { kind: "unclaimed", line: "default" },
      "a session's registration is not moved by the current line",
    );
    assert.equal(local.store?.currentLine(), "proj", "kept in the store");
    const status = (await ask(sb, {}, "local.status"))["result"] as Record<string, unknown>;
    assert.equal(status["current_line"], "proj");
    assert.equal(errorCode(await ask(sb, {}, "line.use", { line: "Bad Name" })), "bad_request");
    // A setup command (4.13 "接入命令"): a session may set it too.
    assert.equal((await ask(sb, { pid: 300 }, "line.use", { line: "x" }))["ok"], true);
    // Not one that nothing tells to be a session.
    assert.equal(errorCode(await ask(sb, { pid: 400 }, "line.use", { line: "y" })), "not_allowed");
    assert.equal(local.store?.currentLine(), "x");
  });
});

// 4.2 "替 Agent 调用的程序" (decision 0056): what `batolin mcp` says of itself in hello.
describe("a program that calls for an agent", () => {
  const START = "Wed 25 Nov 15:46:35 2026";
  /** pid → [ppid, exe and arguments]; init above them all. */
  const running = (rows: Record<number, [number, string]>) =>
    table(
      Object.fromEntries(
        Object.entries(rows).map(([pid, [ppid, what]]) => [pid, [ppid, `${START} ${what}`]]),
      ),
    );
  const AGENT = { client: { kind: "mcp", agent: true } };
  const MCP = "node node /opt/lib/node_modules/@fluxvita/batolin/bin/batolin mcp";
  const claude = (pid: number, claimed: HostSession["claimed"] = null): HostSession => ({
    ...{ host: "claude-code", sessionId: "s-1", pid, name: null, claimed },
  });

  // Fails if a server its host runs apart from the session is a person's own command: it could
  // then declare seats and change rules.
  it("with no session above it: an unclaimed session, never the operator", async (t) => {
    const { sb } = await serve(t, {
      snapshots: running({ 10: [5, MCP], 5: [1, "launcher launcher"] }),
    });
    const { conn, reply } = await hello(sb, { ...AGENT, pid: 10 });
    assert.deepEqual(
      [reply["caller"], reply["agent"]],
      [...[{ kind: "unclaimed", line: "default" }, true]],
    );
    // It is said that the session is not known.
    assert.ok(Array.isArray(reply["lines"]));
    conn.close();
    // The same process without that word is a person's, and is not told of it.
    const plain = await hello(sb, { client: { kind: "cli" }, pid: 10 });
    assert.equal((plain.reply["caller"] as { kind: string }).kind, "operator");
    assert.equal("agent" in plain.reply, false);
    plain.conn.close();
  });

  // Fails if a host batolin does not know, opened from a seat's session, sends as that seat.
  it("past what only starts it, and past nothing else", async (t) => {
    const seat = { line: "default", seat: "dev", instance: "1.1" };
    const kind = async (between: string) => {
      const { sb } = await serve(t, {
        snapshots: running({ 10: [9, MCP], 9: [5, between], 5: [1, "claude claude"] }),
        hostSessions: hosts([claude(5, seat)]),
      });
      const who = (await callerOf(sb, { ...AGENT, pid: 10 })) as { kind: string };
      const cli = (await callerOf(sb, { client: { kind: "cli" }, pid: 10 })) as { kind: string };
      assert.equal(cli.kind, "seat", "a command run there is the session's, whatever is between");
      return who.kind;
    };
    for (const between of ["sh sh -c batolin mcp", "zsh -zsh", "env env A=b batolin mcp"])
      assert.equal(await kind(between), "seat", between);
    assert.equal(await kind("npm npm exec batolin mcp"), "seat");
    for (const between of ["otherhost otherhost", "node node /opt/other/cli.js", "make make x"])
      assert.equal(await kind(between), "unclaimed", between);
  });

  // Fails if what an outer session's environment says makes it that session.
  it("no marker counts, and a credential is refused", async (t) => {
    const { sb } = await serve(t, {
      snapshots: running({ 10: [1, MCP] }),
      hostSessions: hosts([claude(77, { line: "default", seat: "dev", instance: "1.1" })]),
    });
    const hint = { host: "claude-code", session_id: "s-1" };
    const who = await callerOf(sb, { ...AGENT, pid: 10, session_hint: hint });
    assert.deepEqual(who, { kind: "unclaimed", line: "default" });
    for (const fields of [
      { ...AGENT, credential: "x" },
      { client: { kind: "adapter", agent: true } },
      { client: { kind: "mcp", agent: "yes" } },
    ]) {
      const { conn, reply } = await hello(sb, fields);
      assert.equal(errorCode(reply), "bad_request");
      conn.close();
    }
  });

  it("which processes only start another", () => {
    const is = (exe: string, args: string) => startsTheTool({ exe, args });
    for (const [exe, args] of [
      ["bash", "bash -lc batolin mcp"],
      ["-zsh", "-zsh"],
      ["env", "/usr/bin/env node x"],
      ["node", "node /a/b/bin/btl mcp"],
      ["node", "node /repo/packages/local/src/cli/main.ts mcp"],
      ["node", "node /opt/lib/node_modules/@fluxvita/batolin/dist/cli/main.js mcp"],
      ["zsh", "/bin/zsh -l"],
      ["bash", "bash /opt/lib/bin/batolin mcp"],
      ["node", "node /opt/lib/node_modules/npm/bin/npx-cli.js -y @fluxvita/batolin mcp"],
      ["npm exec @fluxvi", "npm exec @fluxvita/batolin mcp"],
    ] as const)
      assert.ok(is(exe, args), args);
    for (const [exe, args] of [
      ["node", "node /opt/host/main.js /a/bin/batolin"],
      ["node", "node /opt/homebrew/lib/node_modules/other-agent/dist/cli/main.js"],
      ["node", "node /Users/alice/other-agent/src/cli/main.ts chat"],
      ["bash", "bash /usr/local/bin/other-agent"],
      ["sh", "/bin/sh -e /usr/local/bin/other-agent chat"],
      ["node", "node"],
      ["python3", "python3 -m host"],
      ["bashful", "bashful"],
      ["npm run dev", "npm run dev"],
    ] as const)
      assert.ok(!is(exe, args), args);
  });
});
