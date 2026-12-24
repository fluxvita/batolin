import assert from "node:assert/strict";
import { it } from "node:test";
import { Sandbox } from "./helpers.ts";
import { startsOf } from "./start-trace.ts";

// Fails if the steps of a local process's start are not written any more: a start that took too
// long (#607) would then say nothing of where the time went.
it("the steps of a local process's start are written down, with the waits for the disk", async (t) => {
  const sb = new Sandbox(t);
  assert.equal(startsOf(sb.home), null);
  await sb.hello();
  const starts = startsOf(sb.home);
  assert.equal(starts?.up, true);
  const steps = starts.text.trim().split("\n");
  for (const [i, step] of [
    /^\d+ \d+ \+0ms process began$/,
    /ms code of the local process begins to load$/,
    /ms store opened, code loaded$/,
    /ms store migrated, parts made \(\d+ commits \d+ms, longest \d+ms\)$/,
    /ms listening$/,
  ].entries()) {
    assert.match(steps[i] ?? "", step);
  }
});
