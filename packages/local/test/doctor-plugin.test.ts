// doctor's finding on batolin's Antigravity plugin (4.13): the level for each state, by whether
// config.json enables Antigravity. A pure function; the states are cli/antigravity-plugin.ts's.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agyRuleCheck, pluginCheck } from "../src/cli/commands/doctor.ts";

const DIR = "/home/someone/.gemini/config";

// Fails if a level is not the one 4.13 gives: enabled without the plugin, or another data
// directory's plugin, a warning; a plugin while not enabled, or an older one, an info; nothing
// said when all is as it should be.
test("pluginCheck: the level for each state", () => {
  const level = (enabled: boolean, state: Parameters<typeof pluginCheck>[3]) => {
    const f = pluginCheck("en", DIR, enabled, state);
    return f === null ? null : `${f.level} ${f.code}`;
  };
  assert.equal(level(true, "absent"), "warning plugin_missing");
  assert.equal(level(true, "occupied"), "warning plugin_occupied");
  assert.equal(level(false, "occupied"), "warning plugin_occupied");
  assert.equal(level(true, "linked"), "warning plugin_linked");
  assert.equal(level(false, "current"), "info plugin_unused");
  assert.equal(level(false, "older"), "info plugin_unused");
  assert.equal(level(true, "older"), "info plugin_older");
  assert.equal(level(true, null), "info plugin_no_config");
  assert.equal(level(true, "current"), null);
  assert.equal(level(false, "absent"), null);
  assert.equal(level(false, null), null);
  assert.equal(pluginCheck("en", DIR, true, "absent")?.host, "antigravity");
  assert.match(
    pluginCheck("en", DIR, true, "absent")?.message ?? "",
    /batolin account add --host antigravity/,
  );
});

// Fails if a rule that lets all of batolin's commands through is not told of, with the way to take it
// out; if a narrower one, one that asks or denies, or a file that cannot be understood is; if
// anything else in the settings is repeated; or if the file is changed.
test("agyRuleCheck: a rule that lets batolin's commands through", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-agy-rule-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "settings.json");
  const check = (settings: unknown) => {
    const text = typeof settings === "string" ? settings : JSON.stringify(settings);
    writeFileSync(file, text);
    const found = agyRuleCheck("en", file);
    assert.equal(readFileSync(file, "utf8"), text, "left as it is");
    return found;
  };
  assert.equal(agyRuleCheck("en", join(dir, "none.json")), null, "no such file");
  const allowed = (...allow: unknown[]) => ({ model: "secret-model", permissions: { allow } });
  for (const rule of [
    "command(batolin)",
    "unsandboxed(batolin)",
    "command(btl)",
    "unsandboxed(btl)",
  ]) {
    const f = check(allowed("command(git push)", rule));
    assert.deepEqual([f?.level, f?.code, f?.host], ["warning", "agy_allow_rule", "antigravity"]);
    assert.ok(f?.message.startsWith(`${rule} is allowed in ${file}: it also lets`), f?.message);
    assert.match(
      f?.message ?? "",
      /To take it out: \/permissions in agy, or delete that entry from this file\./,
    );
    // Taken out, it is no promise that a person is asked.
    assert.match(f?.message ?? "", /in its auto mode it may still not ask/);
    assert.doesNotMatch(f?.message ?? "", /git push|secret-model/);
  }
  const both = check(allowed("unsandboxed(batolin)", "command(batolin)"));
  assert.match(both?.message ?? "", /^command\(batolin\) and unsandboxed\(batolin\) are allowed/);
  for (const other of [
    allowed("command(batolin status)", "command(git)", 7, null),
    // A person's own wide rule is not about batolin.
    allowed("command(*)", "command(regex:b.*)"),
    allowed(),
    { permissions: { allow: "command(batolin)", ask: ["command(batolin)"] } },
    { permissions: { deny: ["command(batolin)"] } },
    { permissions: null },
    {},
    "null",
    "{ not JSON: command(batolin)",
  ]) {
    assert.equal(check(other), null, JSON.stringify(other));
  }
  const rule = JSON.stringify(allowed("command(batolin)"));
  assert.equal(check(`${rule}${" ".repeat(4 * 1024 * 1024)}`), null, "too large to be settings");
});

// Fails if settings.json being a FIFO, nobody writing to it, keeps doctor waiting for ever. In a
// process of its own: a read that waits would keep this one from ever failing.
test("agyRuleCheck: a settings.json that is no file is not waited for", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-agy-fifo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fifo = join(dir, "settings.json");
  execFileSync("/usr/bin/mkfifo", [fifo]);
  const doctor = new URL("../src/cli/commands/doctor.ts", import.meta.url).href;
  const code = `const { agyRuleCheck } = await import(${JSON.stringify(doctor)});
    process.stdout.write(String(agyRuleCheck("en", ${JSON.stringify(fifo)})));`;
  const argv = ["--input-type=module", "-e", code];
  const o = { encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" } as const;
  assert.equal(execFileSync(process.execPath, argv, o), "null");
  assert.equal(agyRuleCheck("en", dir), null, "a directory");
});
