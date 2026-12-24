import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

/** The lines of code (comments left out) with a section's number in them: " (4.13)", " (5.0, …)". */
function numbered(code: string): string[] {
  return code
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\/?\*)/.test(l))
    .map((l) => l.replace(/(^|[\s;,{}])\/\/ .*$/, "$1").replace(/\/\*.*?\*\//g, ""))
    .filter((l) => / \([2-9]\.\d{1,2}(?:[ ,;][^)]*)?\)/.test(l))
    .map((l) => l.trim());
}

// Fails if a text a person may be shown sends them to a section of the specification by its number
// ("(4.13)"): they do not have it, and it says nothing to them. The one exception is the mark in
// the hook entry, by which batolin knows its own file: another text would make old ones unknown.
it("what is said gives no number of the specification", () => {
  assert.deepEqual(numbered('// as (4.13)\n  say("change rules (8.1). A"); // (4.2)\nf(4.13);'), [
    'say("change rules (8.1). A");',
  ]);
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) =>
    f.endsWith(".ts"),
  );
  assert.ok(files.length > 100, "the sources are found");
  const said = files.flatMap((f) =>
    numbered(readFileSync(join(SRC, f), "utf8")).map((text) => `${f}: ${text}`),
  );
  assert.deepEqual(
    // Not said either: the comments of the tables' SQL.
    said.filter((s) => !/^(hook-entry\.ts: const MARKER =|local\/store\/schema\.ts: -- )/.test(s)),
    [],
  );
});
