// `node scripts/release-notes.ts [--check] <version>`: the GitHub Release's page for a version
// (RELEASING.md), in this shape:
//
// 1. the release manager's introduction and the install command;
// 2. "Upgrading from …", and any further section, as the release manager wrote them;
// 3. "What's new": one line per change a 0.x user can notice, the first sentence of its changeset;
// 4. "Groundwork for later versions": the same for the changesets whose summary starts with
//    `Groundwork:` (nothing a 0.x user can notice: the cloud, say), when there is any;
// 5. every changeset in full, folded away.
//
// The release manager's part is docs/releases/<version>.md: an introduction, then a section
// `## Upgrading from <the previous version>`. Without it the page is not made (exit 1), and
// `--check` says so before anything is published. The changesets are the version's entries of
// the published packages' changelogs, gathered as saveslot's release workflow gathers them: each
// once, without the lines a fixed group adds by itself (a package bumped only for its dependency,
// "No changes in this release."), and without the commit hash the changelog puts first.

import { existsSync, readdirSync, readFileSync } from "node:fs";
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

/** The commit hash a changelog puts before a changeset's text. */
const HASH = /^- [0-9a-f]{7,40}: /;

/** How a changeset with nothing a 0.x user can notice starts (CONTRIBUTING.md). */
export const GROUNDWORK = "Groundwork:";

/** The lines under `## <version>` in a changelog, up to the next `## `. */
export function section(changelog: string, version: string): string[] {
  const lines = changelog.split("\n");
  const start = lines.indexOf(`## ${version}`);
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

/**
 * The version's changesets in the changelogs, each once, as list items without the commit hash
 * (`- <text>`, its further lines indented by two spaces).
 */
export function entries(changelogs: readonly string[], version: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const changelog of changelogs) {
    let entry: string[] | null = null;
    const flush = () => {
      if (entry === null) return;
      const text = entry.join("\n").replace(/\n+$/, "");
      if (!seen.has(text)) {
        seen.add(text);
        out.push(text);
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
        entry = [line.replace(HASH, "- ")];
      } else if (entry !== null) {
        entry.push(line);
      }
    }
    flush();
  }
  return out;
}

/** An entry's text: without its `- ` and the two spaces its further lines are indented by. */
function textOf(entry: string): string {
  return entry
    .slice(2)
    .split("\n")
    .map((l) => (l.startsWith("  ") ? l.slice(2) : l))
    .join("\n");
}

/** Abbreviations whose period ends no sentence. */
const ABBREVIATIONS = new Set(["e.g", "i.e", "etc", "vs", "cf"]);

/**
 * The first sentence of a text's first paragraph: up to the first `.`, `!` or `?` followed by
 * white space or the end, outside code spans (`config.json.bak` in backticks does not end it) and
 * parentheses, and not ending a common abbreviation (`e.g.`, `i.e.`, `etc.`, `vs.`, `cf.`); the
 * whole paragraph when it has no such end. Lines are joined with a space.
 */
export function firstSentence(text: string): string {
  const paragraph = (text.split(/\n\s*\n/)[0] ?? "").split("\n").join(" ").trim();
  let inCode = false;
  let depth = 0;
  for (let i = 0; i < paragraph.length; i++) {
    const c = paragraph[i] as string;
    if (c === "`") inCode = !inCode;
    if (inCode || c === "`") continue;
    if (c === "(") depth++;
    else if (c === ")" && depth > 0) depth--;
    else if (depth === 0 && (c === "." || c === "!" || c === "?")) {
      const next = paragraph[i + 1];
      if (next !== undefined && next !== " ") continue;
      const word = /(?:^|\s)(\S+)$/.exec(paragraph.slice(0, i))?.[1]?.toLowerCase() ?? "";
      if (c === "." && ABBREVIATIONS.has(word)) continue;
      return paragraph.slice(0, i + 1);
    }
  }
  return paragraph;
}

/** Whether an entry is groundwork (its text starts with `Groundwork:`). */
export function isGroundwork(entry: string): boolean {
  return textOf(entry).startsWith(GROUNDWORK);
}

/**
 * One line of "What's new" or "Groundwork for later versions" for an entry. A summary starting
 * with a character Markdown would take for a heading, a list or a quote there is escaped. Throws
 * when there is no summary (an empty changeset, or `Groundwork:` and nothing after it).
 */
export function summaryLine(entry: string): string {
  let text = textOf(entry);
  if (text.startsWith(GROUNDWORK)) {
    text = text.slice(GROUNDWORK.length).trimStart();
    text = text.charAt(0).toUpperCase() + text.slice(1);
  }
  const sentence = firstSentence(text);
  if (sentence === "") throw new Error(`a changeset with no summary: ${JSON.stringify(entry)}`);
  return `- ${/^[#>*+-]/.test(sentence) ? "\\" : ""}${sentence}`;
}

/** A changeset's full text, safe inside the fold: a `</details>` in it does not close it. */
function folded(entry: string): string {
  return entry.replace(/<\/details/gi, "&lt;/details");
}

/**
 * The pending changesets' texts (`.changeset/*.md` but README.md, without their front matter),
 * as entries: what the next version's page will list.
 */
export function pendingEntries(root: string): string[] {
  const dir = join(root, ".changeset");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .sort()
    .map((f) => {
      const text = readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n");
      const body = text.startsWith("---\n") ? text.split("---\n").slice(2).join("---\n") : text;
      return `- ${body.trim().split("\n").join("\n  ")}`;
    });
}

/** The release manager's part: the introduction, and the sections from "Upgrading from" on. */
export interface Written {
  intro: string;
  sections: string;
}

/**
 * docs/releases/<version>.md read: an introduction (text before any `## `), then a section
 * `## Upgrading from <version>` with something in it, then any further sections. Throws, saying
 * what is missing.
 */
export function written(text: string, file: string): Written {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const first = lines.findIndex((l) => l.startsWith("## "));
  const intro = (first < 0 ? lines : lines.slice(0, first)).join("\n").trim();
  if (intro === "" || intro.startsWith("#")) {
    throw new Error(`${file}: no introduction before its first section`);
  }
  const rest = first < 0 ? [] : lines.slice(first);
  if (!/^## Upgrading from \S/.test(rest[0] ?? "")) {
    throw new Error(
      `${file}: its first section must be "## Upgrading from <the previous version>"`,
    );
  }
  const next = rest.findIndex((l, i) => i > 0 && l.startsWith("## "));
  const upgrading = rest
    .slice(1, next < 0 ? undefined : next)
    .join("\n")
    .trim();
  if (upgrading === "") {
    throw new Error(`${file}: "Upgrading from" is empty (say so when there is nothing to do)`);
  }
  return { intro, sections: rest.join("\n").trim() };
}

/** The install command for a version: a prerelease from `next`. */
export function install(version: string): string {
  const pkg = version.includes("-") ? "@fluxvita/batolin@next" : "@fluxvita/batolin";
  return `\`\`\`sh\nnpm install --global ${pkg}\nbtl start\n\`\`\``;
}

/** The Release's page. */
export function page(version: string, w: Written, all: readonly string[]): string {
  const user = all.filter((e) => !isGroundwork(e));
  const groundwork = all.filter(isGroundwork);
  const parts = [
    w.intro,
    install(version),
    w.sections,
    `## What's new\n\n${user.length === 0 ? "No changes a user can notice." : user.map(summaryLine).join("\n")}`,
  ];
  if (groundwork.length > 0) {
    parts.push(`## Groundwork for later versions\n\n${groundwork.map(summaryLine).join("\n")}`);
  }
  if (all.length > 0) {
    parts.push(
      `<details>\n<summary>All changes</summary>\n\n${all.map(folded).join("\n\n")}\n\n</details>`,
    );
  }
  return `${parts.join("\n\n")}\n`;
}

/** Where the release manager's part of a version is. */
export function writtenFile(root: string, version: string): string {
  return join(root, "docs", "releases", `${version}.md`);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const check = args[0] === "--check";
  const version = check ? args[1] : args[0];
  if (version === undefined || args.length !== (check ? 2 : 1)) {
    process.stderr.write("usage: node scripts/release-notes.ts [--check] <version>\n");
    process.exitCode = 2;
  } else {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const file = writtenFile(root, version);
    try {
      if (!existsSync(file)) {
        throw new Error(
          `${file} is missing: the release manager writes the introduction and "Upgrading from" there (RELEASING.md)`,
        );
      }
      const w = written(readFileSync(file, "utf8"), file);
      const changelogs = Object.keys(PUBLISHED)
        .map((dir) => join(root, dir, "CHANGELOG.md"))
        .filter((p) => existsSync(p))
        .map((p) => readFileSync(p, "utf8"));
      const all = entries(changelogs, version);
      // Every summary there is, the version's and the changesets still pending: none empty.
      for (const e of [...all, ...pendingEntries(root)]) summaryLine(e);
      if (!check) process.stdout.write(page(version, w, all));
    } catch (err) {
      process.stderr.write(`release-notes: ${(err as Error).message}\n`);
      process.exitCode = 1;
    }
  }
}
