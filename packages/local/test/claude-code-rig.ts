// A real Claude Code adapter loop against a local process run in-process, with only the host
// played (FakeHost): `claude --bg` adds the session it is told to start next to the host's list,
// `claude stop` removes it. For the end-to-end tests of the launcher and the hook.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { ClaudeCodeAdapter } from "../src/adapters/claude-code/adapter.ts";
import type { WriteInboxOptions } from "../src/adapters/claude-code/inbox.ts";
import type { HostCommand } from "../src/adapters/claude-code/launch.ts";
import type { Host } from "../src/adapters/claude-code/link.ts";
import type { HostSession } from "../src/adapters/claude-code/sessions.ts";
import { connectAdapter, settingsWriter } from "../src/adapters/claude-code/wire.ts";
import { localParts } from "../src/local/process.ts";
import type { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, Sandbox } from "./helpers.ts";
import { ok } from "./world.ts";

/**
 * The adapter's clock in tests: Unix ms, as Date.now, but never the same value twice. A report's
 * seq is the ms its scan observed the host (4.11), and the local process drops a report whose seq
 * is not newer than the last one's. A test's back-to-back scans can fall within one ms, so the
 * second observation would be dropped; real scans are seconds apart. It waits out the rest of the
 * ms rather than run ahead of Date.now, which the hook's and the local process's seqs use.
 */
export function distinctMs(): () => number {
  let last = 0;
  return () => {
    let now = Date.now();
    while (now <= last) now = Date.now();
    last = now;
    return now;
  };
}

/** A host whose sessions live in memory, in one configuration directory. */
export class FakeHost implements Host {
  sessions: HostSession[] = [];
  readonly commands: HostCommand[] = [];
  /** What the next `claude --bg` starts (or resumes). */
  next: HostSession | null = null;

  async run(command: HostCommand): Promise<string> {
    this.commands.push(command);
    if (command.args[0] === "stop") {
      this.sessions = this.sessions.filter((s) => s.shortId !== command.args[1]);
      return `stopped ${command.args[1]}\n`;
    }
    if (command.args.includes("--bg") && this.next !== null) {
      const s = this.next;
      this.next = null;
      this.sessions = [...this.sessions.filter((x) => x.sessionId !== s.sessionId), s];
      return `backgrounded · ${s.shortId} · ${s.name}\n`;
    }
    return "";
  }
  async list(): Promise<HostSession[]> {
    return this.sessions.map((s) => ({ ...s }));
  }
  async version(): Promise<string | null> {
    return "2.1.330";
  }
  /** What was written into sessions' inbox sockets (the push path, 4.14 `deliver`). */
  readonly writes: { pid: number; mode: string; text: string }[] = [];
  async writeInbox(o: WriteInboxOptions): Promise<{ status: "written" }> {
    this.writes.push({ pid: o.pid, mode: o.mode, text: o.text });
    return { status: "written" };
  }
  /**
   * The environment the session of the last `claude --bg` gets, as the host gives it (§12.3):
   * the command's own, overridden by the `env` of the settings file it names. A resume names
   * none: the host reads the file of the session's first start again (`settingsOf`), which the
   * adapter rewrote for the resume.
   */
  lastStartEnv(settingsOf?: string): Record<string, string> {
    const c = [...this.commands].reverse().find((x) => x.args.includes("--bg"));
    if (c === undefined) return {};
    const i = c.args.indexOf("--settings");
    const path = i >= 0 ? c.args[i + 1] : settingsOf;
    const file =
      path === undefined ? {} : (JSON.parse(readFileSync(path, "utf8")) as { env?: object });
    return { ...c.env, ...(file.env as Record<string, string> | undefined) };
  }

  /** The settings file the first `claude --bg` with `--settings` named. */
  firstSettings(): string | undefined {
    const c = this.commands.find((x) => x.args.includes("--settings"));
    return c === undefined ? undefined : c.args[c.args.indexOf("--settings") + 1];
  }
}

/** A background session of the host, as `claude agents --json` lists it. */
export function bgSession(
  sessionId: string,
  pid: number,
  name: string,
  status = "idle",
): HostSession {
  return {
    sessionId,
    pid,
    kind: "background",
    name,
    status,
    state: status === "busy" ? "working" : "done",
    shortId: sessionId.slice(0, 8),
  };
}

/**
 * A local process wired as runLocalProcess wires it, with a real ClaudeCodeAdapter attached.
 * Its config.json declares `seats` (a function of the data directory, so a seat can start in
 * it) and the default line has `rules`. The adapter scans only when the test calls scanOnce.
 * Pass a host whose `next` is already set when the launcher starts a seat as soon as the
 * adapter is online.
 */
export async function claudeCodeRig(
  t: TestContext,
  seats: (home: string) => Record<string, unknown>[],
  options: {
    rules?: Record<string, unknown>;
    host?: FakeHost;
    /** The process table the local process reads (default: the real one). */
    snapshots?: ProcessSnapshots;
  } = {},
) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "rules"), { mode: 0o700 });
  const write = (path: string, doc: unknown) =>
    writeFileSync(join(sb.home, path), JSON.stringify(doc), { mode: 0o600 });
  write("rules/default.json", options.rules ?? { version: 1 });
  write("config.json", { version: 1, seats: seats(sb.home) });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    ...(options.snapshots === undefined ? {} : { snapshots: options.snapshots }),
  }));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const host = options.host ?? new FakeHost();
  const logs: string[] = [];
  const adapter = new ClaudeCodeAdapter({
    connect: (hello) => connectAdapter(hello, { home: sb.home }),
    host,
    writeSettings: settingsWriter(sb.home),
    home: sb.home,
    batolinArgv: [process.execPath, "/opt/batolin/cli.js"],
    env: { HOME: sb.home, PATH: "/usr/bin" },
    version: "0.0.0",
    pid: process.pid,
    scanIntervalMs: 3_600_000,
    now: distinctMs(),
    pollIntervalMs: 10,
    launchBudgetMs: 10_000,
    backoffMinMs: 10,
    backoffMaxMs: 50,
    log: (line) => logs.push(line),
    timers: {
      setInterval: (fn, ms) => setInterval(fn, ms).unref(),
      clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
    },
  });
  const running = adapter.run();
  t.after(async () => {
    adapter.stop();
    await running;
  });
  const instance = (seat: string) => store.identities.seat("default", seat)?.instance ?? null;
  const op = await sb.raw();
  t.after(() => op.close());
  await op.hello();
  /** The seat's state object, as status.get gives it to an operator. */
  const status = async (seat: string) =>
    (ok(await op.request("status.get", { seat })) as unknown as Record<string, unknown>[])[0];
  return { sb, local, store, host, adapter, logs, instance, op, status };
}
