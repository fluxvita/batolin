// Whether a person lets the command line's conversations run batolin's commands unasked (4.11,
// 4.13, decision 0050): `command(batolin)`, or for an enterprise account `unsandboxed(batolin)`,
// among `permissions.allow` of its settings.json. Nothing else of that file is looked at, and it is
// read anew each time: a person may take the rule back at any moment.

import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const ALLOW_RULES: readonly string[] = ["command(batolin)", "unsandboxed(batolin)"];

/** More than any person's settings: a file that long is not read. */
const MAX_BYTES = 4 * 1024 * 1024;

/** The command line's settings (`~/.gemini/antigravity-cli/settings.json`). */
export const cliSettings = (home: string = homedir()) =>
  join(home, ".gemini", "antigravity-cli", "settings.json");

/** False also when the file is not there, or not to be read: then nothing is known to be allowed. */
export function batolinAllowed(path: string = cliSettings()): boolean {
  let fd: number | null = null;
  try {
    // Not waited on, whatever is there (a FIFO, say).
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const s = fstatSync(fd);
    if (!s.isFile() || s.size > MAX_BYTES) return false;
    const settings = JSON.parse(readFileSync(fd, "utf8")) as {
      permissions?: { allow?: unknown };
    } | null;
    const allow = settings?.permissions?.allow;
    return Array.isArray(allow) && allow.some((r) => ALLOW_RULES.includes(r));
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}
