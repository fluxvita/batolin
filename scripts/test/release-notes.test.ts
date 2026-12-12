// scripts/release-notes.ts: the Release's page from what `changeset version` writes for the fixed
// group (the changelogs below are its output from a dry run, with a commit's hash as it adds one)
// and the release manager's docs/releases/<version>.md.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  entries,
  firstSentence,
  install,
  isGroundwork,
  page,
  section,
  summaryLine,
  written,
} from "../release-notes.ts";

const LOCAL = `# @fluxvita/batolin

## 0.2.0

### Minor Changes

- 1a2b3c4: A first change.

  With a second paragraph.

- 5d6e7f8: Another change.

### Patch Changes

- Updated dependencies [1a2b3c4]
  - @fluxvita/batolin-protocol@0.2.0
- @fluxvita/batolin-protocol@0.2.0

## 0.1.0

- 0000000: An old change.
`;

const PROTOCOL = `# @fluxvita/batolin-protocol

## 0.2.0

### Minor Changes

- 1a2b3c4: A first change.

  With a second paragraph.

## 0.1.0

No changes in this release.
`;

const WRITTEN = `A release of batolin 0.2: one person, one machine.

## Upgrading from 0.1.0

- Run \`btl start\` once.
`;

// Fails if the lines a fixed group adds by itself (dependency bumps, "No changes in this
// release.", the headings) reach the entries, an entry shared by both packages shows twice, an
// entry loses its own paragraphs, another version's entries come in, or the hash stays.
test("entries: each once, without the fixed group's lines or the hash", () => {
  assert.deepEqual(entries([LOCAL, PROTOCOL], "0.2.0"), [
    "- A first change.\n\n  With a second paragraph.",
    "- Another change.",
  ]);
  assert.deepEqual(entries([PROTOCOL], "0.1.0"), []);
  assert.deepEqual(entries([LOCAL], "9.9.9"), []);
});

test("section", () => {
  assert.deepEqual(section(LOCAL, "0.1.0"), ["", "- 0000000: An old change.", ""]);
  assert.deepEqual(section(LOCAL, "3.0.0"), []);
});

// Fails if an entry whose summary starts with a package's name (with or without the commit's hash
// changelog-git puts first) is taken for one of the fixed group's lines and dropped.
test("entries: an entry naming a package stays", () => {
  const changelog = `## 0.3.0

### Minor Changes

- @fluxvita/batolin-protocol exports the rules' types.
- 9a8b7c6: @fluxvita/batolin prints its version.

### Patch Changes

- Updated dependencies [9a8b7c6]
  - @fluxvita/batolin-protocol@0.3.0
- @fluxvita/batolin-protocol@0.3.0-rc.1
`;
  assert.deepEqual(entries([changelog], "0.3.0"), [
    "- @fluxvita/batolin-protocol exports the rules' types.",
    "- @fluxvita/batolin prints its version.",
  ]);
});

// Fails if a period inside a code span, or one not followed by white space, ends the sentence;
// or one followed by a space or a line break does not; or a text without one is cut.
test("firstSentence", () => {
  assert.equal(firstSentence("Short. Then more."), "Short.");
  assert.equal(
    firstSentence("Backs up `config.json.bak` first. Then more."),
    "Backs up `config.json.bak` first.",
  );
  assert.equal(firstSentence("Use `a. b` here. More."), "Use `a. b` here.");
  assert.equal(firstSentence("Version 0.1.0 is out. More."), "Version 0.1.0 is out.");
  assert.equal(firstSentence("Wrapped\nover two lines.\nAnd more."), "Wrapped over two lines.");
  assert.equal(firstSentence("Asks? Yes."), "Asks?");
  assert.equal(firstSentence("No end at all"), "No end at all");
  assert.equal(firstSentence("One paragraph\n\nAnother. Here."), "One paragraph");
  assert.equal(firstSentence("Adds support for e.g. rules. More."), "Adds support for e.g. rules.");
  assert.equal(
    firstSentence("Rules, i.e. limits, etc. apply. More."),
    "Rules, i.e. limits, etc. apply.",
  );
  assert.equal(firstSentence("See (see below. ok) here. More."), "See (see below. ok) here.");
  assert.equal(firstSentence("Unbalanced) close. More."), "Unbalanced) close.");
});

// Fails if a groundwork entry is not told apart, is told apart by `Groundwork` further on, or
// keeps its prefix (or a lower-case start) in its summary line.
test("groundwork: by the summary's start, the prefix taken off", () => {
  assert.equal(isGroundwork("- Groundwork: the cloud keeps collaborators. More."), true);
  assert.equal(isGroundwork("- The cloud's Groundwork: nothing."), false);
  assert.equal(
    summaryLine("- Groundwork: the cloud keeps collaborators. More."),
    "- The cloud keeps collaborators.",
  );
  assert.equal(
    summaryLine("- `btl ui` opens the interface. More."),
    "- `btl ui` opens the interface.",
  );
  assert.equal(summaryLine("- Two\n  lines. More."), "- Two lines.");
});

// Fails if a summary Markdown would read as a heading, a list or a quote is not escaped, or a
// changeset with no summary (empty, or `Groundwork:` alone) gives an empty line instead of an
// error.
test("summaryLine: escaped, never empty", () => {
  assert.equal(summaryLine("- # Not a heading. More."), "- \\# Not a heading.");
  assert.equal(summaryLine("- - not nested. More."), "- \\- not nested.");
  assert.equal(summaryLine("- > not quoted."), "- \\> not quoted.");
  assert.throws(() => summaryLine("- Groundwork:"), /no summary/);
  assert.throws(() => summaryLine("- "), /no summary/);
});

// Fails if a changeset's text with `</details>` in it closes the fold early.
test("page: a </details> in a changeset stays inside the fold", () => {
  const text = page("0.2.0", written(WRITTEN, "f"), ["- Shows `</details>` safely. More."]);
  const fold = text.slice(text.indexOf("<details>"));
  assert.equal(fold.match(/<\/details>/g)?.length, 1, "only the fold's own end");
  assert.match(fold, /&lt;\/details>/);
});

// Fails if the release manager's file is taken without an introduction, without "Upgrading
// from" as its first section, or with that section empty; or further sections are lost.
test("written: an introduction, then Upgrading from", () => {
  assert.deepEqual(written(WRITTEN, "f"), {
    intro: "A release of batolin 0.2: one person, one machine.",
    sections: "## Upgrading from 0.1.0\n\n- Run `btl start` once.",
  });
  const extra = `${WRITTEN}\n## Known issues\n\n- One.\n`;
  assert.match(written(extra, "f").sections, /## Known issues\n\n- One\.$/);
  assert.throws(() => written("## Upgrading from 0.1.0\n\n- x\n", "f"), /no introduction/);
  assert.throws(() => written("Intro.\n", "f"), /must be "## Upgrading from/);
  assert.throws(() => written("Intro.\n\n## What else\n\nx\n", "f"), /must be "## Upgrading from/);
  assert.throws(() => written("Intro.\n\n## Upgrading from 0.1.0\n\n## Next\n", "f"), /is empty/);
});

// Fails if a prerelease is installed from anything but `next`, or a release from `next`.
test("install", () => {
  assert.match(install("0.1.0-rc.3"), /npm install --global @fluxvita\/batolin@next\nbtl start/);
  assert.match(install("0.1.0"), /npm install --global @fluxvita\/batolin\nbtl start/);
});

// Fails if the page is not in the order of the hand-written 0.1.0-rc.2 page (introduction,
// install, Upgrading, What's new, Groundwork, every change folded away), a hash or a
// groundwork entry reaches "What's new", or the full texts are not all in the fold.
test("page: the shape of the hand-written pages", () => {
  const all = [
    "- `btl ui` opens the web interface. It listens on 127.0.0.1 only.",
    "- Groundwork: the cloud keeps each line's collaborators. More about it.",
    "- `btl doctor` groups its findings by level.\n\n  A second paragraph.",
  ];
  assert.equal(
    page("0.2.0-rc.1", written(WRITTEN, "f"), all),
    `A release of batolin 0.2: one person, one machine.

\`\`\`sh
npm install --global @fluxvita/batolin@next
btl start
\`\`\`

## Upgrading from 0.1.0

- Run \`btl start\` once.

## What's new

- \`btl ui\` opens the web interface.
- \`btl doctor\` groups its findings by level.

## Groundwork for later versions

- The cloud keeps each line's collaborators.

<details>
<summary>All changes</summary>

- \`btl ui\` opens the web interface. It listens on 127.0.0.1 only.

- Groundwork: the cloud keeps each line's collaborators. More about it.

- \`btl doctor\` groups its findings by level.

  A second paragraph.

</details>
`,
  );
  const quiet = page("0.2.1", written(WRITTEN, "f"), []);
  assert.match(quiet, /## What's new\n\nNo changes a user can notice\.\n$/);
  assert.ok(!quiet.includes("Groundwork") && !quiet.includes("<details>"));
});

const SCRIPT = fileURLToPath(new URL("../release-notes.ts", import.meta.url));

/** Runs the script on a copy of the repository's layout made in a temporary directory. */
function run(args: string[], files: Record<string, string>) {
  // Its real path: the script runs only as the program, which Node names by its real path.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rn-")));
  try {
    for (const [name, text] of Object.entries({
      ...files,
      "scripts/release-notes.ts": readFileSync(SCRIPT, "utf8"),
      "scripts/release-check.ts": readFileSync(join(dirname(SCRIPT), "release-check.ts"), "utf8"),
    })) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    const r = spawnSync(process.execPath, [join(root, "scripts", "release-notes.ts"), ...args], {
      encoding: "utf8",
    });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Fails if the page is made, or --check passes, without the release manager's file; if --check
// prints anything; or the page is not made from the file and the changelogs.
test("the command: the release manager's file required, --check before publishing", () => {
  const changelogs = {
    "packages/local/CHANGELOG.md": LOCAL,
    "packages/protocol/CHANGELOG.md": PROTOCOL,
  };
  const missing = run(["--check", "0.2.0"], changelogs);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /docs\/releases\/0\.2\.0\.md is missing/);
  assert.equal(run(["0.2.0"], changelogs).code, 1);
  const bad = run(["--check", "0.2.0"], { ...changelogs, "docs/releases/0.2.0.md": "Intro.\n" });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /Upgrading from/);
  const files = { ...changelogs, "docs/releases/0.2.0.md": WRITTEN };
  const checked = run(["--check", "0.2.0"], files);
  assert.deepEqual([checked.code, checked.stdout], [0, ""]);
  const made = run(["0.2.0"], files);
  assert.equal(made.code, 0, made.stderr);
  assert.match(made.stdout, /^A release of batolin 0\.2/);
  assert.match(made.stdout, /## What's new\n\n- A first change\.\n- Another change\.\n/);
  const empty = run(["--check", "0.2.0"], {
    ...files,
    ".changeset/README.md": "# Changesets\n",
    ".changeset/empty.md": '---\n"@fluxvita/batolin": patch\n---\n\nGroundwork:\n',
  });
  assert.equal(empty.code, 1, "a pending changeset with no summary");
  assert.match(empty.stderr, /no summary/);
  const pending = run(["--check", "0.2.0"], {
    ...files,
    ".changeset/README.md": "# Changesets\n",
    ".changeset/fine.md": '---\n"@fluxvita/batolin": patch\n---\n\nA summary. More.\n',
  });
  assert.equal(pending.code, 0, pending.stderr);
  assert.equal(run([], files).code, 2);
  assert.equal(run(["--check"], files).code, 2);
});

// Fails if the real changelogs' entries for 0.1.0-rc.2 (written before this convention) lose an
// entry, keep a hash, or give an empty summary line.
test("the real changelogs: 0.1.0-rc.2", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const changelogs = ["packages/local", "packages/protocol"].map((d) =>
    readFileSync(join(root, d, "CHANGELOG.md"), "utf8"),
  );
  const all = entries(changelogs, "0.1.0-rc.2");
  assert.ok(all.length >= 17, String(all.length));
  for (const e of all) {
    assert.doesNotMatch(e, /^- [0-9a-f]{7,40}: /);
    assert.match(summaryLine(e), /^- \S.*[.!?`)]$|^- \S/);
  }
  const text = page("0.1.0-rc.2", written(WRITTEN, "f"), all);
  assert.equal(text.match(/^- /gm)?.length, all.length * 2 + 1, "a summary and a full text each");
});
