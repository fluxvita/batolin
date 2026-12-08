// `node scripts/release-notes.ts <version>`: the GitHub Release's notes for a version (RELEASING.md),
// gathered from the published packages' changelogs, as saveslot's release workflow gathers them:
// each entry once, without the lines a fixed group adds by itself (a package bumped only for its
// dependency, "No changes in this release.").

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED } from "./release-check.ts";

/**
 * The whole lines @changesets/changelog-git and the fixed group write by themselves: a package
 * bumped only because a dependency was (`- Updated dependencies [abc1234]`; the indented
 * `  - <name>@<v>` under it belongs to no entry and is left out as such), or only because the group
 * was (`- <name>@<v>`). Whole lines only: an entry whose summary starts with a package's name
 * (`- @fluxvita/batolin-protocol exports …`) stays.
 */
const PACKAGE_AT_VERSION = String.raw`@fluxvita/[a-z0-9-]+@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;
const FIXED_GROUP_LINES = [
  /^- Updated dependencies(?: \[[0-9a-f]{7}\])?$/,
  new RegExp(`^- ${PACKAGE_AT_VERSION}$`),
];

/** The lines under `## <version>` in a changelog, up to the next `## `. */
export function section(changelog: string, version: string): string[] {
  const lines = changelog.split("\n");
  const start = lines.indexOf(`## ${version}`);
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

/** The notes from the changelogs' sections of `version`: each entry (with its own lines) once. */
export function notes(changelogs: readonly string[], version: string): string {
  const entries: string[] = [];
  const seen = new Set<string>();
  for (const changelog of changelogs) {
    let entry: string[] | null = null;
    const flush = () => {
      if (entry === null) return;
      const text = entry.join("\n").replace(/\n+$/, "");
      if (!seen.has(text)) {
        seen.add(text);
        entries.push(text);
      }
      entry = null;
    };
    for (const line of section(changelog, version)) {
      // A heading, or a line outside any entry ("No changes in this release."), is not an entry.
      if (line.startsWith("### ")) continue;
      if (FIXED_GROUP_LINES.some((r) => r.test(line))) {
        flush();
        continue;
      }
      if (line.startsWith("- ")) {
        flush();
        entry = [line];
      } else if (entry !== null) {
        entry.push(line);
      }
    }
    flush();
  }
  return entries.length === 0 ? "No changes a user can notice.\n" : `${entries.join("\n\n")}\n`;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const version = process.argv[2];
  if (version === undefined) {
    process.stderr.write("usage: node scripts/release-notes.ts <version>\n");
    process.exitCode = 2;
  } else {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const changelogs = Object.keys(PUBLISHED)
      .map((dir) => join(root, dir, "CHANGELOG.md"))
      .filter((p) => existsSync(p))
      .map((p) => readFileSync(p, "utf8"));
    process.stdout.write(notes(changelogs, version));
  }
}
