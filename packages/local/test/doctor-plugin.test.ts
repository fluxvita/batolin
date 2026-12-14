// doctor's finding on batolin's Antigravity plugin (4.13): the level for each state, by whether
// config.json enables Antigravity. A pure function; the plugin's states are cli/antigravity-plugin.ts's.

import assert from "node:assert/strict";
import { test } from "node:test";
import { pluginCheck } from "../src/cli/commands/doctor.ts";

const DIR = "/home/someone/.gemini/config";

// Fails if a level is not the one 4.13 gives: enabled without the plugin, or another data
// directory's plugin, a warning; a plugin while not enabled, or an older one, an info; nothing
// said when all is as it should be.
test("pluginCheck: the level for each state", () => {
  const level = (enabled: boolean, state: Parameters<typeof pluginCheck>[2]) => {
    const f = pluginCheck(DIR, enabled, state);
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
  assert.equal(pluginCheck(DIR, true, "absent")?.host, "antigravity");
  assert.match(
    pluginCheck(DIR, true, "absent")?.message ?? "",
    /batolin account add --host antigravity/,
  );
});
