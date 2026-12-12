// The cloud's core and its web part kept apart (decision 0028, step 0c): the files that move
// into @fluxvita/batolin's hub/ (the control plane, the relay, devices' tokens and connection,
// proposals, JCS) load nothing of the public deployment's web side (pages, logins, passkeys, the
// admission list, the configuration, the providers' ids). Read with the release check's own
// scanner, so that what counts as an import is the same.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { moduleSpecifiers } from "../release-check.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CLOUD = join(ROOT, "packages/cloud/src");

/** The core's files: whole directories, and the core files of proposals/. */
const CORE_DIRS = ["control", "relay", "device"];
const CORE_FILES = ["proposals/proposals.ts", "proposals/jcs.ts", "proposals/rules-diff.ts"];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.ts$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

/** The core's files, by path under packages/cloud/src; storage.ts too (step 1 splits it). */
function coreFiles(): string[] {
  return [
    ...CORE_DIRS.flatMap((d) => files(join(CLOUD, d))),
    ...CORE_FILES.map((f) => join(CLOUD, f)),
  ];
}

/**
 * Each core file's imports that are not allowed, as `file: specifier`, and what the scanner
 * could not read. A core file loads only `node:` modules, @fluxvita/batolin and its protocol
 * package, and other core files (storage.ts among them): never the web side, directly, through
 * a file of its own, or by the cloud package's own name.
 */
export function boundaryProblems(): string[] {
  const core = coreFiles();
  const allowed = new Set([...core, join(CLOUD, "storage.ts")]);
  const problems: string[] = [];
  for (const file of core) {
    const found = moduleSpecifiers(readFileSync(file, "utf8"));
    for (const p of found.problems) problems.push(`${relative(CLOUD, file)}: ${p}`);
    for (const spec of found.specifiers) {
      if (spec.startsWith("node:")) continue;
      if (/^@fluxvita\/batolin(-protocol)?(\/|$)/.test(spec)) continue;
      if (spec.startsWith(".") && allowed.has(resolve(dirname(file), spec))) continue;
      problems.push(`${relative(CLOUD, file)}: ${spec}`);
    }
  }
  return problems;
}

// Fails if a core file of the cloud package imports anything but node:, @fluxvita/batolin (its
// protocol among it) and other core files, or does something the scanner cannot read (once split,
// they must stay so: the core moves into the published package, the web side does not).
test("the cloud's core imports nothing of its web side", () => {
  assert.deepEqual(boundaryProblems(), []);
});
