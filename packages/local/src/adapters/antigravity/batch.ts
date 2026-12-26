// One batch of a conversation on Antigravity's CLI (4.11 "Antigravity"; research/antigravity-probes
// §5): `agy --print=` in stream-json, one turn, then the process exits.
//
// Print mode is `--print=`, one word with an empty value: `-p` takes a value, and given alone it
// would take the next option for its prompt (agy exits 2).
//
// Nothing from outside goes into argv: the argv holds options and the conversation as
// `--conversation=<id>` (one word: an id cannot be read as an option, as in #283), and the
// prompt goes in on stdin as one NDJSON line (`--input-format stream-json`). What a batch brings
// in from other seats is taken by the hook at the turn's start, not passed here (4.6): this
// prompt is fixed text, or the seat's start.prompt from the local configuration on a first batch.
//
// The `init` event names the conversation before the turn runs: a first batch reports it at
// once (the launch's started, 4.8), without waiting for the turn.

import { spawn } from "node:child_process";
import { startError } from "../start-error.ts";
import { CONVERSATION_ID } from "./summaries.ts";

export interface BatchOptions {
  /** The executable (the seat's start.argv[0], `agy`). */
  exe: string;
  /** Options before the batch's own (the rest of start.argv), as declared. */
  extraArgs?: readonly string[];
  cwd: string;
  /** The process's whole environment, as given: nothing of the adapter's own is added. */
  env: Readonly<Record<string, string>>;
  /** The conversation to go on with; null starts a new one (a first batch). */
  conversation: string | null;
  /** The prompt, given on stdin. */
  prompt: string;
  /** Called once with the conversation's id when the host names it (the `init` event). */
  onInit?: (conversationId: string, pid: number | null) => void;
  /** Past this the process is ended: SIGTERM, then SIGKILL after killGraceMs. */
  timeoutMs: number;
  killGraceMs?: number;
  /** Ends the batch when aborted (a stop): SIGTERM, then SIGKILL after killGraceMs. */
  signal?: AbortSignal;
}

export interface BatchResult {
  /** The conversation the batch ran in (from `init`), or null when none was named. */
  conversationId: string | null;
  /** The `result` event's status (`SUCCESS`, …), or null when none came. */
  status: string | null;
  exit: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  /** Why it could not be started (spawn failed), or null. */
  error: string | null;
  /** The host named a conversation by an id not shaped as its own (taken as none). */
  invalidId?: boolean;
}

/**
 * The argv after the executable for a batch. A conversation that is not an id as the host makes
 * them (a UUID) is refused: it would go into argv.
 */
export function batchArgs(conversation: string | null, extra: readonly string[] = []): string[] {
  if (conversation !== null && !CONVERSATION_ID.test(conversation)) {
    throw new Error("not a conversation id");
  }
  return [
    ...extra,
    "--print=",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    ...(conversation === null ? [] : [`--conversation=${conversation}`]),
  ];
}

/** The stdin of a batch: the prompt as one user message (stream-json input). */
export function batchInput(prompt: string): string {
  return `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`;
}

/** Runs one batch to its end; never rejects. */
export function runBatch(o: BatchOptions): Promise<BatchResult> {
  return new Promise((resolve) => {
    const result: BatchResult = {
      conversationId: null,
      status: null,
      exit: null,
      signal: null,
      timedOut: false,
      error: null,
    };
    let child: ReturnType<typeof spawn>;
    try {
      // A process group of its own: ending the batch ends what agy started too.
      child = spawn(o.exe, batchArgs(o.conversation, o.extraArgs), {
        cwd: o.cwd,
        env: { ...o.env },
        stdio: ["pipe", "pipe", "ignore"],
        detached: true,
      });
    } catch (error) {
      result.error = startError(error, o.cwd);
      resolve(result);
      return;
    }
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    // To the whole group; to agy alone when there is no group (it could not be made, or is gone).
    const signal = (s: NodeJS.Signals) => {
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
        // Not cleared when agy exits: what it started and ignores SIGTERM is killed all the same.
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
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    child.on("error", (error) => {
      result.error = startError(error, o.cwd);
      finish();
    });
    let buffer = "";
    let named = false;
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const id = event["conversation_id"];
        if (event["event"] === "init" || event["type"] === "init") {
          // An id not shaped as the host makes them is taken as none: it is never put in argv.
          if (typeof id === "string" && !CONVERSATION_ID.test(id)) result.invalidId = true;
          if (typeof id === "string" && CONVERSATION_ID.test(id) && !named) {
            named = true;
            result.conversationId = id;
            o.onInit?.(id, child.pid ?? null);
          }
        } else if (event["event"] === "result" || event["type"] === "result") {
          if (typeof event["status"] === "string") result.status = event["status"];
          if (
            result.conversationId === null &&
            typeof id === "string" &&
            CONVERSATION_ID.test(id)
          ) {
            result.conversationId = id;
          }
        }
      }
    });
    child.on("close", (code, signal) => {
      result.exit = code;
      result.signal = signal;
      finish();
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(batchInput(o.prompt));
  });
}
