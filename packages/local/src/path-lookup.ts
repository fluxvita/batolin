// Looking a command up on PATH, as a shell would, without running it: the builtin adapter's host
// command (4.13 unavailable) and the batolin command a session can use (4.13 session hint).

import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Whether `command` is an executable file in one of `path`'s directories. */
export function onPath(command: string, path: string | undefined): boolean {
  for (const dir of (path ?? "").split(delimiter)) {
    if (dir === "") continue;
    const file = join(dir, command);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return true;
    } catch {
      // Not there, or not executable.
    }
  }
  return false;
}
