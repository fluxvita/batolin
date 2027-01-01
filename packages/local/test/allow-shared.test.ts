// Allowing batolin's commands in an account (4.13 "放行 batolin 的命令") outside a command: the local
// process is to do it with the same code (#1264). What the command does with it is in
// start.test.ts and uninstall.test.ts.

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { type TestContext, test } from "node:test";
import {
  allowsBatolin,
  applyAllow,
  type ChangeRecorder,
  planAllow,
} from "../src/adapters/claude-code/allow-batolin.ts";
import { readAllowed } from "../src/allowed-record.ts";

/** A data directory and an account whose settings have something of the person's. */
function account(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-allow-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, dir] = [join(root, "data"), join(root, "claude")];
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(dir);
  const settings = join(dir, "settings.json");
  const was = '{\n  "model": "opus"\n}\n';
  writeFileSync(settings, was);
  const recorded = () => {
    const r = readAllowed(home);
    return "dirs" in r ? [...r.dirs] : r.why;
  };
  return { home, dir, settings, was, recorded };
}

// Fails if the change is not reported before it is made, or the record of it does not go first: an
// entry nobody recorded would never be taken out again.
test("recorded first, then the settings, each reported before it is made", async (t) => {
  const a = account(t);
  const told: unknown[] = [];
  const recorder: ChangeRecorder = {
    before: async (files) => {
      told.push([
        files.map((f) => relative(dirname(a.home), f)),
        a.recorded(),
        allowsBatolin(a.dir),
      ]);
    },
    changed: () => {},
    failed: async (files, message) => assert.fail(`${files}: ${message}`),
  };
  const all = [planAllow(a.dir, false, false)];
  await applyAllow(a.home, all, { undo: false, recorded: new Set() }, recorder);
  const backup = all[0]?.row.backup ?? "";
  assert.deepEqual(told, [
    [["data/allowed.json"], [], false],
    [["claude/settings.json", relative(dirname(a.home), backup)], [a.dir], false],
  ]);
  assert.equal(all[0]?.row.result, "allowed");
  assert.equal(readFileSync(backup, "utf8"), a.was);
  assert.ok(allowsBatolin(a.dir));
  assert.equal(JSON.parse(readFileSync(a.settings, "utf8")).model, "opus");
});

// Fails if anything is written though it could not be reported (4.13).
test("what cannot be reported is not done", async (t) => {
  const a = account(t);
  const recorder: ChangeRecorder = {
    before: async () => {
      throw new Error("not recorded");
    },
    changed: () => assert.fail("changed"),
    failed: async () => {},
  };
  const all = [planAllow(a.dir, false, false)];
  const how = { undo: false, recorded: new Set<string>() };
  await assert.rejects(applyAllow(a.home, all, how, recorder), /not recorded/);
  assert.equal(readFileSync(a.settings, "utf8"), a.was);
  assert.deepEqual(readdirSync(a.dir), ["settings.json"]);
  assert.ok(!existsSync(join(a.home, "allowed.json")));
});
