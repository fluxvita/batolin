import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

// Fails if a release is added to the end-to-end tests' list and not to the tags a workflow fetches:
// a clone with every tag passes them all, and only GitHub's, which is shallow, fails.
it("the workflows fetch the tag of each release the end-to-end tests run", () => {
  const list = /RELEASES[^{]*\{([^}]*)\}/.exec(read("packages/local/test/e2e/release.ts"))?.[1];
  const releases = [...(list ?? "").matchAll(/"(v[\d.]+)":/g)].map((m) => m[1]);
  assert.ok(releases.length > 10, "the list is found");
  for (const file of ["check", "later"]) {
    const text = read(`.github/workflows/${file}.yml`);
    const fetched = [...text.matchAll(/\btag (v[\d.]+)/g)].map((m) => m[1]);
    assert.deepEqual(fetched, releases, file);
  }
});
