// One batch of a dsh session (4.11 "dsh", decision 0038; research/dsh-probes §8): a process of
// the seat's profile (`dsh --profile <name>`, its sdk app) speaking newline-delimited JSON-RPC
// on stdio, for one turn, then shut down.
//
//   initialize {cwd, provider, model}
//   first batch:  session/query "/permission <preset>" (when the seat names one; no model call)
//   later ones:   session/resume {sessionId}; refused while a person has it open in dsh's web
//   session/prompt {sessionId, contentBlocks}   the batch, as one text block
//   session/wait {sessionId}                    until the session is idle, queued turns included
//   shutdown
//
// Nothing from outside goes into argv: the session id and the prompt go over stdin as JSON.
// Approval requests (0038): by default not asked for, and dsh's own handler refuses them at once
// (`unavailable`) and the turn goes on. With `approvals` they come to this client, are reported as
// waiting, and are answered `rejected` once no one has answered within the time; never allowed.
// A request that comes without `approvals` is answered `rejected` at once.

import { spawn } from "node:child_process";
import { startError } from "../start-error.ts";
import { type TurnError, turnErrorOf } from "./failures.ts";

/**
 * A session batolin starts (headless, `session-<uuid>`), as the sdk app takes them; anything else
 * is refused before it is sent (research/dsh: dsh headless makes this shape).
 */
export const LAUNCHED_SESSION_ID =
  /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Any dsh session's id (4.11 "dsh"): `session-<uuid>` (headless, batolin's) or a bare `<uuid>`
 * (ACP and the TUIs, the sessions a person opens). Nothing else: an id is also a directory name.
 */
export const SESSION_ID =
  /^(session-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** dsh's permission presets (4.11 "dsh"); a seat's permission_mode is one of them. */
export const PERMISSION_PRESETS = ["read-only", "workspace-write", "danger-full-access"] as const;

export interface BatchOptions {
  /** The executable and the options before the batch's own (the seat's start.argv). */
  exe: string;
  extraArgs?: readonly string[];
  cwd: string;
  /** The process's whole environment, as given. */
  env: Readonly<Record<string, string>>;
  sessionId: string;
  /** A first batch makes the session; a later one resumes it. */
  first: boolean;
  provider: string;
  model: string;
  /** A preset applied to a new session before its first prompt, or null. */
  permissionMode: string | null;
  prompt: string;
  /** Called once with the process's pid, once it runs. */
  onStarted?: (pid: number | null) => void;
  /** Called once when dsh has taken the batch into the session (its message id). */
  onRead?: () => void;
  /** Each `session.event` as it comes (for state and signals). */
  onEvent?: (type: string, data: unknown) => void;
  /** Ask for approval requests (`start.options.approvals` is `ask`), answered after this long. */
  approvals?: { timeoutMs: number };
  /** An approval waits (its tool and call id), or none waits any longer (null). */
  onApproval?: (pending: { tool: string; toolUseId: string | null } | null) => void;
  timeoutMs: number;
  killGraceMs?: number;
  signal?: AbortSignal;
}

export type BatchFailure =
  /** The process could not be started, or ended before dsh took the batch. */
  | "not_started"
  /** The session is open elsewhere (a person in dsh's web): try again later. */
  | "still_running"
  /** The session could not be resumed for another reason (gone, unreadable). */
  | "bad_resume"
  /** initialize refused the provider or model. */
  | "bad_start";

export interface BatchResult {
  /** Whether dsh took the batch into the session. */
  read: boolean;
  /** Why the batch did not run, or null. */
  failure: BatchFailure | null;
  /** The last turn/end's reason kind (`completed`, `error`, …), or null when none came. */
  turnEnd: string | null;
  /** The error that turn ended in, or null. */
  turnError: TurnError | null;
  timedOut: boolean;
  exit: number | null;
  signal: NodeJS.Signals | null;
  /** What went wrong, for the log. */
  error: string | null;
}

class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** Runs one batch to its end; never rejects. */
export function runBatch(o: BatchOptions): Promise<BatchResult> {
  const result: BatchResult = {
    read: false,
    failure: null,
    turnEnd: null,
    turnError: null,
    timedOut: false,
    exit: null,
    signal: null,
    error: null,
  };
  if (!LAUNCHED_SESSION_ID.test(o.sessionId)) {
    return Promise.resolve({ ...result, failure: "bad_resume", error: "not a session id" });
  }
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      // A process group of its own: ending the batch ends what dsh started too.
      child = spawn(o.exe, [...(o.extraArgs ?? [])], {
        cwd: o.cwd,
        env: { ...o.env },
        stdio: ["pipe", "pipe", "ignore"],
        detached: true,
      });
    } catch (error) {
      resolve({ ...result, failure: "not_started", error: startError(error, o.cwd) });
      return;
    }
    o.onStarted?.(child.pid ?? null);
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const signal = (s: NodeJS.Signals) => {
      // Never after it is gone: its pid, and its group's, may be another process's by then.
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        if (child.pid === undefined) return;
        process.kill(-child.pid, s);
      } catch {
        try {
          child.kill(s);
        } catch {
          // Gone already.
        }
      }
    };
    const end = () => {
      signal("SIGTERM");
      if (killTimer === null) {
        killTimer = setTimeout(() => signal("SIGKILL"), o.killGraceMs ?? 5_000);
        killTimer.unref();
      }
    };
    const timer = setTimeout(() => {
      result.timedOut = true;
      end();
    }, o.timeoutMs);
    timer.unref();
    const onAbort = () => end();
    if (o.signal?.aborted) end();
    else o.signal?.addEventListener("abort", onAbort, { once: true });

    // The JSON-RPC client: requests by id; notifications and the server's requests as they come.
    let nextId = 0;
    const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
    const exited = new Promise<void>((done) => {
      child.on("close", (code, sig) => {
        result.exit = code;
        result.signal = sig;
        if (killTimer !== null) clearTimeout(killTimer);
        killTimer = null;
        for (const w of waiting.values()) w.fail(new Error("dsh exited"));
        waiting.clear();
        done();
      });
    });
    child.on("error", (error) => {
      const said = new Error(startError(error, o.cwd));
      result.error ??= said.message;
      for (const w of waiting.values()) w.fail(said);
      waiting.clear();
    });
    const write = (message: object) => {
      try {
        child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      } catch {
        // The process is gone; its close settles what waits.
      }
    };
    const request = (method: string, params: object) =>
      new Promise<unknown>((ok, fail) => {
        nextId += 1;
        waiting.set(nextId, { ok, fail });
        write({ id: nextId, method, params });
      });
    child.stdin?.on("error", () => {});
    let buffer = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let m: Record<string, unknown>;
        try {
          m = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        handle(m);
      }
    });
    const handle = (m: Record<string, unknown>) => {
      const id = m["id"];
      if (typeof id === "number" && ("result" in m || "error" in m)) {
        const w = waiting.get(id);
        waiting.delete(id);
        if (w === undefined) return;
        const e = m["error"] as { code?: unknown; message?: unknown } | undefined;
        if (e !== undefined) {
          w.fail(
            new RpcError(typeof e.code === "number" ? e.code : 0, String(e.message ?? "error")),
          );
        } else w.ok(m["result"]);
        return;
      }
      const method = m["method"];
      if (typeof method !== "string") return;
      if (id !== undefined) {
        // A request from dsh. Only an approval is expected, and it is never allowed (0038).
        if (method !== "approval/request") {
          write({ id, error: { code: -32601, message: `not handled: ${method}` } });
        } else if (o.approvals === undefined) {
          write({ id, result: { outcome: "rejected" } });
        } else {
          const params = (m["params"] ?? {}) as { toolName?: unknown; callId?: unknown };
          const tool = typeof params.toolName === "string" ? params.toolName : "unknown";
          const toolUseId = typeof params.callId === "string" ? params.callId : null;
          approvals.add(id);
          o.onApproval?.({ tool, toolUseId });
          const answer = setTimeout(() => {
            if (!approvals.delete(id)) return;
            // No one can approve it from batolin yet: rejected, never allowed.
            write({ id, result: { outcome: "rejected" } });
            if (approvals.size === 0) o.onApproval?.(null);
          }, o.approvals.timeoutMs);
          answer.unref();
          answerTimers.push(answer);
        }
        return;
      }
      if (method === "session.event") {
        const params = m["params"] as { event?: { type?: unknown; data?: unknown } } | undefined;
        const event = params?.event;
        if (typeof event?.type !== "string") return;
        if (event.type === "turn/end") {
          const reason = (event.data as { reason?: { kind?: unknown } } | undefined)?.reason;
          if (typeof reason?.kind === "string") {
            result.turnEnd = reason.kind;
            result.turnError = turnErrorOf(reason);
          }
        }
        o.onEvent?.(event.type, event.data);
      }
    };

    const approvals = new Set<unknown>();
    const answerTimers: ReturnType<typeof setTimeout>[] = [];
    const text = (t: string) => [{ type: "text", text: t }];
    const run = async () => {
      try {
        await request("initialize", {
          cwd: o.cwd,
          provider: o.provider,
          model: o.model,
          ...(o.approvals === undefined ? {} : { approvalRequests: true }),
        });
      } catch (error) {
        // Refused (an unknown provider or model) or the process went: never got that far.
        const exitedFirst = !(error instanceof RpcError);
        result.failure = exitedFirst ? "not_started" : "bad_start";
        result.error = (error as Error).message;
        return;
      }
      try {
        if (o.first) {
          if (o.permissionMode !== null) {
            await request("session/query", {
              sessionId: o.sessionId,
              contentBlocks: text(`/permission ${o.permissionMode}`),
            });
          }
        } else {
          await request("session/resume", { sessionId: o.sessionId });
        }
      } catch (error) {
        const message = (error as Error).message;
        result.error = message;
        if (!(error instanceof RpcError)) result.failure = "not_started";
        else if (/already (owned|open)/.test(message)) result.failure = "still_running";
        else result.failure = "bad_resume";
        return;
      }
      try {
        await request("session/prompt", { sessionId: o.sessionId, contentBlocks: text(o.prompt) });
        result.read = true;
        o.onRead?.();
        await request("session/wait", { sessionId: o.sessionId });
      } catch (error) {
        result.error = (error as Error).message;
        if (!result.read) result.failure = "not_started";
      }
    };
    void run()
      .then(async () => {
        // A clean stop; the process is ended when it does not go by itself.
        const stopped = request("shutdown", {}).catch(() => {});
        await Promise.race([stopped, exited]);
        try {
          child.stdin?.end();
        } catch {
          // Gone already.
        }
        const grace = setTimeout(end, o.killGraceMs ?? 5_000);
        grace.unref();
        await exited;
        clearTimeout(grace);
      })
      .finally(() => {
        if (killTimer !== null) clearTimeout(killTimer);
        for (const a of answerTimers) clearTimeout(a);
        if (approvals.size > 0) o.onApproval?.(null);
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", onAbort);
        resolve(result);
      });
  });
}
