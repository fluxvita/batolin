// What doctor may say, kept in both languages (0054).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { doctorPage } from "../src/cli/commands/doctor.ts";
import type { CheckResult } from "../src/cli/commands/rules.ts";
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

  // Fails if several drafts have the commands said again for each; if a push is advised where it is
  // refused; if the others' English is lost next to them; or if it is not in the page's language.
  it("drafts unlike the rules in effect: a line each, what to do once", () => {
    const draft = (line: string, behind: boolean) => ({
      ...{ file: `lines/${line}/rules.json`, severity: "warning" as const, path: "" },
      ...{ message: "differs", drift: { line, keys: ["open"], behind, at: "the hub" as const } },
    });
    const page = (language: "en" | "zh", problems: CheckResult["problems"]) =>
      doctorPage(language, {
        local: { data_dir: "/d", pid: 1, version: "1", started_at: "2026-12-26T01:00:00.000Z" },
        ...{ device: { kind: "absent" }, cloud: undefined, checks: [], notes: [] },
        rules: { ok: true, problems },
      } as unknown as Parameters<typeof doctorPage>[1]);
    const both = page("zh", [draft("team", false), draft("ops", true)]);
    assert.match(both, /有草稿和生效的规则不一样\n.*line team 的不一样：open.*只是草稿\n/);
    assert.match(both, /line ops 的不一样：open.*提交不了：先 pull，再把你的改动加回去\n/);
    assert.equal(both.split("rules push <line>").length, 2);
    assert.equal(both.split("rules pull <line>").length, 2);
    assert.match(both, /想换成中枢的/);
    assert.doesNotMatch(page("zh", [draft("ops", true)]), /rules push/);
    const other = { file: "config.json", severity: "error" as const, path: "/x", message: "bad" };
    const mixed = page("en", [draft("team", false), other]);
    assert.match(mixed, /config\.json: error: \/x: bad\n {2}1 error, 0 warnings/);
    assert.match(mixed, /differs from the hub's rules of line team in open\./);
  });
});
