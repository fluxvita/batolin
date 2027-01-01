// Whether Claude Code trusts a directory (4.8): it starts no session batolin has it start where it
// does not. From what it keeps of each account, in `projects` of its .claude.json, that one field.
// Read only: trusting a directory is the person's to do, in Claude Code's own prompt. What cannot
// be read, or is kept in another way, is not guessed at.

import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { workTreeOf } from "../../work-tree.ts";

const FIELD = "hasTrustDialogAccepted";

const object = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** Each directory's own word on trust in an account's .claude.json; null if it cannot be told. */
export function trustIn(file: string): Map<string, boolean> | null {
  let projects: Record<string, unknown> | null;
  try {
    projects = object(object(JSON.parse(readFileSync(file, "utf8")))?.["projects"]);
  } catch {
    return null;
  }
  const out = new Map<string, boolean>();
  for (const [dir, p] of Object.entries(projects ?? {})) {
    const v = object(p)?.[FIELD];
    if (typeof v === "boolean") out.set(dir, v);
  }
  // None has the field: another way of keeping it, or nothing kept yet.
  return out.size === 0 ? null : out;
}

/** `dir` and those above it, up to its working tree's root (its own project), else to `/`. */
function upwards(dir: string): string[] {
  const root = workTreeOf(dir);
  const dirs = [dir];
  for (let at = dir; at !== root && dirname(at) !== at; ) {
    at = dirname(at);
    dirs.push(at);
  }
  return dirs;
}

/** Whether `cwd`, a real path, is trusted by what `trust` has; null: it cannot be told. */
export function trusted(trust: Map<string, boolean> | null, cwd: string): boolean | null {
  return trust === null ? null : upwards(cwd).some((at) => trust.get(at) === true);
}
