// PLUGIN_SINCE (adapters/dsh/plugin-files.ts) against the releases: from which one on batolin's dsh
// plugin is the one made here. By it doctor and start tell whether an open dsh is to be restarted.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { PLUGIN_SINCE, pluginFiles } from "../../src/adapters/dsh/plugin-files.ts";
import { compareVersions } from "../../src/semver.ts";
import { LATEST, released, withoutTag } from "./release.ts";

// Fails if the plugin's files change and PLUGIN_SINCE does not: a person would not be told to
// restart dsh for a plugin that is new. Or if it is raised with nothing changed: told for nothing.
for (const tag of new Set(["v0.3.0", "v0.4.0", LATEST])) {
  it(`the dsh plugin of ${tag}: the same as here, or not, as PLUGIN_SINCE says`, {
    skip: withoutTag(tag),
  }, async (t) => {
    const root = mkdtempSync(join(tmpdir(), "bl-since-"));
    t.after(() => rmSync(root, { recursive: true }));
    const its = (await import(`${released(root, tag)}adapters/dsh/plugin-files.ts`)) as {
      pluginFiles: typeof pluginFiles;
    };
    const same = JSON.stringify(its.pluginFiles("1.2.3")) === JSON.stringify(pluginFiles("1.2.3"));
    assert.equal(
      same,
      (compareVersions(tag.slice(1), PLUGIN_SINCE) as number) >= 0,
      same
        ? `${tag} has this very plugin: PLUGIN_SINCE (${PLUGIN_SINCE}) is too high`
        : `the plugin is not that of ${tag}: raise PLUGIN_SINCE (${PLUGIN_SINCE}) to the version that comes next`,
    );
  });
}
