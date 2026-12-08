// scripts/release-version.ts: VERSION follows @fluxvita/batolin's version, the rest of the file
// untouched; a file without the line is refused.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { syncVersion, VERSION_FILE } from "../release-version.ts";

type T = { after: (fn: () => void) => void };

function repo(t: T, version: string, versionFile: string) {
  const dir = mkdtempSync(join(tmpdir(), "bl-version-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "packages/local/src"), { recursive: true });
  writeFileSync(join(dir, "packages/local/package.json"), JSON.stringify({ version }));
  writeFileSync(join(dir, VERSION_FILE), versionFile);
  return dir;
}

// Fails if VERSION does not take the package's version, or anything else in the file changes.
test("VERSION follows package.json", (t) => {
  const before = '/** The version. */\nexport const VERSION = "0.0.0";\n// end\n';
  const dir = repo(t, "0.1.0-rc.0", before);
  assert.equal(syncVersion(dir), "0.1.0-rc.0");
  assert.equal(
    readFileSync(join(dir, VERSION_FILE), "utf8"),
    '/** The version. */\nexport const VERSION = "0.1.0-rc.0";\n// end\n',
  );
});

// Fails if a version file without its VERSION line is left as it is without a word.
test("no VERSION line: refused", (t) => {
  const dir = repo(t, "0.1.0", "export const V = 1;\n");
  assert.throws(() => syncVersion(dir), /has no VERSION line/);
});
