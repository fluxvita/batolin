// A released batolin to run in a test of several devices: its sources as its tag has them, put
// into the test's own directory. batolin has no run-time dependency but its protocol package,
// which is in the same tag, so they run as they are, nothing installed or downloaded.

import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

/**
 * The releases run here, each tag with the commit it was made on: a tag can be moved, and what is
 * run is that commit's or nothing.
 */
const RELEASES: Readonly<Record<string, string>> = {
  "v0.2.0": "4a2bd76e934ccebae0b8130893825c3f12536683",
  "v0.2.1": "2d1eefe91dd83708156129aa2431c7f08b7f70ff",
  "v0.2.2": "33a9405b7ef8fc17b66858f8ef04cb9d6746e091",
  "v0.2.3": "bc1564ea929792e297e5fd109e780c888941ef14",
  "v0.2.4": "19e6978f24ba7c6a5e7f84528bb2c8de0e46796b",
  "v0.3.0": "9cf9af85526778164a800cd264dd58750fbe4354",
  "v0.4.0": "e0ce773b768c4c7fbdbbf124acdbc04124ef8c80",
  "v0.4.1": "c749d456a27a48a8b47b98e47c4aaf52cffd58bd",
  "v0.4.2": "5f550d48b11ee79b3a8e4c42fd21c8d157edbe3c",
  "v0.5.0": "f0a2a962fa95a0d12ee5d3a72736c7b25d54934d",
  "v0.5.1": "833ffeb2d6833329eae3c023eb3f33725ade8872",
  "v0.6.0": "99c35d1ed3ce214628899f114f2036e4fcab54fa",
  "v0.6.1": "d6e95c445349f55d30430b86035e3d518655b491",
  "v0.7.0": "e99ba275c520f192007cbc471f00dd0cbf570211",
  "v0.7.1": "31d0a7fce075ad28bd445b266f7fc1151b3113cb",
  "v0.7.2": "60b6255661076d7543df5224ed9c85b23e4f7c64",
  "v0.7.3": "bd4fa67a9e16f35ac7473cced99d39813a18b8f3",
};

/** The release before what is here. */
export const LATEST = Object.keys(RELEASES).at(-1) as string;

/**
 * The last release whose data this version changes (KILLED in upgrade-killed.test.ts is checked for
 * it): only from such a one is a copy kept, and is there something to go back to. LATEST again as
 * soon as a step is added.
 */
export const OLDER_DATA = "v0.6.1";

/** The commit `tag` is on in this clone; null without the tag (a shallow one's, as CI's). */
function commitOf(tag: string): string | null {
  try {
    return execFileSync(
      "git",
      ["-C", REPO, "rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    return null;
  }
}

/** Throws unless `commit`, what `tag` is on, is the release's (RELEASES): its commit. */
export function checkedCommit(tag: string, commit: string | null): string {
  const release = RELEASES[tag];
  if (release === undefined) throw new Error(`${tag}: its commit is not in RELEASES (release.ts)`);
  if (commit === null) throw new Error(`no tag ${tag} in this clone`);
  if (commit !== release) {
    throw new Error(`the tag ${tag} is on ${commit}, not on the release's ${release}: not run`);
  }
  return release;
}

/** Set where the tags must be there (CI): without one its tests fail instead of being skipped. */
const REQUIRED = process.env["BATOLIN_E2E_TAGS"] === "1";

/** A test's `skip` when it needs `tag`: false when it is to run, else why not and what to do. */
export function withoutTag(tag: string): false | string {
  return commitOf(tag) !== null || REQUIRED
    ? false
    : `NOT RUN: no tag ${tag} in this clone: git fetch --depth=1 origin tag ${tag}`;
}

/** The sources of `tag` put under `root`: the URL of its packages/local/src/ (Device.runs). */
export function released(root: string, tag: string): string {
  const commit = checkedCommit(tag, commitOf(tag));
  const dir = join(root, tag);
  mkdirSync(dir);
  // By a file: tar may be done before it has read a pipe to its end, which then breaks.
  const tar = join(root, `${tag}.tar`);
  const paths = ["packages/local/src", "packages/local/package.json", "packages/protocol"];
  execFileSync("git", ["-C", REPO, "archive", "-o", tar, commit, ...paths]);
  execFileSync("tar", ["-xf", tar, "-C", dir]);
  // As pnpm links it.
  const link = join(dir, "packages/local/node_modules/@fluxvita/batolin-protocol");
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(join(dir, "packages/protocol"), link);
  return `${pathToFileURL(join(dir, "packages/local/src")).href}/`;
}
