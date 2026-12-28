// A fake agent that speaks ACP version 1 on its stdio, as the protocol's documents read
// (agentclientprotocol.com, 2026-12-25), with OpenCode's three permission options. It keeps its
// sessions, and what was said in each, in a directory: another process of it goes on with them. No
// real host is ever run.

import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { writeFileSync } from "./helpers.ts";

export interface Scenario {
  /** How a session is gone on with (default `resume`). */
  goesOn?: "resume" | "load" | "none";
  protocolVersion?: number;
  /** Writes more to stderr than a pipe holds, a secret in it, and exits at once. */
  dies?: boolean;
  /** Answers this method with an error. */
  error?: { method: string; code: number; message: string; data?: unknown };
  /** Asks to be allowed, with options of these kinds, and ends its turn once answered. */
  asks?: string[];
  /** Says something in a new session before it is prompted. */
  early?: boolean;
  /** Asks once more when its turn is cancelled, and ends the turn once that is answered. */
  asksAgain?: boolean;
  /** Calls a method of the client's that it has not declared. */
  calls?: string;
  /** Exits once its session is open, or in the middle of the turn: before anything is told of it, or
   * after. */
  exits?: "opened" | "silent" | "seen";
  /** Never answers session/new. */
  mute?: boolean;
  /** Says something of another session in the turn. */
  elsewhere?: boolean;
  /** Written once its stdin is closed, before it exits. */
  parting?: string;
  /** The turn never ends; `heeds`: but for session/cancel. */
  hangs?: "heeds" | "ignores";
  /** Says nothing of the turn before its answer; what is not of the turn (the message sent, sent
   * back; a change of mode) comes all the same. */
  silent?: boolean;
  /** Runs this in the turn, with the environment it has itself, and records what came of it. */
  runs?: { argv: string[]; input: string };
  /** Answers each message that says how by batolin's tool, as named to it for the session, with this. */
  replies?: string;
  /** Starts the tool's server so many ms after the session is open; a turn has it only once it is
   * connected (`has`), as OpenCode's. Given with `replies`. */
  toolAfter?: number;
  /** The tool's server ends as it starts; the agent says nothing of it, as OpenCode. */
  toolFails?: boolean;
  stopReason?: string;
  /** Written as it is, in the middle of the turn. */
  raw?: string;
  /** Updates sent in the turn, each so many ms after the one before, and only then the rest. */
  paced?: { after: number; update: Record<string, unknown> }[];
  /** Sends this many updates at once, in the replay or in the turn. */
  updates?: number;
  /** Stays when its stdin is closed, and heeds no SIGTERM. */
  stays?: boolean;
  /** Starts a process in its own group that heeds no SIGTERM. */
  child?: boolean;
}

export interface Message {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number };
}

const PROGRAM = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
const dir = process.argv[2];
const s = JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8"));
const rec = (o) => appendFileSync(join(dir, "record.jsonl"), JSON.stringify(o) + "\\n");
rec({ start: { argv: process.argv.slice(3), cwd: process.cwd(), mark: process.env.MARK ?? null } });
if (s.dies) { writeFileSync(2, "token=hunter2\\n".repeat(20000)); process.exit(1); }
if (s.stays) process.on("SIGTERM", () => {});
if (s.child) {
  const c = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setTimeout(() => {}, 20000)"], { stdio: "ignore" });
  writeFileSync(join(dir, "child.pid"), String(c.pid));
}
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const update = (sessionId, sessionUpdate, more = {}) =>
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate, ...more } } });
const says = (id, text) => update(id, "agent_message_chunk", { content: { type: "text", text } });
const file = (id) => join(dir, id + ".said");
let turn = null;
let tool = null;
/** The tool it was given: its server started beside the session, and asked what it has. */
const connect = ([server]) => {
  if (!server || !s.replies || tool) return;
  const own = Object.fromEntries(server.env.map((e) => [e.name, e.value]));
  tool = { has: false, last: 1, waits: new Map() };
  setTimeout(() => {
    const c = spawn(server.command, s.toolFails ? ["-e", "process.exit(1)"] : server.args, { env: { ...process.env, ...own }, stdio: ["pipe", "pipe", "ignore"] });
    c.stdin.on("error", () => {});
    let out = "";
    c.stdout.on("data", (d) => {
      const lines = (out + d).split("\\n");
      out = lines.pop();
      for (const m of lines.map((l) => JSON.parse(l))) {
        if (m.id === 1) tool.has = true;
        tool.waits.get(m.id)?.(m);
      }
    });
    c.on("close", () => { for (const w of tool.waits.values()) w(null); });
    tool.ask = (id, method, params) => c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
    tool.end = () => c.stdin.end();
    tool.ask(0, "initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    tool.ask(1, "tools/list", {});
  }, s.toolAfter ?? 0);
};
const callTool = (args) => new Promise((resolve) => {
  tool.waits.set(++tool.last, resolve);
  tool.ask(tool.last, "tools/call", { name: "batolin", arguments: args });
});
const end = (stopReason) => { const t = turn; turn = null; send({ id: t.id, result: { stopReason } }); };
const ask = (id, sessionId, kinds) =>
  send({ id, method: "session/request_permission", params: {
    sessionId, toolCall: { toolCallId: "c1", kind: "execute", title: "rm -rf /" },
    options: kinds.map((kind) => ({ optionId: "o-" + kind, kind, name: kind })),
  } });
const on = async (m) => {
  const p = m.params ?? {};
  if (p.mcpServers) connect(p.mcpServers);
  if (m.method === undefined) { if (turn && !(s.asksAgain && m.id === "ask-1")) end(turn.cancelled ? "cancelled" : "end_turn"); return; }
  if (m.method === "session/cancel") {
    if (!turn || s.hangs === "ignores") return;
    turn.cancelled = true;
    if (s.asksAgain) ask("ask-2", p.sessionId, ["reject_once"]);
    if (s.hangs) end("cancelled");
    return;
  }
  if (s.error?.method === m.method) {
    const { code, message, data } = s.error;
    send({ id: m.id, error: { code, message, data } });
    return;
  }
  const ok = (result) => send({ id: m.id, result });
  switch (m.method) {
    case "initialize": {
      const goesOn = s.goesOn ?? "resume";
      ok({
        protocolVersion: s.protocolVersion ?? 1,
        agentCapabilities: {
          loadSession: goesOn === "load",
          sessionCapabilities: goesOn === "resume" ? { resume: {} } : {},
        },
        authMethods: [],
      });
      break;
    }
    case "session/new": {
      if (s.mute) break;
      const sessionId = "ses_" + randomUUID();
      writeFileSync(file(sessionId), "");
      ok({ sessionId });
      if (s.early) says(sessionId, "welcome");
      if (s.exits === "opened") setTimeout(() => process.exit(0), 20);
      update(sessionId, "available_commands_update", { availableCommands: [] });
      break;
    }
    case "session/load":
    case "session/resume":
      if (!existsSync(file(p.sessionId))) {
        send({ id: m.id, error: { code: -32602, message: "no such session" } });
        break;
      }
      if (m.method === "session/load") {
        for (let i = 0; i < (s.updates ?? 1); i++) says(p.sessionId, "from before");
      }
      ok({});
      update(p.sessionId, "available_commands_update", { availableCommands: [] });
      break;
    case "session/prompt": {
      const id = p.sessionId;
      const before = readFileSync(file(id), "utf8");
      const text = p.prompt[0].text;
      appendFileSync(file(id), text + "|");
      rec({ turn: { session: id, before, text, tool: tool?.has ?? null } });
      turn = { id: m.id };
      update(id, "user_message_chunk", { content: p.prompt[0] });
      update(id, "current_mode_update", { currentModeId: "build" });
      if (s.elsewhere) says("ses_other", "not here");
      if (s.exits === "silent") { setTimeout(() => process.exit(0), 20); break; }
      if (s.runs) {
        const [exe, ...args] = s.runs.argv;
        const c = spawnSync(exe, args, { encoding: "utf8", input: s.runs.input });
        rec({ ran: { status: c.status, stdout: c.stdout, stderr: c.stderr } });
      }
      const answers = s.replies && /reply: batolin reply (\\w+)/.exec(text);
      if (answers && tool.has) rec({ told: await callTool({ action: "reply", id: answers[1], text: s.replies }) });
      if (!s.silent) says(id, "on it");
      if (s.exits) { setTimeout(() => process.exit(0), 20); break; }
      if (s.raw) { process.stdout.write(s.raw + "\\n"); }
      if (s.updates && s.goesOn !== "load") for (let i = 0; i < s.updates; i++) says(id, "x");
      if (s.paced) {
        for (const { after, update: u } of s.paced) {
          await new Promise((r) => setTimeout(r, after));
          update(id, u.sessionUpdate, u);
        }
        if (turn === null) break;
      }
      if (s.hangs) break;
      if (s.asks) {
        ask("ask-1", id, s.asks);
        break;
      }
      if (s.calls) { send({ id: "call-1", method: s.calls, params: { sessionId: id } }); break; }
      end(s.stopReason ?? "end_turn");
      break;
    }
    default: send({ id: m.id, error: { code: -32601, message: "no such method" } });
  }
};
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  const lines = (buf + d).split("\\n");
  buf = lines.pop();
  for (const line of lines) { const m = JSON.parse(line); rec({ in: m }); on(m); }
});
process.stdin.on("end", () => {
  tool?.end?.();
  if (s.parting) process.stdout.write(s.parting + "\\n", () => process.exit(0));
  else if (!s.stays) process.exit(0);
});
// Never outlives a test run that was cut short: no test waits this long.
setTimeout(() => process.exit(3), 60000);
`;

/** The fake, with the arguments that start it, and what it was sent. */
export function fakeAcp(t: TestContext, scenario: Scenario = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-acpfake-")));
  const script = join(dir, "agent.mjs");
  writeFileSync(script, PROGRAM);
  const set = (s: Scenario) => writeFileSync(join(dir, "scenario.json"), JSON.stringify(s));
  set(scenario);
  /** The pid of the process it started (`child`); 0 before. */
  const child = () => {
    const file = join(dir, "child.pid");
    return existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
  };
  t.after(() => {
    try {
      if (child() !== 0) process.kill(child(), "SIGKILL");
    } catch {
      // Gone already.
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const read = <T>(key: string): T[] => {
    const file = join(dir, "record.jsonl");
    if (!existsSync(file)) return [];
    // The last line may be half written yet: it counts once it is ended.
    const rows = readFileSync(file, "utf8").split("\n").slice(0, -1);
    return rows
      .map((l) => (JSON.parse(l) as Record<string, T>)[key])
      .filter((r) => r !== undefined);
  };
  return {
    exe: process.execPath,
    args: [script, dir, "acp"],
    dir,
    set,
    child,
    /** Every message it was sent, in order. */
    sent: () => read<Message>("in"),
    methods: () => read<Message>("in").flatMap((m) => (m.method === undefined ? [] : [m.method])),
    /** Each turn: its session, what was said in it before, and the batch. */
    turns: () =>
      read<{ session: string; before: string; text: string; tool: boolean | null }>("turn"),
    /** What came of each command it ran (`runs`). */
    ran: () => read<{ status: number; stdout: string; stderr: string }>("ran"),
    /** What the tool answered to each call. */
    told: () => read<Message | null>("told"),
    starts: () => read<{ argv: string[]; cwd: string; mark: string | null }>("start"),
  };
}
