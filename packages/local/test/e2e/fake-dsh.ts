// A stand-in for dsh 0.3 (4.11 "dsh"): a program that speaks its sdk app's JSON-RPC on standard
// input and output, as batolin's dsh adapter drives it, one process for each batch. In place of a
// model it answers each message of the batch the way the message's block says to: it runs that
// very command, with the environment batolin gave it. Real dsh is never run in the tests.
//
// Beside that, what batolin's plugin needs of it: `dsh plugin --profile <p> add file:<dir>` puts the
// plugin's files into the profile, with stand-ins for the two packages of dsh it imports; and
// `dsh web --profile <p>` is a dsh a person has open (dshWindow), which loads the plugin from there
// and plays the services the plugin uses, its sessions opened and its tool called as told.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type Device, ENTRY } from "./devices.ts";

/** `dsh` made on `d`'s PATH: the file with a line for each thing it did. */
export function fakeDsh(d: Device): string {
  const bin = join(d.userHome, "bin");
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, "dsh");
  const record = join(d.userHome, "dsh.jsonl");
  // batolin's own command here is the tests' entry, with what it needs; the seat's credential
  // and its data directory are what batolin gave.
  writeFileSync(
    exe,
    `#!${process.execPath}
const { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawnSync } = require("node:child_process");
const base = ${JSON.stringify(d.environment())};
const rec = (o) => appendFileSync(${JSON.stringify(record)}, JSON.stringify(o) + "\\n");
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const event = (type, data = {}) =>
  send({ method: "session.event", params: { event: { type, data } } });
const batolin = (args, input) => {
  const env = { ...base, BATOLIN_CREDENTIAL: process.env.BATOLIN_CREDENTIAL ?? "" };
  const r = spawnSync(process.execPath, [${JSON.stringify(ENTRY)}, ...args], { env, input });
  rec({ ran: args, code: r.status, out: String(r.stdout), err: String(r.stderr) });
};
const argv = process.argv.slice(2);
const profile = () => join(process.env.DSH_HOME, "profiles", argv[argv.indexOf("--profile") + 1]);
const PLUGIN = "batolin-dsh-plugin";
rec({
  ...{ argv, home: process.env.BATOLIN_HOME ?? null },
  credential: process.env.BATOLIN_CREDENTIAL ?? null,
});
if (argv[0] === "--version") {
  console.log("0.3.0");
  process.exit(0);
}
if (argv[0] === "plugin") {
  const modules = join(profile(), "node_modules");
  const file = join(profile(), "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  rmSync(join(modules, PLUGIN), { recursive: true, force: true });
  if (argv[3] === "add") {
    cpSync(argv[4].slice("file:".length), join(modules, PLUGIN), { recursive: true });
    for (const [name, main] of [
      ["dsh-llm", "export const createUserMessage = (m) => ({ id: 'm', role: 'user', ...m });"],
      ["dsh-tools", "export const defineTool = (d) => d;"],
    ]) {
      const dir = join(modules, "@deepseek-ai", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), '{"type":"module","main":"index.js"}');
      writeFileSync(join(dir, "index.js"), main);
    }
    pkg.dependencies = { ...pkg.dependencies, [PLUGIN]: argv[4] };
  } else delete pkg.dependencies?.[PLUGIN];
  writeFileSync(file, JSON.stringify(pkg));
  process.exit(0);
}
if (argv[0] === "web") {
  const on = {};
  const agents = new Map();
  let tool = null;
  const emit = (name, ...a) => (on[name] ?? []).forEach((f) => f(...a));
  const services = {
    sessionTitle: { get: (s) => ({ title: s.title }) },
    tools: { register: (t) => ((tool = t), () => {}) },
    agents: { get: (id) => agents.get(id), list: () => [...agents.values()] },
    sessions: { flush: async () => {} },
  };
  // What a session is given it takes a turn for, and says when it begins and is over, as dsh does:
  // one that comes meanwhile waits for the next turn, one that steers goes into the one that runs.
  // With one that waits, the next turn begins at once: it is not idle in between.
  const said = (m) => m.content.map((c) => c.text).join("");
  const status = (a, now) => {
    a.status = now;
    emit("agent/status");
  };
  const turn = (a) => {
    a.got.push(a.next.shift());
    if (a.status === "idle") status(a, "running");
    emit("session/event", a.session, { type: "turn/start", data: {} });
    setTimeout(() => {
      emit("session/event", a.session, { type: "turn/end", data: { reason: { kind: "completed" } } });
      if (a.next.length > 0) turn(a);
      else status(a, "idle");
    }, 300);
  };
  const does = {
    open: ({ session, title }) => {
      const a = {
        ...{ status: "idle", got: [], next: [] },
        session: { id: session, title, header: { cwd: "/" } },
      };
      a.followup = (m) => {
        a.next.push(said(m));
        if (a.status === "idle") turn(a);
      };
      a.steer = (m) => a.got.push(said(m));
      agents.set(session, a);
      // Its record, there from now on: a session closed is told from one deleted by it.
      mkdirSync(join(process.env.DSH_HOME, "sessions", "-w-", session), { recursive: true });
      emit("agent/created", { agent: a });
    },
    close: ({ session }) => {
      const agent = agents.get(session);
      agents.delete(session);
      emit("agent/disposed", { agent });
    },
    tool: ({ session, args }) => tool.execute(args, { agent: agents.get(session) }),
    got: ({ session }) => agents.get(session).got,
  };
  import(pathToFileURL(join(profile(), "node_modules", PLUGIN, "index.js")).href).then((plugin) => {
    plugin.apply({ on: (n, f) => (on[n] ??= []).push(f), get: (n) => services[n] });
    require("node:readline")
      .createInterface({ input: process.stdin })
      .on("line", async (l) => {
        const m = JSON.parse(l);
        console.log(JSON.stringify({ id: m.id, result: (await does[m.do](m)) ?? null }));
      })
      .on("close", () => process.exit(0));
    console.log("up");
  });
  return;
}
let batch = "";
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  for (let nl = buf.indexOf("\\n"); nl >= 0; nl = buf.indexOf("\\n")) {
    const m = JSON.parse(buf.slice(0, nl));
    buf = buf.slice(nl + 1);
    const ok = (result) => send({ id: m.id, result });
    if (m.method === "initialize") ok({ serverInfo: {} });
    else if (m.method === "session/query") ok({ kind: "command" });
    else if (m.method === "session/resume") {
      // One process at a time has a session (research/dsh-probes.md).
      const by = holder(m.params.sessionId);
      if (by === null) ok({});
      else send({ id: m.id, error: { code: -32000, message: "session already owned by " + by } });
    }
    else if (m.method === "session/prompt") {
      batch = m.params.contentBlocks.map((b) => b.text).join("");
      holding = join(${JSON.stringify(d.userHome)}, "dsh-" + m.params.sessionId + ".pid");
      writeFileSync(holding, String(process.pid));
      // Its record, there from now on: one without is a session deleted (sessionsOnDisk).
      mkdirSync(join(process.env.DSH_HOME, "sessions", "-w-", m.params.sessionId), { recursive: true });
      rec({ session: m.params.sessionId, prompt: batch });
      ok({ messageId: "m1" });
      event("turn/start");
    } else if (m.method === "session/wait") void turn(ok);
    else if (m.method === "shutdown") {
      ok({});
      setTimeout(() => process.exit(0), 5);
    }
  }
});
/** The turn: what it was asked to wait for ("until <file> is there"), then an answer to each. */
async function turn(ok) {
      const until = /until (\\S+) is there/.exec(batch)?.[1];
      while (until !== undefined && !existsSync(until)) await new Promise((r) => setTimeout(r, 50));
      for (const [, id] of batch.matchAll(/reply: batolin reply ([0-9A-Z]+)/g)) {
        const body = /<<< (\\S+)\\n([\\s\\S]*?)\\n>>> \\1/.exec(batch.slice(batch.indexOf(id)));
        batolin(["reply", id], "done: " + (body ? body[2].trim() : "?"));
      }
      event("turn/end", { turn: 1, reason: { kind: "completed" } });
      ok({});
}
let holding = null;
process.on("exit", () => holding !== null && rmSync(holding, { force: true }));
// Its adapter gone: it goes on with its turn, and ends with that.
process.stdout.on("error", () => {});
function holder(session) {
  try {
    const pid = Number(readFileSync(join(${JSON.stringify(d.userHome)}, "dsh-" + session + ".pid"), "utf8"));
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}
`,
  );
  chmodSync(exe, 0o700);
  return record;
}

export interface DshWindow {
  /** A session opened in it: `id` again for one opened before. */
  open(session: string, title: string): Promise<void>;
  close(session: string): Promise<void>;
  /** The tool `batolin` called by that session's agent: what the model is told. */
  tool(session: string, args: Record<string, unknown>): Promise<{ ok: boolean; summary: string }>;
  /** What batolin wrote into the session. */
  got(session: string): Promise<string[]>;
  /** The program ended, all of its sessions with it. */
  quit(): Promise<void>;
  /** It does nothing until thaw(): its sessions are open, and its plugin does not connect. */
  freeze(): void;
  thaw(): void;
}

/** The stand-in dsh open as a person has it, with `profile` of `dshHome`. */
export async function dshWindow(d: Device, dshHome: string, profile: string): Promise<DshWindow> {
  const child = spawn(join(d.userHome, "bin", "dsh"), ["web", "--profile", profile], {
    env: { ...d.environment(), DSH_HOME: dshHome },
    stdio: ["pipe", "pipe", "inherit"],
  });
  d.started(child);
  const gone = once(child, "exit");
  const lines = createInterface({ input: child.stdout });
  await once(lines, "line");
  const waiting = new Map<number, (result: unknown) => void>();
  lines.on("line", (l) => {
    const { id, result } = JSON.parse(l) as { id: number; result: unknown };
    waiting.get(id)?.(result);
    waiting.delete(id);
  });
  let n = 0;
  const ask = <T>(what: string, m: Record<string, unknown>) =>
    new Promise<T>((resolve, reject) => {
      n += 1;
      waiting.set(n, resolve as (result: unknown) => void);
      void gone.then(() => reject(new Error(`dsh ended during ${what}`)));
      child.stdin.write(`${JSON.stringify({ id: n, do: what, ...m })}\n`);
    });
  return {
    open: (session, title) => ask("open", { session, title }),
    close: (session) => ask("close", { session }),
    tool: (session, args) => ask("tool", { session, args }),
    got: (session) => ask("got", { session }),
    quit: async () => {
      child.stdin.end();
      await gone;
    },
    freeze: () => child.kill("SIGSTOP"),
    thaw: () => child.kill("SIGCONT"),
  };
}
