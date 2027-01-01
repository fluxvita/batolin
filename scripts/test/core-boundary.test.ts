// The hub's core kept to itself (decision 0028): everything under @fluxvita/batolin's hub/ (the
// control plane, the relay, devices' tokens and connection, proposals, JCS, the schema of its
// databases) loads only `node:` modules, the protocol package, other files of hub/, and the few
// shared files of the package named below; never the rest of the local package (the CLI, the
// sessions, the store) and, through the release check, never the public deployment's web side.
// Read with the release check's own scanner, so that what counts as an import is the same.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { moduleSpecifiers } from "../release-check.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SRC = join(ROOT, "packages/local/src");
const HUB = join(SRC, "hub");

/** The package's files outside hub/ that the hub may load, by path under packages/local/src. */
const SHARED = [
  "websocket.ts",
  "protocol/hello.ts",
  // What a seat's name and description may be (0057), judged alike by the hub and the computers it
  // joins: text to yes or no, no state; description.ts loads nothing.
  "protocol/description.ts",
  // Whether a report says that a seat takes no work now (0061), judged alike by both: data to
  // data, no state; closed.ts loads the protocol package only.
  "protocol/closed.ts",
  // The invitation of joining with one text and its check code (0063), judged alike by the hub and
  // the computer that joins: values to values, no state; admission.ts loads hub files besides.
  "protocol/admission.ts",
  "sqlite.ts",
  "files.ts",
  "home.ts",
  "local/lock.ts",
  // The system's own ps, never PATH's (4.2): who holds the hub's lock.
  "local/ps.ts",
  "env.ts",
  "log.ts",
  // The package's version, a constant (a LAN hub says it in hello's reply, decision 0040).
  "version.ts",
  // How a name somebody else chose is written in a sentence of ours (5.1): text to text, no state;
  // names.ts loads seen.ts only.
  "names.ts",
  "seen.ts",
  // The copy kept before an upgrade (4.13, decision 0066). Not without state: it reads and writes
  // before-upgrade/ and after-upgrade/ in the data directory. Shared because the local process and
  // the hub each keep their part there under one about.json, which has one way of being written.
  "before-upgrade.ts",
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.ts$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

/**
 * Each hub file's imports that are not allowed, as `file: specifier`, and what the scanner
 * could not read.
 */
export function boundaryProblems(): string[] {
  const hub = files(HUB);
  const allowed = new Set([...hub, ...SHARED.map((f) => join(SRC, f))]);
  const problems: string[] = [];
  for (const file of hub) {
    const found = moduleSpecifiers(readFileSync(file, "utf8"));
    for (const p of found.problems) problems.push(`${relative(SRC, file)}: ${p}`);
    for (const spec of found.specifiers) {
      if (spec.startsWith("node:")) continue;
      if (/^@fluxvita\/batolin-protocol(\/|$)/.test(spec)) continue;
      if (spec.startsWith(".") && allowed.has(resolve(dirname(file), spec))) continue;
      problems.push(`${relative(SRC, file)}: ${spec}`);
    }
  }
  return problems;
}

// Fails if a file under hub/ imports anything but node:, the protocol package, other hub files
// and the shared files listed, or does something the scanner cannot read.
test("the hub's core imports only itself and the shared files", () => {
  assert.deepEqual(boundaryProblems(), []);
});

/** Every file `root` loads, itself and by any way, by path under packages/local/src. */
function loadedBy(root: string): string[] {
  const todo = [join(SRC, root)];
  const loaded = new Set<string>();
  for (let file = todo.pop(); file !== undefined; file = todo.pop()) {
    if (loaded.has(file)) continue;
    loaded.add(file);
    const { specifiers, problems } = moduleSpecifiers(readFileSync(file, "utf8"));
    assert.deepEqual(problems, []);
    for (const s of specifiers) if (s.startsWith(".")) todo.push(resolve(dirname(file), s));
  }
  return [...loaded].map((f) => relative(SRC, f));
}

// Fails if the local process, or what allows batolin's commands in an account (4.13), which it is
// to do as well (#1264), loads a command: a command asks, prints and looks at who runs it. The
// words and the language, in cli/ too, are for both.
for (const root of ["local/main.ts", "adapters/claude-code/allow-batolin.ts"])
  test(`${root} loads no command of the command line`, () => {
    const loaded = loadedBy(root);
    assert.ok(loaded.includes("files.ts"), "the scan follows the imports");
    assert.deepEqual(
      loaded.filter((p) => p.startsWith("cli/commands/") || p === "cli/main.ts"),
      [],
    );
  });
