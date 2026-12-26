// The findings' shape (4.13, checks.ts): rules.check's problems taken over with their severity
// as the level; counting by level; only errors as errors; one line each.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type Check, checkText, countLevels, hasErrors, rulesChecks } from "../src/checks.ts";
import { doctorFindings } from "../src/cli/commands/start.ts";

// Fails if a rules.check problem loses its severity (as the level), where it is (file, path,
// line, column) or its message, or gets another code than `rules`.
test("rulesChecks: severity as the level, where it is kept", () => {
  const checks = rulesChecks({
    problems: [
      {
        severity: "error",
        file: "config.json",
        path: "/seats/0",
        message: "bad",
        line: 3,
        column: 5,
      },
      { severity: "warning", file: "lines/x/rules.json", path: "", message: "differs" },
    ],
  });
  assert.deepEqual(checks, [
    {
      level: "error",
      code: "rules",
      message: "bad",
      file: "config.json",
      path: "/seats/0",
      line: 3,
      column: 5,
    },
    { level: "warning", code: "rules", message: "differs", file: "lines/x/rules.json", path: "" },
  ]);
});

// Fails if the levels are miscounted, a warning or info counts as an error, or a line is not
// `<level>: <message>`.
test("countLevels, hasErrors, checkText", () => {
  const of = (level: Check["level"]): Check => ({ level, code: "x", message: `a ${level}` });
  const some = [of("info"), of("warning"), of("info")];
  assert.deepEqual(countLevels(some), { error: 0, warning: 1, info: 2 });
  assert.equal(hasErrors(some), false);
  assert.equal(hasErrors([...some, of("error")]), true);
  assert.deepEqual(countLevels([]), { error: 0, warning: 0, info: 0 });
  assert.equal(checkText(of("warning")), "warning: a warning");
  // With a file (a rules file's problem): which one, as several may have problems.
  assert.equal(
    checkText({ level: "error", code: "rules", message: "bad", file: "lines/x/rules.json" }),
    "error: lines/x/rules.json: bad",
  );
});

// Fails if start's step 4 lists doctor's info one by one, or drops an error or a warning, or does
// not say how many notes there are and where to see them (4.13 start: info only counted).
test("start's doctor step: errors and warnings listed, info counted", () => {
  const result = {
    checks: [
      { level: "info", code: "a", message: "one note" },
      { level: "warning", code: "b", message: "a warning" },
      { level: "error", code: "c", message: "an error" },
      { level: "info", code: "d", message: "another note" },
      { level: "error", code: "rules", message: "not valid", file: "lines/ops/rules.json" },
    ],
  };
  assert.deepEqual(doctorFindings(result, "en"), [
    "warning: a warning",
    "error: an error",
    "error: lines/ops/rules.json: not valid",
    "2 more notes: batolin doctor shows them",
  ]);
  assert.deepEqual(doctorFindings({ checks: [] }, "en"), []);
  assert.deepEqual(doctorFindings(null, "en"), []);
});
