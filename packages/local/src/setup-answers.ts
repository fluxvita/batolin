// `<data directory>/setup-answers.json` (4.13 "装好以后的一页"): what a person said no to on the page
// after setup, which sessions then do not ask them again. Written by the local process; doctor says
// so when it cannot be read.

import { join } from "node:path";
import { readOwnFile, replaceOwnFile } from "./files.ts";

export const SETUP_ANSWERS = "setup-answers.json";

/** Whether they want no helper, or why that cannot be told. */
export function helperDeclined(home: string): boolean | { why: string } {
  let doc: { version?: unknown; helper?: unknown } | null;
  try {
    const text = readOwnFile(join(home, SETUP_ANSWERS));
    if (text === null) return false;
    doc = JSON.parse(text);
  } catch (err) {
    return { why: (err as Error).message };
  }
  const known = doc?.version === 1 && (doc.helper === undefined || doc.helper === "declined");
  return known ? doc?.helper === "declined" : { why: "it is not a version 1 record" };
}

/** Throws when it cannot be written. */
export function declineHelper(home: string): void {
  const text = `${JSON.stringify({ version: 1, helper: "declined" })}\n`;
  replaceOwnFile(home, SETUP_ANSWERS, text);
}
