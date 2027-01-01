// `pnpm release:version`: the version commit's content on a release branch (RELEASING.md,
// decision record 0017). `changeset version` sets the fixed group's version and writes the
// changelogs from the changesets; then `VERSION` in packages/local/src/version.ts, which the
// command line reports and a test keeps equal to package.json, follows it; for a release (not a
// prerelease), so do the READMEs' links to the getting-started guide. The maintainer reviews the
// result and commits it as `chore(release): <version>`.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchOf, changesetProblems } from "./release-check.ts";

export const VERSION_FILE = "packages/local/src/version.ts";
const VERSION_LINE = /^export const VERSION = "([^"]*)";$/m;
const BEFORE_LINE = /^export const RELEASE_BEFORE = "[^"]*";$/m;

/**
 * Sets VERSION to @fluxvita/batolin's version in the repository at `root`, and RELEASE_BEFORE to the
 * one it was (a prerelease is none to go back to); returns it.
 */
export function syncVersion(root: string): string {
  const version = (
    JSON.parse(readFileSync(join(root, "packages/local/package.json"), "utf8")) as {
      version: string;
    }
  ).version;
  const path = join(root, VERSION_FILE);
  const text = readFileSync(path, "utf8");
  const was = VERSION_LINE.exec(text)?.[1];
  if (was === undefined) throw new Error(`${VERSION_FILE} has no VERSION line`);
  if (!BEFORE_LINE.test(text)) throw new Error(`${VERSION_FILE} has no RELEASE_BEFORE line`);
  let next = text.replace(VERSION_LINE, `export const VERSION = "${version}";`);
  if (was !== version && !was.includes("-")) {
    next = next.replace(BEFORE_LINE, `export const RELEASE_BEFORE = "${was}";`);
  }
  if (next !== text) writeFileSync(path, next);
  return version;
}

/** What somebody reads who installs from npm: the READMEs, and the steps for an agent. */
export const READMES = ["README.md", "README.zh-CN.md", "docs/install-for-agents.md"] as const;
const GUIDE_LINK =
  /(https:\/\/github\.com\/fluxvita\/batolin\/blob\/)v[^/)\s]+(\/docs\/(?:zh-CN\/)?getting-started\.md)/g;

/**
 * Points the READMEs' links to the getting-started guide at the guide of `version`, by its tag:
 * main's guide already tells of what the next version will have. A prerelease changes nothing,
 * as `npm install` does not give it. A README without such a link is refused.
 */
export function syncGuideLinks(root: string, version: string): void {
  if (version.includes("-")) return;
  const texts = READMES.map((name) => {
    const text = readFileSync(join(root, name), "utf8");
    if (text.match(GUIDE_LINK) === null) {
      throw new Error(`${name} has no link to a released version's getting-started guide`);
    }
    return { name, text };
  });
  for (const { name, text } of texts) {
    const next = text.replace(GUIDE_LINK, `$1v${version}$2`);
    if (next !== text) writeFileSync(join(root, name), next);
  }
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
    syncGuideLinks(root, version);
    process.stdout.write(`version ${version}; commit it as chore(release): ${version}\n`);
  }
}
