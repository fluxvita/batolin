import assert from "node:assert/strict";
import { test } from "node:test";
import { seatChecks, turnChecks } from "../src/cli/commands/doctor.ts";

// doctor's onboarding hints (4.11 as !260 gives them), all warnings: a session a person opened
// without the hook, a seat failed because the host was not trusted in its directory, and turn
// not available on the host's version.

const seat = (over: Record<string, unknown>) => ({ line: "default", seat: "orch", ...over });

// Fails if a taken session with no hook is not pointed at hook install, or one batolin started
// (it has `open`), one with the hook (take reported), or one with no instance is.
test("seatChecks: a session you opened without the hook", () => {
  const opened = { instance: "1.1", host: "claude-code", open: null };
  const found = seatChecks([seat({ ...opened, capabilities: { take: [] } })]);
  assert.deepEqual(
    found.map((w) => w.kind),
    ["no_hook"],
  );
  assert.match(found[0]?.message ?? "", /seat orch on line default .*batolin hook install/);
  for (const fine of [
    seat({ ...opened, capabilities: { take: ["passive"] } }),
    seat({
      ...opened,
      open: { argv: ["claude", "--resume", "x"], env: {} },
      capabilities: { take: [] },
    }),
    seat({ instance: null, host: null, open: null, capabilities: { take: [] } }),
  ]) {
    assert.deepEqual(seatChecks([fine]), [], JSON.stringify(fine));
  }
});

// Fails if a seat failed with host_untrusted is not told to trust the directory (named) and
// clear the seat, or a name with control characters is shown as it is.
test("seatChecks: a seat failed because the host was not trusted", () => {
  const found = seatChecks([
    seat({ seat: "tester", launcher: { code: "host_untrusted", cwd: "/home/alice/projects/app" } }),
  ]);
  assert.deepEqual(
    found.map((w) => w.kind),
    ["host_untrusted"],
  );
  assert.match(
    found[0]?.message ?? "",
    /not been trusted in \/home\/alice\/projects\/app; .*batolin seat clear tester --line default/,
  );
  const odd = seatChecks([seat({ launcher: { code: "host_untrusted", cwd: "/x\u001b[2J" } })]);
  assert.equal((odd[0]?.message ?? "").includes("\u001b"), false);
  assert.deepEqual(seatChecks([seat({ launcher: { code: "requires_missing" } })]), []);
});

// Fails if an adapter without turn in its default capabilities is not told to probe, or one
// with turn, or an older local process giving no capabilities, is.
test("turnChecks: turn not available on the host's version", () => {
  const adapter = (push: string[] | null) => ({
    host: "claude-code",
    version: "0.0.0",
    builtin: true,
    online_since: "2026-12-08T00:00:00.000Z",
    unlisted: [],
    account_env: [],
    default_capabilities: push === null ? null : { push },
  });
  const found = turnChecks([adapter(["now"])]);
  assert.deepEqual(
    found.map((w) => w.kind),
    ["turn_unavailable"],
  );
  assert.match(found[0]?.message ?? "", /batolin doctor --probe/);
  assert.deepEqual(turnChecks([adapter(["now", "turn"])]), []);
  assert.deepEqual(turnChecks([adapter(null)]), []);
});

// Fails if a seat whose session is named otherwise (4.2 name_mismatch) is not a warning naming
// the session's name and what moves it (seat rebind, seat unregister), or one that matches is.
test("seatChecks: a session named otherwise than its seat", () => {
  const found = seatChecks([
    seat({ instance: "1.1", host: "claude-code", open: {}, name_mismatch: "default:qa" }),
  ]);
  assert.deepEqual(
    found.map((w) => w.kind),
    ["name_mismatch"],
  );
  assert.match(
    found[0]?.message ?? "",
    /seat orch on line default is a session now named default:qa.*seat rebind.*seat unregister/,
  );
  assert.deepEqual(
    seatChecks([seat({ instance: "1.1", host: "claude-code", open: {}, name_mismatch: null })]),
    [],
  );
});
