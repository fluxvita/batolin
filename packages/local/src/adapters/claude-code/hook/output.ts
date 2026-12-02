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
