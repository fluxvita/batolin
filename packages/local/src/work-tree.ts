// Whether a directory is in a version-controlled working tree (4.13 "接入命令": a session does
// not take in or install into one, so a prompt in a message cannot have settings and a skill
// written into a project and committed with it). By its real path, every directory up to the
// root checked for `.git` (a directory, or a file for a worktree or a submodule), `.hg`, `.jj`
// or `.svn`.

import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The entries that mark a version-controlled working tree. */
export const WORK_TREE_MARKS: readonly string[] = [".git", ".hg", ".jj", ".svn"];

/** The working tree `dir` is in (the directory holding its mark), or null. */
export function workTreeOf(dir: string): string | null {
  let at: string;
  try {
    at = realpathSync(resolve(dir));
  } catch {
    at = resolve(dir);
  }
  for (;;) {
    for (const mark of WORK_TREE_MARKS) {
      try {
        lstatSync(join(at, mark));
        return at;
      } catch {
        // None here.
      }
    }
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
}
