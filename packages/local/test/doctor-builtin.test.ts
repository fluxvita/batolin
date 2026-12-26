import assert from "node:assert/strict";
import { test } from "node:test";
import { builtinChecks } from "../src/cli/commands/doctor.ts";

// doctor on local.status's builtin_adapters (4.13): backoff and unavailable are errors when
// seats of the host are declared, warnings otherwise; running, starting, stopping and disabled
// are not findings.

const entry = (state: string) => ({
  host: "claude-code",
  state,
  pid: state === "running" ? 4242 : null,
  last_exit: state === "backoff" ? 1 : null,
  next_start_at: state === "backoff" ? "2026-12-07T12:00:00.000Z" : null,
});

// Fails if the severity does not follow the declared seats, or a state that is fine is
// reported, or the message does not say how to use an external adapter instead.
test("builtinChecks: error with declared seats, warning without, nothing when fine", () => {
  for (const state of ["running", "starting", "stopping", "disabled", "waiting_external"]) {
    assert.deepEqual(builtinChecks("en", [entry(state)], ["claude-code"]), [], state);
  }
  for (const state of ["backoff", "unavailable"]) {
    const declared = builtinChecks("en", [entry(state)], ["claude-code"]);
    assert.deepEqual(
      declared.map((f) => f.level),
      ["error"],
      state,
    );
    assert.match(declared[0]?.message ?? "", /adapters\.claude-code\.builtin to false/);
    assert.deepEqual(
      builtinChecks("en", [entry(state)], []).map((f) => f.level),
      ["warning"],
      state,
    );
  }
  assert.match(builtinChecks("en", [entry("backoff")], [])[0]?.message ?? "", /exited \(1\)/);
  // Its recorded executable gone: which, and what looks for it again.
  const gone = builtinChecks("en", [entry("unavailable")], [], () => "/old/bin/claude")[0]?.message;
  assert.match(gone ?? "", /\/old\/bin\/claude, .*is not there any more.*batolin start looks/);
  assert.match(builtinChecks("en", [entry("unavailable")], [])[0]?.message ?? "", /not on PATH/);
});
