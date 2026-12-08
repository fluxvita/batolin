// scripts/release-notes.ts: the Release's notes from what `changeset version` writes for the fixed
// group (the changelogs below are its output from a dry run, with a commit's hash as it adds one).

import assert from "node:assert/strict";
import { test } from "node:test";
import { notes, section } from "../release-notes.ts";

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

// Fails if the lines a fixed group adds by itself (dependency bumps, "No changes in this
// release.", the headings) reach the notes, an entry shared by both packages shows twice, an
// entry loses its own paragraphs, or another version's entries come in.
test("notes: each entry once, without the fixed group's lines", () => {
  assert.equal(
    notes([LOCAL, PROTOCOL], "0.2.0"),
    "- 1a2b3c4: A first change.\n\n  With a second paragraph.\n\n- 5d6e7f8: Another change.\n",
  );
});

// Fails if a version with nothing but the fixed group's lines gives empty notes.
test("notes: nothing to say, said", () => {
  assert.equal(notes([PROTOCOL], "0.1.0"), "No changes a user can notice.\n");
  assert.equal(notes([LOCAL], "9.9.9"), "No changes a user can notice.\n");
});

test("section", () => {
  assert.deepEqual(section(LOCAL, "0.1.0"), ["", "- 0000000: An old change.", ""]);
  assert.deepEqual(section(LOCAL, "3.0.0"), []);
});

// Fails if an entry whose summary starts with a package's name (with or without the commit's hash
// changelog-git puts first) is taken for one of the fixed group's lines and dropped.
test("notes: an entry naming a package stays", () => {
  const changelog = `## 0.3.0

### Minor Changes

- @fluxvita/batolin-protocol exports the rules' types.
- 9a8b7c6: @fluxvita/batolin prints its version.

### Patch Changes

- Updated dependencies [9a8b7c6]
  - @fluxvita/batolin-protocol@0.3.0
- @fluxvita/batolin-protocol@0.3.0-rc.1
`;
  assert.equal(
    notes([changelog], "0.3.0"),
    "- @fluxvita/batolin-protocol exports the rules' types.\n\n- 9a8b7c6: @fluxvita/batolin prints its version.\n",
  );
});
