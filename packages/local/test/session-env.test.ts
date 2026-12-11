// The built-in adapters' host session variables as the command line reads them (4.2 session
// hint; 4.13 judging the caller without a local process).

import assert from "node:assert/strict";
import { test } from "node:test";
import { SESSION_ENV } from "../src/adapters/claude-code/declaration.ts";
import { BUILT_IN_SESSION_ENV, sessionHint, sessionVarsInEnv } from "../src/cli/session-env.ts";

// Fails if a built-in adapter's session variable set in the environment is not named, an empty
// one is, or the hint is not taken from the first one set.
test("sessionVarsInEnv and sessionHint: every built-in host's variables", () => {
  assert.ok(BUILT_IN_SESSION_ENV.some((h) => h.host === "claude-code" && h.env === SESSION_ENV));
  const name = SESSION_ENV[0] as string;
  assert.deepEqual(sessionVarsInEnv({}), []);
  assert.deepEqual(sessionVarsInEnv({ [name]: "" }), [], "an empty one is not set");
  assert.deepEqual(sessionVarsInEnv({ [name]: "s-1", OTHER: "x" }), [name]);
  assert.deepEqual(sessionHint({ [name]: "s-1" }), { host: "claude-code", session_id: "s-1" });
  assert.equal(sessionHint({}), null);
});
