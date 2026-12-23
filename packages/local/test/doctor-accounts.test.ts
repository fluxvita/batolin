import assert from "node:assert/strict";
import { test } from "node:test";
import { accountChecks } from "../src/cli/doctor-accounts.ts";
import { validateConfig } from "../src/protocol/config.ts";

const seat = (
  name: string,
  kind: string,
  env: Record<string, string> = {},
  pass: string[] = [],
) => ({
  line: "default",
  name,
  kind,
  run: "on_message",
  start: { argv: [kind], cwd: "/srv", env, env_pass: pass },
});
const configOf = (doc: object) => {
  const { config } = validateConfig(JSON.stringify({ version: 1, ...doc }));
  assert.ok(config);
  return config;
};

// Fails if a declared dsh seat whose account is not taken in is not named, the two ways out are
// not said, or a seat whose account counts (taken in, or a host's that needs none) is.
test("declared seats in an account not taken in", () => {
  const config = configOf({
    adapters: { dsh: { scan: [{ DSH_HOME: "/work" }] } },
    seats: [
      seat("none", "dsh"),
      seat("other", "dsh", { DSH_HOME: "/other" }),
      seat("passed", "dsh", {}, ["DSH_HOME"]),
      seat("work", "dsh", { DSH_HOME: "/work" }),
      seat("claude", "claude-code"),
    ],
  });
  const found = accountChecks(config, { DSH_HOME: "/work" });
  assert.deepEqual(
    found.map((c) => c.seat),
    ["none", "other"],
  );
  assert.match(found[0]?.message ?? "", /run batolin account add --host dsh, or name an account/);
  assert.match(found[0]?.message ?? "", /those that are: \/work/);
  assert.match(found[1]?.message ?? "", /run batolin account add --host dsh \/other,/);
  assert.deepEqual(accountChecks(null, {}), []);
  const none = accountChecks(configOf({ seats: [seat("a", "dsh")] }), {});
  assert.match(none[0]?.message ?? "", /\(none is\)/);
  const taken = configOf({ adapters: { dsh: { env: {} } }, seats: [seat("a", "dsh")] });
  assert.deepEqual(accountChecks(taken, {}), []);
});
