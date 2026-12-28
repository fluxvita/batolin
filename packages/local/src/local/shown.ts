// A batch as a person is shown it (specification 4.14 `deliver`, `shown`): who sent it and what it
// says, without the markers and notes `text` has for the model. Made here beside `text`, never
// from it (a body can hold the same markers), and never sent to the model. Pure: no I/O.

import { isCanonicalUlid } from "@fluxvita/batolin-protocol/names.ts";
import type { Shown } from "../adapters/claude-code/types.ts";
import { seenText } from "../seen.ts";
import {
  DEFAULT_TRUNCATE_BYTES,
  type FormatMessage,
  type FormatOptions,
  fromLine,
  isSeatFrom,
  originCategory,
  quoteLine,
  truncateUtf8,
} from "./format.ts";

/** The most of `shown.text`, in UTF-8 bytes (a guardrail, an initial value). */
export const SHOWN_MAX_BYTES = 16 * 1024;
/** The most senders `shown.sender` names (a guardrail, an initial value). */
export const SHOWN_MAX_SENDERS = 8;
/** Kept free of it for the line that says it was cut. */
const CUT_LINE_BYTES = 80;

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

/** What `messages`, one batch in order, show a person. */
export function shownOf(
  line: string,
  messages: readonly FormatMessage[],
  options: Pick<FormatOptions, "truncateBytes" | "short" | "own">,
): Shown {
  // Every stored sender is valid; the text's own words for one that is not (format.ts firstLine).
  const from = (m: FormatMessage) => fromLine(m.from) ?? "(invalid head)";
  const senders = [...new Set(messages.map(from))];
  const first = messages[0]?.from;
  const session =
    senders.length === 1 && isSeatFrom(first) && fromLine(first) !== null
      ? `${line}:${senders[0]}`
      : null;
  const parts = messages.map((m) => {
    const re = replyOf(m, options);
    const body = [bodyOf(m, options), ...partsOf(m, options)].filter((s) => s !== "").join("\n");
    if (messages.length === 1) return re === null ? body : `${re}\n${body}`;
    // Indented: a body that says "From x" is not taken for another message.
    const indented = body.replace(/^/gm, "  ");
    return `From ${from(m)}${re === null ? "" : ` · ${re}`}\n${indented}`;
  });
  const more = senders.length - SHOWN_MAX_SENDERS;
  const named = senders.slice(0, SHOWN_MAX_SENDERS).join(", ");
  return { sender: more > 0 ? `${named} and ${more} more` : named, session, text: cut(parts) };
}

function replyOf(m: FormatMessage, options: Pick<FormatOptions, "short" | "own">): string | null {
  if (!isCanonicalUlid(m.reply_to)) return null;
  const id = m.reply_to as string;
  return `re: ${options.own?.(id) === true ? "your " : ""}${options.short?.(id) ?? id}`;
}

/**
 * The body cut as the model's is (4.6 step 1), its control and invisible characters made visible;
 * the zero-width spaces of 4.6 step 2 are not put in (they would show inside the host's tags).
 */
function bodyOf(m: FormatMessage, options: Pick<FormatOptions, "truncateBytes" | "short">): string {
  const limit = options.truncateBytes ?? DEFAULT_TRUNCATE_BYTES;
  const size = bytes(m.body);
  const body = size > limit ? truncateUtf8(m.body, limit) : m.body;
  const text = seenText(body).replace(/\n$/, "");
  if (size <= limit) return text;
  const id = options.short?.(m.id as string) ?? (m.id as string);
  return `${text}\n[truncated: ${bytes(body)} of ${size} bytes; batolin msg get ${id}]`;
}

/** What a person's message quotes and its files (0059), each under a line that says what it is. */
function partsOf(m: FormatMessage, options: Pick<FormatOptions, "truncateBytes" | "short">) {
  if (originCategory(m) !== "person") return [];
  return (m.parts ?? []).map((p) => {
    const head =
      p.kind === "file"
        ? `file ${seenText(p.name)}:`
        : quoteLine(p, options.short ?? ((id) => id)).trimEnd();
    const text = bodyOf({ ...m, body: p.text }, options);
    return `${head}\n${text.replace(/^/gm, "  ")}`;
  });
}

/** The parts, an empty line apart, within SHOWN_MAX_BYTES; cut, the last line says so. */
function cut(parts: readonly string[]): string {
  const whole = parts.join("\n\n");
  if (bytes(whole) <= SHOWN_MAX_BYTES) return whole;
  const kept = truncateUtf8(whole, SHOWN_MAX_BYTES - CUT_LINE_BYTES);
  let start = 0;
  let hidden = 0;
  for (const part of parts) {
    if (start >= kept.length) hidden += 1;
    start += part.length + 2;
  }
  const more = hidden === 0 ? "" : `; ${hidden} more message${hidden === 1 ? "" : "s"} not shown`;
  return `${kept}\n[cut at ${SHOWN_MAX_BYTES / 1024} KiB${more}]`;
}
