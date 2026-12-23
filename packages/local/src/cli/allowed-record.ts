// `<data directory>/allowed.json` (4.13 "放行 batolin 的命令", decision record 0041): the
// configuration directories in whose settings batolin allowed its own commands, so taking the
// hooks out takes out only an entry batolin put there. Written by the command line, before the
// settings file: an entry never recorded is left as the person's. A person who takes the entry
// out and adds the same one again is not told from batolin: the record still names the directory.

import { join } from "node:path";
import { readOwnFile, replaceOwnFile } from "../files.ts";

export const ALLOWED_FILE = "allowed.json";

/** The directories recorded, or why the file cannot be read (then nothing counts as recorded). */
export type AllowedRecord = { dirs: ReadonlySet<string> } | { why: string };

export function readAllowed(home: string): AllowedRecord {
  let doc: unknown;
  try {
    const text = readOwnFile(join(home, ALLOWED_FILE));
    if (text === null) return { dirs: new Set() };
    doc = JSON.parse(text);
  } catch (e) {
    return { why: (e as Error).message };
  }
  const { version, dirs } = (typeof doc === "object" && doc !== null ? doc : {}) as {
    version?: unknown;
    dirs?: unknown;
  };
  if (version !== 1 || !Array.isArray(dirs) || dirs.some((d) => typeof d !== "string")) {
    return { why: "it is not a version 1 record" };
  }
  return { dirs: new Set(dirs as string[]) };
}

/**
 * Records `dir` (a real path), or takes its record away. Read again just before it is written:
 * another command may have written since. Throws when the file cannot be read or written; one
 * that cannot be read is never written over, as it may name other directories.
 */
export function recordAllowed(home: string, dir: string, allowed: boolean): void {
  const now = readAllowed(home);
  if ("why" in now) throw new Error(`${join(home, ALLOWED_FILE)} cannot be read (${now.why})`);
  if (now.dirs.has(dir) === allowed) return;
  const dirs = [...now.dirs].filter((d) => d !== dir);
  if (allowed) dirs.push(dir);
  const text = `${JSON.stringify({ version: 1, dirs: dirs.sort() }, null, 2)}\n`;
  replaceOwnFile(home, ALLOWED_FILE, text);
}
