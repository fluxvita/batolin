import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nextOf } from "../src/cli/commands/hub.ts";
import * as hub from "../src/cli/words/hub.ts";
import { nextStep } from "../src/hub/lan/accept-record.ts";

describe("what a hand-over waits for (5.11)", () => {
  // Fails if hub status says other than the hub's own code does (accept-record.ts), in English.
  it("the same words as nextStep's", () => {
    for (const stage of ["initialized", "transferred", "committing", "committed", "started", "x"]) {
      assert.equal(nextOf(stage, hub.hubWords("en")), nextStep(stage), stage);
    }
  });
});
