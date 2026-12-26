// One batch of a Codex session (4.11, 4.14 `per_batch`; research/codex-probes §8, §9): one
// `codex exec` process, from its input to its exit.
//
//   first batch:  codex exec [seat's options] --json -C <cwd> [-s <mode>] [-m <model>] -
//   later ones:   the same, with `resume <session id>` before the `-`
//
// The text goes in on stdin, never in argv. The options come before `resume`: -C and -s are
// options of exec only. On stdout, one JSON event per line:
//
//   thread.started {thread_id}    the session, new or resumed; before the turn is asked for
//   turn.started                  Codex took the batch
//   turn.completed | turn.failed {error: {message}}
//   error {message}               may be a retry's: the turn has not failed for it
//
// The batch ends with the process, not at turn.completed: a session with a goal set goes on to
// further turns in the same process. An interrupted turn ends with no event of its own.
//
// Approvals: exec refuses every request itself, at once, and the turn goes on; none gets here.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { runPs } from "../../local/ps.ts";
import { startError } from "../start-error.ts";
import {
  clip,
  type StartFailure,
  startFailure,
  type TurnFailure,
  turnFailure,
} from "./failures.ts";
import { sandboxArgs } from "./sandbox.ts";

/** A Codex session's id: a bare UUID. `exec resume` would take any other text as a name. */
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** How much of the end of stderr is kept, to tell why a batch did not start. */
const STDERR_KEPT = 8 * 1024;

/** How long after its exit the rest of a process's output is waited for. */
const OUTPUT_GRACE_MS = 1_000;

export interface BatchOptions {
  exe: string;
  /** The seat's own options of `codex exec` (start.argv after the executable). */
  extraArgs?: readonly string[];
  cwd: string;
  /** The process's whole environment, as given. */
  env: Readonly<Record<string, string>>;
  /** The session to go on with, or null for a new one, whose id Codex chooses. */
  resume: string | null;
  sandbox: string;
  /** The seat's own endpoint (4.14), let through the sandbox while it is there; null: none. */
  socket?: string | null;
  model: string | null;
  prompt: string;
  /** Called once when Codex began the batch's turn, with the session's id. */
  onRead?: (sessionId: string) => void;
  timeoutMs: number;
  killGraceMs?: number;
  signal?: AbortSignal;
}

export interface BatchResult {
  /** The session Codex named, or null when it named none. */
  sessionId: string | null;
  /** Whether Codex began a turn with the batch. */
  read: boolean;
  /** Why no turn began, or null when one did. */
  failure: StartFailure | null;
  /** How the last turn ended; null when no event said (interrupted, killed, or none began). */
  turn: "completed" | "failed" | null;
  /** The class of a failed turn (4.16); null when it did not fail. */
  turnFailure: TurnFailure | null;
  timedOut: boolean;
  exit: number | null;
  signal: NodeJS.Signals | null;
  /** What went wrong, for the log and for a person. */
  error: string | null;
}

/** The arguments of a batch's `codex exec`; the text is not among them. */
export function execArgs(o: {
  extraArgs?: readonly string[];
  cwd: string;
  sandbox: string;
  socket?: string | null;
  model: string | null;
  resume: string | null;
}): string[] {
  return [
    "exec",
    ...(o.extraArgs ?? []),
    "--json",
    "-C",
    o.cwd,
    ...sandboxArgs(o.sandbox, o.cwd, o.socket ?? null),
    ...(o.model === null ? [] : [`--model=${o.model}`]),
    ...(o.resume === null ? [] : ["resume", o.resume]),
    "-",
  ];
}

/** Ends a process group for good; one that is gone is no error. */
function killGroup(pgid: number): void {
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    // Gone already.
  }
}

/** The process groups led by a process below `pid`; none when ps does not say. */
async function groupsBelow(pid: number): Promise<number[]> {
  let out: string;
  try {
    out = await runPs(["-A", "-o", "pid=,ppid=,pgid="], { timeout: 2_000, maxBuffer: 8 << 20 });
  } catch {
    return [];
  }
  const rows = out.split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const below = new Set([pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [p = 0, parent = 0] of rows) {
      if (p > 1 && below.has(parent) && !below.has(p)) grew = below.add(p) !== undefined;
    }
  }
  return rows.flatMap(([p = 0, , pgid = 0]) =>
    p !== pid && p === pgid && below.has(p) ? [p] : [],
  );
}

/** Runs one batch to its process's end; never rejects. */
export function runBatch(o: BatchOptions): Promise<BatchResult> {
  const result: BatchResult = {
    sessionId: null,
    read: false,
    failure: null,
    turn: null,
    turnFailure: null,
    timedOut: false,
    exit: null,
    signal: null,
    error: null,
  };
  if (o.resume !== null && !SESSION_ID.test(o.resume)) {
    return Promise.resolve({ ...result, failure: "bad_resume", error: "not a Codex session id" });
  }
  if (o.signal?.aborted) {
    return Promise.resolve({ ...result, failure: "not_started", error: "stopped" });
  }
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      // A process group of its own: ending the batch ends what Codex started too.
      // Closed since the seat was launched: as without one, not a path to nothing.
      const socket = o.socket && existsSync(o.socket) ? o.socket : null;
      child = spawn(o.exe, execArgs({ ...o, socket }), {
        cwd: o.cwd,
        env: { ...o.env },
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
    } catch (error) {
      resolve({ ...result, failure: "not_started", error: startError(error, o.cwd) });
      return;
    }
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const signal = (s: NodeJS.Signals) => {
      // Never after it is gone: its pid, and its group's, may be another process's by then.
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      try {
        process.kill(-child.pid, s);
      } catch {
        child.kill(s);
      }
    };
    /**
     * For good: the commands the batch started, in process groups of their own, are looked for
     * first and ended with it.
     */
    const kill = async () => {
      const { pid } = child;
      const below = pid === undefined ? [] : await groupsBelow(pid);
      signal("SIGKILL");
      for (const g of below) killGroup(g);
    };
    const end = () => {
      if (killTimer !== null) return;
      // Codex interrupts its turn on SIGTERM and exits by itself.
      signal("SIGTERM");
      killTimer = setTimeout(() => void kill(), o.killGraceMs ?? 5_000);
      killTimer.unref();
    };
    const timer = setTimeout(() => {
      result.timedOut = true;
      end();
    }, o.timeoutMs);
    timer.unref();
    o.signal?.addEventListener("abort", end, { once: true });

    const handle = (m: Record<string, unknown>) => {
      switch (m["type"]) {
        case "thread.started": {
          const id = m["thread_id"];
          if (typeof id !== "string" || !SESSION_ID.test(id)) return;
          result.sessionId = id;
          if (o.resume !== null && id !== o.resume) {
            result.failure = "resume_copy";
            result.error = `resumed as another session, ${id}`;
            end();
          }
          return;
        }
        case "turn.started":
          result.turn = null;
          result.turnFailure = null;
          if (result.read || result.sessionId === null || result.failure !== null) return;
          result.read = true;
          o.onRead?.(result.sessionId);
          return;
        case "turn.completed":
          result.turn = "completed";
          return;
        case "turn.failed": {
          const error = m["error"] as { message?: unknown } | null | undefined;
          const message = typeof error?.message === "string" ? error.message : "turn failed";
          result.turn = "failed";
          result.turnFailure = turnFailure(message);
          result.error = clip(message);
          return;
        }
      }
    };
    let buffer = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        let m: unknown;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof m === "object" && m !== null) handle(m as Record<string, unknown>);
      }
    });
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEPT);
    });

    let spawnError: string | null = null;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer !== null) clearTimeout(killTimer);
      o.signal?.removeEventListener("abort", end);
      if (!result.read && result.failure === null) {
        if (spawnError !== null || result.timedOut || o.signal?.aborted) {
          result.failure = "not_started";
          result.error = spawnError ?? (result.timedOut ? "timed out" : "stopped");
        } else {
          const why = startFailure(stderr, result.exit);
          result.failure = why.code;
          result.error = why.reason;
        }
      }
      resolve(result);
    };
    child.on("error", (error) => {
      // Never started (no such program or directory): `close` may not come.
      if (child.pid !== undefined) return;
      spawnError = startError(error, o.cwd);
      settle();
    });
    child.on("exit", (code, sig) => {
      result.exit = code;
      result.signal = sig;
      // Stopped: what is left of its own group goes too, whatever it does with SIGTERM.
      if (killTimer !== null && child.pid !== undefined) killGroup(child.pid);
      // `close` waits for stdout too, which a command the session left running may still hold.
      setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle();
      }, OUTPUT_GRACE_MS).unref();
    });
    child.on("close", settle);
    // Codex reads stdin to its end before it starts; gone before that, `close` says why.
    child.stdin?.on("error", () => {});
    child.stdin?.end(o.prompt);
  });
}
