// doctor on the hosts' resident processes (4.11, 4.13): the variables the adapter's account_env
// names are not extra, whatever they are called (Codex's is CODEX_HOME); which account it serves
// is said only when not the default one; text from the environment is shown as text.

import assert from "node:assert/strict";
import { test } from "node:test";
import { residentChecks } from "../src/cli/commands/doctor.ts";

const resident = (over: Record<string, unknown>) => ({
  host: "some-host",
  pid: 4242,
  host_env: {},
  env_read: "full",
  extra_env: [],
  ...over,
});

// Fails if the account variables are taken by their name in Claude Code (CLAUDE_CONFIG_DIR)
// rather than by the adapter's account_env: then FOO_HOME would be reported as extra (in the
// note of what else it carries), and CLAUDE_CONFIG_DIR, extra here, would not.
test("the adapter's account_env, whatever its names, is not extra", () => {
  const { checks, notes } = residentChecks(
    "en",
    [
      resident({
        host_env: { FOO_HOME: "/x/foo" },
        extra_env: [
          { name: "FOO_HOME", session_only: false },
          { name: "CLAUDE_CONFIG_DIR", session_only: false },
          { name: "TERM_PROGRAM", session_only: false },
        ],
      }),
    ],
    [{ host: "some-host", account_env: ["FOO_HOME"] }],
    true,
  );
  assert.deepEqual(
    checks.map((c) => [c.level, c.code, c.message]),
    [["info", "resident_account", "the some-host resident process 4242 serves FOO_HOME=/x/foo"]],
  );
  assert.equal(notes.length, 1, notes.join("\n"));
  assert.match(notes[0] ?? "", /also carries: CLAUDE_CONFIG_DIR, TERM_PROGRAM$/);
  assert.doesNotMatch(notes[0] ?? "", /FOO_HOME/);
});

// Fails if the default account (no account variable set) gets a line of its own, or a value from
// the environment reaches the text as it is (an escape sequence or a line break in it could
// make up a line of doctor's own, e.g. an error).
test("which account: only when not the default; shown as text", () => {
  const adapters = [{ host: "some-host", account_env: ["FOO_HOME"] }];
  assert.deepEqual(residentChecks("en", [resident({})], adapters, false).checks, []);
  const sly = residentChecks(
    "en",
    [resident({ host_env: { FOO_HOME: "/x\u001b[31m\nerror: fake" } })],
    adapters,
    false,
  ).checks;
  assert.equal(sly.length, 1);
  const message = sly[0]?.message ?? "";
  assert.equal(message.includes("\n") || message.includes("\u001b"), false, message);
  assert.match(message, /serves FOO_HOME=\/x\?\[31m\?error: fake$/);
});
