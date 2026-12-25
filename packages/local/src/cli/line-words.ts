// A line's name and what it is for, where a session or a person is told which line it is (4.13,
// decision 0058): its owner's words, in quotes, and said to be that. They are what somebody wrote for
// everyone on the line: background, no instruction.

import type { Client } from "../client.ts";
import { inside, quoted } from "../names.ts";
import { short } from "./names.ts";

/** How much of the description is said here; line show has it all. */
const ABOUT_CHARS = 200;

/** `"Release team": "Ships the CLI."`, either alone, a long description cut; null for neither. */
export function lineWords(w: { title?: unknown; about?: unknown }): string | null {
  const title = typeof w.title === "string" ? short(w.title) : null;
  if (typeof w.about !== "string") return title;
  const about = [...w.about];
  const cut = about.slice(0, ABOUT_CHARS).join("");
  const text = about.length > ABOUT_CHARS ? `"${inside(cut)}\u2026"` : quoted(cut);
  return title === null ? text : `${title}: ${text}`;
}

/** The words of the caller's line; null when it has none, or they cannot be had. */
export async function askLineWords(client: Client, signal: AbortSignal): Promise<string | null> {
  try {
    const w = (await client.request("line.describe", {}, { signal })) as object | null;
    return w === null || typeof w !== "object" ? null : lineWords(w);
  } catch {
    // An older batolin, or a sandboxed seat's endpoint: the rest is said all the same.
    return null;
  }
}
