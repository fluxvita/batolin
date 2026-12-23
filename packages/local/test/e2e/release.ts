// A released batolin to run in a test of several devices: its sources as its tag has them, put
// into the test's own directory. batolin has no run-time dependency but its protocol package,
// which is in the same tag, so they run as they are, nothing installed or downloaded.

import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

/** Whether this clone has the tag (a shallow one, as a CI job's, may not). */
export function hasTag(tag: string): boolean {
  try {
    execFileSync("git", ["-C", REPO, "rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

/** Set where the tags must be there (CI): without one its tests fail instead of being skipped. */
const REQUIRED = process.env["BATOLIN_E2E_TAGS"] === "1";

/** A test's `skip` when it needs `tag`: false when it is to run, else why not and what to do. */
export function withoutTag(tag: string): false | string {
  return hasTag(tag) || REQUIRED
    ? false
    : `NOT RUN: no tag ${tag} in this clone: git fetch --depth=1 origin tag ${tag}`;
}

/** The sources of `tag` put under `root`: the URL of its packages/local/src/ (Device.runs). */
export function released(root: string, tag: string): string {
  const dir = join(root, tag);
  mkdirSync(dir);
  const tar = execFileSync(
    "git",
    ["-C", REPO, "archive", tag, "packages/local/src", "packages/local/package.json"].concat(
      "packages/protocol",
    ),
    { maxBuffer: 64 * 1024 * 1024 },
  );
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  // As pnpm links it.
  const link = join(dir, "packages/local/node_modules/@fluxvita/batolin-protocol");
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(join(dir, "packages/protocol"), link);
  return `${pathToFileURL(join(dir, "packages/local/src")).href}/`;
}
