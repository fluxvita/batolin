// What a session named for a seat that it is not says when it is opened again (4.13, #866): the
// words, the hook that has them, and all of it from a real local process and the hook's own command.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { runAntigravityHook } from "../src/adapters/antigravity/hook.ts";
import { type Reply, runHook } from "../src/adapters/claude-code/hook/run.ts";
import { clientExchange } from "../src/adapters/claude-code/wire.ts";
import { wasSeatSaid } from "../src/cli/commands/hook.ts";
import { keepLanguage, languageForTests } from "../src/cli/language.ts";
import {
  readWasSeat,
  wasSeatForPerson,
  wasSeatForSession,
  wasSeatInWindow,
} from "../src/cli/was-seat.ts";
import type { WasSeat } from "../src/local/was-seat.ts";
import { Sandbox } from "./helpers.ts";
import { sessionsRig } from "./sessions-rig.ts";
import { ok } from "./world.ts";

process.env["TZ"] = "UTC";
const was = (over: Partial<WasSeat> = {}): WasSeat => ({
  ...{ line: "team", seat: "dev", reason: "left", at: "2026-12-26T10:00:00.000Z" },
  ...{ held: false, waiting: 0, asked_no_more: false },
  ...over,
});
const EN =
  "this session is named team:dev, but it is no seat, so it gets no messages and can send none. ";
const ZH =
  "batolin（12 月 26 日 18:52）：这个会话叫 team:dev，但它不是席位，收不到消息，也发不出。";
const NOW = Date.parse("2026-12-26T18:52:30.000Z");
const JOIN = "Join batolin's line team as dev.";
const JOIN_ZH = "加入 batolin 的 team 这条 line，当 dev。";

// Fails if one way it comes to that is told as another, or what is given does not bring it back.
test("for the person: each way it comes to that, in both languages", () => {
  const gone = { reason: "unregistered", waiting: null } as const;
  const given = { reason: "rebound" } as const;
  const cases: [Partial<WasSeat>, string, string][] = [
    [
      {},
      `It left the seat on 26 Dec; the seat is still there. To take it again, tell the session: ${JOIN}`,
      `它在 12 月 26 日离开了，席位还在。要坐回去，对它说：${JOIN_ZH}`,
    ],
    [
      { waiting: 1 },
      `It left the seat on 26 Dec; the seat is still there, and 1 message waits for it. To take it again, tell the session: ${JOIN}`,
      `它在 12 月 26 日离开了，席位还在，有 1 条消息在等。要坐回去，对它说：${JOIN_ZH}`,
    ],
    [
      { waiting: 2, at: null },
      `It left the seat; the seat is still there, and 2 messages wait for it. To take it again, tell the session: ${JOIN}`,
      `它离开了，席位还在，有 2 条消息在等。要坐回去，对它说：${JOIN_ZH}`,
    ],
    [
      { held: true },
      `It left the seat on 26 Dec, and another session is that seat. To have it wait for the seat, tell it: ${JOIN}`,
      `它在 12 月 26 日离开了，席位是别的会话的。要它等着接，对它说：${JOIN_ZH}`,
    ],
    [
      gone,
      `The seat was removed on 26 Dec. To make it anew, tell the session: ${JOIN} The messages that waited for it do not come back.`,
      `席位在 12 月 26 日删掉了。要重新建一个，对它说：${JOIN_ZH}以前排队的消息不会回来。`,
    ],
    [
      { ...gone, held: true },
      `The seat was removed on 26 Dec, and another session is that seat. To have it wait for the seat, tell it: ${JOIN}`,
      `席位在 12 月 26 日删掉了，这个席位是别的会话的。要它等着接，对它说：${JOIN_ZH}`,
    ],
    [
      { ...given, held: true },
      `Another session was given the seat on 26 Dec. To have it wait for the seat, tell it: ${JOIN}`,
      `席位在 12 月 26 日给了别的会话。要它等着接，对它说：${JOIN_ZH}`,
    ],
    [
      { reason: "superseded", at: null },
      `Another session had the seat, and the seat is free. To take it again, tell the session: ${JOIN}`,
      `席位给过别的会话，席位空着。要坐回去，对它说：${JOIN_ZH}`,
    ],
  ];
  for (const [over, en, zh] of cases) {
    assert.equal(
      wasSeatForPerson(was(over), "en", NOW),
      `batolin, 26 Dec 18:52: ${EN}${en} If not, tell it so, and later openings do not say this again.`,
    );
    assert.equal(
      wasSeatForPerson(was(over), "zh", NOW),
      `${ZH}${zh}不用的话，对它说「不用」，以后再打开就不再说。`,
    );
  }
});

// Fails if the person's part, which no terminal is there for, is in another language than the one they
// chose, or the session's in any but English.
test("the language: the person's own choice before the system's; the session's is English", (t) => {
  const sb = new Sandbox(t);
  const before = languageForTests.apple;
  t.after(() => {
    if (before === undefined) delete languageForTests.apple;
    else languageForTests.apple = before;
  });
  const said = (system: string, choice: "zh" | "en" | "system") => {
    languageForTests.apple = () => system;
    keepLanguage(sb.home, choice);
    const it = wasSeatSaid({ BATOLIN_HOME: sb.home }, was(), "batolin", NOW);
    assert.ok(it !== null && it !== "quiet");
    assert.match(it.session, /^batolin, as of 26 Dec 18:52: this session is named/);
    return it.person.startsWith("batolin（") ? "zh" : "en";
  };
  assert.equal(said("zh-Hans-CN", "en"), "en");
  assert.equal(said("en-US", "zh"), "zh");
  assert.equal(said("zh-Hans-CN", "system"), "zh");
  assert.equal(said("en-US", "system"), "en");
});

// Fails if a case is told as another in Antigravity's window, if its person's part is not first and in
// their language, or the session's more than one line. BATOLIN_TEST_WRITE=1 writes the samples anew.
test("in Antigravity's window: each way it comes to that, as kept, in both languages", () => {
  const cases: [string, Partial<WasSeat>][] = [
    ["left", {}],
    ["left, one message waits", { waiting: 1 }],
    ["left, two wait, no day known", { waiting: 2, at: null }],
    ["left, another is it", { held: true }],
    ["removed", { reason: "unregistered", waiting: null }],
    ["removed, another is it", { reason: "unregistered", waiting: null, held: true }],
    ["given to another", { reason: "rebound", held: true }],
    ["given to another once, free now", { reason: "superseded", at: null }],
  ];
  for (const language of ["en", "zh"] as const) {
    const all = cases.map(([what, over]) => {
      const said = wasSeatInWindow(was(over), "batolin", language, NOW);
      assert.equal(said.split("\n").length, 2, what);
      return `== ${what}\n${said}\n`;
    });
    const at = new URL(`fixtures/was-seat-window.${language}.txt`, import.meta.url);
    if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(at, all.join("\n"));
    assert.equal(all.join("\n"), readFileSync(at, "utf8"), language);
  }
});

test("for the session: it asks first, with the commands it can run", () => {
  const said = wasSeatForSession(was(), "/opt/b/batolin", NOW);
  assert.equal(
    said,
    `batolin, as of 26 Dec 18:52: ${EN}It left the seat on 26 Dec; the seat is still there. When your user asks for something that needs the seat, say so first and ask: whether to take the seat again. If they say yes, or have asked already for this session to be that seat, run: /opt/b/batolin join team:dev. If they say no, run: /opt/b/batolin leave (you are not told of this again). Do not join by yourself. If it has joined a seat since then, this no longer holds; /opt/b/batolin status tells.`,
  );
  const removed = wasSeatForSession(was({ reason: "unregistered", waiting: null }), "batolin", NOW);
  assert.match(removed, /ask: whether to make the seat anew \(what waited for it is gone\)\./);
  assert.match(
    wasSeatForSession(was({ held: true }), "batolin", NOW),
    /whether to wait for the seat\./,
  );
});

// Fails if the person is told at a start that is kept in the conversation (startup, clear), or not
// at a resume; if the session is not told at each; if either is once its person said no, or when the
// local process says nothing; or if the generic hint, which says that it is the seat, comes with it.
test("the hook: who is told at which start", async () => {
  const start = async (source: string, value: unknown, caller: object = { kind: "unclaimed" }) => {
    const stdin = new PassThrough();
    stdin.end(JSON.stringify({ session_id: "s1", hook_event_name: "SessionStart", source }));
    const out = await runHook({
      event: "SessionStart",
      stdin,
      env: { CLAUDE_CODE_SESSION_ID: "s1" },
      ...{ pid: 1, startedAt: Date.now(), elapsedMs: () => 1 },
      exchange: async (plan) =>
        Object.assign(
          plan.requests.map(() => ({ ok: true as const, result: { moved: [] } })),
          { caller, wasSeat: value },
        ),
      wasSeat: (v) => {
        const w = readWasSeat(v);
        if (w === null) return null;
        return w.asked_no_more
          ? "quiet"
          : { person: "FOR THE PERSON", session: "FOR THE SESSION", window: "" };
      },
    });
    const { systemMessage, hookSpecificOutput } = JSON.parse(out) as {
      systemMessage?: string;
      hookSpecificOutput: { additionalContext: string };
    };
    return { person: systemMessage, session: hookSpecificOutput.additionalContext };
  };
  const guide = "For how to use batolin, run: batolin guide\n";
  const generic = (await start("startup", was())).session;
  assert.match(generic, /batolin status says whether this session is a seat/);
  assert.deepEqual(await start("resume", was()), {
    person: "FOR THE PERSON",
    session: `FOR THE SESSION ${guide}`,
  });
  for (const source of ["clear", "compact"])
    assert.deepEqual(await start(source, was()), {
      person: undefined,
      session: `FOR THE SESSION ${guide}`,
    });
  for (const source of ["startup", "fork"])
    assert.deepEqual(await start(source, was()), { person: undefined, session: generic });
  assert.deepEqual(await start("resume", was({ asked_no_more: true })), {
    person: undefined,
    session: `batolin: ${guide}`,
  });
  for (const none of [null, undefined, { line: "team" }, { ...was(), seat: "a b" }])
    assert.deepEqual(await start("resume", none), { person: undefined, session: generic });
  // It is a seat after all: that alone.
  const seat = { kind: "seat", line: "team", name: "dev" };
  assert.equal((await start("resume", was(), seat)).person, undefined);
});

// Fails if Antigravity's conversation is told without the local process saying that it is time, or at
// a later model call of the turn; if what it is told goes in as anything but one message; or if one
// that is nothing of the sort is asked about.
test("Antigravity: in the first turn its person starts, when it is time", async () => {
  const turn = async (value: unknown, tell: Reply | null, invocationNum = 0) => {
    const ops: string[] = [];
    const stdin = new PassThrough();
    stdin.end(JSON.stringify({ conversationId: "c1", invocationNum }));
    const out = await runAntigravityHook({
      ...{ event: "PreInvocation", stdin, env: { ANTIGRAVITY_CONVERSATION_ID: "c1" } },
      ...{ pid: 1, startedAt: Date.now(), elapsedMs: () => 1 },
      exchange: async (plan) => {
        const replies = plan.requests.map(({ op }): Reply => {
          ops.push(op);
          if (op !== "session.tell_was_seat") return { ok: false, code: "not_allowed" };
          if (tell === null) throw new Error("the connection is gone");
          return tell;
        });
        return Object.assign(replies, { caller: { kind: "unclaimed" }, wasSeat: value });
      },
      wasSeat: (v) => wasSeatSaid({ BATOLIN_LANG: "en" }, v, "batolin", NOW),
    });
    const { injectSteps } = JSON.parse(out) as { injectSteps: { userMessage: string }[] };
    return { ops, said: injectSteps.map((s) => s.userMessage) };
  };
  const yes: Reply = { ok: true, result: { tell: true } };
  const first = await turn(was(), yes);
  assert.deepEqual(first.said, [wasSeatInWindow(was(), "batolin", "en", NOW)]);
  assert.deepEqual(first.ops, ["seat.report", "inbox.take", "session.tell_was_seat"]);
  // Not time yet; an older local process; one that is gone.
  const no: (Reply | null)[] = [
    { ok: true, result: { tell: false } },
    { ok: true, result: null },
    { ok: false, code: "unknown_op" },
    null,
  ];
  for (const reply of no) assert.deepEqual((await turn(was(), reply)).said, []);
  assert.deepEqual(await turn(was(), yes, 1), { ops: [], said: [] });
  for (const value of [null, was({ asked_no_more: true })]) {
    const { ops, said } = await turn(value, yes);
    assert.deepEqual([ops, said], [["seat.report", "inbox.take"], []]);
  }
});

// From a real local process, with the hook's own connection and words. Fails if a session only closed
// and opened again is told anything but that it is its seat; if one that left, was removed or was
// given away is not told so, in the person's language; if it is after its person said no, or once it
// is the seat again.
test("opened again: only closed, left, removed, given away, and a no", async (t) => {
  const s = await sessionsRig(t);
  const a = { ...s.sessions.a, name: "team:dev" };
  const opened = async (lang = "en") => {
    await s.only();
    await s.list(a, s.sessions.b);
    const env = { BATOLIN_HOME: s.sb.home, CLAUDE_CODE_SESSION_ID: "a", BATOLIN_LANG: lang };
    const stdin = new PassThrough();
    const input = { session_id: "a", hook_event_name: "SessionStart", source: "resume" };
    stdin.end(JSON.stringify(input));
    const out = await runHook({
      ...{ event: "SessionStart", stdin, env, pid: process.pid },
      ...{ startedAt: Date.now(), elapsedMs: () => 0 },
      exchange: clientExchange({ env }),
      wasSeat: (value) => wasSeatSaid(env, value, "batolin"),
    });
    const said = JSON.parse(out) as {
      systemMessage?: string;
      hookSpecificOutput: { additionalContext: string };
    };
    return [said.systemMessage ?? "", said.hookSpecificOutput.additionalContext] as const;
  };
  ok(await s.join("a", "team:dev"));
  const [none, itsSeat] = await opened();
  assert.equal(none, "", "only closed: nothing is said");
  // As ever: its seat is told it by the notice that it is that again.
  assert.match(itsSeat, /^batolin: batolin status says whether this session is a seat/);
  assert.equal(s.held("team:dev"), "a");

  const no = async () => assert.match((await s.cli(["leave"])).stdout, /is not asked again/);
  const quiet = async (why: string) => {
    const [person, session] = await opened();
    assert.deepEqual(
      [person, session],
      ["", "batolin: For how to use batolin, run: batolin guide\n"],
      why,
    );
  };
  ok(await s.from("a", "session.leave"));
  ok(await s.from("terminal", "msg.publish", { subject: "seat.dev", body: "x" }, { line: "team" }));
  const [left, asks] = await opened();
  assert.match(
    left,
    /^batolin, \d+ [A-Z][a-z]+ \d\d:\d\d: this session is named team:dev, but it is no seat,/,
  );
  assert.match(left, /It left the seat on .*, and 1 message waits for it\. To take it again/);
  assert.match(asks, /whether to take the seat again.*batolin join team:dev.*batolin leave/);
  assert.match(
    (await opened("zh"))[0],
    /它在 \d+ 月 \d+ 日离开了，席位还在，有 1 条消息在等。要坐回去/,
  );
  assert.match((await opened())[0], /It left/, "each time it is opened, until its person answers");
  await no();
  await quiet("said no");

  ok(await s.join("a", "team:dev"));
  // It stays in its context that it was none: not said again to one that is the seat again.
  const [again, context] = await opened();
  assert.equal(again, "", "the seat again");
  assert.doesNotMatch(context, /it is no seat|asks? .* seat again/);
  ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
  const [removed, anew] = await opened();
  assert.match(removed, /The seat was removed on .*\. To make it anew, tell the session: Join/);
  assert.match(anew, /whether to make the seat anew/, "the no before was to something else");

  ok(await s.join("a", "team:dev"));
  ok(await s.from("terminal", "seat.rebind", { seat: "dev", session_id: "b" }, { line: "team" }));
  const [given, waits] = await opened();
  assert.match(given, /Another session was given the seat on .*\. To have it wait for the seat/);
  assert.match(waits, /whether to wait for the seat/);
  assert.equal(`${given}${waits}`.includes("\u001b"), false);
});

// The same local process, by Antigravity's hook as it asks it. Fails if a conversation is told more than
// once a day, or not again once it is out of its seat anew.
test("Antigravity's hook with a real local process: once, and again when it left again", async (t) => {
  const s = await sessionsRig(t);
  const a = { ...s.sessions.a, name: "team:dev" };
  await s.list(a, s.sessions.b);
  const base = { BATOLIN_HOME: s.sb.home, ANTIGRAVITY_CONVERSATION_ID: "a" };
  const turn = async (lang = "en") => {
    const env = { ...base, BATOLIN_LANG: lang };
    const stdin = new PassThrough();
    stdin.end(JSON.stringify({ conversationId: "a", invocationNum: 0 }));
    // The rig's sessions are Claude Code's: told apart by their processes here.
    const exchange = clientExchange({ env });
    const out = await runAntigravityHook({
      ...{ event: "PreInvocation", stdin, env, pid: process.pid },
      ...{ startedAt: Date.now(), elapsedMs: () => 0 },
      exchange: ({ hello, requests }, ms) => {
        const { session_hint: _, ...rest } = hello;
        return exchange({ hello: rest, requests }, ms);
      },
      wasSeat: (value) => wasSeatSaid(env, value, "batolin"),
    });
    const { injectSteps } = JSON.parse(out) as { injectSteps: { userMessage: string }[] };
    return injectSteps.map((x) => x.userMessage).join("");
  };
  ok(await s.join("a", "team:dev"));
  assert.doesNotMatch(await turn(), /it is no seat/);
  ok(await s.from("a", "session.leave"));
  assert.match(await turn(), /It left the seat on .*\n.*batolin join team:dev/);
  assert.equal(await turn(), "", "the same day");
  ok(await s.join("a", "team:dev"));
  ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
  assert.match(await turn("zh"), /^batolin（.*不是席位。席位在 .*删掉了。.*\n\(For the agent: /);
  assert.equal(await turn(), "");
});
