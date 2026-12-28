// Why a `codex exec` batch failed. Two different things:
//
// - It never began a turn (startFailure): the process said why on stderr and exited. The class is
//   one of adapter.failed's codes (4.14).
// - Its turn began and failed (turnFailure): `turn.failed` carries a message only, with no code.
//   The class is one of 4.16's.
//
// The texts are those in the source of Codex 0.179.0, matched from their beginning; a text not
// listed is never guessed at. A running Codex, 0.179.0 and 0.180.0, was seen to give these, with a
// played model's service: not logged in, 401, the usage limit, at capacity, high demand, a stream
// that is cut off. What the real service answers when a plan is used up has not been seen (item 8).

import type { LaunchFailureCode } from "../claude-code/types.ts";

export type StartFailure = Extract<
  LaunchFailureCode,
  "bad_start" | "not_started" | "not_logged_in" | "bad_resume" | "resume_copy"
>;

/** clap's exit code for arguments it does not take. */
const USAGE_EXIT = 2;

const START: readonly [RegExp, StartFailure, string | null][] = [
  // Only a git repository passes this check: accepting Codex's trust prompt in the directory does
  // not, so this is not `host_untrusted`, whose remedy is that. batolin never adds the option by
  // itself (4.8: the host's own safety checks are a person's to waive).
  [
    /^Not inside a trusted directory/,
    "bad_start",
    "Codex runs only in a git repository: use one as start.cwd, or put --skip-git-repo-check in start.argv",
  ],
  [/^(Error: )?Not logged in\./, "not_logged_in", "Codex is not logged in for this account"],
  [/^Error: thread\/resume: /, "bad_resume", null],
  // The profile that lets the seat's own endpoint through (measured, 0.179.0).
  [/^Error: permissions profile `batolin_/, "bad_start", null],
];

/** The class of a batch that began no turn, and what to tell the person. */
export function startFailure(
  stderr: string,
  exit: number | null,
): { code: StartFailure; reason: string } {
  const lines = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  for (const line of lines) {
    for (const [text, code, reason] of START) {
      if (text.test(line)) return { code, reason: reason ?? clip(line) };
    }
  }
  if (exit === USAGE_EXIT) {
    const said = lines.find((l) => l.startsWith("error:"));
    return { code: "bad_start", reason: clip(said ?? "codex exec does not take these arguments") };
  }
  const last = lines.at(-1);
  return { code: "not_started", reason: clip(last ?? "codex exec ended before its turn began") };
}

/** The classes of a turn a host error ended (4.16 `error`). */
export type TurnFailure = "transient" | "request" | "quota" | "account" | "unknown";

const TURN: readonly [RegExp, TurnFailure][] = [
  [/^You[’']ve hit your usage limit/, "quota"],
  [/^Your workspace is out of credits\./, "quota"],
  [/^You hit your spend cap set /, "quota"],
  [/^Quota exceeded\./, "quota"],
  [/^Your API (key|project|organization) has reached its spend limit\./, "quota"],
  [/^To use Codex with your ChatGPT plan, upgrade to Plus/, "account"],
  [/^unexpected status 401\b/, "account"],
  [/^Codex ran out of room in the model's context window\./, "request"],
  // Before the disconnection it is worded as: the answer was filtered, not cut off.
  [/^stream disconnected before completion: .*reason: content_filter/, "request"],
  [/^stream disconnected before completion: /, "transient"],
  [/^Selected model is at capacity\./, "transient"],
  [/^We[’']re currently experiencing high demand/, "transient"],
  [/^request timed out/, "transient"],
  [/^exceeded retry limit, last status: 5/, "transient"],
  // Asked too often for now. A plan that is used up has its own words, above.
  [/^exceeded retry limit, last status: 429\b/, "transient"],
  [/^Connection failed: /, "transient"],
];

/** The class of a failed turn by its message; `unknown` for any text not known (item 8). */
export function turnFailure(message: string): TurnFailure {
  for (const [text, failure] of TURN) if (text.test(message)) return failure;
  return "unknown";
}

/** One line of the host's output, as long as a log line or a reason may be. */
export function clip(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}
