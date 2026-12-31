// scripts/release-version.ts: VERSION follows @fluxvita/batolin's version, the rest of the file
// untouched; a file without the line is refused. The READMEs' links to the guide follow a release.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { READMES, syncGuideLinks, syncVersion, VERSION_FILE } from "../release-version.ts";

type T = { after: (fn: () => void) => void };

function repo(t: T, version: string, versionFile: string) {
  const dir = mkdtempSync(join(tmpdir(), "bl-version-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "packages/local/src"), { recursive: true });
  writeFileSync(join(dir, "packages/local/package.json"), JSON.stringify({ version }));
  writeFileSync(join(dir, VERSION_FILE), versionFile);
  return dir;
}

const file = (version: string, before: string) =>
  `/** The version. */\nexport const VERSION = "${version}";\nexport const RELEASE_BEFORE = "${before}";\n// end\n`;

// Fails if VERSION does not take the package's version, or anything else in the file changes; or if
// the release before is not the one it was, is lost by a second run, or is a prerelease.
test("VERSION follows package.json, and the release before is the one it was", (t) => {
  for (const [version, had, has] of [
    ["0.1.0-rc.0", file("0.0.2", "0.0.1"), file("0.1.0-rc.0", "0.0.2")],
    ["0.1.0", file("0.1.0-rc.0", "0.0.2"), file("0.1.0", "0.0.2")],
    ["0.1.0", file("0.1.0", "0.0.2"), file("0.1.0", "0.0.2")],
  ] as const) {
    const dir = repo(t, version, had);
    assert.equal(syncVersion(dir), version);
    assert.equal(readFileSync(join(dir, VERSION_FILE), "utf8"), has);
  }
});

// Fails if a version file without its VERSION line is left as it is without a word.
test("no VERSION line: refused", (t) => {
  const dir = repo(t, "0.1.0", "export const V = 1;\n");
  assert.throws(() => syncVersion(dir), /has no VERSION line/);
  const half = repo(t, "0.1.0", 'export const VERSION = "0.0.0";\n');
  assert.throws(() => syncVersion(half), /has no RELEASE_BEFORE line/);
});

const link = (at: string, path: string) =>
  `[guide](https://github.com/fluxvita/batolin/blob/${at}/docs/${path})`;

function readmes(t: T, text: string) {
  const dir = mkdtempSync(join(tmpdir(), "bl-guide-links-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "docs"));
  for (const name of READMES) writeFileSync(join(dir, name), text);
  return dir;
}

// Fails if a release leaves a link to the guide of an earlier one, in either language or to a
// section, or changes a link that is not to the guide.
test("a release: the READMEs link to its guide", (t) => {
  const text = (at: string) =>
    [
      link(at, "getting-started.md"),
      link(at, "getting-started.md#8-several-computers-a-lan-hub"),
      link(at, "zh-CN/getting-started.md"),
      link("v0.2.1", "zh-CN/spec/spec.md"),
      "[spec](docs/zh-CN/spec/spec.md)",
    ].join("\n");
  const dir = readmes(t, text("v0.2.1"));
  syncGuideLinks(dir, "0.2.2");
  for (const name of READMES) {
    assert.equal(readFileSync(join(dir, name), "utf8"), text("v0.2.2"), name);
  }
});

// Fails if a prerelease, which npm install does not give, moves the links.
test("a prerelease: the links stay at the release", (t) => {
  const text = link("v0.2.1", "getting-started.md");
  const dir = readmes(t, text);
  syncGuideLinks(dir, "0.2.2-rc.0");
  for (const name of READMES) assert.equal(readFileSync(join(dir, name), "utf8"), text);
});

// Fails if a README that links to main's guide (or to none) passes without a word.
test("no link to a released guide: refused, nothing written", (t) => {
  const dir = readmes(t, link("v0.2.1", "getting-started.md"));
  writeFileSync(join(dir, READMES[1]), "[guide](docs/getting-started.md)\n");
  assert.throws(() => syncGuideLinks(dir, "0.2.2"), /README\.zh-CN\.md has no link/);
  assert.match(readFileSync(join(dir, READMES[0]), "utf8"), /v0\.2\.1/);
});

// Fails if a README of the repository links to the guide on main: it tells of what the version on
// npm does not have yet.
test("the READMEs link to a released guide only", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  for (const name of READMES) {
    const text = readFileSync(join(root, name), "utf8");
    assert.doesNotMatch(
      text,
      /\]\((?:[^)]*\/blob\/main\/)?docs\/(?:zh-CN\/)?getting-started\.md/,
      name,
    );
    assert.match(text, /\/blob\/v\d+\.\d+\.\d+\/docs\/(?:zh-CN\/)?getting-started\.md/, name);
  }
});
