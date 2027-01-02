// `<data directory>/setup-answers.json` (4.13 "装好以后的一页"): what a person said no to on the page
// after setup, which sessions then do not ask them again. Written by the local process; doctor says
// so when it cannot be read.

import { join } from "node:path";
import { readOwnFile, replaceOwnFile } from "./files.ts";

export const SETUP_ANSWERS = "setup-answers.json";

/** What they said no to: a helper, on this computer; the permission, by account (real paths). */
export interface SaidNo {
  helper: boolean;
  allow: readonly string[];
}

/** What they said no to, or why that cannot be told. */
export function saidNo(home: string): SaidNo | { why: string } {
  let doc: { version?: unknown; helper?: unknown; allow?: unknown } | null;
  try {
    const text = readOwnFile(join(home, SETUP_ANSWERS));
    if (text === null) return { helper: false, allow: [] };
    doc = JSON.parse(text);
  } catch (err) {
    return { why: (err as Error).message };
  }
  const { version, helper, allow = [] } = doc ?? {};
  const known =
    version === 1 &&
    (helper === undefined || helper === "declined") &&
    Array.isArray(allow) &&
    allow.every((d) => typeof d === "string");
  if (!known) return { why: "it is not a version 1 record" };
  return { helper: helper === "declined", allow: allow as string[] };
}

/** Keeps one more no beside those there are. Throws when it cannot be read or written. */
export function keepNo(home: string, no: { helper?: true; allow?: string }): void {
  const was = saidNo(home);
  if ("why" in was) throw new Error(was.why);
  const allow = [...new Set([...was.allow, ...(no.allow === undefined ? [] : [no.allow])])];
  const helper = was.helper || no.helper === true;
  const doc = {
    version: 1,
    ...(helper && { helper: "declined" }),
    ...(allow.length > 0 && { allow }),
  };
  replaceOwnFile(home, SETUP_ANSWERS, `${JSON.stringify(doc)}\n`);
}
