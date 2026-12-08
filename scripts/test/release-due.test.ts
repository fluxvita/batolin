// scripts/release-due.ts: when the release workflow publishes, skips, or refuses.

import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, type Due, due, type Npm, npmFrom } from "../release-due.ts";

/** npm holding `published` (name → versions). */
function npm(published: Record<string, string[]>): Npm {
  return {
    has: (name, version) => (published[name] ?? []).includes(version),
    versions: (name) => published[name] ?? [],
  };
}

const base = {
  version: "0.2.0",
  preMode: false,
  branch: "release/0.2",
  checkPassed: true,
  npm: npm({}),
};

const kind = (d: Due) => d.kind;

// Fails if a version not on npm on a release branch whose check passed is not published.
test("a new version: published, with what is missing", () => {
  assert.deepEqual(due(base), {
    kind: "publish",
    version: "0.2.0",
    missing: ["@fluxvita/batolin", "@fluxvita/batolin-protocol"],
  });
});

// Fails if a release half published (one package on npm, the other not) is taken as done: a
// retry must publish the other, or `npm install` of the first fails on its dependency.
test("one package on npm, the other not: published", () => {
  const d = due({ ...base, npm: npm({ "@fluxvita/batolin": ["0.2.0"] }) });
  assert.deepEqual(d, {
    kind: "publish",
    version: "0.2.0",
    missing: ["@fluxvita/batolin-protocol"],
  });
  const done = due({
    ...base,
    npm: npm({ "@fluxvita/batolin": ["0.2.0"], "@fluxvita/batolin-protocol": ["0.2.0"] }),
  });
  assert.equal(kind(done), "skip");
});

// Fails if pre mode or the unversioned 0.0.0 (a branch just cut from main) is published.
test("pre mode, 0.0.0: skipped", () => {
  const pre = due({ ...base, preMode: true });
  assert.equal(kind(pre), "skip");
  assert.match(JSON.stringify(pre), /pre mode/);
  const unversioned = due({ ...base, version: "0.0.0" });
  assert.equal(kind(unversioned), "skip");
  assert.match(JSON.stringify(unversioned), /no version commit yet/);
});

// Fails if a branch other than release/0.<minor> (main, release/x, release/0.2-hotfix), or a
// commit whose check did not pass, is not refused.
test("not a release branch, check not passed: refused", () => {
  for (const branch of ["main", "release/x", "release/0.2-hotfix", "release/1.0", "release/0.02"]) {
    assert.equal(kind(due({ ...base, branch })), "refuse", branch);
  }
  assert.equal(kind(due({ ...base, checkPassed: false })), "refuse");
});

// Fails if a version older than one on npm (a patch from an older release branch) is published:
// latest, next and the latest Release would go back. A prerelease of a newer version counts too
// (its line is the newest: next is on it); a prerelease of this very version does not.
test("older than a version on npm, prereleases of newer ones included: refused", () => {
  const older = due({
    ...base,
    version: "0.1.1",
    branch: "release/0.1",
    npm: npm({ "@fluxvita/batolin": ["0.1.0", "0.2.0"] }),
  });
  assert.equal(kind(older), "refuse");
  assert.match(JSON.stringify(older), /0\.2\.0 is on npm, newer than 0\.1\.1/);
  const behindRc = due({
    ...base,
    version: "0.2.5",
    branch: "release/0.2",
    npm: npm({ "@fluxvita/batolin": ["0.2.4", "0.3.0-rc.0"] }),
  });
  assert.equal(kind(behindRc), "refuse", "next is on 0.3.0-rc.0: 0.2.5 would move it back");
  const ownRc = due({
    ...base,
    npm: npm({ "@fluxvita/batolin": ["0.1.0", "0.2.0-rc.0", "0.2.0-rc.1"] }),
  });
  assert.equal(kind(ownRc), "publish", "0.2.0 after its own prereleases");
});

// Fails if a version that is not of the branch's line is published (release/0.9 publishing
// 0.2.5, release/0.2 publishing 1.0.0 or 0.20.0).
test("a version not of the branch's line: refused", () => {
  for (const [branch, version] of [
    ["release/0.9", "0.2.5"],
    ["release/0.2", "1.0.0"],
    ["release/0.2", "0.20.0"],
  ] as const) {
    assert.equal(kind(due({ ...base, branch, version })), "refuse", `${branch} ${version}`);
  }
  assert.equal(kind(due({ ...base, branch: "release/0.2", version: "0.2.7" })), "publish");
});

// Fails if npm's answers are not read as they are: E404 is "not there", anything else
// (unreachable, an unreadable answer, a failure without one) fails rather than reading as nothing.
test("npmFrom: only E404 means not there; other failures throw", () => {
  const answering = (status: number, stdout: string) => npmFrom(() => ({ status, stdout }));
  const e404 = JSON.stringify({ error: { code: "E404", summary: "Not Found" } });
  assert.deepEqual(answering(1, e404).versions("@fluxvita/batolin"), []);
  assert.equal(answering(1, e404).has("@fluxvita/batolin", "0.2.0"), false);
  assert.deepEqual(answering(0, '["0.1.0","0.2.0"]').versions("x"), ["0.1.0", "0.2.0"]);
  assert.deepEqual(answering(0, '"0.1.0"').versions("x"), ["0.1.0"]);
  assert.equal(answering(0, '"0.2.0"').has("x", "0.2.0"), true);
  const refused = JSON.stringify({
    error: { code: "ECONNREFUSED", summary: "connect ECONNREFUSED" },
  });
  assert.throws(() => answering(1, refused).versions("x"), /ECONNREFUSED/);
  assert.throws(() => answering(1, refused).has("x", "0.2.0"), /ECONNREFUSED/);
  assert.throws(() => answering(1, "").versions("x"), /exit 1/);
  assert.throws(() => answering(0, "not json").versions("x"), /unreadable/);
  assert.throws(() => answering(0, '{"a":1}').versions("x"), /not a list of versions/);
});

test("compareVersions", () => {
  assert.ok(compareVersions("0.2.0", "0.1.9") > 0);
  assert.ok(compareVersions("0.10.0", "0.9.0") > 0);
  assert.ok(compareVersions("0.2.0", "0.2.0-rc.3") > 0);
  assert.ok(compareVersions("0.2.0-rc.10", "0.2.0-rc.9") > 0);
  assert.equal(compareVersions("1.2.3", "1.2.3"), 0);
});
