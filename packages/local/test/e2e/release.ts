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
