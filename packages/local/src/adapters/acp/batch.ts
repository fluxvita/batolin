// One batch of a session of a host that speaks ACP, the Agent Client Protocol (decision 0027;
// research/acp): the host's agent as a child process, newline-delimited JSON-RPC on its stdio, for
// one turn. Shared by such hosts; what is one host's own is its adapter's.
//
//   initialize {protocolVersion: 1}, with no client capability at all
//   first batch:  session/new {cwd, mcpServers}, which names the session
//   later ones:   session/resume, or session/load where there is only that (what it replays is
//                 thrown away); a host with neither is not taken: no batch would know the last
//   session/prompt  the batch, as one text block; its answer is the turn's end
//   stdin closed    the agent exits; the host keeps the session
//
// Permission requests are refused at once, never allowed and never passed on to a person. Nothing
// from outside goes into argv.
//
// What the agent writes is not trusted: the length and the depth of a line, how many updates come,
// and how much is replayed are limited (guardrails), and past a limit the process is ended.

import { spawn } from "node:child_process";
import { startError } from "../start-error.ts";

export const PROTOCOL_VERSION = 1;

/** ACP's error code for a host nobody has logged in to. */
const AUTH_REQUIRED = -32000;
const METHOD_NOT_FOUND = -32601;
/**
 * Errors that say by their kind that a prompt was never taken up: not logged in, and JSON-RPC's
 * for a request that is not one, a method or parameters it does not have, and ACP's for something
 * that is not there (a session).
 */
const NOT_TAKEN_UP: ReadonlySet<number> = new Set([
  ...[AUTH_REQUIRED, -32600, METHOD_NOT_FOUND, -32602, -32002],
]);

export const LIMITS = {
  /** One line of the agent's output. */
  lineBytes: 1024 * 1024,
  /** How deep its JSON is nested. */
  depth: 64,
  /**
   * Updates in a window. Counted over more than a second: what comes while batolin itself is held
   * up arrives all at once, and is no flood.
   */
  updates: 2_000,
  /** What it writes in such a window. */
  windowBytes: 64 * 1024 * 1024,
  windowMs: 10_000,
  /** All that session/load replays. It is not counted above. */
  replayBytes: 256 * 1024 * 1024,
  /** Everything before the prompt, the replay included. */
  setupMs: 5 * 60_000,
} as const;
export type Limits = { [K in keyof typeof LIMITS]: number };

/** A program that gives the session tools, as ACP's `mcpServers` names it: run by the agent. */
export interface McpServer {
  name: string;
  command: string;
  args: readonly string[];
  env: readonly { name: string; value: string }[];
}

/** What is seen of a turn while it runs. */
export interface Progress {
  /** The host asks its model's service once more. */
  retrying: boolean;
  /** Since when a tool has been running (epoch ms), the one that has the longest; null for none. */
  toolSince: number | null;
}

export interface BatchOptions {
  exe: string;
  /** What starts the host's agent (`acp`), and the seat's own options. */
  args?: readonly string[];
  cwd: string;
  /** The process's whole environment, as given. */
  env: Readonly<Record<string, string>>;
  /** The session to go on with, or null for a new one, which the host names. */
  resume: string | null;
  prompt: string;
  /** batolin's own server for the session; given for each batch, for the host does not keep it. */
  mcpServers?: readonly McpServer[];
  /** The host keeps a prompt from when it is sent, whatever becomes of the turn: `entered` is `yes`. */
  keepsPrompt?: boolean;
  /**
   * How long the turn may show no sign of going on, while no tool runs: no update but those isRetry
   * tells apart. It is then cancelled, with `quiet` set. Not given: for as long as timeoutMs.
   */
  quietMs?: number;
  /** Whether an update says only that the host asks its model's service again. */
  isRetry?: (update: Readonly<Record<string, unknown>>) => boolean;
  /** Called when that changes. */
  onProgress?: (progress: Progress) => void;
  /**
   * Called as the session is asked for, with its servers: the prompt waits for it, and where it
   * rejects nothing is sent, and the session is not waited for either.
   */
  ready?: () => Promise<void>;
  /** Batolin's version, told to the agent. */
  version: string;
  /**
   * Called once with the session's id, new or gone on with, before the prompt is sent, which waits
   * for it: a command the session runs may ask who it is at once. Throws: no prompt is sent. Not
   * waited for once the batch is stopped or the process has gone.
   */
  onSession?: (sessionId: string) => void | Promise<void>;
  /**
   * Called once when the turn is seen to have begun with the batch, with the session's id. What
   * this or onRefused throws goes into `error`, and the batch goes on.
   */
  onRead?: (sessionId: string) => void;
  /** Called for each permission request refused, with the tool's kind (ACP's list). */
  onRefused?: (kind: string) => void;
  timeoutMs: number;
  killGraceMs?: number;
  limits?: Partial<Limits>;
  signal?: AbortSignal;
}

export type BatchFailure =
  /** The process did not start, or ended or was ended before the prompt was sent. */
  | "not_started"
  /** The host asks to be logged in to. */
  | "not_logged_in"
  /** The session could not be gone on with. */
  | "bad_resume"
  /** Not an agent batolin can use: another protocol version, or no way to resume a session. */
  | "bad_start";

const STOP_REASONS = [
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
] as const;
export type StopReason = (typeof STOP_REASONS)[number];

export interface BatchResult {
  sessionId: string | null;
  /**
   * Whether the batch is in the session. `no`: the prompt was not sent, or was answered with an
   * error that says it was never taken up. `unknown`: it was sent, and nothing told that the turn
   * began; it is not to be sent again (4.14 `unconfirmed`).
   */
  entered: "yes" | "no" | "unknown";
  /** Why the batch did not get into the session; null when it did, or that is not known. */
  failure: BatchFailure | null;
  /** How the turn ended, by the host; null when it did not say. */
  stop: StopReason | null;
  /** The error the prompt was answered with, for the host's adapter to sort; null for none. */
  promptError: { code: number; data: unknown } | null;
  /** How many permission requests were refused. */
  refused: number;
  timedOut: boolean;
  /** Cancelled for having shown no sign of going on (quietMs). */
  quiet: boolean;
  exit: number | null;
  signal: NodeJS.Signals | null;
  /** What went wrong, for the log and for a person. */
  error: string | null;
}

/** Updates that only a turn sends: the first after the prompt tells that the turn has begun. */
const TURN_UPDATES: ReadonlySet<unknown> = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
]);

const TOOL_KINDS: ReadonlySet<unknown> = new Set([
  ...["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode"],
]);

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/** A session's id as a host may name it: kept, shown and sent back, so plain text and short. */
export function isSessionId(v: unknown): v is string {
  return typeof v === "string" && /^[\x21-\x7e]{1,256}$/.test(v);
}

/** One line of the host's text, as long as a log line may be. */
function clip(text: string): string {
  const line = text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

/** Whether JSON text is nested deeper than `max`; told before it is parsed. */
export function tooDeep(text: string, max: number): boolean {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") {
      if (++depth > max) return true;
    } else if (c === "}" || c === "]") depth--;
  }
  return false;
}

/**
 * The answer to a permission request: always a refusal. The one for this time only where there is
 * one, else the one the host remembers; null when it offers neither, and the turn is cancelled.
 */
export function refusal(options: unknown): string | null {
  if (!Array.isArray(options)) return null;
  for (const kind of ["reject_once", "reject_always"]) {
    const found = options.find(
      (o) => isObject(o) && o["kind"] === kind && typeof o["optionId"] === "string",
    ) as Json | undefined;
    if (found !== undefined) return found["optionId"] as string;
  }
  return null;
}

/** Runs one batch to its process's end; never rejects. */
export function runBatch(o: BatchOptions): Promise<BatchResult> {
  const limits: Limits = { ...LIMITS, ...o.limits };
  const graceMs = o.killGraceMs ?? 5_000;
  const result: BatchResult = {
    sessionId: null,
    entered: "no",
    failure: null,
    stop: null,
    promptError: null,
    refused: 0,
    timedOut: false,
    quiet: false,
    exit: null,
    signal: null,
    error: null,
  };
  const refuse = (failure: BatchFailure, error: string) =>
    Promise.resolve({ ...result, failure, error });
  if (o.resume !== null && !isSessionId(o.resume)) return refuse("bad_resume", "not a session id");
  if (o.signal?.aborted) return refuse("not_started", "stopped");

  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      // A process group of its own: ending the batch ends what the agent started too.
      child = spawn(o.exe, [...(o.args ?? [])], {
        cwd: o.cwd,
        env: { ...o.env },
        // stderr is the agent's log, and may have secrets in it: not read, not kept.
        stdio: ["pipe", "pipe", "ignore"],
        detached: true,
      });
    } catch (error) {
      resolve({ ...result, failure: "not_started", error: startError(error, o.cwd) });
      return;
    }

    // ---- the process ----

    const timers = new Set<ReturnType<typeof setTimeout>>();
    const after = (ms: number, run: () => void) => {
      const timer = setTimeout(run, ms);
      timer.unref();
      timers.add(timer);
      return timer;
    };
    const kill = (s: NodeJS.Signals) => {
      // Never after it is gone: its pid, and its group's, may be another process's by then.
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      try {
        process.kill(-child.pid, s);
      } catch {
        child.kill(s);
      }
    };
    let ending = false;
    let halt: () => void = () => {};
    /** The process has gone, by itself or ended: nothing more is waited for. */
    const halted = new Promise<void>((done) => {
      halt = done;
    });
    const end = () => {
      if (ending) return;
      ending = true;
      kill("SIGTERM");
      after(graceMs, () => kill("SIGKILL"));
    };
    let left: Error | null = null;
    let gone: (why: Error) => void = () => {};
    const exited = new Promise<void>((done) => {
      gone = (why) => {
        if (left !== null) return;
        left = why;
        halt();
        for (const w of waiting.values()) w.fail(why);
        waiting.clear();
        done();
      };
    });
    child.on("error", (error) => {
      // Never started (no such program or directory): `close` may not come.
      if (child.pid === undefined) gone(new Error(startError(error, o.cwd)));
    });
    child.on("exit", (code, sig) => {
      result.exit = code;
      result.signal = sig;
      halt();
      // Stopped: what is left of its group goes too, whatever it does with SIGTERM.
      if (ending && child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Nothing is left of it.
        }
      }
      // `close` waits for stdout too, which a command the session left running may still hold.
      after(1_000, () => {
        child.stdout?.destroy();
        gone(new Error("the agent exited"));
      }).ref();
    });
    child.on("close", () => gone(new Error("the agent exited")));
    child.stdin?.on("error", () => {});

    // ---- JSON-RPC ----

    let nextId = 0;
    const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
    const write = (message: Json) => {
      if (child.stdin?.writable)
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    };
    const request = (method: string, params: Json) =>
      new Promise<unknown>((ok, fail) => {
        // Nobody is left to answer, nor to tell what waits.
        if (left !== null) {
          fail(left);
          return;
        }
        nextId += 1;
        waiting.set(nextId, { ok, fail });
        write({ id: nextId, method, params });
      });

    // ---- the turn ----

    let phase: "setup" | "replay" | "prompt" | "over" = "setup";
    let cancelled = false;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      write({ method: "session/cancel", params: { sessionId: result.sessionId } });
      // One that does not end its turn for it is ended itself.
      after(graceMs, end);
    };
    /** Stops the batch: a turn is asked to end first, so that the host keeps what it did. */
    const stop = (why: string) => {
      if (phase !== "over") result.error ??= why;
      if (phase === "prompt") cancel();
      else end();
    };
    /** Calls back: what that throws must not end the process batolin runs in. */
    const tell = async (call: () => unknown) => {
      try {
        await call();
      } catch (error) {
        result.error ??= (error as Error).message;
      }
    };
    // What tells that the turn goes on: an update, or a tool that runs.
    const tools = new Map<string, number>();
    const progress: Progress = { retrying: false, toolSince: null };
    let quiet: ReturnType<typeof setTimeout> | null = null;
    const listen = () => {
      if (quiet !== null) {
        clearTimeout(quiet);
        timers.delete(quiet);
        quiet = null;
      }
      if (o.quietMs === undefined || phase !== "prompt" || cancelled || tools.size > 0) return;
      quiet = after(o.quietMs, () => {
        if (phase !== "prompt" || cancelled) return;
        result.quiet = true;
        stop("no sign of the turn going on");
      });
    };
    const sign = (update: Json) => {
      const retrying = o.isRetry?.(update) === true;
      const { toolCallId: id, status } = update;
      if (typeof id === "string" && String(update["sessionUpdate"]).startsWith("tool_call")) {
        if (status === "completed" || status === "failed") tools.delete(id);
        // As many as may be told of at once: more are a flood, and not kept.
        else if (!tools.has(id) && tools.size < limits.updates) tools.set(id, Date.now());
      }
      const toolSince = tools.size === 0 ? null : Math.min(...tools.values());
      if (retrying !== progress.retrying || toolSince !== progress.toolSince) {
        Object.assign(progress, { retrying, toolSince });
        void tell(() => o.onProgress?.({ ...progress }));
      }
      if (!retrying) listen();
    };
    const read = () => {
      // Only once the prompt is sent, and not known already.
      if (result.entered !== "unknown" || result.sessionId === null) return;
      result.entered = "yes";
      const id = result.sessionId;
      void tell(() => o.onRead?.(id));
    };
    const late = (why: string) => () => {
      if (phase !== "over") result.timedOut = true;
      stop(why);
    };
    after(o.timeoutMs, late("timed out"));
    const setup = after(limits.setupMs, late("timed out before its turn"));
    const onAbort = () => stop("stopped");
    o.signal?.addEventListener("abort", onAbort, { once: true });

    let windowFrom = 0;
    let updates = 0;
    let written = 0;
    /** Counts what came in the window that runs now; tells whether it is too much. */
    const flood = (bytes: number, count: number) => {
      const now = performance.now();
      if (now - windowFrom >= limits.windowMs) {
        windowFrom = now;
        updates = 0;
        written = 0;
      }
      updates += count;
      written += bytes;
      return updates > limits.updates || written > limits.windowBytes;
    };
    const handle = (m: Json) => {
      const { id, method } = m;
      if (method === undefined) {
        const w = typeof id === "number" ? waiting.get(id) : undefined;
        if (w === undefined) return;
        waiting.delete(id as number);
        const e = m["error"];
        if (e === undefined) w.ok(m["result"]);
        else {
          const { code, message, data } = isObject(e) ? e : ({} as Json);
          const text = typeof message === "string" ? clip(message) : "error";
          w.fail(new RpcError(typeof code === "number" ? code : 0, text, data));
        }
        return;
      }
      const params = isObject(m["params"]) ? m["params"] : {};
      if (id !== undefined) {
        if (method !== "session/request_permission") {
          write({ id, error: { code: METHOD_NOT_FOUND, message: "not supported" } });
          return;
        }
        read();
        const kind = isObject(params["toolCall"]) ? params["toolCall"]["kind"] : undefined;
        result.refused += 1;
        void tell(() => o.onRefused?.(TOOL_KINDS.has(kind) ? (kind as string) : "other"));
        const optionId = cancelled ? null : refusal(params["options"]);
        if (optionId === null && phase === "prompt") cancel();
        // After a cancel, one that still waits is answered so (ACP).
        const outcome =
          optionId === null ? { outcome: "cancelled" } : { outcome: "selected", optionId };
        write({ id, result: { outcome } });
        return;
      }
      if (method !== "session/update" || phase === "replay") return;
      if (flood(0, 1)) {
        overrun("too many updates");
        return;
      }
      const update = params["update"];
      if (params["sessionId"] !== result.sessionId || !isObject(update)) return;
      if (phase !== "prompt") return;
      if (TURN_UPDATES.has(update["sessionUpdate"])) read();
      sign(update);
    };

    // ---- what the agent writes ----

    let over = false;
    const overrun = (what: string) => {
      over = true;
      // Its turn has ended by itself: only the process is ended.
      if (phase !== "over") result.error = `the agent was ended: ${what}`;
      end();
    };
    let parts: Buffer[] = [];
    let size = 0;
    let replayed = 0;
    const line = (bytes: Buffer) => {
      const text = bytes.toString("utf8");
      if (tooDeep(text, limits.depth)) {
        overrun("its JSON is nested too deep");
        return;
      }
      let m: unknown;
      try {
        m = JSON.parse(text);
      } catch {
        // Not ACP: something else the program printed.
        return;
      }
      if (isObject(m)) handle(m);
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      if (over) return;
      if (phase === "replay") {
        replayed += chunk.length;
        if (replayed > limits.replayBytes) overrun("it replays too much");
      } else if (flood(chunk.length, 0)) overrun("it writes too much");
      let rest = chunk;
      while (!over) {
        const nl = rest.indexOf(10);
        const part = nl < 0 ? rest : rest.subarray(0, nl);
        size += part.length;
        if (size > limits.lineBytes) {
          overrun("a line is too long");
          return;
        }
        parts.push(part);
        if (nl < 0) return;
        const whole = Buffer.concat(parts);
        parts = [];
        size = 0;
        rest = rest.subarray(nl + 1);
        line(whole);
      }
    });

    // ---- the batch ----

    const run = async () => {
      let resuming = false;
      let ready: Promise<void> = Promise.resolve();
      try {
        const hello = await request("initialize", {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: "batolin", title: "batolin", version: o.version },
        });
        const said = isObject(hello) ? hello : {};
        if (said["protocolVersion"] !== PROTOCOL_VERSION) {
          result.failure = "bad_start";
          result.error = `the agent does not speak ACP version ${PROTOCOL_VERSION}`;
          return;
        }
        const can = isObject(said["agentCapabilities"]) ? said["agentCapabilities"] : {};
        const sessions = can["sessionCapabilities"];
        const resumes = isObject(sessions) && isObject(sessions["resume"]);
        if (!resumes && can["loadSession"] !== true) {
          result.failure = "bad_start";
          result.error = "the agent cannot go on with a session";
          return;
        }
        const where = { cwd: o.cwd, mcpServers: o.mcpServers ?? [] };
        ready = Promise.resolve(o.ready?.());
        // Looked at below; not left without a handler where the session fails first.
        ready.catch(() => {});
        // Only its rejection counts here.
        const refused = ready.then(() => new Promise<never>(() => {}));
        if (o.resume === null) {
          const made = await Promise.race([request("session/new", where), refused]);
          const id = isObject(made) ? made["sessionId"] : undefined;
          if (!isSessionId(id)) {
            result.failure = "bad_start";
            result.error = "the agent named no session";
            return;
          }
          result.sessionId = id;
        } else {
          resuming = true;
          if (!resumes) phase = "replay";
          const how = resumes ? "session/resume" : "session/load";
          await Promise.race([request(how, { sessionId: o.resume, ...where }), refused]);
          result.sessionId = o.resume;
        }
      } catch (error) {
        const code = error instanceof RpcError ? error.code : null;
        result.failure =
          code === null
            ? "not_started"
            : code === AUTH_REQUIRED
              ? "not_logged_in"
              : resuming
                ? "bad_resume"
                : "bad_start";
        result.error ??= (error as Error).message;
        return;
      }
      phase = "setup";
      try {
        await Promise.race([ready, halted]);
        if (!ending) await Promise.race([o.onSession?.(result.sessionId), halted]);
      } catch (error) {
        result.failure = "not_started";
        result.error ??= (error as Error).message;
        return;
      }
      clearTimeout(setup);
      if (ending || left !== null || child.exitCode !== null || child.signalCode !== null) {
        // Stopped, past a limit, or gone, before the prompt.
        result.failure = "not_started";
        result.error ??= ending ? "stopped" : "the agent exited";
        return;
      }
      phase = "prompt";
      result.entered = "unknown";
      try {
        const answered = request("session/prompt", {
          sessionId: result.sessionId,
          prompt: [{ type: "text", text: o.prompt }],
        });
        if (o.keepsPrompt) read();
        listen();
        const answer = await answered;
        const reason = isObject(answer) ? answer["stopReason"] : undefined;
        result.stop = STOP_REASONS.find((r) => r === reason) ?? null;
        // Cancelled before anything was seen of it: whether it was read is not known.
        if (result.stop !== "cancelled") read();
      } catch (error) {
        if (error instanceof RpcError) {
          result.promptError = { code: error.code, data: error.data };
          if (result.entered === "unknown" && NOT_TAKEN_UP.has(error.code)) {
            result.entered = "no";
            result.failure = error.code === AUTH_REQUIRED ? "not_logged_in" : "bad_start";
          }
        }
        result.error ??= (error as Error).message;
      }
    };
    void run().then(async () => {
      phase = "over";
      child.stdin?.end();
      after(graceMs, end);
      await exited;
      for (const timer of timers) clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    });
  });
}

/** The class of the error a turn ended with (4.16), or null for one that ended by itself. */
export function turnError(r: BatchResult): "account" | "request" | "unknown" | null {
  if (r.stop === "end_turn") return null;
  if (r.promptError?.code === AUTH_REQUIRED) return "account";
  // Asked again it would end the same way: too long, too many steps, or refused by the model.
  if (r.stop !== null && r.stop !== "cancelled") return "request";
  return "unknown";
}
