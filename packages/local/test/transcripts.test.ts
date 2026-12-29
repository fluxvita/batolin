import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { batches, finish, withinTail } from "../src/adapters/transcript.ts";
import { main } from "../src/cli/main.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { Transcripts } from "../src/local/transcripts.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  STAND_IN_PID,
  testDeclaration,
  writeFileSync,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

assertNotRoot();

// A seat's session's own record, read-only (4.14 seat.transcript.follow, adapter.transcript,
// decision record 0036): the local process asks the seat's adapter (transcript.open), passes
// what it hands back to the operator's stream after checking each entry, and tells it to stop.

const ACCOUNT = "CLAUDE_CONFIG_DIR";
const READS = testDeclaration("claude-code", {
  account_env: [ACCOUNT],
  default_capabilities: { push: ["now"], take: [], confirms: false },
  transcript: true,
});
const CLAIM = {
  line: "default",
  seat: "dev",
  session_id: "s1",
  pid: STAND_IN_PID,
  host_env: { [ACCOUNT]: "/acct" },
  capabilities: { push: ["now"], confirms: false },
};

async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
    mode: 0o600,
  });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Record<string, unknown> = {}) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  const adapter = async (declaration: unknown = READS) => {
    const conn = await open({ client: { kind: "adapter", version: "9.9" }, adapter: declaration });
    const attached = await conn.request("adapter.attach");
    assert.equal(attached["ok"], true, JSON.stringify(attached));
    const stream = attached["id"];
    const event = (name: string, ms = 3000) =>
      conn.next((f) => f["stream"] === stream && f["event"] === name, ms).catch(() => null);
    await event("instances");
    return { conn, event };
  };
  return { sb, store, open, adapter };
}

/** The operator's seat.transcript.follow: its reply, and its events by name. */
async function follow(op: RawConn, params: Record<string, unknown>) {
  const reply = await op.request("seat.transcript.follow", params);
  const stream = reply["id"];
  // A frame that does not come is null (a wait that times out fails the assertion, not the test).
  const event = (name: string, ms = 3000) =>
    op.next((f) => f["stream"] === stream && f["event"] === name, ms).catch(() => null);
  return { reply, stream, event };
}

describe("seat.transcript.follow (4.14, 0036)", () => {
  // Fails if the adapter is not asked to read the instance's record (tid, instance, session id,
  // tail), its entries do not reach the operator checked again (kinds, tool only on tool calls,
  // control characters made visible, 2 KiB), synced is not passed on, or closing the stream
  // does not tell the adapter to stop.
  it("asked of the adapter; entries checked and passed; closed: the adapter told", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    ok(await a.conn.request("adapter.claim", CLAIM));
    const op = await s.open();
    const f = await follow(op, { seat: "dev", tail: 3 });
    assert.equal(f.reply["ok"], true, JSON.stringify(f.reply));
    const asked = (await a.event("transcript.open")) ?? {};
    assert.deepEqual(
      [asked["instance"], asked["session_id"], asked["tail"]],
      [String(s.store.identities.seat("default", "dev")?.instance?.instance), "s1", 3],
    );
    const tid = asked["tid"] as string;
    ok(
      await a.conn.request("adapter.transcript", {
        tid,
        entries: [
          { at: "2026-12-19T10:00:00.000Z", kind: "user", text: "hi\u0007there\nnext" },
          { at: null, kind: "tool_call", tool: "Bash", text: "ls" },
          { at: null, kind: "assistant", tool: "Bash", text: "x".repeat(3000) },
          { at: null, kind: "made_up", text: "?" },
        ],
        synced: true,
      }),
    );
    const entries = [];
    for (let i = 0; i < 4; i++) entries.push((await f.event("entry"))?.["entry"]);
    assert.deepEqual(entries[0], {
      at: "2026-12-19T10:00:00.000Z",
      kind: "user",
      text: "hi?there next",
    });
    assert.deepEqual(entries[1], { at: null, kind: "tool_call", text: "ls", tool: "Bash" });
    const long = entries[2] as Record<string, unknown>;
    assert.equal(long["tool"], undefined, "tool only on tool calls and results");
    assert.equal(long["truncated"], true);
    assert.equal(Buffer.byteLength(long["text"] as string), 2048);
    assert.equal((entries[3] as Record<string, unknown>)["kind"], "unknown");
    assert.notEqual(await f.event("synced"), null, "synced passed on");
    ok(await op.request("stream.close", { stream: f.stream }));
    assert.equal((await a.event("transcript.close"))?.["tid"], tid, "the adapter told to stop");
    // Closed: what the adapter still hands back for it is not found.
    assert.equal(
      code(await a.conn.request("adapter.transcript", { tid, entries: [] })),
      "not_found",
    );
  });

  // Fails if what was asked for does not reach the adapter, the caller is not told that it is had,
  // the adapter's text is passed on uncut or with what is not seen, or one of an adapter that knows
  // nothing of it does not come.
  it("line breaks: only for whoever asks; checked again here", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    ok(await a.conn.request("adapter.claim", CLAIM));
    const op = await s.open();
    const text = `# a\r\n\n- b\u001b\u200b\u202e\n${"x\n".repeat(20_000)}`;
    const got = async (params: object) => {
      const f = await follow(op, { seat: "dev", ...params });
      const asked = (await a.event("transcript.open")) ?? {};
      const entries = [
        ...["assistant", "tool_result"].map((kind) => ({ at: null, kind, text })),
        { at: null, kind: "assistant", text: "one line, as an older adapter has it" },
      ];
      ok(await a.conn.request("adapter.transcript", { tid: asked["tid"], entries, synced: true }));
      const texts: string[] = [];
      for (const _ of entries) {
        const { entry } = (await f.event("entry")) as { entry: { text: string } };
        texts.push(entry.text);
      }
      return { result: f.reply["result"], asked: asked["line_breaks"], texts };
    };
    const kept = await got({ line_breaks: true });
    assert.deepEqual([kept.result, kept.asked], [{ line_breaks: true }, true]);
    assert.deepEqual(
      kept.texts.map((x) => [Buffer.byteLength(x), x.slice(0, 11)]),
      [
        [16 * 1024, "# a\n\n- b???"],
        [2048, "# a\n\n- b???"],
        [36, "one line, a"],
      ],
    );
    for (const params of [{}, { line_breaks: false }]) {
      const flat = await got(params);
      assert.deepEqual([flat.result, flat.asked], [{}, undefined], "as before");
      assert.ok(flat.texts.every((x) => Buffer.byteLength(x) <= 2048 && !x.includes("\n")));
      assert.ok(flat.texts[0]?.startsWith("# a  - b??? x x"));
    }
    const bad = { seat: "dev", line_breaks: "yes" };
    assert.equal(code(await op.request("seat.transcript.follow", bad)), "bad_request");
  });

  // Fails if a page that reads slowly loses entries as it opens the longest there is: told `lost`,
  // it would open it again, and lose them again.
  for (const kind of ["assistant", "tool_result"] as const)
    it(`line breaks, 200 long entries (${kind}), a slow reader: none lost, the latest whole`, async (t) => {
      const s = await serve(t);
      const a = await s.adapter();
      ok(await a.conn.request("adapter.claim", CLAIM));
      const op = await s.open();
      ok(await op.request("status.follow"));
      const f = await follow(op, { seat: "dev", tail: 200, line_breaks: true });
      const { tid } = (await a.event("transcript.open")) ?? {};
      // The worst there is: every byte of it takes two on the way.
      const reply = (i: number) =>
        finish({ at: null, kind, text: `${i}\n${'"\n'.repeat(10_000)}` }, true);
      const parts = batches(withinTail(Array.from({ length: 200 }, (_, i) => reply(i))));
      op.socket.pause();
      for (const [i, entries] of parts.entries()) {
        const synced = i === parts.length - 1;
        ok(await a.conn.request("adapter.transcript", { tid, entries, synced }));
      }
      op.socket.resume();
      assert.notEqual(await f.event("synced"), null);
      assert.equal(await f.event("lost", 50), null);
      const texts: string[] = [];
      for (let i = 0; i < 200; i++) {
        const { entry } = (await f.event("entry")) as { entry: { text: string } };
        texts.push(entry.text);
      }
      assert.ok(texts.every((x, i) => x.startsWith(`${i}\n`)));
      assert.equal(texts.at(-1), reply(199).text);
      assert.ok(JSON.stringify(texts[0]).length <= 2048 + 2, "and an older one cut");
    });

  // Fails if a seat with no instance, one whose host's adapter does not read records, a caller
  // that is not an operator, or a tail out of range is not refused with its code.
  it("no_instance, not_available, operators only, tail checked", async (t) => {
    const s = await serve(t);
    const op = await s.open();
    assert.equal(code(await op.request("seat.transcript.follow", { seat: "dev" })), "no_instance");
    const a = await s.adapter(testDeclaration("claude-code", { account_env: [ACCOUNT] }));
    ok(await a.conn.request("adapter.claim", CLAIM));
    const notDeclared = await op.request("seat.transcript.follow", { seat: "dev" });
    assert.equal(code(notDeclared), "not_available", "its adapter declares no transcript");
    assert.equal((notDeclared["error"] as { reason?: unknown })?.reason, "not_declared");
    for (const tail of [0, 201, 1.5, "5"]) {
      assert.equal(
        code(await op.request("seat.transcript.follow", { seat: "dev", tail })),
        "bad_request",
        String(tail),
      );
    }
    const seat = await s.open({
      client: { kind: "test" },
      credential: s.store.identities.issueCredential("seat", "default", "other").credential,
    });
    assert.equal(
      code(await seat.request("seat.transcript.follow", { seat: "dev" })),
      "not_allowed",
      "a seat is not an operator",
    );
  });

  // Fails if an instance known only by its session marker (hostEnv null, not served by the
  // adapter) asks the adapter for its record instead of returning not_available, or fails to
  // follow once handed over to the adapter.
  it("not served by the adapter: not_available without asking; followed once handed over", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    const inst = s.store.identities.newInstance(
      "default",
      "marker",
      "session",
      { push: [], take: [], confirms: false },
      { host: "claude-code", sessionId: "s-unserved", hostPid: null, hostStart: null },
    );
    assert.equal(inst.hostEnv, null);
    const op = await s.open();
    const refused = await op.request("seat.transcript.follow", { seat: "marker" });
    assert.equal(code(refused), "not_available");
    assert.equal((refused["error"] as { reason?: unknown })?.reason, "not_served");
    assert.equal(await a.event("transcript.open", 50), null, "adapter is not asked");

    // No session id on record: `reason: "no_session"`.
    s.store.identities.newInstance(
      "default",
      "nameless",
      "session",
      { push: [], take: [], confirms: false },
      { host: "claude-code", sessionId: null, hostPid: STAND_IN_PID, hostStart: null },
    );
    const noSession = await op.request("seat.transcript.follow", { seat: "nameless" });
    assert.equal(code(noSession), "not_available");
    assert.equal((noSession["error"] as { reason?: unknown })?.reason, "no_session");

    // Once handed to the adapter (`hostEnv` recorded), following opens `transcript.open` normally;
    // when the adapter is offline, `reason` is `"offline"`.
    s.store.identities.handToAdapter(inst.seq, {
      host: "claude-code",
      sessionId: "s-unserved",
      hostPid: STAND_IN_PID,
      hostStart: null,
      defaults: { push: ["now"], confirms: false },
    });
    s.store.identities.setHost(inst.seq, { hostEnv: { [ACCOUNT]: "/acct" } });
    const f = await follow(op, { seat: "marker", tail: 5 });
    assert.equal(f.reply["ok"], true);
    assert.equal((await a.event("transcript.open"))?.["session_id"], "s-unserved");
    a.conn.close();
    await new Promise((r) => setTimeout(r, 30));
    const offline = await op.request("seat.transcript.follow", { seat: "marker" });
    assert.equal(code(offline), "not_available");
    assert.equal((offline["error"] as { reason?: unknown })?.reason, "offline");
  });

  // Fails if the adapter's end (the record gone or unreadable), its going away, or the seat's
  // instance ending does not end the operator's stream with that reason.
  it("ended: by the adapter, its going, the instance ending", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    ok(await a.conn.request("adapter.claim", CLAIM));
    const op = await s.open();
    const first = await follow(op, { seat: "dev" });
    const tid = (await a.event("transcript.open"))?.["tid"];
    ok(await a.conn.request("adapter.transcript", { tid, entries: [], end: { reason: "gone" } }));
    assert.equal((await first.event("end"))?.["reason"], "gone");
    // The instance ends (its session exited): instance_changed.
    const second = await follow(op, { seat: "dev" });
    await a.event("transcript.open");
    const instance = s.store.identities.seat("default", "dev")?.instance?.instance;
    ok(await a.conn.request("adapter.exited", { line: "default", seat: "dev", instance }));
    assert.equal((await second.event("end"))?.["reason"], "instance_changed");
    // The adapter goes: adapter_offline.
    ok(
      await a.conn.request("adapter.claim", { ...CLAIM, session_id: "s2", pid: STAND_IN_PID + 1 }),
    );
    const third = await follow(op, { seat: "dev" });
    await a.event("transcript.open");
    a.conn.close();
    assert.equal((await third.event("end"))?.["reason"], "adapter_offline");
  });

  // Fails if 600 entries handed back at once (an adapter reading a large append in one go) leave
  // the follower waiting with nothing coming and no reason: they must all arrive, or the stream
  // end as unreadable (here: past the 500 an adapter.transcript may carry), the adapter told.
  it("600 entries at once: all of them, or the stream ends unreadable", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    ok(await a.conn.request("adapter.claim", CLAIM));
    const op = await s.open();
    const f = await follow(op, { seat: "dev" });
    const tid = (await a.event("transcript.open"))?.["tid"];
    const entries = Array.from({ length: 600 }, (_, i) => ({
      at: null,
      kind: "user",
      text: `${i}`,
    }));
    const r = await a.conn.request("adapter.transcript", { tid, entries });
    if (r["ok"] === true) {
      for (let i = 0; i < 600; i++) assert.notEqual(await f.event("entry"), null, `entry ${i}`);
    } else {
      assert.equal(code(r), "bad_request");
      assert.equal((await f.event("end"))?.["reason"], "unreadable", "the reason said");
      assert.equal((await a.event("transcript.close"))?.["tid"], tid, "the adapter told");
    }
  });

  // Fails if an adapter may hand entries to a record another host's adapter opened, or an end
  // with a reason outside 4.14's is taken.
  it("adapter.transcript: only its own tid; end's reason checked", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    ok(await a.conn.request("adapter.claim", CLAIM));
    const op = await s.open();
    await follow(op, { seat: "dev" });
    const tid = (await a.event("transcript.open"))?.["tid"];
    const other = await s.adapter(testDeclaration("antigravity", { accounts: "single" }));
    assert.equal(
      code(await other.conn.request("adapter.transcript", { tid, entries: [] })),
      "not_found",
    );
    assert.equal(
      code(await a.conn.request("adapter.transcript", { tid, end: { reason: "bored" } })),
      "bad_request",
    );
  });
});

// Fails if a seat on another device is followed here (its record is that device's) rather than
// refused with not_local, before anything is asked of an adapter.
it("a seat on another device: not_local", () => {
  const asked: string[] = [];
  const t = new Transcripts({
    identities: { seat: () => null, onInstanceEnded: () => () => {} },
    declares: () => true,
    toAdapter: (_host, event) => {
      asked.push(event);
      return true;
    },
    isRemote: (line, seat) => line === "team" && seat === "far",
  });
  const open = t.streams()[0]?.[1].open;
  assert.ok(open);
  const refused = (() => {
    try {
      open(
        {
          caller: { kind: "operator", line: "team" },
          request: { id: "f", op: "seat.transcript.follow", frame: { seat: "far" } },
        } as never,
        {} as never,
      );
      return null;
    } catch (err) {
      return (err as { code?: string }).code;
    }
  })();
  assert.equal(refused, "not_local");
  assert.deepEqual(asked, []);
});

describe("batolin seat show --follow --transcript (4.13, 0036)", () => {
  /** main() with standard output collected, stopped by `abort`. */
  function run(argv: string[], env: NodeJS.ProcessEnv) {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const out: string[] = [];
    const err: string[] = [];
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const stop = new AbortController();
    const code = main(argv, {
      env,
      stdin: Readable.from([]),
      stdout,
      stderr,
      signal: stop.signal,
    });
    return { code, out: () => out.join(""), err: () => err.join(""), abort: () => stop.abort() };
  }

  // Fails if --transcript or --tail is taken without what it goes with, or --tail out of range.
  it("--transcript needs --follow; --tail needs --transcript, 1 to 200", async (t) => {
    const s = await serve(t);
    const env = { BATOLIN_HOME: s.sb.home };
    for (const argv of [
      ["seat", "show", "dev", "--transcript"],
      ["seat", "show", "dev", "--follow", "--tail", "5"],
      ["seat", "show", "dev", "--follow", "--transcript", "--tail", "0"],
      ["seat", "show", "dev", "--follow", "--transcript", "--tail", "201"],
    ]) {
      assert.equal(await run(argv, env).code, 2, argv.join(" "));
    }
  });

  // Fails if the seat's state is not printed, the conversation is not asked with --tail, or its
  // entries are not printed a line each (time, kind, tool, text, a cut said).
  it("the state, then the conversation a line per entry", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    ok(await a.conn.request("adapter.claim", CLAIM));
    const r = run(["seat", "show", "dev", "--follow", "--transcript", "--tail", "2"], {
      BATOLIN_HOME: s.sb.home,
    });
    const asked = (await a.event("transcript.open", 10_000)) ?? {};
    assert.equal(asked["tail"], 2);
    ok(
      await a.conn.request("adapter.transcript", {
        tid: asked["tid"],
        entries: [
          { at: "2026-12-19T10:00:00.000Z", kind: "user", text: "hi" },
          { at: null, kind: "tool_call", tool: "Bash", text: "y".repeat(3000) },
        ],
        synced: true,
      }),
    );
    const deadline = Date.now() + 10_000;
    while (!r.out().includes("now following") && Date.now() < deadline) {
      await new Promise((res) => setTimeout(res, 20));
    }
    r.abort();
    assert.equal(await r.code, 130, r.err());
    const out = r.out();
    assert.match(out, /^seat: dev$/m);
    assert.match(out, /^10:00:00 user: hi$/m);
    assert.match(out, /^--:--:-- tool_call Bash: y+ \[cut\]$/m);
  });
});
