// Every host batolin has an adapter for, asked the same questions with its real program (#891). The
// questions are in hosts/host.ts, how each host answers them in a file of its own beside it. Run by
// hand for a new version of a host, a change to its adapter, and before a release, where the
// program is named (BL_TEST_CODEX=<path>, …): in surroundings that keep it from the network, which
// is looked at first. The model is played: no login, no quota.
//
// What is not looked at first is red, not NOT RUN: so is one question picked by its name alone
// (--test-name-pattern). Pick "is kept to this computer" with it.
//
// A program not named, and an answer that cannot be seen here, is NOT RUN, and counted as skipped.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BUILTIN_HOSTS } from "../../src/local/builtin-adapters.ts";
import { antigravity } from "./hosts/antigravity.ts";
import { claudeCode } from "./hosts/claude-code.ts";
import { codex } from "./hosts/codex.ts";
import { dsh } from "./hosts/dsh.ts";
import { type HostName, QUESTIONS, type Question, type RealHost } from "./hosts/host.ts";
import { opencode } from "./hosts/opencode.ts";

const HOSTS: Record<HostName, RealHost> = {
  ...{ "claude-code": claudeCode, antigravity, dsh, codex, opencode },
};

// Fails if a host is added and is asked nothing, or an answer has no reason a reader can look up.
it("every host has an answer to every question", () => {
  assert.deepEqual(Object.keys(HOSTS).sort(), [...BUILTIN_HOSTS].sort());
  for (const [name, host] of Object.entries(HOSTS)) {
    assert.deepEqual(Object.keys(host.answers).sort(), Object.keys(QUESTIONS).sort(), name);
    const runs = Object.values(host.answers).some((a) => "run" in a);
    assert.equal(runs && host.contained === null, false, `${name} is run, and not looked at first`);
    for (const [question, a] of Object.entries(host.answers)) {
      if ("run" in a) continue;
      const why = "none" in a ? a.none : a.unseen;
      assert.ok(why !== "" && a.by !== "", `${name}, ${question}: why, and by what`);
    }
  }
});

for (const [name, host] of Object.entries(HOSTS)) {
  const program = process.env[host.variable] || null;
  const unnamed = `NOT RUN: ${host.variable} names no program`;
  describe(`${name}, its model played`, () => {
    /** Whether it was seen to reach this computer alone. */
    let kept = false;
    const { contained } = host;
    it("is kept to this computer", {
      skip: contained === null ? "NOT RUN: nothing of it is run yet" : program === null && unnamed,
      timeout: 120_000,
    }, async (t) => {
      await contained?.(t, program as string);
      kept = true;
    });
    for (const [question, says] of Object.entries(QUESTIONS) as [Question, string][]) {
      const a = host.answers[question];
      const skip =
        "unseen" in a
          ? `NOT RUN: ${a.unseen} (${a.by})`
          : "none" in a
            ? `no such thing: ${a.none} (${a.by})`
            : program === null && unnamed;
      it(`${question}: ${says}`, { skip, timeout: 240_000 }, async (t) => {
        assert.ok(kept, "not run: it was not seen to be kept to this computer");
        assert.ok("run" in a);
        await a.run(t, program as string);
      });
    }
  });
}
