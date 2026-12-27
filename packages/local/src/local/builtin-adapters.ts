// The adapters that come with batolin, started by the local process (specification 4.13
// "端点", "自带适配器的拉起"; 4.15 `adapters.<host>.builtin`):
//
// - When: after the local process starts and each time the local configuration is adopted
//   (reconcile), for every host whose builtin is true (the default, also when no version was
//   ever adopted), whether or not seats of that host are declared. Not while the host's command
//   is missing from PATH (`unavailable`, looked at again at each reconcile, 4.8's 60 s).
// - Exited: started again after a backoff, 1 s doubling up to 60 s, back to 1 s after a run of
//   60 s; no limit on the number of tries.
// - Which connection is it: the one the child inherits on fd 3 (a pair of unix sockets made
//   when it is started), served by the local process as if it had come in on the endpoint. An
//   adapter connection that came in on the endpoint is never the builtin one, whatever pid its
//   hello gives. A guardrail (8.1 premise 1).
// - builtin true → false: SIGTERM (it finishes the launch or deliver at hand), SIGKILL after
//   10 s. false → true: an external adapter still connected stays; the builtin one is started
//   once it is gone.
// - local stop: the streams are ended first (the caller's), then SIGTERM, SIGKILL after 10 s.
// - Its output goes to `<data directory>/adapter-<host>.log`, rotated past 1 MiB.

import { type ChildProcess, spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import type { Socket } from "node:net";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { runsSeveral } from "../adapters/antigravity/declaration.ts";
import { DSH_RANGE } from "../adapters/dsh/plugin-files.ts";
import { LocalLog } from "../log.ts";
import { onPath } from "../path-lookup.ts";
import type { HostLookup } from "./host-exe.ts";
import { type HostProcess, runsManySessions } from "./proctree.ts";
import { absolutePath } from "./writable.ts";

/**
 * The hosts whose adapter comes with batolin (4.11). Antigravity's runs only once it is enabled
 * (`adapters.antigravity.enabled`, 4.15: a host with one login); dsh's only once an account of
 * it is taken in, `adapters.dsh.env` or an entry of its `scan` (4.14; process.ts builtinActive);
 * Codex's likewise; OpenCode's once it is enabled, as Antigravity's.
 */
export const BUILTIN_HOSTS = ["claude-code", "antigravity", "dsh", "codex", "opencode"] as const;

/**
 * 4.14 `default_account` of the hosts batolin has a builtin adapter for, known before any hello
 * (when to start one, which environments to scan); a hello that says otherwise is refused.
 */
const BUILTIN_DEFAULT_ACCOUNT: Record<string, "implicit" | "explicit"> = {
  "claude-code": "implicit",
  antigravity: "implicit",
  dsh: "explicit",
  codex: "explicit",
  opencode: "implicit",
};

/**
 * Whether `host`'s default account counts only once taken in (4.14 `default_account`): for a host
 * of a builtin adapter, as registered; for another, as its adapter declared, implicit before.
 */
export function explicitDefault(
  host: string,
  declared?: { default_account?: "implicit" | "explicit" },
): boolean {
  return (BUILTIN_DEFAULT_ACCOUNT[host] ?? declared?.default_account ?? "implicit") === "explicit";
}

/**
 * Whether a session's `status` tells whether it is open (4.14 `open_by_status`, 4.2 "开着"): of dsh
 * always, whatever its adapter's hello says or leaves out; of another host, as declared.
 */
export function openByStatus(host: string, declared?: { open_by_status?: boolean }): boolean {
  return host === "dsh" || declared?.open_by_status === true;
}

/**
 * The hosts batolin works with by the sessions it starts alone: their adapters list no environment
 * on purpose, so that nothing is taken for gone, and have not failed at it. By name, never told from
 * an empty list: that is what an adapter sends that could read no account of its host as well.
 */
const STARTED_ONLY: ReadonlySet<string> = new Set(["codex", "opencode"]);
export const startedOnly = (host: string): boolean => STARTED_ONLY.has(host);

/**
 * Whether a host's adapter lists only some of its sessions, and is asked for another that joins
 * (4.14 `lists_some_sessions`, `look_for`): of Antigravity's always, also before it has declared
 * itself; of another host, as declared.
 */
export function listsSome(host: string, declared?: { lists_some_sessions?: boolean }): boolean {
  return host === "antigravity" || declared?.lists_some_sessions === true;
}

/**
 * Whether this process of such a host may run several sessions at a time: none is asked for.
 * Antigravity's by what batolin knows of it; another's as its adapter declares them.
 */
export function runsSeveralSessions(
  host: string,
  { exe, args }: { exe: string; args: string },
  declared?: { host_process: HostProcess },
): boolean {
  if (host === "antigravity") return runsSeveral(exe, args);
  return declared !== undefined && runsManySessions(exe, args, declared.host_process);
}

/** The hosts of batolin's own adapters with one login, before any has declared itself (4.14). */
export const BUILTIN_SINGLE: readonly string[] = ["antigravity", "opencode"];

/**
 * Whether `host` has one login (4.14 `accounts: single`): as its adapter declared, else batolin's
 * own (BUILTIN_SINGLE). Such a host's one account is taken in only once it is enabled (4.15).
 */
export function singleLogin(
  host: string,
  declared?: { accounts?: "config_dir" | "single" },
): boolean {
  const accounts = declared?.accounts ?? (BUILTIN_SINGLE.includes(host) ? "single" : "config_dir");
  return accounts === "single";
}

/** Why a hello's default_account is refused: it differs from the builtin one; null when not. */
export function defaultAccountRefusal(declared: {
  host: string;
  default_account?: "implicit" | "explicit";
}): string | null {
  const builtin = BUILTIN_DEFAULT_ACCOUNT[declared.host];
  const said = declared.default_account ?? "implicit";
  if (builtin === undefined || said === builtin) return null;
  return `adapter.default_account for ${declared.host} is ${builtin}, not ${said}`;
}

/**
 * The command each builtin host needs (hosts.json's, else on PATH, 4.14 "什么时候拉"); none for
 * Antigravity, whose adapter reads the programs' data directories and lists nothing while there
 * are none.
 */
const HOST_COMMANDS: Record<string, string | null> = {
  "claude-code": "claude",
  antigravity: null,
  dsh: "dsh",
  codex: "codex",
  opencode: "opencode",
};

/**
 * How `batolin start` finds each builtin host's executable (4.13 step 2): its command's name, the
 * versions its adapter takes, and its own installer's directories (4.14 `install_dirs`, known
 * before any hello; a hello that says otherwise is refused).
 */
export const BUILTIN_HOST_LOOKUP: Record<string, HostLookup> = {
  "claude-code": { command: "claude", range: null, installDirs: [] },
  antigravity: { command: "agy", range: null, installDirs: [] },
  // A host whose default account a person takes in (4.14 `explicit`): its own is not touched to
  // read a version. `codex --version` makes tmp/ in its CODEX_HOME (research/codex-probes §8).
  dsh: {
    command: "dsh",
    range: DSH_RANGE,
    installDirs: ["~/.local/share/dsh/bin"],
    scratchEnv: "DSH_HOME",
  },
  codex: { command: "codex", range: null, installDirs: [], scratchEnv: "CODEX_HOME" },
  // Not touched for its version either: its directories go by these; which versions a seat may
  // run is looked at before each batch.
  opencode: {
    command: "opencode",
    range: null,
    installDirs: ["~/.opencode/bin"],
    scratchEnv: ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"],
  },
};

/** Why a hello's install_dirs is refused: it differs from the builtin one; null when not. */
export function installDirsRefusal(declared: {
  host: string;
  install_dirs?: string[];
}): string | null {
  const builtin = BUILTIN_HOST_LOOKUP[declared.host]?.installDirs;
  const said = declared.install_dirs ?? [];
  if (builtin === undefined || JSON.stringify(said) === JSON.stringify(builtin)) return null;
  return `adapter.install_dirs for ${declared.host} is ${JSON.stringify(builtin)}, not ${JSON.stringify(said)}`;
}

/** A builtin adapter's entry point next to this module (main.ts from source, else .js). */
const entry = (host: string) =>
  fileURLToPath(
    new URL(
      `../adapters/${host}/main${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`,
      import.meta.url,
    ),
  );

/** The Claude Code adapter's entry point. */
export const CLAUDE_CODE_MAIN = entry("claude-code");
/** The Antigravity adapter's entry point. */
export const ANTIGRAVITY_MAIN = entry("antigravity");

/** How long to wait before starting an adapter again, by consecutive failures. */
export interface Backoff {
  initialMs: number;
  factor: number;
  maxMs: number;
  /** A run at least this long counts as stable: the next exit starts from initialMs again. */
  stableMs: number;
}

/** 4.13 "自带适配器的拉起": 1 s, doubling, up to 60 s; a 60 s run resets it. */
export const BUILTIN_BACKOFF: Backoff = {
  initialMs: 1_000,
  factor: 2,
  maxMs: 60_000,
  stableMs: 60_000,
};
/** How long a stopping adapter has after SIGTERM before SIGKILL (4.13). */
export const BUILTIN_STOP_GRACE_MS = 10_000;
/** Where a builtin adapter's output goes, in the data directory (4.13). */
export const builtinLogName = (host: string) => `adapter-${host}.log`;

/** A started adapter process, as the supervisor sees it. */
export interface BuiltinChild {
  readonly pid: number | undefined;
  /** The local process's end of the connection the child inherits on fd 3. */
  readonly connection: Socket | null;
  kill(signal: NodeJS.Signals): boolean;
  /** Called once, when the process has exited (or could not be started). */
  onExit(fn: (code: number | null, signal: NodeJS.Signals | null) => void): void;
}

/** local.status `builtin_adapters` (4.14). */
export interface BuiltinState {
  host: string;
  state:
    | "running"
    | "starting"
    | "backoff"
    | "unavailable"
    | "disabled"
    | "stopping"
    | "waiting_external";
  pid: number | null;
  /**
   * The last run's exit code, the signal that ended it, or `spawn_failed` when it could not be
   * started; null before the first exit.
   */
  last_exit: number | string | null;
  /** When it is started again, while in backoff. */
  next_start_at: string | null;
}

export interface BuiltinOptions {
  hosts: readonly string[];
  /**
   * Whether `host` is to have a builtin adapter at all (default: every host). A host this says
   * no to has none: not started (one running is stopped), not in `states()`, and its adapter
   * connections are not refused `taken`. Unlike `enabled` (`builtin` false), nothing is said of
   * it: an external adapter is not expected instead. Antigravity's: `adapters.antigravity.enabled`.
   */
  active?: (host: string) => boolean;
  /**
   * Whether a host that is to have none any more still has instances to end through the one
   * running (4.8: its last account taken out; a batch that runs is finished first): it is
   * stopped once this says no. Default never.
   */
  finishing?: (host: string) => boolean;
  /** `adapters.<host>.builtin` of the adopted local configuration (default true). */
  enabled: (host: string) => boolean;
  /** Whether the host's command is on PATH. */
  available: (host: string) => boolean;
  /** The executable `host`'s adapter is started with now; one that changed starts it again. */
  exe?: (host: string) => string | null;
  /** Looks for `host`'s executable again if the one recorded is gone; reconcile follows. */
  refind?: (host: string) => void;
  /** Whether the adapter of `host` is in the middle of work a stop would cut short. */
  busy?: (host: string) => boolean;
  /** Whether an adapter other than the builtin one is connected for `host`. */
  externalConnected: (host: string) => boolean;
  start: (host: string) => BuiltinChild;
  /** Serves the child's inherited connection, known as the builtin adapter of `host`. */
  adopt: (host: string, connection: Socket) => void;
  backoff: Backoff;
  /** How long a stopping adapter has after SIGTERM before SIGKILL. */
  stopGraceMs: number;
  timers: {
    set(fn: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  };
  now: () => number;
  log: (line: string) => void;
}

interface Slot {
  child: BuiltinChild | null;
  startedAt: number;
  connected: boolean;
  stopping: boolean;
  failures: number;
  timer: unknown;
  nextAt: number | null;
  lastExit: number | string | null;
  unavailable: boolean;
  /** The executable the running child was started with. */
  exe: string | null;
  /** Resolves when the running child has exited. */
  exited: Promise<void> | null;
}

export class BuiltinAdapters {
  private readonly o: BuiltinOptions;
  private readonly slots = new Map<string, Slot>();
  /** Hosts whose builtin false was logged: once per change, not at every check. */
  private readonly toldDisabled = new Set<string>();
  private began = false;
  private stopped = false;

  constructor(o: BuiltinOptions) {
    this.o = o;
  }

  /** Starts what should run: called when the local process has started. */
  start(): void {
    this.began = true;
    this.reconcile();
  }

  /**
   * Compares what should run with what runs (the local configuration adopted again, the
   * periodic check, an external adapter gone): starts, or stops one whose builtin is now false.
   */
  reconcile(): void {
    if (!this.began || this.stopped) return;
    for (const host of this.o.hosts) {
      if (!this.active(host)) {
        const idle = this.slots.get(host);
        if (idle !== undefined && idle.timer !== null) {
          this.o.timers.clear(idle.timer);
          idle.timer = null;
          idle.nextAt = null;
        }
        if (idle?.child && !idle.stopping && this.o.finishing?.(host) !== true) {
          void this.stopChild(host);
        }
        continue;
      }
      const s = this.slot(host);
      if (!this.o.enabled(host)) {
        if (!this.toldDisabled.has(host)) {
          this.toldDisabled.add(host);
          this.o.log(`adapter ${host}: builtin is false; an external adapter connects instead`);
        }
        if (s.timer !== null) {
          this.o.timers.clear(s.timer);
          s.timer = null;
          s.nextAt = null;
        }
        if (s.child !== null && !s.stopping) void this.stopChild(host);
        continue;
      }
      this.toldDisabled.delete(host);
      if (s.child !== null || s.timer !== null) {
        this.exeChanged(host, s);
        continue;
      }
      this.run(host);
    }
    // builtin true or false, hosts enabled or not: disabled and waiting_external follow it.
    this.changed();
  }

  /**
   * The host's executable is another by now (hosts.json brought up to date): the running adapter
   * would go on with the old one, so it is started again, once no batch of it would be cut short.
   * None now is no reason to stop it: one gone is looked for again, and what is found starts it
   * again here.
   */
  private exeChanged(host: string, s: Slot): void {
    if (s.child === null || s.stopping) return;
    const exe = this.o.exe?.(host) ?? null;
    if (exe === null) this.o.refind?.(host);
    if (exe === null || exe === s.exe || this.o.busy?.(host) === true) return;
    this.o.log(`adapter ${host}: its host's executable is ${exe} now; started again with it`);
    void this.stopChild(host);
  }

  /** The adapter started here said hello (`running`), or its connection is gone. */
  connected(host: string, on: boolean): void {
    const s = this.slots.get(host);
    if (s !== undefined) s.connected = on;
    this.changed();
  }

  private readonly changeListeners = new Set<() => void>();

  /** Called when what states() gives may have changed (local.follow). Returns what removes it. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private changed(): void {
    for (const l of [...this.changeListeners]) {
      try {
        l();
      } catch {
        // A listener's failure is not the builtin adapters'.
      }
    }
  }

  /**
   * Whether an adapter connection for `host` other than the started one is refused `taken`:
   * while builtin is true, also while the builtin one is in backoff or unavailable (4.13).
   */
  manages(host: string): boolean {
    return this.o.hosts.includes(host) && this.active(host) && this.o.enabled(host);
  }

  /**
   * A host whose command was not found is looked for again, and its adapter started if it is there
   * now: asked for how they stand, so that what is said is so. The first `batolin start` records what
   * it finds outside PATH (hosts.json) after this process began, and with nothing changed in
   * config.json the next check could be a minute away.
   */
  lookAgain(): void {
    if (!this.began || this.stopped) return;
    for (const host of this.o.hosts) {
      // One turned off since keeps its mark: its program is not looked for, let alone run.
      const s = this.manages(host) ? this.slots.get(host) : undefined;
      if (s?.unavailable === true && s.child === null && this.o.available(host)) this.run(host);
    }
  }

  states(): BuiltinState[] {
    // One still stopping after it was made inactive is listed until it is gone.
    const listed = this.o.hosts.filter((h) => this.active(h) || this.slots.get(h)?.child);
    return listed.map((host) => {
      const s = this.slots.get(host);
      let state: BuiltinState["state"];
      if (s?.child) state = s.stopping ? "stopping" : s.connected ? "running" : "starting";
      else if (!this.o.enabled(host)) state = "disabled";
      else if (s?.unavailable) state = "unavailable";
      // builtin became true while an external adapter is connected: started once it goes.
      else if ((s?.nextAt ?? null) === null && this.o.externalConnected(host)) {
        state = "waiting_external";
      } else state = "backoff";
      return {
        host,
        state,
        pid: s?.child?.pid ?? null,
        last_exit: s?.lastExit ?? null,
        next_start_at:
          s?.nextAt === null || s?.nextAt === undefined ? null : new Date(s.nextAt).toISOString(),
      };
    });
  }

  private active(host: string): boolean {
    return this.o.active?.(host) ?? true;
  }

  /** Nothing is started from now on (the local process is stopping, 4.13). */
  quiesce(): void {
    this.stopped = true;
    for (const s of this.slots.values()) {
      if (s.timer !== null) this.o.timers.clear(s.timer);
      s.timer = null;
      s.nextAt = null;
    }
  }

  /**
   * local stop (4.13, after the streams have ended): SIGTERM to every adapter started here,
   * SIGKILL after stopGraceMs. Nothing is started again. Resolves once they have exited.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    const waits: Promise<void>[] = [];
    for (const [host, s] of this.slots) {
      if (s.timer !== null) this.o.timers.clear(s.timer);
      s.timer = null;
      s.nextAt = null;
      waits.push(this.stopChild(host));
    }
    await Promise.all(waits);
  }

  /** SIGTERM to the child of `host`, SIGKILL after the grace period; resolves when it exited. */
  private stopChild(host: string): Promise<void> {
    const s = this.slot(host);
    const child = s.child;
    const exited = s.exited;
    if (child === null || exited === null) return Promise.resolve();
    if (!s.stopping) {
      s.stopping = true;
      this.changed();
      child.kill("SIGTERM");
      const kill = this.o.timers.set(() => {
        if (s.child !== child) return;
        this.o.log(`adapter ${host}: still running ${this.o.stopGraceMs / 1000} s after SIGTERM`);
        child.kill("SIGKILL");
      }, this.o.stopGraceMs);
      void exited.then(() => this.o.timers.clear(kill));
    }
    return exited;
  }

  private slot(host: string): Slot {
    let s = this.slots.get(host);
    if (s === undefined) {
      s = {
        child: null,
        startedAt: 0,
        connected: false,
        stopping: false,
        failures: 0,
        timer: null,
        nextAt: null,
        lastExit: null,
        unavailable: false,
        exe: null,
        exited: null,
      };
      this.slots.set(host, s);
    }
    return s;
  }

  /** Starts the adapter of `host` now, unless something says not to. */
  private run(host: string): void {
    const s = this.slot(host);
    s.timer = null;
    s.nextAt = null;
    if (this.stopped || !this.active(host) || !this.o.enabled(host)) return;
    // false → true: an external adapter still connected stays; started once it is gone.
    if (this.o.externalConnected(host)) return;
    if (!this.o.available(host)) {
      if (!s.unavailable) {
        this.o.log(
          `adapter ${host}: ${HOST_COMMANDS[host] ?? host} is not on PATH, nor found by batolin start; not started`,
        );
      }
      s.unavailable = true;
      this.changed();
      return;
    }
    s.unavailable = false;
    s.exe = this.o.exe?.(host) ?? null;
    let child: BuiltinChild;
    try {
      child = this.o.start(host);
    } catch (error) {
      this.exitedRun(host, "spawn_failed", `not started: ${(error as Error).message}`, false);
      return;
    }
    let done: () => void = () => {};
    s.exited = new Promise((r) => {
      done = r;
    });
    s.child = child;
    s.connected = false;
    s.stopping = false;
    s.startedAt = this.o.now();
    this.changed();
    this.o.log(`adapter ${host}: started (pid ${child.pid ?? "?"})`);
    if (child.connection !== null) this.o.adopt(host, child.connection);
    child.onExit((code, signal) => {
      if (s.child !== child) return;
      const stopped = s.stopping;
      s.child = null;
      s.connected = false;
      s.stopping = false;
      s.exited = null;
      done();
      if (this.o.now() - s.startedAt >= this.o.backoff.stableMs) s.failures = 0;
      const how = signal !== null ? `signal ${signal}` : `code ${code ?? "?"}`;
      this.exitedRun(host, signal ?? code ?? "spawn_failed", how, stopped);
    });
  }

  private exitedRun(host: string, exit: number | string, how: string, stopped: boolean): void {
    const s = this.slot(host);
    s.lastExit = exit;
    this.changed();
    // Not to run now (the local process stopping, builtin false, or no longer active): not
    // started again.
    if (this.stopped || !this.active(host) || !this.o.enabled(host)) {
      this.o.log(`adapter ${host}: exited (${how})`);
      return;
    }
    if (stopped) {
      // Stopped because builtin became false, which is true again by now, or for its host's
      // executable: started at once.
      this.o.log(`adapter ${host}: exited (${how}); starting it again`);
      this.run(host);
      return;
    }
    const b = this.o.backoff;
    const wait = Math.min(b.maxMs, b.initialMs * b.factor ** s.failures);
    s.failures++;
    s.nextAt = this.o.now() + wait;
    this.o.log(`adapter ${host}: exited (${how}); started again in ${Math.round(wait / 1000)} s`);
    s.timer = this.o.timers.set(() => this.run(host), wait);
  }
}

/** The command of `host` that was not found, by what its builtin adapter is; null when it was. */
export function missingCommand(host: string, states: readonly BuiltinState[]): string | null {
  const its = states.find((s) => s.host === host);
  return its?.state === "unavailable" ? (HOST_COMMANDS[host] ?? null) : null;
}

/**
 * Whether the command a builtin host needs is there: the one `batolin start` recorded
 * (hosts.json, its file still there), else on `path`.
 */
export function hostAvailable(
  host: string,
  path: string | undefined,
  recorded: string | null = null,
): boolean {
  const command = HOST_COMMANDS[host];
  if (command === undefined) return false;
  if (command === null) return true;
  if (recorded !== null && basename(recorded) === command && isExecutable(recorded)) return true;
  return onPath(command, path);
}

function isExecutable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * A builtin adapter's environment: this process's, without the empty and relative entries of PATH
 * (it runs in the directory the first command was given in, so one is a project's), and the
 * host's executable batolin start found.
 */
export function builtinEnv(o: {
  home: string;
  env: NodeJS.ProcessEnv;
  hostExe?: string | null;
}): NodeJS.ProcessEnv {
  const path = o.env["PATH"];
  return {
    ...o.env,
    ...(path === undefined ? {} : { PATH: absolutePath(path) }),
    BATOLIN_HOME: o.home,
    ...(o.hostExe ? { BATOLIN_HOST_EXE: o.hostExe } : {}),
  };
}

/**
 * Starts the adapter of `host` as a child of the local process: the same node, the entry point
 * of this installation by absolute path, the local process's environment (cleaned of the
 * session's variables when the local process was started, 4.11) plus BATOLIN_HOME, and
 * `--builtin=<this pid>`, with a pipe (a pair of unix sockets) on fd 3: the adapter's only
 * connection to this process, served through `adopt`. The pid is passed rather than read by the
 * adapter at its start: a
 * local process that died before the adapter got that far would otherwise go unnoticed (the
 * adapter would take launchd for its parent). Its output is written to `logPath`, rotated past
 * 1 MiB like the local process's own log.
 */
export function spawnBuiltin(
  host: string,
  o: { home: string; logPath: string; env: NodeJS.ProcessEnv; hostExe?: string | null },
): BuiltinChild {
  if (!(BUILTIN_HOSTS as readonly string[]).includes(host)) {
    throw new Error(`no adapter comes with batolin for ${host}`);
  }
  const log = new LocalLog(o.logPath);
  // fd 3: a pipe, which is a pair of unix sockets: the adapter's connection to this process.
  const child: ChildProcess = spawn(process.execPath, [entry(host), `--builtin=${process.pid}`], {
    stdio: ["ignore", "pipe", "pipe", "pipe"],
    // The host's executable batolin start found (hosts.json): the adapter runs it for the
    // host's bare name (4.14 "什么时候拉"); none: the name, on PATH.
    env: builtinEnv(o),
  });
  const connection = (child.stdio[3] as Socket | null | undefined) ?? null;
  const write = (chunk: Buffer) => log.writeRaw(chunk.toString("utf8"));
  child.stdout?.on("data", write);
  child.stderr?.on("data", write);
  let exited = false;
  const fns: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = [];
  const fire = (code: number | null, signal: NodeJS.Signals | null) => {
    if (exited) return;
    exited = true;
    for (const fn of fns) fn(code, signal);
  };
  child.on("exit", fire);
  child.on("error", (error) => {
    log.writeRaw(`${new Date().toISOString()} could not start the adapter: ${error.message}\n`);
    fire(null, null);
  });
  return {
    pid: child.pid,
    connection,
    kill: (signal) => child.kill(signal),
    onExit: (fn) => fns.push(fn),
  };
}
