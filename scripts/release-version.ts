// `pnpm release:version`: the version commit's content on a release branch (RELEASING.md,
// decision record 0017). `changeset version` sets the fixed group's version and writes the
// changelogs from the changesets; then `VERSION` in packages/local/src/version.ts, which the
// command line reports and a test keeps equal to package.json, follows it. The maintainer
// reviews the result and commits it as `chore(release): <version>`.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchOf, changesetProblems } from "./release-check.ts";

export const VERSION_FILE = "packages/local/src/version.ts";
const VERSION_LINE = /^export const VERSION = "[^"]*";$/m;

/** Sets VERSION to @fluxvita/batolin's version in the repository at `root`; returns it. */
export function syncVersion(root: string): string {
  const version = (
    JSON.parse(readFileSync(join(root, "packages/local/package.json"), "utf8")) as {
      version: string;
    }
  ).version;
  const path = join(root, VERSION_FILE);
  const text = readFileSync(path, "utf8");
  if (!VERSION_LINE.test(text)) throw new Error(`${VERSION_FILE} has no VERSION line`);
  const next = text.replace(VERSION_LINE, `export const VERSION = "${version}";`);
  if (next !== text) writeFileSync(path, next);
  return version;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  // A release branch versions fixes only (RELEASING.md): refused before anything is written.
  const problems = changesetProblems(root, branchOf(root));
  if (problems.length > 0) {
    for (const p of problems) process.stderr.write(`${p}\n`);
    process.stderr.write("nothing versioned\n");
    process.exit(1);
  }
  const r = spawnSync("pnpm", ["exec", "changeset", "version"], { cwd: root, stdio: "inherit" });
  if (r.status !== 0) {
    process.exitCode = r.status ?? 1;
  } else {
    const version = syncVersion(root);
    process.stdout.write(`version ${version}; commit it as chore(release): ${version}\n`);
  }
}
