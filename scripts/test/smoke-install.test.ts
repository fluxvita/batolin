// scripts/smoke-install.ts's check of a tarball's contents (the install itself runs as
// `pnpm smoke:install`, in the release workflow and by hand).

import assert from "node:assert/strict";
import { test } from "node:test";
import { contentProblems } from "../smoke-install.ts";

const GOOD = [
  "package/package.json",
  "package/README.md",
  "package/LICENSE",
  "package/NOTICE",
  "package/dist/cli/main.js",
  "package/dist/subjects.d.ts",
];

// Fails if a good tarball is faulted, or one with sources, maps, tests, a missing legal file or
// no build passes.
test("contentProblems", () => {
  assert.deepEqual(contentProblems("p", GOOD), []);
  const bad: [string[], RegExp][] = [
    [[...GOOD, "package/src/cli/main.ts"], /ships a source package\/src\/cli\/main\.ts/],
    [[...GOOD, "package/dist/cli/main.js.map"], /ships a source map/],
    [[...GOOD, "package/test/a.test.js"], /ships package\/test\/a\.test\.js, outside dist/],
    [[...GOOD, "package/tsconfig.json"], /outside dist/],
    [GOOD.filter((f) => f !== "package/NOTICE"), /lacks package\/NOTICE/],
    [GOOD.filter((f) => !f.startsWith("package/dist/")), /no dist/],
  ];
  for (const [files, expected] of bad) {
    const problems = contentProblems("p", files);
    assert.ok(
      problems.some((p) => expected.test(p)),
      `${expected}: ${JSON.stringify(problems)}`,
    );
  }
});
