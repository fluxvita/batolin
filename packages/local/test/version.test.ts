import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { RELEASE_BEFORE, VERSION } from "../src/version.ts";

test("VERSION matches package.json", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  assert.equal(VERSION, pkg.version);
});

// Fails if a person who goes back is told to install another release than the one before (#1226): a
// release made without scripts/release-version.ts, or brought back to main without this line.
test("RELEASE_BEFORE is the release before VERSION in the changelog", () => {
  const log = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
  const releases = [...log.matchAll(/^## (\d+\.\d+\.\d+)$/gm)].map((m) => m[1]);
  const at = releases.indexOf(VERSION);
  assert.equal(RELEASE_BEFORE, releases[VERSION.includes("-") ? 0 : at + 1]);
});
