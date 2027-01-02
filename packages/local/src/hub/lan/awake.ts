// The LAN hub's request not to sleep while idle (5.11 "睡眠", decision 0026): the hub's machine
// sleeping when idle is the commonest "hub not online", and its owner often does not know. Only
// idle sleep is held off; closing the lid or sleeping by hand still sleep. `hub start
// --allow-idle-sleep` makes no request (recorded in hub.json, followed when the hub is started
// alongside the local process).
//
// - macOS: `/usr/bin/caffeinate -i -w <hub pid>` (-i: idle sleep only; -w: it ends with the hub,
//   a crash included).
// - Linux: `systemd-inhibit --what=idle --mode=block … tail --pid=<hub pid> -f /dev/null`, both
//   found in /usr/bin or /bin only (never through PATH); the inhibitor goes when tail ends with
//   the hub. `tail --pid` is GNU's: busybox's tail exits at once, and the request is then
//   unavailable.
// - Elsewhere, or without the tools: no request.
//
// Failing does not keep the hub from running: why is logged (hub.log) and shown by hub status.
// The helper process runs with an empty environment, its stdin and stdout closed, its stderr
// logged, in the hub's process group; the hub ends it when it stops.

import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import { existsSync } from "node:fs";

/** What `hub status` shows of the request. */
export type AwakeState =
  | { state: "requested" }
  | { state: "allowed" }
  | { state: "unavailable"; reason: string };

export interface AwakeOptions {
  /** hub.json's allow_idle_sleep: no request. */
  allow: boolean;
  /**
   * When idle-sleep suppression is not needed for another reason (e.g. a hub already handed over):
   * no helper is started and `hub.log` records this reason instead of `--allow-idle-sleep`.
   */
  notNeeded?: string;
  /** The hub's own pid: the helper ends with it. */
  pid?: number;
  platform?: string;
  log: (line: string) => void;
  /** Tests: in place of node:child_process spawn (given AWAKE_SPAWN as its options). */
  spawn?: (file: string, args: string[], options: SpawnOptions) => ChildProcess;
  /** Tests: in place of existsSync, for the tools' paths. */
  exists?: (path: string) => boolean;
}

/**
 * How the helper is started: an empty environment (nothing of the hub's is handed on), stdin and
 * stdout closed, stderr read (logged), in the hub's process group.
 */
export const AWAKE_SPAWN: SpawnOptions = {
  env: {},
  stdio: ["ignore", "ignore", "pipe"],
  detached: false,
};

export interface Awake {
  status(): AwakeState;
  /** The helper process's pid, or null (none started or already released). */
  helperPid(): number | null;
  /** Ends the helper early while the hub stays up (e.g. handed over) and marks sleep allowed. */
  release(reason: string): void;
  /** Ends the helper (the hub stopping). */
  stop(): void;
}

/** `name` in /usr/bin or /bin, or null. */
function tool(name: string, exists: (p: string) => boolean): string | null {
  for (const dir of ["/usr/bin", "/bin"]) {
    const path = `${dir}/${name}`;
    if (exists(path)) return path;
  }
  return null;
}

/** The helper's command for `platform`, or why there is none. */
export function awakeCommand(
  platform: string,
  pid: number,
  exists: (p: string) => boolean = existsSync,
): { file: string; args: string[] } | { none: string } {
  if (platform === "darwin") {
    const caffeinate = "/usr/bin/caffeinate";
    if (!exists(caffeinate)) return { none: `${caffeinate} is not there` };
    return { file: caffeinate, args: ["-i", "-w", String(pid)] };
  }
  if (platform === "linux") {
    const inhibit = tool("systemd-inhibit", exists);
    if (inhibit === null) return { none: "no systemd-inhibit in /usr/bin or /bin" };
    const tail = tool("tail", exists);
    if (tail === null) return { none: "no tail in /usr/bin or /bin" };
    return {
      file: inhibit,
      args: [
        "--what=idle",
        "--mode=block",
        "--who=batolin",
        "--why=batolin LAN hub",
        tail,
        `--pid=${pid}`,
        "-f",
        "/dev/null",
      ],
    };
  }
  return { none: `nothing to ask on ${platform}` };
}

/** Requests that the machine not sleep while idle, for as long as the hub runs (unless allowed). */
export function keepAwake(o: AwakeOptions): Awake {
  if (o.notNeeded !== undefined) {
    o.log(`idle sleep: not held off (${o.notNeeded})`);
    return {
      status: () => ({ state: "allowed" }),
      helperPid: () => null,
      release: () => {},
      stop: () => {},
    };
  }
  if (o.allow) {
    o.log("idle sleep: allowed (--allow-idle-sleep)");
    return {
      status: () => ({ state: "allowed" }),
      helperPid: () => null,
      release: () => {},
      stop: () => {},
    };
  }
  const cmd = awakeCommand(o.platform ?? process.platform, o.pid ?? process.pid, o.exists);
  if ("none" in cmd) {
    o.log(`idle sleep: not requested: ${cmd.none}`);
    let state: AwakeState = { state: "unavailable", reason: cmd.none };
    return {
      status: () => state,
      helperPid: () => null,
      release: (reason) => {
        if (state.state === "allowed") return;
        state = { state: "allowed" };
        o.log(`idle sleep: released (${reason})`);
      },
      stop: () => {},
    };
  }
  let state: AwakeState = { state: "requested" };
  let stopping = false;
  let released = false;
  let stderr = "";
  const child = (o.spawn ?? spawn)(cmd.file, cmd.args, AWAKE_SPAWN);
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (d: string) => {
    if (stderr.length < 2048) stderr += d;
  });
  const gone = (why: string) => {
    if (stopping) return;
    const detail = stderr.trim() === "" ? why : `${why}: ${stderr.trim().slice(0, 200)}`;
    state = { state: "unavailable", reason: `${cmd.file} ${detail}` };
    o.log(`idle sleep: not held off: ${state.reason}`);
  };
  child.on("error", (err) => gone(`could not start (${err.message})`));
  child.on("exit", (code, signal) => {
    // stderr is read to its end before the reason is written.
    if (child.stderr === null || child.stderr.readableEnded) {
      gone(`exited (${signal ?? code})`);
    } else child.stderr.once("end", () => gone(`exited (${signal ?? code})`));
  });
  o.log(`idle sleep: held off (${cmd.file})`);
  return {
    status: () => state,
    helperPid: () => (released ? null : (child.pid ?? null)),
    release: (reason) => {
      if (released) return;
      released = true;
      stopping = true;
      state = { state: "allowed" };
      o.log(`idle sleep: released (${reason})`);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    },
    stop: () => {
      stopping = true;
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    },
  };
}
