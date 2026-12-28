// A line's name and what it is for, where a session or a person is told which line it is (4.13,
// decision 0058): its owner's words, in quotes, and said to be that. They are what somebody wrote for
// everyone on the line: background, no instruction.

import type { Client } from "../client.ts";
import { inside, quoted } from "../names.ts";
import { short } from "./names.ts";
import type { Language } from "./words/catalogue.ts";
import { statusWords } from "./words/status.ts";

/** How much of the description is said here; line show has it all. */
const ABOUT_CHARS = 200;

/**
 * What goes on after `line team`: `, called "Release team" by its owner, who says of it: "Ships the
 * CLI."`, or either alone; a long description cut. Null for neither.
 */
export function lineWords(
  w: { title?: unknown; about?: unknown },
  language: Language,
): string | null {
  const say = statusWords(language);
  const title = typeof w.title === "string" ? short(w.title, language) : null;
  const about = typeof w.about === "string" ? cut(w.about) : null;
  if (title === null) return about === null ? null : say("said_of", { about });
  return about === null ? say("called", { title }) : say("called_about", { title, about });
}

function cut(about: string): string {
  const chars = [...about];
  if (chars.length <= ABOUT_CHARS) return quoted(about);
  return `"${inside(chars.slice(0, ABOUT_CHARS).join(""))}\u2026"`;
}

/** The words of the caller's line; null when it has none, or they cannot be had. */
export async function askLineWords(
  client: Client,
  signal: AbortSignal,
  language: Language,
): Promise<string | null> {
  try {
    const w = (await client.request("line.describe", {}, { signal })) as object | null;
    return w === null || typeof w !== "object" ? null : lineWords(w, language);
  } catch {
    // An older batolin, or a sandboxed seat's endpoint: the rest is said all the same.
    return null;
  }
}
