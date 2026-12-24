import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkedCommit } from "./release.ts";

describe("a release's sources, by its commit", () => {
  // Fails if a tag moved to another commit is run all the same, or one missing or not listed is
  // taken for checked.
  it("the release's own commit only", () => {
    const commit = "4a2bd76e934ccebae0b8130893825c3f12536683";
    assert.equal(checkedCommit("v0.2.0", commit), commit);
    assert.throws(() => checkedCommit("v0.2.0", "0".repeat(40)), /not on the release's/);
    assert.throws(() => checkedCommit("v0.2.0", null), /no tag v0\.2\.0/);
    assert.throws(() => checkedCommit("v9.9.9", commit), /not in RELEASES/);
  });
});
