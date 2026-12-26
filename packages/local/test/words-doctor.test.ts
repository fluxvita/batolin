// What doctor may say, kept in both languages (0054).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as doctorSamples from "./doctor-samples.ts";
import { COMMAND } from "./words-list.ts";

describe("what doctor may say, in both languages (0054)", () => {
  // Fails if a sentence changed in either language and its sample did not: read both, side by side.
  it("the samples are those kept (node test/doctor-samples.ts --write)", () => {
    for (const language of ["en", "zh"] as const)
      assert.equal(doctorSamples.drawnIn(language), doctorSamples.kept(language));
  });

  // Fails if a Chinese sentence is given an English one to go on from: half and half is harder to
  // read than either. Reasons from elsewhere are as they are, and commands, paths and names.
  it("no English sentence in a Chinese one", () => {
    const lines = doctorSamples.drawnIn("zh").split("\n");
    const left = (line: string) =>
      doctorSamples.REASONS.reduce((l, reason) => l.replaceAll(reason, ""), line)
        .replace(new RegExp(COMMAND, "g"), "")
        .replace(/"[^"]*"|\S*[/.<>=]\S*/g, "");
    const english = (line: string) => /[a-z]{2,}(?:,? [a-z]{2,}){2,}/i.test(left(line));
    assert.ok(english("this computer has used all 20 wake-ups：在那之前，消息叫不醒"), "told");
    assert.deepEqual(
      lines.filter((l) => !l.startsWith("#") && english(l)),
      [],
    );
  });
});
