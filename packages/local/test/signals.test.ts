import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import {
  parseAdapterQuota,
  parseBackground,
  parseContext,
  parseQuestion,
  parseRateLimits,
  QUESTION_MARKER,
  Signals,
} from "../src/local/signals.ts";

// A seat's signals and its account's quota (4.7, 4.14 observed and adapter.quota; decision
// record 0033): each raw observation parsed, checked and cut; one that does not pass is unknown.

const AT = "2026-12-18T10:00:00.000Z";

describe("parsing the raw observations (4.14)", () => {
  // Fails if a question's text or options are not cut to 200 characters with control characters
  // out, its tool_use_id not kept (null when not given), null not "no question", or a value that
  // is not a question taken.
  it("question", () => {
    const q = parseQuestion({
      kind: "question",
      tool: "AskUserQuestion",
      tool_use_id: "toolu_1",
      text: `Which one?\u001b[2J${"x".repeat(300)}`,
      options: ["a", "b\u0007", 3],
    });
    assert.ok(q !== null && q !== "invalid");
    assert.equal(q.toolUseId, "toolu_1");
    assert.equal(q.question.kind, "question");
    assert.equal([...(q.question.text ?? "")].length, 200);
    assert.ok(!(q.question.text ?? "").includes("\u001b"));
    assert.deepEqual(q.question.options, ["a", "b"]);
    const p = parseQuestion({ kind: "permission", tool: "Bash", text: "rm -rf build" });
    assert.ok(p !== null && p !== "invalid");
    assert.equal(p.toolUseId, null);
    assert.equal(p.question.options, null);
    // What the hub refuses (5.10) goes before it is reported: a lone surrogate, a bidi override.
    const odd = parseQuestion({ kind: "question", text: "a\ud800b\u202ec", options: ["x\u200by"] });
    assert.ok(odd !== null && odd !== "invalid");
    assert.equal(
      /[\p{Cs}\p{Cf}]/u.test(`${odd.question.text}${odd.question.options?.join("")}`),
      false,
    );
    assert.equal(parseQuestion(null), null);
    for (const bad of [{ kind: "other" }, "a question", [], { kind: "question", options: "a" }]) {
      assert.equal(parseQuestion(bad), "invalid", JSON.stringify(bad));
    }
    assert.equal(
      parseQuestion({ kind: "question", text: "x".repeat(9000) }),
      "invalid",
      "too large",
    );
  });

  // Fails if the context is known without a used percentage and the window's size (never a
  // percentage made from tokens alone), or one out of range, or too large, is taken.
  it("context_window", () => {
    assert.deepEqual(
      parseContext(
        { used_percentage: 42.5, context_window_size: 200_000, total_input_tokens: 9 },
        AT,
      ),
      {
        state: "known",
        used_percent: 42.5,
        window_tokens: 200_000,
        source: "status_line",
        observed_at: AT,
      },
    );
    assert.deepEqual(parseContext({ used_percentage: null, context_window_size: 200_000 }, AT), {
      state: "unknown",
      reason: "not_reported",
    });
    assert.deepEqual(parseContext({ used_percentage: 10, total_input_tokens: 5000 }, AT), {
      state: "unknown",
      reason: "no_window_size",
    });
    assert.equal(
      parseContext({ used_percentage: 140, context_window_size: 1 }, AT).state,
      "unknown",
    );
    assert.equal(
      parseContext({ used_percentage: 1, context_window_size: 1, pad: "x".repeat(9000) }, AT).state,
      "unknown",
      "over 8 KiB",
    );
    // Numerator-only readings (e.g. Antigravity transcript) stay `unknown` with `no_window_size`
    // and carry measured `used_tokens` without fabricating a percentage (4.7, 0033).
    assert.deepEqual(parseContext({ used_tokens: 148_200, source: "transcript" }, AT), {
      state: "unknown",
      reason: "no_window_size",
      used_tokens: 148_200,
      source: "transcript",
      observed_at: AT,
    });
    // Full window + percentage + directly measured tokens (e.g. Codex rollout).
    assert.deepEqual(
      parseContext(
        {
          used_percentage: 21.2,
          context_window_size: 258_400,
          used_tokens: 54_874,
          source: "rollout",
        },
        AT,
      ),
      {
        state: "known",
        used_percent: 21.2,
        window_tokens: 258_400,
        used_tokens: 54_874,
        source: "rollout",
        observed_at: AT,
      },
    );
    // Negative, fractional, or non-numeric `used_tokens` are rejected as `not_valid`.
    for (const badTokens of [-1, 12.5, "100", Number.NaN]) {
      assert.deepEqual(parseContext({ used_tokens: badTokens, source: "transcript" }, AT), {
        state: "unknown",
        reason: "not_valid",
      });
    }
  });

  // Fails if Claude Code's rate_limits are not the account's windows (seven_day named weekly,
  // resets_at from Unix seconds), the level not taken from the tightest one (above 80 near, 100
  // at), or a malformed one is anything but unknown.
  it("rate_limits", () => {
    const q = parseRateLimits(
      {
        five_hour: { used_percentage: 81, resets_at: 1_766_052_000 },
        seven_day: { used_percentage: 20, resets_at: null },
      },
      AT,
    );
    assert.deepEqual(q, {
      state: "known",
      windows: [
        {
          group: null,
          name: "five_hour",
          used_percent: 81,
          resets_at: new Date(1_766_052_000_000).toISOString(),
        },
        { group: null, name: "weekly", used_percent: 20, resets_at: null },
      ],
      level: "near",
      source: "status_line",
      observed_at: AT,
    });
    const at = parseRateLimits({ five_hour: { used_percentage: 100 } }, AT);
    assert.equal(at.state === "known" && at.level, "at");
    const ok = parseRateLimits({ five_hour: { used_percentage: 80 } }, AT);
    assert.equal(ok.state === "known" && ok.level, "ok", "80 is not above 80");
    assert.deepEqual(parseRateLimits({}, AT), { state: "unknown", reason: "not_reported" });
    assert.equal(parseRateLimits({ five_hour: { used_percentage: "a lot" } }, AT).state, "unknown");
  });

  // Fails if an adapter's quota is taken with the level it claims instead of one made here, a
  // limited or unknown one is not kept as such, or one not in its form is anything but unknown.
  it("adapter.quota", () => {
    const q = parseAdapterQuota(
      {
        state: "known",
        windows: [{ group: "Gemini Pro", name: "five_hour", used_percent: 95, resets_at: AT }],
        level: "ok",
        source: "agy_usage",
        observed_at: AT,
      },
      AT,
    );
    assert.equal(q.state === "known" && q.level, "near");
    assert.equal(q.state === "known" && q.source, "agy_usage");
    assert.equal(q.state === "known" && q.windows[0]?.group, "Gemini Pro");
    assert.deepEqual(parseAdapterQuota({ state: "unknown", reason: "agy usage failed" }, AT), {
      state: "unknown",
      reason: "agy usage failed",
    });
    assert.equal(parseAdapterQuota({ state: "limited", source: "x" }, AT).state, "limited");
    assert.equal(
      parseAdapterQuota({ state: "known", windows: [{ name: "x" }] }, AT).state,
      "unknown",
    );
    assert.equal(parseAdapterQuota("full", AT).state, "unknown");
  });

  // Fails if background counts that are not non-negative integers of the three types are taken.
  it("background", () => {
    assert.deepEqual(parseBackground({ shell: 1, subagent: 2, other: 0 }), {
      shell: 1,
      subagent: 2,
      other: 0,
    });
    assert.equal(parseBackground({ shell: 1, subagent: -1, other: 0 }), null);
    assert.equal(parseBackground({ shell: 1 }), null);
  });
});

function home(t: TestContext): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "bl-signals-")));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

describe("Signals (4.7)", () => {
  const marker = (d: string) => existsSync(join(d, QUESTION_MARKER));
  const ask = (s: Signals, instance: number, id: string | null, kind = "question") =>
    s.report(
      instance,
      { question: { kind, tool: "AskUserQuestion", tool_use_id: id, text: "?" } },
      false,
      null,
    );

  // Fails if a question is not shown with since, the marker file is not there while one waits
  // and gone once none does, a tool_done of another call clears it, or that call's end does not.
  it("a question: shown, marked; cleared by its own call's end", (t) => {
    const d = home(t);
    const s = new Signals({ home: d, now: () => Date.parse(AT) });
    ask(s, 1, "toolu_1");
    assert.deepEqual(s.view(1, null).question, {
      kind: "question",
      tool: "AskUserQuestion",
      text: "?",
      options: null,
      since: AT,
    });
    assert.ok(marker(d), "the marker while a question waits");
    s.report(1, { tool_done: "toolu_2" }, false, null);
    assert.notEqual(s.view(1, null).question, null, "another call's end");
    s.report(1, { tool_done: "toolu_1" }, false, null);
    assert.equal(s.view(1, null).question, null);
    assert.ok(!marker(d), "no question: no marker");
  });

  // Fails if a permission question (no tool_use_id) is not cleared by the session's next
  // tool_done, a turn's end does not clear a question (the backstop), a report of null does not,
  // or an instance that ended keeps the marker.
  it("cleared: any next call's end without an id; a turn's end; null; the instance ended", (t) => {
    const d = home(t);
    const s = new Signals({ home: d });
    ask(s, 1, null, "permission");
    s.report(1, { tool_done: "toolu_9" }, false, null);
    assert.equal(s.view(1, null).question, null);
    ask(s, 1, "toolu_1");
    s.report(1, {}, true, null);
    assert.equal(s.view(1, null).question, null, "a turn's end");
    ask(s, 1, "toolu_1");
    s.report(1, { question: null }, false, null);
    assert.equal(s.view(1, null).question, null);
    ask(s, 2, "toolu_2");
    assert.ok(marker(d));
    s.ended(2);
    assert.ok(!marker(d), "its instance ended");
  });

  // Fails if a question that is not one refuses nothing yet is taken (it must be dropped, the
  // seat's other signals kept), or a marker left from before a restart stays.
  it("an invalid question dropped; a stale marker removed at start", (t) => {
    const d = home(t);
    writeFileSync(join(d, QUESTION_MARKER), "");
    const s = new Signals({ home: d });
    assert.ok(!marker(d), "gone at start: no question is known to wait after a restart");
    s.report(1, { question: { kind: "nonsense" } }, false, null);
    assert.equal(s.view(1, null).question, null);
    assert.ok(!marker(d));
  });

  // Fails if a new level is told only when an adapter reads it, not a session's status line; or if
  // each reading is told as one, the level being the same.
  it("the level of an account's quota: told when it changes, whoever read it", () => {
    const s = new Signals({ home: null });
    const told: string[] = [];
    s.onLevel((ref) => told.push(ref));
    const line = (used: number, ref: string | null) =>
      s.report(1, { rate_limits: { five_hour: { used_percentage: used } } }, false, ref);
    line(5, "REF1");
    line(6, "REF1");
    assert.deepEqual(told, ["REF1"]);
    line(100, "REF1");
    s.adapterQuota("REF1", { state: "limited", source: "agy_usage" });
    assert.deepEqual(told, ["REF1", "REF1"], "limited is at, too");
    s.adapterQuota("REF1", { state: "unknown", reason: "reset" });
    s.adapterQuota("REF2", { state: "unknown", reason: "not read" });
    line(100, null);
    assert.deepEqual(told, ["REF1", "REF1", "REF1"]);
  });

  // Fails if the context and background read are not shown, the quota not kept under the
  // instance's account (and its level not the seat's quota_level), one under no account kept, or
  // a new Signals (a restart) not unknown throughout.
  it("context, background, quota by account; unknown after a restart", (t) => {
    const d = home(t);
    const s = new Signals({ home: d, now: () => Date.parse(AT) });
    s.report(
      1,
      {
        context_window: { used_percentage: 12, context_window_size: 200_000 },
        rate_limits: { five_hour: { used_percentage: 100 } },
      },
      false,
      "REF1",
    );
    s.report(1, { background: { shell: 1, subagent: 1, other: 0 } }, true, "REF1");
    s.report(2, { rate_limits: { five_hour: { used_percentage: 5 } } }, false, null);
    const v = s.view(1, "REF1");
    assert.equal(v.context.state === "known" && v.context.used_percent, 12);
    assert.equal(v.background.state === "known" && v.background.count, 2);
    assert.equal(v.quota_level, "at");
    assert.equal(s.quota("REF1")?.state, "known");
    assert.equal(s.view(2, null).quota_level, "unknown", "no account: no quota kept");
    s.adapterQuota("REF2", { state: "limited", source: "agy_usage" });
    assert.equal(s.view(null, "REF2").quota_level, "at", "limited: at");
    const after = new Signals({ home: d });
    assert.deepEqual(after.view(1, "REF1"), {
      question: null,
      context: { state: "unknown", reason: "not_read" },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "unknown",
    });
  });
});
