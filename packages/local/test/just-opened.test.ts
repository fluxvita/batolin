// A session just opened, whose host takes what is pushed to it before it can get into the
// conversation, and drops it (#1154): what waited for it, and what it is told.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import { queuePage } from "../src/cli/commands/queue.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { localParts } from "../src/local/process.ts";
import { OPENING_MS } from "../src/local/store/begun.ts";
import type { Store } from "../src/local/store/store.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  STAND_IN_PID,
  sleep,
  testDeclaration,
  until,
} from "./helpers.ts";
import { sessionsRig } from "./sessions-rig.ts";
import { ok } from "./world.ts";

assertNotRoot();

type Entry = Parameters<typeof queuePage>[0][number];
const ENV = { CLAUDE_CONFIG_DIR: "" };
const CAPS: Capabilities = { push: ["now"], take: [], confirms: false };

/**
 * A host of a version that takes only `now`, with one seat in a session of it. What is pushed
 * before the session's first prompt is lost, as it was seen to be.
 */
async function rig(t: TestContext, takesAfterMs: number | null = null) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "default"), { recursive: true, mode: 0o700 });
  const start = async () => {
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    (local.store as Store).begun.takesAfterMs = takesAfterMs;
    await local.start(identity(sb.home));
    return { local, store: local.store as Store };
  };
  const s = { entered: [] as string[], lost: [] as string[], ...(await start()) };
  const connect = async (fields: Record<string, unknown> = {}) => {
    const c = await sb.raw();
    t.after(() => c.close());
    await c.hello(fields);
    return c;
  };
  s.store.identities.newInstance("default", "orch", "operator", DEFAULT_SEAT_CAPABILITIES, {
    ...{ host: null, sessionId: null, hostPid: null, hostStart: null },
  });
  const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
  let takes = false;
  let seq = Date.now();
  let now = { id: "", pid: 0, instance: null as unknown };
  let a: RawConn;
  const attach = async () => {
    a = await connect({
      client: { kind: "adapter", version: "1" },
      adapter: testDeclaration("claude-code", { default_capabilities: CAPS }),
    });
    let part = "";
    a.socket.on("data", (chunk: string) => {
      const lines = (part + chunk).split("\n");
      part = lines.pop() ?? "";
      for (const l of lines) {
        const f = JSON.parse(l) as Record<string, unknown>;
        if (f["event"] === "deliver") (takes ? s.entered : s.lost).push(String(f["text"]));
      }
    });
    ok(await a.request("adapter.attach"));
  };
  await attach();
  const list = async () => {
    const it = { session_id: now.id, pid: now.pid, host_env: ENV, status: "idle", state: null };
    const sessions = now.id === "" ? [] : [{ ...it, name: "default:dev" }];
    ok(await a.request("adapter.sessions", { listed: [ENV], sessions }));
  };
  const report = async (status: "idle" | "busy") =>
    ok(
      await a.request("seat.report", {
        ...{ seq: ++seq, line: "default", seat: "dev", instance: now.instance },
        observed: { host_status: status, host_state: status },
      }),
    );
  const open = async (id: string, pid: number) => {
    takes = false;
    now = { id, pid, instance: null };
    await list();
    const claimed = ok(
      await a.request("adapter.claim", {
        ...{ line: "default", seat: "dev", session_id: id, pid, host_env: ENV },
        capabilities: { push: ["now"], confirms: false },
      }),
    );
    now.instance = claimed["instance"];
    await report("idle");
  };
  const close = async () => {
    now = { id: "", pid: 0, instance: null };
    await list();
    await list();
  };
  /** Somebody writes in the session: its hook, if it has one, takes what goes in with that. */
  const prompt = async (hook = true) => {
    takes = true;
    if (hook) {
      const h = await connect({
        client: { kind: "hook", version: "1" },
        session_hint: { host: "claude-code", session_id: now.id },
      });
      const more = { observed: { turn: "start" }, capabilities: { take: ["passive"] } };
      ok(await h.request("seat.report", { seq: ++seq, ...more }));
      s.entered.push(JSON.stringify(ok(await h.request("inbox.take", { at: "turn_start" }))));
      h.close();
    }
    await report("busy");
  };
  /** From now on the host puts what it takes into the conversation, though nobody wrote there. */
  const ready = () => {
    takes = true;
  };
  const send = async (body: string, deliver = "turn") => {
    const orch = await connect({ credential });
    const r = ok(await orch.request("msg.publish", { subject: "seat.dev", body, deliver }));
    orch.close();
    return r["id"] as string;
  };
  /** As if the seat's session had come to it that long before. */
  const openedAgo = (ms: number) =>
    (s.store as unknown as { db: DatabaseSync }).db
      .prepare("UPDATE instances SET created = ? WHERE seat = 'dev' AND ended IS NULL")
      .run(new Date(Date.now() - ms).toISOString());
  const has = (body: string) => s.entered.filter((e) => e.includes(body)).length;
  const restart = async () => {
    await s.local.stop();
    Object.assign(s, await start());
    await attach();
    await list();
    await report("idle");
  };
  return Object.assign(s, {
    open,
    close,
    prompt,
    report,
    send,
    has,
    ready,
    connect,
    restart,
    openedAgo,
  });
}
const [PID, NEXT] = [STAND_IN_PID, STAND_IN_PID + 1];

// Fails if what waited for a closed session is pushed the moment it is opened again, by the turns
// it had before: its host takes that and drops it, and nobody is told. Or if it goes in twice.
it("opened again: what waited goes in once, with its first turn; then it is woken", async (t) => {
  const s = await rig(t);
  await s.open("one", PID);
  await s.prompt();
  await s.report("idle");
  await s.close();
  await s.send("while-closed");
  await s.open("one", NEXT);
  await s.send("just-opened");
  await sleep(400);
  assert.deepEqual(s.lost, []);
  await s.prompt();
  await s.report("idle");
  await s.send("while-idle");
  await until(() => s.has("while-idle") === 1);
  assert.deepEqual([s.has("while-closed"), s.has("just-opened"), s.lost], [1, 1, []]);
});

// Fails if a session without a hook, of which nobody tells that a turn began, is never woken; or if
// a host busy with itself as it opens is taken for one that began a turn.
it("without a hook: once its adapter has seen it busy", async (t) => {
  const s = await rig(t);
  await s.open("one", PID);
  await s.send("just-opened");
  // Busy with itself as it opens.
  await s.report("busy");
  await s.report("idle");
  await sleep(400);
  assert.deepEqual(s.lost, []);
  s.openedAgo(OPENING_MS);
  await s.prompt(false);
  await s.report("idle");
  await until(() => s.has("just-opened") === 1);
});

// Fails if a restart of batolin, as an upgrade is one, takes every session that is open for one just
// opened.
it("open all the while batolin starts again: woken as before", async (t) => {
  const s = await rig(t);
  await s.open("one", PID);
  await s.prompt();
  await s.report("idle");
  await s.restart();
  await s.send("after-the-restart");
  await until(() => s.has("after-the-restart") === 1);
});

// Fails if one that goes at once, or is urgent, is pushed as the session opens, where it is lost; if
// it waits for ever where nobody writes there; or if one open for that long already is made to wait.
it("whatever its mode, not before the session takes it; then without anybody writing", async (t) => {
  const s = await rig(t, 600);
  await s.open("one", PID);
  await s.send("goes-now", "now");
  await s.send("may-wake", "turn");
  await sleep(300);
  assert.deepEqual([s.lost, s.entered], [[], []], "nothing pushed yet");
  s.ready();
  await until(() => s.has("goes-now") === 1);
  await s.report("busy");
  await s.report("idle");
  await until(() => s.has("may-wake") === 1);
  assert.deepEqual(s.lost, []);
  await s.report("busy");
  await s.report("idle");
  const at = Date.now();
  await s.send("later", "now");
  await until(() => s.has("later") === 1);
  assert.ok(Date.now() - at < 400, "open for long");
});

// Fails if one opened again is not told that some may not have reached it, or of how many; if those
// its earlier session had not finished are missed, or one that it has read since is among them.
it("opened again: told how many may not have reached it", async (t) => {
  const s = await rig(t, 0); // pushed at once, and lost
  const told = () =>
    s.entered.join("").match(/(?:\d+ messages?) may not have reached this session[^"\\]*/g) ?? [];
  await s.open("one", PID);
  const ids = [await s.send("lost-one", "now"), await s.send("lost-two", "now")];
  await until(() => s.lost.join().includes("lost-two"));
  await s.close();
  await s.open("one", NEXT);
  await s.prompt();
  assert.deepEqual(told(), [
    "2 messages may not have reached this session: batolin queue dev lists them, " +
      "batolin msg get <id> shows one",
  ]);
  const by = s.store.messaging;
  assert.equal(by.unconfirmedOf("default", "dev"), 2);
  by.setStage(ids[0] as string, "dev", "confirmed");
  await s.report("idle");
  await s.close();
  await s.open("one", PID + 2);
  await s.prompt();
  assert.match(told()[1] ?? "", /^1 message may not .* lists it, /);
});

// Fails if a session that joined by its own command, in a turn, is not woken once that is over; or a
// conversation cleared in it; or if either stands once it is closed and opened again (#1154).
it("joined in a turn, and cleared: begun; opened again: not yet", async (t) => {
  const s = await sessionsRig(t);
  s.store.begun.takesAfterMs = null;
  const begun = () => s.store.begun.has("team", "dev");
  ok(await s.join("a", "team:dev"));
  assert.equal(begun(), true);
  const hello = { client: { kind: "hook", version: "1" }, pid: 300 };
  const hook = await s.conn.open({
    ...{ ...hello, session_hint: { host: "claude-code", session_id: "a2" } },
  });
  ok(await hook.request("session.cleared"));
  assert.equal(s.held("team:dev"), "a2");
  assert.equal(begun(), true);
  const cleared = { ...s.sessions.a, session_id: "a2" };
  await s.only(cleared);
  assert.equal(begun(), true);
  await s.only();
  await s.list(cleared);
  assert.equal(s.held("team:dev"), "a2");
  assert.equal(begun(), false);
});

// Fails if a message that does not go is only said to wait, and not for what: some seconds, or
// somebody's words; if one that would not wake the seat at all is said to wait for either; or if it
// is still said once it holds no more. `null` is a host that takes nothing before its first prompt.
for (const [after, waits] of [
  [60_000, "opening"],
  [null, "first_words"],
] as const) {
  it(`what waits says for what: ${waits}`, async (t) => {
    const s = await rig(t, after);
    const op = await s.connect();
    const queue = async () => {
      const r = ok(await op.request("queue.list", { seat: "dev" })) as unknown as Entry[];
      // Not batolin's own, which says which seat it is.
      return r.filter((e) => e.message.from?.kind !== "system");
    };
    const status = async () => {
      const r = ok(await op.request("status.get", { seat: "dev" })) as unknown;
      return JSON.stringify(r).includes('"waits_for":"first_words"');
    };
    await s.open("one", PID);
    await s.send("goes-along", "passive");
    assert.equal(await status(), false, "one that would not wake it waits for nothing");
    await s.send("urgent-one", "now");
    await s.send("may-wake", "turn");
    assert.deepEqual(
      (await queue()).map((e) => e.waits_for),
      [undefined, waits, waits],
    );
    assert.equal(await status(), waits === "first_words");
    const page = (language: "en" | "zh") => queuePage(r, "dev", language);
    const r = await queue();
    const [en, zh] =
      waits === "opening"
        ? [/just been opened: it goes in a moment\n$/, /会话刚打开，马上就送/]
        : [
            /nobody has written in the session since.*first thing written there\n$/,
            /还没有人说过话/,
          ];
    assert.match(page("en"), en);
    assert.match(page("zh"), zh);
    assert.equal(page("en").split("session").length - 1, 1, "said once");
    await s.prompt();
    assert.deepEqual(
      (await queue()).filter((e) => e.waits_for !== undefined),
      [],
    );
    assert.equal(await status(), false);
  });
}
