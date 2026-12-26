// What the hook prints for Claude Code: the batches `inbox.take` returned, as context for the turn
// that is starting (specification 4.11 `passive`, 4.14 "取").
//
// The text of each batch is used as given (4.14): it is already wrapped by the local process.
// Several batches are joined with one empty line between them (4.6). The result goes out as
// `hookSpecificOutput.additionalContext`, the way the probe record saw the hook's text reach the
// session (§8.2).
//
// Claude Code caps a hook's `additionalContext` at 10,000 characters; anything longer is saved to a
// file and replaced with its path and a preview of the first 2,000 characters, which the model is
// not asked to read (Claude Code hooks reference). So the hook asks `inbox.take` for no more than
// TAKE_MAX_BYTES: UTF-8 bytes are never fewer than UTF-16 code units, and the margin covers the
// separators between batches. What does not fit stays queued for the next turn.

export const CONTEXT_MAX_CHARS = 10_000;
export const TAKE_MAX_BYTES = 9_500;

/** One batch as `inbox.take` returns it. */
export interface Batch {
  ids: string[];
  mode: string;
  text: string;
}

/** Reads the batches out of an `inbox.take` result; anything malformed is dropped. */
export function batchesOf(result: unknown): Batch[] {
  if (typeof result !== "object" || result === null) return [];
  const batches = (result as Record<string, unknown>)["batches"];
  if (!Array.isArray(batches)) return [];
  return batches.filter(
    (b): b is Batch =>
      typeof b === "object" &&
      b !== null &&
      typeof (b as Record<string, unknown>)["text"] === "string" &&
      Array.isArray((b as Record<string, unknown>)["ids"]),
  );
}

/** The batches joined as one context text: an empty line between batches, nothing added. */
export function joinBatches(batches: readonly Batch[]): string {
  return batches.map((b) => (b.text.endsWith("\n") ? b.text : `${b.text}\n`)).join("\n");
}

/** The names a hint may carry: fixed syntax only (4.13, as 4.6). */
const NAME = /^[a-z0-9_-]{1,64}$/;

/** A character a quoted word cannot carry here: a control character, or the quote itself. */
const unshowable = (c: string): boolean => {
  const code = c.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f || c === "'";
};

/**
 * A command as one shell word or a few: each word as it is when it needs no quoting, else in
 * single quotes; null when a word cannot be put in a hint (a control character or a quote).
 */
export function shellWords(words: readonly string[]): string | null {
  const out: string[] = [];
  for (const w of words) {
    if (/^[A-Za-z0-9_./@%+=:,-]+$/.test(w)) out.push(w);
    else if (w !== "" && ![...w].some(unshowable)) out.push(`'${w}'`);
    else return null;
  }
  return out.length === 0 ? null : out.join(" ");
}

/**
 * The command this hook runs as, for the hint: the shim's own path, which it passes on in
 * BATOLIN_ENTRY before starting Node.js (!277), when that is an absolute path; else Node.js and
 * the CLI entry this process runs.
 */
export function selfCommand(
  env: Readonly<Record<string, string | undefined>>,
  execPath: string,
  entry: string,
): string[] {
  const shim = env["BATOLIN_ENTRY"];
  return shim !== undefined && shim.startsWith("/") ? [shim] : [execPath, entry];
}

/**
 * The batolin command a session can run (4.13 as of !268): `batolin` when it is on the session's
 * PATH, else the command the hook itself was run with (a background session's environment comes
 * from the host's resident process and may lack it, 4.11); `batolin` when that cannot be shown.
 */
export function hintCommand(onSessionPath: boolean, self: readonly string[]): string {
  if (onSessionPath) return "batolin";
  return shellWords(self) ?? "batolin";
}

/**
 * The line given to a session at its start (4.13 "会话怎么知道 batolin", as of !270) that the
 * hook knows the seat of: which seat on which line it is, and where the guide is, with the
 * batolin command to use. Only names of a fixed syntax are put in; anything that is not a seat
 * so named gives the generic hint.
 */
export function sessionHint(caller: unknown, command = "batolin"): string {
  const guide = `For how to use batolin, run: ${command} guide`;
  const c = (typeof caller === "object" && caller !== null ? caller : {}) as Record<
    string,
    unknown
  >;
  const line = typeof c["line"] === "string" && NAME.test(c["line"]) ? c["line"] : null;
  const name = typeof c["name"] === "string" && NAME.test(c["name"]) ? c["name"] : null;
  if (c["kind"] === "seat" && line !== null && name !== null) {
    return `batolin: this session is seat ${name} on line ${line}. ${guide}`;
  }
  return genericHint(command);
}

/**
 * The hint for a session the hook cannot name a seat for (4.13 as of !270): the host gives no
 * session name at its start, and a person may rename it later, so it says how the session tells
 * (its name of the form <line>:<seat>, checked with status) and how to register otherwise.
 */
export function genericHint(command = "batolin"): string {
  return (
    "batolin: if this session's name has the form <line>:<seat>, it is that seat on that line " +
    `(check with: ${command} status); when the user asks it to join a line as a seat, run: ` +
    `${command} join <line>:<name>. ${guideHint(command)}`
  );
}

/**
 * The generic hint, before it that the seat this session joined went to another while it was
 * closed (4.2, hello's `superseded`). The seat only: the other session's name is free text, which
 * does not go into a prompt.
 */
export function supersededHint(superseded: unknown, command = "batolin"): string {
  const s = (typeof superseded === "object" && superseded !== null ? superseded : {}) as Record<
    string,
    unknown
  >;
  const { line, seat } = s;
  const generic = genericHint(command);
  if (typeof line !== "string" || typeof seat !== "string") return generic;
  if (!NAME.test(line) || !NAME.test(seat)) return generic;
  return (
    `batolin: this session was seat ${seat} on line ${line}; another session took that seat ` +
    "while this one was closed, so it is no seat now, and gets no messages. If your user " +
    `wants it back here, run: ${command} join ${line}:${seat} (it waits until the other session ` +
    `closes; batolin seat rebind, which they run in a terminal, gives it back at once). ${generic}`
  );
}

/** Where the guide is, for a session of which nothing else is to be said. */
export const guideHint = (command = "batolin"): string =>
  `For how to use batolin, run: ${command} guide`;

/**
 * The hook's standard output for SessionStart: the hint as context for the session, and what the
 * person reads in the window (`systemMessage`; research/claude-code-probes §17), which the model
 * does not get.
 */
export function renderSessionContext(hint: string, person: string | null = null): string {
  return `${JSON.stringify({
    ...(person === null ? {} : { systemMessage: person }),
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: `${hint}\n` },
  })}\n`;
}

/**
 * The hook's standard output for UserPromptSubmit, or "" when there is nothing to bring in.
 */
export function renderPromptContext(batches: readonly Batch[]): string {
  if (batches.length === 0) return "";
  return `${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: joinBatches(batches),
    },
  })}\n`;
}
