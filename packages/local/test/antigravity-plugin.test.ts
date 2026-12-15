// batolin's plugin in Antigravity's shared configuration (cli/antigravity-plugin.ts): put there,
// updated, taken out, and left alone when it is not batolin's. Every test works in a temporary
// directory standing for ~/.gemini/config; the real one is never touched.

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  applyPlugin,
  applyPluginForTests,
  PLUGIN_EVENTS,
  planPluginInstall,
  planPluginRemove,
  pluginHooks,
  pluginManifest,
  pluginOwner,
  pluginPlace,
  pluginState,
} from "../src/cli/antigravity-plugin.ts";

const ID = "0123456789abcdef";
const OTHER = "fedcba9876543210";
const ENTRY = "/home/someone/.batolin/bin/batolin";

/** A temporary directory standing for ~/.gemini/config (made, unless `made` is false). */
function config(t: TestContext, made = true): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-gem-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "config");
  if (made) mkdirSync(dir, { mode: 0o750 });
  return dir;
}

function install(dir: string, version = "0.2.1", id = ID) {
  const plan = planPluginInstall(dir, version, id, ENTRY);
  applyPlugin(plan, dir);
  return plan;
}

// Fails if the plugin is written where Antigravity has never been used (it would create
// ~/.gemini/config), or anything is created there.
test("no ~/.gemini/config: skipped, nothing created", (t) => {
  const dir = config(t, false);
  const plan = install(dir);
  assert.equal(plan.result, "skipped");
  assert.match(plan.message, /open Antigravity \(the app or agy\) once first/);
  assert.equal(existsSync(dir), false);
});

// Fails if the plugin is not put there whole (plugin.json with the mark, hooks.json running the
// fixed entry, quoted, for the three events and no tool hook), the directories it makes do not
// take the configuration directory's mode, or a second run changes anything.
test("added: plugin.json marked, hooks.json for the three events; then unchanged", (t) => {
  const dir = config(t);
  const plan = install(dir);
  assert.equal(plan.result, "added", plan.message);
  const place = pluginPlace(dir);
  assert.deepEqual(readdirSync(place.own).sort(), ["hooks.json", "plugin.json"]);
  assert.deepEqual(pluginOwner(readFileSync(place.manifest, "utf8")), {
    version: "0.2.1",
    dataId: ID,
  });
  const hooks = JSON.parse(readFileSync(place.hooks, "utf8"));
  assert.deepEqual(Object.keys(hooks), ["batolin"]);
  assert.deepEqual(Object.keys(hooks.batolin), [...PLUGIN_EVENTS]);
  assert.ok(!("PreToolUse" in hooks.batolin) && !("PostToolUse" in hooks.batolin));
  assert.deepEqual(hooks.batolin.PreInvocation, [
    {
      type: "command",
      command: `'${ENTRY}' 'hook' 'antigravity' 'PreInvocation'`,
      timeout: 10,
    },
  ]);
  for (const d of [place.plugins, place.own]) assert.equal(statSync(d).mode & 0o777, 0o750, d);
  assert.equal(statSync(place.manifest).mode & 0o777, 0o644);
  assert.equal(install(dir).result, "unchanged");
});

// Fails if an entry path with a quote is not quoted safely for the shell the host runs it with.
test("hooks.json: an entry with a quote stays one word", () => {
  const hooks = JSON.parse(pluginHooks("/home/o'neil/.batolin/bin/batolin"));
  assert.equal(
    hooks.batolin.Stop[0].command,
    `'/home/o'\\''neil/.batolin/bin/batolin' 'hook' 'antigravity' 'Stop'`,
  );
});

// Fails if an older version's plugin is not updated, or a newer one's is written over (a newer
// command line put it there).
test("an older one updated; a newer one left as it is", (t) => {
  const dir = config(t);
  install(dir, "0.2.0");
  const updated = install(dir, "0.2.1");
  assert.equal(updated.result, "updated");
  assert.match(updated.message, /was 0\.2\.0/);
  const newer = install(dir, "0.2.0");
  assert.equal(newer.result, "unchanged");
  assert.equal(pluginOwner(readFileSync(pluginPlace(dir).manifest, "utf8"))?.version, "0.2.1");
});

// Fails if a plugin that is not this batolin's (another plugin by that name, another data
// directory's, one without the mark) is written over, or a directory holding something else.
test("not this batolin's: occupied, left alone", (t) => {
  for (const [what, prepare] of [
    [
      "another data directory's",
      (own: string) => writeFileSync(join(own, "plugin.json"), pluginManifest("0.2.1", OTHER)),
    ],
    [
      "no mark",
      (own: string) =>
        writeFileSync(join(own, "plugin.json"), '{"name":"batolin","description":"mine"}'),
    ],
    ["not JSON", (own: string) => writeFileSync(join(own, "plugin.json"), "{")],
    ["something else in it", (own: string) => writeFileSync(join(own, "notes.md"), "x")],
    ["hooks.json alone", (own: string) => writeFileSync(join(own, "hooks.json"), "{}")],
  ] as const) {
    const dir = config(t);
    const own = pluginPlace(dir).own;
    mkdirSync(own, { recursive: true });
    prepare(own);
    const before = readdirSync(own).map((n) => [n, readFileSync(join(own, n), "utf8")]);
    const plan = install(dir);
    assert.equal(plan.result, "occupied", what);
    assert.deepEqual(
      readdirSync(own).map((n) => [n, readFileSync(join(own, n), "utf8")]),
      before,
      what,
    );
  }
});

// Fails if batolin writes through a symbolic link at any level of its place (it would write
// wherever the link points), or the file a link points at changes.
test("a symbolic link anywhere: skipped, nothing written through it", (t) => {
  for (const at of ["plugins", "own", "plugin.json"] as const) {
    const dir = config(t);
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "bl-else-")));
    t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
    const place = pluginPlace(dir);
    if (at === "plugins") symlinkSync(elsewhere, place.plugins);
    else {
      mkdirSync(place.plugins);
      if (at === "own") symlinkSync(elsewhere, place.own);
      else {
        mkdirSync(place.own);
        writeFileSync(join(elsewhere, "target.json"), "theirs");
        symlinkSync(join(elsewhere, "target.json"), place.manifest);
      }
    }
    const plan = install(dir);
    assert.equal(plan.result, "skipped", at);
    assert.deepEqual(readdirSync(elsewhere), at === "plugin.json" ? ["target.json"] : [], at);
    if (at === "plugin.json")
      assert.equal(readFileSync(join(elsewhere, "target.json"), "utf8"), "theirs");
  }
});

// Fails if the plugin's directory switched to a link between the checks and the write is written
// through: the write must fail and leave the link's target as it was.
test("its directory switched to a link meanwhile: failed, nothing written there", (t) => {
  const dir = config(t);
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "bl-else-")));
  t.after(() => {
    delete applyPluginForTests.beforeWrite;
    rmSync(elsewhere, { recursive: true, force: true });
  });
  const plan = planPluginInstall(dir, "0.2.1", ID, ENTRY);
  applyPluginForTests.beforeWrite = (own) => {
    delete applyPluginForTests.beforeWrite;
    renameSync(own, `${own}.moved`);
    symlinkSync(elsewhere, own);
  };
  applyPlugin(plan, dir);
  assert.equal(plan.result, "failed");
  assert.deepEqual(readdirSync(elsewhere), []);
});

// Fails if taking out leaves batolin's files, removes a directory with someone else's file in
// it, takes out another data directory's plugin (or any when this data directory is unknown).
test("taken out: batolin's files, the directory when empty; others kept", (t) => {
  const dir = config(t);
  install(dir);
  const place = pluginPlace(dir);
  writeFileSync(join(place.own, "notes.md"), "mine");
  const plan = planPluginRemove(dir, ID);
  assert.equal(plan.result, "removed");
  applyPlugin(plan, dir);
  assert.deepEqual(readdirSync(place.own), ["notes.md"]);
  rmSync(join(place.own, "notes.md"));
  install(dir);
  const again = planPluginRemove(dir, ID);
  applyPlugin(again, dir);
  assert.equal(again.result, "removed");
  assert.equal(existsSync(place.own), false);
  assert.equal(existsSync(place.plugins), true, "plugins/ is the host's");
  assert.equal(planPluginRemove(dir, ID).result, "unchanged");
  install(dir, "0.2.1", OTHER);
  assert.equal(planPluginRemove(dir, ID).result, "kept");
  assert.equal(planPluginRemove(dir, null).result, "kept");
  assert.ok(existsSync(place.manifest));
});

// Fails if account ls and doctor would be told the plugin's state wrongly.
test("pluginState: absent, current, older, occupied, linked", (t) => {
  const dir = config(t);
  assert.equal(pluginState(config(t, false), "0.2.1", ID), null, "Antigravity never used");
  assert.equal(pluginState(dir, "0.2.1", ID), "absent");
  install(dir, "0.2.0");
  assert.equal(pluginState(dir, "0.2.1", ID), "older");
  install(dir, "0.2.1");
  assert.equal(pluginState(dir, "0.2.1", ID), "current");
  assert.equal(pluginState(dir, "0.2.1", OTHER), "occupied");
  const linked = config(t);
  symlinkSync(dir, join(linked, "plugins"));
  assert.equal(pluginState(linked, "0.2.1", ID), "linked");
});

// Fails if the plugin is written when ~/.gemini or ~/.gemini/config is a symbolic link (into a
// dotfiles repository, say): hooks.json carries this machine's data directory and would be
// committed there (4.13). Nothing may be written where the link points, removing must leave it,
// and the state is linked.
test("~/.gemini or its config a symbolic link: skipped, nothing written there", (t) => {
  for (const at of [".gemini", "config"] as const) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-gem-")));
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "bl-dot-")));
    t.after(() => {
      rmSync(root, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    });
    if (at === ".gemini") {
      mkdirSync(join(repo, "config"));
      symlinkSync(repo, join(root, ".gemini"));
    } else {
      mkdirSync(join(root, ".gemini"));
      symlinkSync(repo, join(root, ".gemini", "config"));
    }
    const dir = join(root, ".gemini", "config");
    const plan = install(dir);
    assert.equal(plan.result, "skipped", at);
    assert.match(plan.message, /is a symbolic link .*batolin does not put its plugin there/, at);
    assert.deepEqual(readdirSync(repo), at === ".gemini" ? ["config"] : [], at);
    if (at === ".gemini") assert.deepEqual(readdirSync(join(repo, "config")), []);
    assert.equal(planPluginRemove(dir, ID).result, "kept", at);
    assert.equal(pluginState(dir, "0.2.1", ID), "linked", at);
  }
});
