import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { accountChecks } from "../src/cli/doctor-accounts.ts";
import { validateConfig } from "../src/protocol/config.ts";
import "./helpers.ts";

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
  const found = accountChecks("en", config, { DSH_HOME: "/work" });
  assert.deepEqual(
    found.map((c) => c.seat),
    ["none", "other"],
  );
  assert.match(found[0]?.message ?? "", /run batolin account add --host dsh, or name an account/);
  assert.match(found[0]?.message ?? "", /those that are: \/work/);
  assert.match(found[1]?.message ?? "", /run batolin account add --host dsh \/other,/);
  assert.deepEqual(accountChecks("en", null, {}), []);
  const none = accountChecks("en", configOf({ seats: [seat("a", "dsh")] }), {});
  assert.match(none[0]?.message ?? "", /\(none is\)/);
  const taken = configOf({ adapters: { dsh: { env: {} } }, seats: [seat("a", "dsh")] });
  assert.deepEqual(accountChecks("en", taken, {}), []);
});

// Fails if a seat whose account is taken in under another spelling is told to take it in: account
// add answers that it is there already, and the seat stays as it is.
test("the same directory written otherwise: told to write it as it was taken in", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-same-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const work = join(dir, "work");
  mkdirSync(work);
  symlinkSync(work, join(dir, "link"));
  const said = (entry: Record<string, string>, own: string, pass = false) => {
    const env = { DSH_HOME: own };
    const seats = [pass ? seat("a", "dsh", {}, ["DSH_HOME"]) : seat("a", "dsh", env)];
    const found = accountChecks(
      "en",
      configOf({ adapters: { dsh: { scan: [entry] } }, seats }),
      env,
    );
    return found.map((c) => c.message).join("");
  };
  const as = `is not started: set DSH_HOME to ${work} in the seat's start.env in config.json`;
  for (const own of [join(dir, "link"), `${work}/`]) {
    for (const pass of [false, true]) {
      const text = said({ DSH_HOME: work }, own, pass);
      assert.ok(text.endsWith(as), text);
      assert.doesNotMatch(text, /account add/);
    }
  }
  assert.match(said({}, join(homedir(), ".dsh")), /take DSH_HOME out of the seat's start\.env/);
  assert.equal(said({ DSH_HOME: work }, work), "");
  assert.match(said({ DSH_HOME: work }, join(dir, "other")), /run batolin account add/);
});
