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

/** What the core may not load: the web side, by path under packages/cloud/src. */
const WEB = [
  /^web\//,
  /^admission\.ts$/,
  /^config\.ts$/,
  /^provider-ids\.ts$/,
  /^cloud\.ts$/,
  /^main\.ts$/,
  /-pages\.ts$/,
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.ts$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

/** Each core file's imports of the web side, as `file: specifier`. */
export function boundaryProblems(): string[] {
  const core = [
    ...CORE_DIRS.flatMap((d) => files(join(CLOUD, d))),
    ...CORE_FILES.map((f) => join(CLOUD, f)),
  ];
  const problems: string[] = [];
  for (const file of core) {
    for (const spec of moduleSpecifiers(readFileSync(file, "utf8")).specifiers) {
      if (!spec.startsWith(".")) continue;
      const target = relative(CLOUD, resolve(dirname(file), spec));
      if (WEB.some((w) => w.test(target))) problems.push(`${relative(CLOUD, file)}: ${spec}`);
    }
  }
  return problems;
}

// Fails if a core file of the cloud package imports its web side (once split, they must stay
// so: the core moves into the published package, the web side does not).
test("the cloud's core imports nothing of its web side", () => {
  assert.deepEqual(boundaryProblems(), []);
});
