// batolin's dsh plugin (adapters/dsh/plugin-files.ts) as dsh would load it, against the adapter's
// channel (plugin-channel.ts): the files are written to a temporary directory with a stand-in
// for @deepseek-ai/dsh-llm, and run with a fake dsh context. dsh is never run.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  type ChannelOptions,
  PluginChannel,
  type PluginPublish,
  type PublishAnswer,
} from "../src/adapters/dsh/plugin-channel.ts";
import { PLUGIN_PACKAGE, pluginFiles } from "../src/adapters/dsh/plugin-files.ts";

/** What a tool has the UI show (dsh's generic card). */
interface Card {
  card: string;
  title: string;
  content?: { type: string; text: string }[];
}

/** A tool as the plugin defines it (the stand-in defineTool returns it as given). */
interface Tool {
  name: string;
  timeoutMs?: number;
  presentCall: (args: unknown) => Card;
  presentResult: (args: unknown, result: unknown) => Card;
  output: {
    render: (args: unknown, value: unknown) => { type: string; text: string }[];
    presentationMeta: (args: unknown, value: unknown) => Record<string, unknown>;
  };
  execute: (
    args: Record<string, unknown>,
    exec?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
}

const S1 = "session-0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";

async function until(pred: () => boolean, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 2));
  }
}

interface FakeAgent {
  status: string;
  // As dsh 0.3.0-rc.5 has it: the directory in the header, nowhere else.
  session: { id: string; header: { cwd: string } };
  sent: { how: string; message: { source: { kind: string }; content: unknown } }[];
  steer(m: never): void;
  followup(m: never): void;
}

function agent(id: string, status = "idle"): FakeAgent {
  const a: FakeAgent = {
    status,
    session: { id, header: { cwd: "/work" } },
    sent: [],
    steer: (m) => a.sent.push({ how: "steer", message: m }),
    followup: (m) => a.sent.push({ how: "followup", message: m }),
  };
  return a;
}

async function setup(
  t: TestContext,
  o: {
    version?: string;
    flushError?: string;
    onPublish?: ChannelOptions["onPublish"];
    agents?: Map<string, unknown>;
    toolTimeoutMs?: number;
    isAccount?: ChannelOptions["isAccount"];
    /** dsh's defineTool refuses the tool (a dsh the tool's definition does not suit). */
    defineToolThrows?: string;
    /** The tools dsh offers an agent (its registry's getAll); not given: a dsh without it. */
    offered?: (agent: unknown) => { name: string }[];
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "bl-dplg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkg = join(dir, "plugin");
  mkdirSync(join(pkg, "node_modules", "@deepseek-ai", "dsh-llm"), { recursive: true });
  mkdirSync(join(pkg, "node_modules", "@deepseek-ai", "dsh-tools"), { recursive: true });
  // A stand-in for dsh's defineTool: the definition as given.
  writeFileSync(
    join(pkg, "node_modules", "@deepseek-ai", "dsh-tools", "package.json"),
    JSON.stringify({ name: "@deepseek-ai/dsh-tools", type: "module", main: "index.js" }),
  );
  writeFileSync(
    join(pkg, "node_modules", "@deepseek-ai", "dsh-tools", "index.js"),
    o.defineToolThrows === undefined
      ? "export function defineTool(d) { return d; }\n"
      : `export function defineTool() { throw new Error(${JSON.stringify(o.defineToolThrows)}); }\n`,
  );
  for (const [name, text] of Object.entries(pluginFiles(o.version ?? "0.3.0"))) {
    writeFileSync(join(pkg, name), text);
  }
  // A stand-in for dsh's message constructor: what it was given, plus an id.
  writeFileSync(
    join(pkg, "node_modules", "@deepseek-ai", "dsh-llm", "package.json"),
    JSON.stringify({ name: "@deepseek-ai/dsh-llm", type: "module", main: "index.js" }),
  );
  writeFileSync(
    join(pkg, "node_modules", "@deepseek-ai", "dsh-llm", "index.js"),
    "let n = 0; export function createUserMessage(input) { n += 1; return { id: 'm' + n, role: 'user', ...input }; }\n",
  );
  const socketPath = join(dir, "dsh-plugin.sock");
  const logs: string[] = [];
  const channel = new PluginChannel({
    path: socketPath,
    version: "0.3.0",
    log: (l) => logs.push(l),
    isAccount: o.isAccount ?? (() => true),
    ...(o.onPublish === undefined ? {} : { onPublish: o.onPublish }),
  });
  const handlers = new Map<string, ((...a: unknown[]) => void)[]>();
  const flushed: string[] = [];
  const tools: Tool[] = [];
  let unregistered = 0;
  const ctx = {
    on: (name: string, fn: (...a: unknown[]) => void) => {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
    },
    get: (name: string) => {
      if (name === "sessionTitle") return { get: () => ({ title: "default:review" }) };
      if (name === "tools") {
        return {
          ...(o.offered === undefined ? {} : { getAll: o.offered }),
          register: (tool: Tool) => {
            tools.push(tool);
            return () => {
              unregistered += 1;
            };
          },
        };
      }
      if (name === "agents") {
        return {
          get: (id: string) => o.agents?.get(id),
          list: () => [...(o.agents?.values() ?? [])],
        };
      }
      if (name === "sessions") {
        return {
          flush: async (s: { id: string }) => {
            if (o.flushError) throw new Error(o.flushError);
            flushed.push(s.id);
          },
        };
      }
      return undefined;
    },
  };
  const emit = (name: string, ...args: unknown[]) => {
    for (const fn of handlers.get(name) ?? []) fn(...args);
  };
  const mod = (await import(pathToFileURL(join(pkg, "index.js")).href)) as {
    apply: (ctx: unknown, config: unknown) => void;
    SOURCE: string;
    name: string;
  };
  t.after(() => {
    emit("dispose");
    channel.close();
  });
  const start = () =>
    mod.apply(ctx, {
      socketPath,
      env: { DSH_HOME: "/h/dsh" },
      profile: "web",
      retryMs: 20,
      ...(o.toolTimeoutMs === undefined ? {} : { toolTimeoutMs: o.toolTimeoutMs }),
    });
  return {
    channel,
    start,
    emit,
    flushed,
    mod,
    pkg,
    tools,
    logs,
    unregistered: () => unregistered,
  };
}

test("the files: a bundle patch inserting the plugin, dsh 0.3 engines, batolin's version", () => {
  const files = pluginFiles("0.3.1");
  const pkg = JSON.parse(files["package.json"] ?? "{}") as Record<string, unknown>;
  assert.equal(pkg["name"], PLUGIN_PACKAGE);
  assert.equal(pkg["version"], "0.3.1");
  assert.deepEqual(pkg["dsh"], { bundle: { patch: "./cordis.patch.yml" } });
  // dsh 0.3's prereleases included: npm's latest is 0.3.0-rc.4, and a plain >=0.3.0 is refused.
  assert.deepEqual(pkg["engines"], { dsh: ">=0.3.0-0 <0.4.0" });
  assert.match(
    files["cordis.patch.yml"] ?? "",
    /- insert:\n {4}- id: batolin\n {6}name: 'batolin-dsh-plugin'/,
  );
});

test("it connects (retrying until the adapter listens), says hello, and reports its sessions", async (t) => {
  const s = await setup(t);
  s.start();
  s.emit("agent/created", { agent: agent(S1, "running") });
  await new Promise((r) => setTimeout(r, 50));
  await s.channel.listen();
  await until(() => s.channel.sessions().size === 1);
  const [only] = [...s.channel.sessions().values()];
  assert.deepEqual(only, {
    dshHome: "/h/dsh",
    sessionId: S1,
    title: "default:review",
    status: "running",
    cwd: "/work",
    tool: null,
  });
});

test("now steers a running session, turn follows up; flushed; every message from plugin:batolin", async (t) => {
  const s = await setup(t);
  await s.channel.listen();
  s.start();
  const a = agent(S1, "running");
  s.emit("agent/created", { agent: a });
  await until(() => s.channel.sessions().size === 1);
  assert.deepEqual(await s.channel.deliver("/h/dsh", S1, "now", "batch one"), {
    ok: true,
    error: null,
  });
  assert.deepEqual(await s.channel.deliver("/h/dsh", S1, "turn", "batch two"), {
    ok: true,
    error: null,
  });
  a.status = "idle";
  assert.deepEqual(await s.channel.deliver("/h/dsh", S1, "now", "batch three"), {
    ok: true,
    error: null,
  });
  assert.deepEqual(
    a.sent.map((x) => x.how),
    ["steer", "followup", "followup"],
    "idle: woken by followup",
  );
  assert.deepEqual(s.flushed, [S1, S1, S1]);
  // The guardrail: never the bare kind "plugin".
  assert.equal(s.mod.SOURCE, "plugin:batolin");
  assert.ok(a.sent.every((x) => x.message.source.kind === "plugin:batolin"));
  assert.deepEqual(a.sent[0]?.message.content, [{ type: "text", text: "batch one" }]);
  assert.deepEqual(a.sent[0]?.message.source, { kind: "plugin:batolin" }, "nothing to show");
});

// Fails if a batch with something to show a person is not in the shape dsh-tui draws (form relay,
// a transcript with its text), any of that is in what the model gets, a field is left undefined
// (dsh refuses the message), or a batch with nothing to show gets the shape.
test("what a person is shown goes in the source, never in what the model gets", async (t) => {
  const s = await setup(t);
  await s.channel.listen();
  s.start();
  const a = agent(S1);
  s.emit("agent/created", { agent: a });
  await until(() => s.channel.sessions().size === 1);
  const shown = { sender: "orch", session: "default:orch", text: "re: your AB12\nfor the person" };
  await s.channel.deliver("/h/dsh", S1, "turn", "for the model", shown);
  await s.channel.deliver("/h/dsh", S1, "turn", "two", { ...shown, sender: "a, b", session: null });
  await s.channel.deliver("/h/dsh", S1, "turn", "three", { ...shown, text: "" });
  const [one, two, three] = a.sent.map((x) => x.message);
  assert.deepEqual(one?.source, {
    kind: "plugin:batolin",
    form: "relay",
    transcript: {
      plugin: "batolin",
      action: "receive",
      sender: "orch",
      sessionId: "default:orch",
      text: "re: your AB12\nfor the person",
    },
  });
  assert.deepEqual(one?.content, [{ type: "text", text: "for the model" }], "the model's alone");
  assert.deepEqual(
    (two?.source as { transcript?: object } | undefined)?.transcript,
    { plugin: "batolin", action: "receive", sender: "a, b", sessionId: "", text: shown.text },
    "no one session: empty, never undefined",
  );
  assert.deepEqual(three?.source, { kind: "plugin:batolin" });
});

test("a flush that fails, or a session it does not serve, answers not ok", async (t) => {
  const s = await setup(t, {
    flushError: "format v4 message requires a producer-owned source kind",
  });
  await s.channel.listen();
  s.start();
  s.emit("agent/created", { agent: agent(S1) });
  await until(() => s.channel.sessions().size === 1);
  const r = await s.channel.deliver("/h/dsh", S1, "turn", "x");
  assert.equal(r.ok, false);
  assert.match(String(r.error), /producer-owned/);
});

test("titles, turn ends and approvals are passed on; a disposed agent's session goes", async (t) => {
  const s = await setup(t);
  const events: unknown[] = [];
  const channel = s.channel as unknown as { o: { onEvent?: (e: unknown) => void } };
  channel.o.onEvent = (e) => events.push(e);
  await s.channel.listen();
  s.start();
  const a = agent(S1);
  s.emit("agent/created", { agent: a });
  await until(() => s.channel.sessions().size === 1);
  s.emit("session/event", { id: S1 }, { type: "session/title", data: { title: "default:qa" } });
  await until(() => [...s.channel.sessions().values()][0]?.title === "default:qa");
  s.emit(
    "session/event",
    { id: S1 },
    { type: "turn/end", data: { reason: { kind: "completed" } } },
  );
  s.emit(
    "session/event",
    { id: S1 },
    { type: "approval/asked", data: { toolName: "write", callId: "c1" } },
  );
  await until(() => events.length === 2);
  assert.deepEqual(events, [
    { type: "turn/end", dshHome: "/h/dsh", sessionId: S1, reason: "completed" },
    { type: "approval/asked", dshHome: "/h/dsh", sessionId: S1, tool: "write", callId: "c1" },
  ]);
  s.emit("agent/disposed", { agent: a });
  await until(() => s.channel.sessions().size === 0);
});

// Fails if a session is not said to be with or without batolin's tool by the tools dsh offers it
// (one that runs code calls the others, so it is with); if what cannot be told is said to be
// without; or if a change of them while the session is open is not told (4.11 "dsh").
test("whether a session has the tool: by what dsh offers it, told anew when that changes", async (t) => {
  const offers = new Map<string, string[] | null>([
    [S1, ["read", "batolin"]],
    [S2, ["web_search", "web_fetch"]],
  ]);
  const s = await setup(t, {
    offered: (a) => {
      const names = offers.get((a as { session: { id: string } }).session.id);
      if (names == null) throw new Error("no root registry");
      return names.map((name) => ({ name }));
    },
  });
  await s.channel.listen();
  s.start();
  for (const id of [S1, S2]) s.emit("agent/created", { agent: agent(id) });
  const told = () =>
    [S1, S2].map((id) => [...s.channel.sessions().values()].find((x) => x.sessionId === id)?.tool);
  const becomes = (...is: unknown[]) => until(() => JSON.stringify(told()) === JSON.stringify(is));
  await becomes(true, false);
  offers.set(S1, ["run_code"]).set(S2, null);
  s.emit("tools/change");
  await becomes(true, null);
  offers.set(S1, []).set(S2, ["batolin"]);
  s.emit("tools/change");
  await becomes(false, true);
});

// Fails if a session already open when the plugin comes up (dsh-tui composes the profile after
// its first session) is not reported, a TUI's session (a bare UUID, not headless's session-<uuid>)
// is left out, an id of another shape is let in or said more than once, or the accepted hello is
// not logged (4.11 "dsh").
test("sessions open before it, a TUI's bare UUID; a bad id said once; the hello logged", async (t) => {
  const tui = "d22d5137-3018-4e1f-a8de-8febb1874966";
  const s = await setup(t, { agents: new Map<string, unknown>([[tui, agent(tui)]]) });
  s.start();
  await s.channel.listen();
  await until(() => s.channel.sessions().size === 1);
  assert.deepEqual(
    [...s.channel.sessions().values()].map((x) => x.sessionId),
    [tui],
  );
  assert.ok(
    s.logs.some((l) => /dsh plugin 0\.3\.0 connected: web of \/h\/dsh/.test(l)),
    s.logs.join("\n"),
  );
  s.emit("agent/created", { agent: agent("../etc") });
  s.emit("agent/status");
  await until(() => s.logs.some((l) => l.includes("is not dsh's")));
  s.emit("agent/status");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.logs.filter((l) => l.includes("is not dsh's")).length, 1);
  assert.deepEqual(
    [...s.channel.sessions().values()].map((x) => x.sessionId),
    [tui],
  );
});

test("a plugin of another major version is refused and stops trying", async (t) => {
  const s = await setup(t, { version: "1.0.0" });
  await s.channel.listen();
  s.start();
  await until(() => s.channel.refusals.length === 1);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(s.channel.refusals.length, 1, "not retried");
});

// Fails if a dsh opened before its account was taken in, or whose account was taken out and in
// again, is not heard once it is, without starting again.
test("its account taken in later: heard then, by itself", async (t) => {
  let taken = false;
  const s = await setup(t, { isAccount: () => taken });
  await s.channel.listen();
  s.start();
  s.emit("agent/created", { agent: agent(S1) });
  await until(() => s.channel.refusals.length === 1);
  assert.equal(s.channel.sessions().size, 0);
  taken = true;
  s.channel.recheck();
  await until(() => s.channel.sessions().size === 1);
  taken = false;
  s.channel.recheck();
  await until(() => s.channel.sessions().size === 0);
  taken = true;
  s.channel.recheck();
  await until(() => s.channel.sessions().size === 1);
});

test("while the adapter cannot be reached it retries with a doubling wait, up to a ceiling", async (t) => {
  const s = await setup(t);
  const { createServer } = await import("node:net");
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const pending: { ms: number; fn: () => void }[] = [];
  const fakeHandles = new Set<object>();
  t.mock.method(globalThis, "setTimeout", ((fn: () => void, ms?: number, ...args: unknown[]) => {
    // Only intercept the plugin's own reconnect timer (`open`), never test/preload timers.
    if (typeof ms === "number" && typeof fn === "function" && fn.name === "open") {
      const handle = { unref: () => handle };
      fakeHandles.add(handle);
      pending.push({ ms, fn: () => fn(...(args as [])) });
      return handle as unknown as ReturnType<typeof setTimeout>;
    }
    return origSetTimeout(fn, ms, ...(args as []));
  }) as typeof setTimeout);
  t.mock.method(globalThis, "clearTimeout", ((handle: unknown) => {
    if (typeof handle === "object" && handle !== null && fakeHandles.has(handle)) {
      fakeHandles.delete(handle);
      return;
    }
    origClearTimeout(handle as ReturnType<typeof setTimeout>);
  }) as typeof clearTimeout);
  let connects = 0;
  let wakeConnect: (() => void) | null = null;
  // Something that takes connections and drops them at once, so each try is seen.
  const server = createServer((c) => {
    connects++;
    wakeConnect?.();
    wakeConnect = null;
    c.destroy();
  });
  const path = (s.channel as unknown as { o: { path: string } }).o.path;
  await new Promise<void>((r) => server.listen(path, () => r()));
  t.after(() => server.close());
  const handlers: (() => void)[] = [];
  s.mod.apply(
    {
      on: (n: string, fn: () => void) => {
        if (n === "dispose") handlers.push(fn);
      },
      get: () => undefined,
    },
    { socketPath: path, env: { DSH_HOME: "/h" }, profile: "web", retryMs: 20, retryMaxMs: 80 },
  );
  t.after(() => {
    for (const fn of handlers) fn();
  });
  const waitFor = async (pred: () => boolean) => {
    const deadline = Date.now() + 5_000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error("condition not met in time");
      await new Promise<void>((r) => origSetTimeout(r, 5));
    }
  };
  const waits: number[] = [];
  for (let i = 0; i < 5; i++) {
    await waitFor(() => connects === i + 1 && pending.length === 1);
    const next = pending.shift() as { ms: number; fn: () => void };
    waits.push(next.ms);
    const connected = new Promise<void>((r) => {
      wakeConnect = r;
    });
    next.fn();
    await connected;
  }
  assert.deepEqual(waits, [20, 40, 80, 80, 80]);
});

// --- the tool `batolin` (decision 0039) -------------------------------------------------------

const S2 = "session-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

// Fails if the tool takes its session from anything but the calling agent (an argument naming
// another session is followed), a subagent is not counted as its root session, a call without a
// calling agent is sent, or the adapter's answer is not what the tool returns.
test("the tool: the calling agent's session, a subagent's root; never the arguments", async (t) => {
  const seen: unknown[] = [];
  const root = agent(S1);
  const child = {
    ...agent("session-child-0000-4000-8000-000000000001"),
    session: {
      id: "session-child-0000-4000-8000-000000000001",
      header: { cwd: "/work", origin: "subagent", parentSession: S1 },
    },
  };
  const s = await setup(t, {
    agents: new Map<string, unknown>([[S1, root]]),
    onPublish: async (p) => {
      seen.push(p);
      return p.action === "status"
        ? { ok: true, id: null, status: { line: "default", seat: "review", connected: true } }
        : {
            ...{ ok: true, id: "01JABCDEFGHJKMNPQRSTVWXYZ0", note: "Few are left.", status: null },
            // An adapter from before urgent says nothing of it.
            ...(p.urgent && p.to !== "old" ? { urgent: true } : {}),
            ...(p.mark !== null && p.to !== "old" ? { mark: p.mark } : {}),
            ...(p.notify && p.to !== "old" ? { notify: true } : {}),
          };
    },
  });
  await s.channel.listen();
  s.start();
  s.emit("agent/created", { agent: root });
  s.emit("agent/created", { agent: agent(S2) });
  await until(() => s.channel.sessions().size === 2);
  const tool = s.tools.find((x) => x.name === "batolin");
  assert.ok(tool, "registered");
  assert.equal(tool.timeoutMs, 30000);
  const sent = await tool.execute(
    {
      action: "send",
      to: "orch",
      text: "hi",
      urgent: true,
      mark: "question",
      session_id: S2,
      seat: "other",
    },
    { agent: root, signal: new AbortController().signal },
  );
  assert.deepEqual(sent, {
    action: "send",
    ok: true,
    summary: "Sent to orch (id 01JABCDEFGHJKMNPQRSTVWXYZ0). Few are left.",
    id: "01JABCDEFGHJKMNPQRSTVWXYZ0",
  });
  assert.equal(
    (seen[0] as { sessionId: string }).sessionId,
    S1,
    "the caller's, not the argument's",
  );
  assert.equal((seen[0] as { urgent: boolean }).urgent, true);
  assert.equal((seen[0] as { mark: string | null }).mark, "question");
  const fromChild = await tool.execute({ action: "status" }, { agent: child });
  assert.equal((seen[1] as { sessionId: string }).sessionId, S1, "a subagent counts as its root");
  assert.equal((seen[1] as { urgent: boolean }).urgent, false, "only when the model says so");
  const old = await tool.execute(
    { action: "send", to: "old", text: "stop", urgent: true },
    { agent: root },
  );
  assert.match(String(old["summary"]), /Few are left\. It was not sent as urgent: .*batolin start/);
  const plain = await tool.execute({ action: "send", to: "old", text: "x" }, { agent: root });
  assert.doesNotMatch(String(plain["summary"]), /urgent|mark|told/);
  const marked = { action: "send", to: "old", text: "x", mark: "done" };
  const without = await tool.execute(marked, { agent: root });
  assert.match(String(without["summary"]), /It was sent without its mark: .*batolin start/);
  // Told when it is finished (4.14): send only, and said when it will not be.
  const told = async (args: object) => {
    const r = await tool.execute({ text: "x", notify: true, ...args }, { agent: root });
    return [(seen.at(-1) as { notify: boolean }).notify, /not be told/.test(String(r["summary"]))];
  };
  assert.deepEqual(await told({ action: "send", to: "orch" }), [true, false]);
  assert.deepEqual(await told({ action: "send", to: "old" }), [true, true]);
  assert.deepEqual(await told({ action: "reply", id: "WXYZ0" }), [false, false]);
  assert.equal(
    fromChild["summary"],
    "This session is seat review on line default; batolin is connected.",
  );
  const nobody = await tool.execute({ action: "send", to: "orch", text: "x" }, {});
  assert.equal(nobody["ok"], false);
  assert.equal(seen.length, 8, "no caller: nothing sent");
});

// Fails if a subagent, a question asked beside a session, or a session of a kind not known here
// joins or leaves by the tool, or a person's fork cannot; if the call goes for another session than
// its own; or what came of it is not what the model is told.
test("the tool: join and leave, by the session itself only", async (t) => {
  const seen: { sessionId: string; seat: string | null; newLine: boolean }[] = [];
  let answer: object = {};
  const of = (header: unknown) => ({ ...agent(S1), session: { id: S1, header } });
  const s = await setup(t, {
    onPublish: async (p) => {
      seen.push(p);
      return answer as never;
    },
  });
  await s.channel.listen();
  s.start();
  s.emit("agent/created", { agent: agent(S1) });
  await until(() => s.channel.sessions().size === 1);
  const tool = s.tools.find((x) => x.name === "batolin");
  assert.ok(tool);
  const call = async (args: Record<string, unknown>, header: unknown = {}) =>
    (await tool.execute(args, { agent: of(header) }))["summary"] as string;
  const join = { action: "join", seat: "team:dev" };
  for (const [header, why] of [
    [{ origin: "subagent", parentSession: S2 }, /Only the main session/],
    [{ origin: "side", parentSession: S2 }, /Only the main session/],
    [{ origin: "rewind" }, /title it <line>:<seat>/],
    [null, /cannot tell/],
  ] as const) {
    assert.match(await call(join, header), why);
    assert.match(await call({ action: "leave" }, header), why);
  }
  assert.equal(seen.length, 0, "none of them asked");
  const ok = (more: object) => ({ ok: true, id: null, status: null, more });
  const now = { joined: true, line: "team", seat: "dev", instance: "1.1", seats: ["qa", "web"] };
  answer = ok(now);
  assert.equal(
    await call({ ...join, new_line: true }, { parentSession: S2 }),
    "This session is now seat dev on line team. Other seats on this line: qa, web.",
    "a person's fork",
  );
  assert.deepEqual([seen[0]?.sessionId, seen[0]?.seat, seen[0]?.newLine], [S1, "team:dev", true]);
  const closed_since = "2026-12-24T01:02:03.000Z";
  answer = ok({ ...now, seats: [], taken_from: { session_name: "old", closed_since, queued: 2 } });
  assert.match(
    await call(join),
    /It was "old"'s, closed since .*; 2 message\(s\) wait.*No other seats/,
  );
  answer = ok({ joined: false, waiting: true, held_by: { session_name: "b", since: "x" } });
  assert.match(await call(join), /^team:dev is another session's now \("b"\): this session waits/);
  answer = ok({ left: { line: "team", seat: "dev" } });
  assert.match(await call({ action: "leave" }), /^This session left team:dev, and goes on/);
  answer = ok({ left: { line: "team", seat: "dev", waiting: true } });
  assert.equal(await call({ action: "leave" }), "This session no longer waits for team:dev.");
  answer = ok({ ...now, seats: ["qa"], seats_more: 3 });
  assert.match(await call(join), /Other seats on this line: qa, and 3 more\./);
  answer = ok({ joined: false, waiting: true, held_by: null, may_be_open: true });
  assert.match(await call(join), /may still be open: .* restart that dsh/);
  answer = ok({ left: null });
  assert.match(await call({ action: "leave" }), /no seat, and waits for none/);
  answer = { ok: false, code: "unknown_name", message: "no line", lines: ["team", "ops"] };
  assert.match(
    await call({ action: "join", seat: "taem:dev" }),
    /no line taem on this computer \(its lines: team, ops\).*new_line true/,
  );
  answer = { ok: false, code: "bad_request", message: "action is send, reply or status" };
  assert.match(await call(join), /older than this plugin.*batolin start/);
  answer = { ok: false, code: "not_seat", message: "this session waits for team:dev" };
  assert.match(await call({ action: "status" }), /waits for team:dev/);
});

// Fails if a subagent whose parent is not known, or more than 16 levels deep, is counted as some
// session instead of refused.
test("rootSessionOf: up the parents, at most 16; unknown: none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bl-droot-"));
  try {
    writeFileSync(
      join(dir, "index.mjs"),
      String(pluginFiles("0.3.0")["index.js"]).replace(/^import .*$/gm, ""),
    );
    const { rootSessionOf } = (await import(pathToFileURL(join(dir, "index.mjs")).href)) as {
      rootSessionOf: (a: unknown, byId: (id: string) => unknown) => string | null;
    };
    const chain = new Map<string, unknown>();
    const node = (id: string, parent: string | null) => ({
      session: { id, header: parent === null ? {} : { origin: "subagent", parentSession: parent } },
    });
    chain.set("s0", node("s0", null));
    for (let i = 1; i <= 17; i++) chain.set(`s${i}`, node(`s${i}`, `s${i - 1}`));
    const byId = (id: string) => chain.get(id);
    assert.equal(rootSessionOf(chain.get("s16"), byId), "s0", "16 levels up");
    assert.equal(rootSessionOf(chain.get("s17"), byId), null, "17: refused");
    assert.equal(rootSessionOf(node("x", "gone"), byId), null, "an unknown parent");
    assert.equal(rootSessionOf(undefined, byId), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Fails if a call the adapter never answers hangs past the tool's timeout, a cancelled call is
// not stopped, a late published is taken by a later call, or the tool stays registered after the
// plugin is disposed.
test("the tool: timeout, cancel, a late answer dropped; unregistered on dispose", async (t) => {
  const answers: ((a: { ok: true; id: string; status: null }) => void)[] = [];
  const s = await setup(t, {
    toolTimeoutMs: 50,
    onPublish: () => new Promise((resolve) => answers.push(resolve)),
  });
  await s.channel.listen();
  s.start();
  s.emit("agent/created", { agent: agent(S1) });
  await until(() => s.channel.sessions().size === 1);
  const tool = s.tools.find((x) => x.name === "batolin");
  assert.ok(tool);
  const timedOut = await tool.execute(
    { action: "send", to: "orch", text: "a" },
    { agent: agent(S1) },
  );
  assert.match(String(timedOut["summary"]), /^timeout: /);
  const ac = new AbortController();
  const pending = tool.execute(
    { action: "send", to: "orch", text: "b" },
    { agent: agent(S1), signal: ac.signal },
  );
  ac.abort();
  assert.match(String((await pending)["summary"]), /^cancelled: /);
  // The first call's answer, late: not the next call's.
  answers[0]?.({ ok: true, id: "late", status: null });
  const next = tool.execute({ action: "send", to: "orch", text: "c" }, { agent: agent(S1) });
  await until(() => answers.length === 3);
  answers[2]?.({ ok: true, id: "third", status: null });
  assert.equal((await next)["id"], "third");
  s.emit("dispose");
  assert.equal(s.unregistered(), 1);
});

// Fails if a call is shown as its raw arguments; not alike to how a received one is; a reply
// without whom it went to; the message not as sent (its lines), or cut without saying so; why it
// was not sent left out; or what the model gets changed for it. Or if text of the model's or of
// another's acts on the terminal, or breaks the card's one-line head.
test("the tool's card: what was sent to whom; the model's result as before", async (t) => {
  /** Of join and leave, and of a session that is no seat. */
  const answers = (p: PluginPublish): PublishAnswer | null => {
    const ok = (more: Record<string, unknown>) =>
      ({ ok: true, id: null, status: null, more }) as const;
    const its = { line: "team", seat: "dev" };
    if (p.action === "leave") return ok({ left: { ...its, waiting: false } });
    if (p.text === "no seat") {
      return { ok: false, code: "not_seat", message: "this session is not a seat" };
    }
    if (p.action !== "join") return null;
    // Longer than a card's one line.
    const seats = Array.from({ length: 40 }, (_, i) => `seat${i}`);
    if (p.seat === "team:dev") return ok({ joined: true, ...its, seats });
    return { ok: false, code: "unknown_name", message: "no line", lines: ["team"] };
  };
  const s = await setup(t, {
    onPublish: async (p) =>
      answers(p) ??
      (p.text === "refused"
        ? { ok: false, code: "not_allowed", message: "the rules\nsay no\x1b[2J" }
        : p.action === "status"
          ? { ok: true, id: null, status: { line: "team", seat: "dev", connected: true } }
          : {
              ok: true,
              id: p.action === "reply" && p.id !== "9T4N" ? `01${p.id}` : "01MID",
              to: p.action === "reply" ? "orch" : null,
              status: null,
            }),
  });
  await s.channel.listen();
  s.start();
  s.emit("agent/created", { agent: agent(S1) });
  await until(() => s.channel.sessions().size === 1);
  const tool = s.tools[0] as Tool;
  /** The call and its result as dsh keeps and replays them: JSON, the presenters asked anew. */
  const shown = async (args: Record<string, unknown>) => {
    const own = { ...agent(S1), session: { id: S1, header: {} } };
    const value = await tool.execute(args, { agent: own });
    const content = tool.output.render(args, value);
    const meta = tool.output.presentationMeta(args, value);
    const kept = JSON.parse(JSON.stringify({ content, isError: false, meta }));
    return {
      model: content.map((c) => c.text).join(""),
      call: tool.presentCall(args),
      done: tool.presentResult(args, kept),
    };
  };
  const text = (c: Card) => (c.content ?? []).map((b) => b.text).join("");
  const sent = await shown({ action: "send", to: "orch", text: "one\n\ttwo ❤️" });
  assert.equal(sent.model, "Sent to orch (id 01MID).");
  for (const c of [sent.call, sent.done]) {
    assert.deepEqual(
      [c.card, c.title, text(c)],
      ["generic", "batolin · send → orch", "one\n\ttwo ❤️"],
    );
  }
  const reply = await shown({ action: "reply", id: "9T4N", text: "ok" });
  assert.equal(reply.model, "Replied (id 01MID).");
  assert.equal(reply.call.title, "batolin · reply → message 9T4N", "not known yet");
  assert.deepEqual([reply.done.title, text(reply.done)], ["batolin · reply → orch", "ok"]);
  const status = await shown({ action: "status" });
  assert.deepEqual([status.call.title, status.call.content], ["batolin · status", undefined]);
  assert.match(text(status.done), /^This session is seat dev on line team; .*$/);
  for (const [args, title, said] of [
    [
      { action: "join", seat: "team:dev" },
      "batolin · join → team:dev",
      /^This session is now seat/,
    ],
    [
      { action: "join", seat: "taem:x\x1b" },
      "batolin · join → taem:x?",
      /no line taem .*\(its lines/,
    ],
    [{ action: "leave" }, "batolin · leave", /^This session left team:dev/],
  ] as const) {
    const c = await shown(args);
    assert.deepEqual([c.call.title, c.call.content, c.done.title], [title, undefined, title]);
    assert.match(text(c.done), said);
    assert.equal(text(c.done), c.model, "what the model is told, whole");
  }
  const none = await shown({ action: "send", to: "orch", text: "no seat" });
  assert.equal(text(none.done), "not sent: this session is not a seat.\n\nno seat");
  const refused = await shown({ action: "send", to: "a\x1b[2J\nb", text: "refused" });
  assert.equal(refused.done.title, "batolin · send → a?[2J?b");
  assert.equal(text(refused.done), "not sent: not_allowed: the rules?say no?[2J\n\nrefused");
  const long = await shown({ action: "send", to: "orch", text: `\x1b${"é".repeat(5000)}` });
  assert.match(text(long.done), /^\?é+\n\[truncated: 4000 of 5001 characters\]$/);
  const far = `r${"é".repeat(300)}`;
  const cut = await shown({ action: "send", to: far, text: "x" });
  assert.equal(cut.done.title, `batolin · send → r${"é".repeat(199)}…`);
  const why = [{ type: "text", text: "é".repeat(300) }];
  const failed = tool.presentResult({ action: "send", to: "x", text: "hi" }, { content: why });
  assert.equal(text(failed), `not sent: ${"é".repeat(200)}…\n\nhi`);
  // Whom a reply went to: asked again, the same; of the last hundred only.
  const meta = (id: string) => tool.output.presentationMeta({}, { id });
  assert.deepEqual([meta("01MID"), meta("01MID")], [{ to: "orch" }, { to: "orch" }]);
  for (let i = 0; i < 100; i++) {
    await tool.execute({ action: "reply", id: `N${i}`, text: "ok" }, { agent: agent(S1) });
  }
  assert.deepEqual(
    [meta("01MID"), meta("01N0"), meta("01N99")],
    [{}, { to: "orch" }, { to: "orch" }],
  );
  const broken = tool.presentResult({ action: "send", to: "x" }, { content: [], isError: true });
  assert.match(text(broken), /^not sent: /);
});

// Fails if a tool dsh refuses to register keeps the plugin from reaching batolin (its sessions not
// reported, so none claimed), or the refusal is not told to the adapter (logged, once).
test("the tool not registered: the plugin connects all the same, and says why", async (t) => {
  const s = await setup(t, { defineToolThrows: "parameters.action: enum not supported" });
  await s.channel.listen();
  s.start();
  s.emit("agent/created", { agent: agent(S1) });
  await until(() => s.channel.sessions().size === 1);
  assert.equal(s.tools.length, 0, "no tool");
  await until(() => s.logs.some((l) => l.includes("not registered")));
  const said = s.logs.filter((l) => l.includes("not registered"));
  assert.equal(said.length, 1);
  assert.match(
    said[0] ?? "",
    /web of \/h\/dsh\): the tool batolin is not registered: parameters\.action: enum not supported/,
  );
});

// Fails if the plugin does not declare the dsh services it uses: a profile composed as dsh-tui
// composes one hands a plugin only those, so its sessions went untitled and unclaimed (0.21.3).
test("inject: the dsh services the plugin uses are declared", async (t) => {
  const s = await setup(t);
  const declared = (s.mod as unknown as { inject?: string[] }).inject;
  assert.deepEqual([...(declared ?? [])].sort(), ["agents", "sessionTitle", "sessions", "tools"]);
});
