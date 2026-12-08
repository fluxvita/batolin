// The local configuration file (specification 4.15): the three states, the last valid version,
// restarts, the adopted record shared with the rules, the declared-seat part of the
// SeatDirectory, and the cross-file conflicts in both directions.

import assert from "node:assert/strict";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { EMPTY_DIRECTORY } from "@fluxvita/batolin-protocol/rules.ts";
import { ConfigStore } from "../src/local/config-store.ts";
import { openFileStores } from "../src/local/process.ts";
import { adoptionFile, type FilesEvent, RulesStore } from "../src/local/rules-store.ts";
import { Store } from "../src/local/store/store.ts";
import { removeTree, writeFileSync } from "./helpers.ts";

function home(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bc-")));
  chmodSync(dir, 0o700);
  mkdirSync(join(dir, "lines"), { mode: 0o700 });
  t.after(() => removeTree(dir));
  return dir;
}

let clock = Date.parse("2026-12-02T10:00:00.000Z");
const now = () => new Date(clock);
const tick = () => {
  clock += 60_000;
};

function touch(path: string): void {
  const t = new Date(clock);
  utimesSync(path, t, t);
}

function writeConfig(dir: string, doc: unknown): void {
  const path = join(dir, "config.json");
  writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc));
  touch(path);
}

function writeRules(dir: string, line: string, doc: unknown): void {
  const path = join(dir, "lines", line, "rules.json");
  writeFileSync(path, JSON.stringify(doc));
  touch(path);
}

const seat = (name: string, line = "default") => ({
  line,
  name,
  kind: "claude-code",
  run: "always",
  start: { argv: ["claude"], cwd: "/srv" },
});

/** Both stores wired as the local process will: config first, one adopted record. */
function wire(dir: string, events: FilesEvent[] = []) {
  const adoption = adoptionFile(dir);
  const onState = (e: FilesEvent) => events.push(e);
  const config = new ConfigStore({ home: dir, adoption, now, onState });
  const rules = new RulesStore({
    home: dir,
    adoption,
    now,
    config,
    onState,
    directory: () => ({ ...EMPTY_DIRECTORY, ...config.declared() }),
  });
  config.connectRules(rules);
  return { config, rules, events };
}

test("no file, never adopted: no declared seats, the defaults", (t) => {
  const { config } = wire(home(t));
  assert.equal(config.view().state, "ok");
  const d = config.declared();
  assert.equal(d.state, "ok");
  assert.equal(d.isDeclared("default", "dev"), false);
  assert.equal(config.configInvalid(), false);
  assert.deepEqual(config.check(), { ok: true, problems: [] });
});

test("a valid file is adopted and recorded in the shared record; broken while running, the last valid version stays", (t) => {
  const dir = home(t);
  writeConfig(dir, { version: 1, seats: [seat("dev")] });
  writeRules(dir, "default", { version: 1 });
  const { config, rules } = wire(dir);
  rules.view("default");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "adopted.json"), "utf8")).files, [
    "config.json",
    "lines/default/rules.json",
  ]);
  const adoptedAt = now().toISOString();
  const r1 = config.declared().revision;
  assert.equal(config.declared().isDeclared("default", "dev"), true);
  assert.equal(config.declared().lineHasSeats("default"), true);
  assert.equal(config.declared().lineHasSeats("ops"), false);

  tick();
  writeConfig(dir, '{"version": 1, "seats": [}');
  assert.deepEqual([config.view().state, config.view().since], ["stale", adoptedAt]);
  assert.equal(config.declared().isDeclared("default", "dev"), true, "still the adopted version");
  assert.equal(config.declared().revision, r1, "what is declared did not change");
  assert.equal(config.check().ok, false);

  tick();
  writeConfig(dir, { version: 1, seats: [seat("qa")] });
  assert.equal(config.view().state, "ok");
  assert.equal(config.declared().isDeclared("default", "qa"), true);
  assert.notEqual(config.declared().revision, r1, "the declared seats changed");
});

test("invalid at startup: no valid version, reported; a restart after deleting an adopted file is invalid too", (t) => {
  const dir = home(t);
  writeConfig(dir, { version: 1, seats: [seat("dev")], extra: 1 });
  const { config } = wire(dir);
  assert.equal(config.view().state, "invalid");
  assert.equal(config.configInvalid(), true);
  const d = config.declared();
  assert.equal(d.state, "invalid");
  assert.equal(d.isDeclared("default", "dev"), false);
  assert.ok(config.check().problems.some((p) => p.path === "/extra"));
  assert.ok(config.check().problems.some((p) => p.message.startsWith("no valid version")));

  writeConfig(dir, { version: 1, seats: [seat("dev")] });
  assert.equal(config.view().state, "ok");
  unlinkSync(join(dir, "config.json"));
  assert.equal(config.view().state, "stale");
  assert.equal(wire(dir).config.view().state, "invalid", "after a restart");
});

test("unsafe files count as invalid: a symbolic link, a second hard link", (t) => {
  const dir = home(t);
  const other = home(t);
  writeFileSync(join(other, "c.json"), JSON.stringify({ version: 1 }));
  symlinkSync(join(other, "c.json"), join(dir, "config.json"));
  assert.equal(wire(dir).config.view().state, "invalid");
  unlinkSync(join(dir, "config.json"));
  linkSync(join(other, "c.json"), join(dir, "config.json"));
  assert.equal(wire(dir).config.view().state, "invalid");
});

test("cross-file at startup: both present and conflicting, the rules file is the one not adopted", (t) => {
  const dir = home(t);
  writeConfig(dir, { version: 1, seats: [seat("gh")] });
  writeRules(dir, "default", { version: 1, sources: { gh: { publish: ["t.gh.>"] } } });
  const { config, rules } = wire(dir);
  assert.equal(config.view().state, "ok");
  assert.equal(rules.state("default").state, "invalid");
  assert.ok(rules.view("default").problems.some((p) => p.path === "/sources/gh"));
});

/** Writes a file with an explicit modification time (seconds since the epoch). */
function writeAt(path: string, doc: unknown, mtime: number): void {
  writeFileSync(path, JSON.stringify(doc));
  utimesSync(path, mtime, mtime);
}

const SOURCE = { version: 1, sources: { gh: { publish: ["t.gh.>"] } } };
const DECLARES_GH = { version: 1, seats: [seat("dev"), seat("gh")] };

/** Both files without a conflict at startup, then both changed before the next question. */
function bothChanged(t: TestContext, configAt: number, rulesAt: number) {
  const dir = home(t);
  writeAt(join(dir, "config.json"), { version: 1, seats: [seat("dev")] }, 1_000);
  writeAt(join(dir, "lines", "default", "rules.json"), { version: 1 }, 1_000);
  const stores = wire(dir);
  assert.equal(stores.config.view().state, "ok");
  assert.equal(stores.rules.state("default").state, "ok");
  writeAt(join(dir, "config.json"), DECLARES_GH, configAt);
  writeAt(join(dir, "lines", "default", "rules.json"), SOURCE, rulesAt);
  return stores;
}

test("both files changed, the configuration later: it is not adopted, whichever store is asked first", (t) => {
  for (const order of ["rules first", "config first"]) {
    const { config, rules } = bothChanged(t, 3_000, 2_000);
    if (order === "rules first") rules.view("default");
    assert.equal(config.view().state, "stale", order);
    assert.equal(rules.state("default").state, "ok", order);
    assert.equal(config.declared().isDeclared("default", "gh"), false, order);
    assert.equal(rules.policy.sourceListed("default", "gh"), true, order);
  }
});

test("both files changed, the rules later: they are not adopted, whichever store is asked first", (t) => {
  for (const order of ["rules first", "config first"]) {
    const { config, rules } = bothChanged(t, 2_000, 3_000);
    if (order === "config first") config.view();
    assert.equal(rules.state("default").state, "stale", order);
    assert.equal(config.view().state, "ok", order);
    assert.equal(config.declared().isDeclared("default", "gh"), true, order);
    assert.equal(rules.policy.sourceListed("default", "gh"), false, order);
  }
});

test("both files changed at the same time: the rules file is the one not adopted", (t) => {
  for (const order of ["rules first", "config first"]) {
    const { config, rules } = bothChanged(t, 2_000, 2_000);
    if (order === "config first") config.view();
    assert.equal(rules.state("default").state, "stale", order);
    assert.equal(config.view().state, "ok", order);
  }
});

test("a configuration set aside is adopted once the rules stop conflicting, even if nobody asked the rules", (t) => {
  const dir = home(t);
  writeAt(join(dir, "config.json"), { version: 1, seats: [seat("dev")] }, 1_000);
  writeAt(join(dir, "lines", "default", "rules.json"), SOURCE, 1_000);
  const { config } = wire(dir);
  writeAt(join(dir, "config.json"), DECLARES_GH, 3_000);
  assert.equal(config.view().state, "stale");
  writeAt(join(dir, "lines", "default", "rules.json"), { version: 1 }, 4_000);
  assert.equal(config.view().state, "ok", "judged again because the rules file changed");
  assert.equal(config.declared().isDeclared("default", "gh"), true);
});

test("at startup the configuration is judged without the cross-file check, even with the rules passed in", (t) => {
  const dir = home(t);
  writeAt(join(dir, "lines", "default", "rules.json"), SOURCE, 1_000);
  writeAt(join(dir, "config.json"), DECLARES_GH, 2_000); // later, but at startup it does not lose
  const adoption = adoptionFile(dir);
  const rulesPeer = {
    peekSources: () => ({ sources: new Set(["gh"]), mtime: 1_000_000_000_000n, key: "k" }),
  };
  const config = new ConfigStore({ home: dir, adoption, rules: rulesPeer, now });
  assert.equal(config.view().state, "ok");
  const rules = new RulesStore({
    home: dir,
    adoption,
    config,
    now,
    directory: () => ({ ...EMPTY_DIRECTORY, ...config.declared() }),
  });
  assert.equal(
    rules.state("default").state,
    "invalid",
    "the rules file is the one not adopted at startup",
  );
});

test("the startup decision stands once the rules are connected, even when the configuration is the later file", (t) => {
  const dir = home(t);
  writeAt(join(dir, "lines", "default", "rules.json"), SOURCE, 1_000);
  writeAt(join(dir, "config.json"), DECLARES_GH, 2_000);
  const { config, rules } = wire(dir);
  assert.equal(rules.state("default").state, "invalid");
  assert.equal(config.view().state, "ok", "not judged again just because the rules got connected");
  assert.equal(config.declared().isDeclared("default", "gh"), true);
});

test("cross-file while running: a conflict on another line does not count", (t) => {
  const dir = home(t);
  writeAt(join(dir, "lines", "default", "rules.json"), SOURCE, 1_000);
  writeAt(join(dir, "config.json"), { version: 1, seats: [seat("dev")] }, 1_000);
  const { config, rules } = wire(dir);
  assert.equal(rules.state("default").state, "ok");
  writeAt(join(dir, "config.json"), { version: 1, seats: [seat("dev"), seat("gh", "ops")] }, 5_000);
  assert.equal(config.view().state, "ok");
  assert.equal(rules.state("default").state, "ok");
});

// The run log's `files` events (4.14, 4.15): one per change of adoption state, the local
// configuration's without a line.

const CONFIG = "config.json";
const RULES = "lines/default/rules.json";
const byFile = (events: FilesEvent[]) => [...events].sort((x, y) => x.file.localeCompare(y.file));

// Fails if startup adoption is not reported, a line is put on config.json's events, or an
// unchanged state is reported again.
test("files: adopted at startup, stale when broken, adopted again when fixed; nothing twice", (t) => {
  const dir = home(t);
  writeConfig(dir, { version: 1, seats: [seat("dev")] });
  writeRules(dir, "default", { version: 1 });
  const { config, rules, events } = wire(dir);
  rules.view("default");
  assert.deepEqual(events, [
    { file: CONFIG, reason: "adopted" },
    { file: RULES, line: "default", reason: "adopted" },
  ]);
  events.length = 0;
  tick();
  writeConfig(dir, '{"version": 1, "seats": [}');
  config.view();
  tick();
  writeConfig(dir, '{"version": 1, "seats": [[}');
  config.view();
  assert.deepEqual(events, [{ file: CONFIG, reason: "stale" }], "the second break is no change");
  events.length = 0;
  tick();
  writeConfig(dir, { version: 1, seats: [seat("qa")] });
  config.view();
  config.view();
  assert.deepEqual(events, [{ file: CONFIG, reason: "adopted" }]);
});

// Fails if a file that never had a valid version is reported as stale, or the defaults (no
// file, never adopted) as adopted.
test("files: invalid at startup is invalid; no file at all reports nothing", (t) => {
  const dir = home(t);
  writeRules(dir, "default", { version: 1, extra: 1 });
  const { rules, events } = wire(dir);
  rules.view("default");
  assert.deepEqual(events, [{ file: RULES, line: "default", reason: "invalid" }]);
});

// Fails if a version set aside over a cross-file conflict is reported as merely stale.
test("files: a version set aside over a cross-file conflict is a conflict", (t) => {
  const dir = home(t);
  writeAt(join(dir, "config.json"), { version: 1, seats: [seat("dev")] }, 1_000);
  writeAt(join(dir, "lines", "default", "rules.json"), { version: 1 }, 1_000);
  const events: FilesEvent[] = [];
  const { config, rules } = wire(dir, events);
  rules.view("default");
  events.length = 0;
  writeAt(join(dir, "config.json"), DECLARES_GH, 3_000);
  writeAt(join(dir, "lines", "default", "rules.json"), SOURCE, 2_000);
  rules.view("default");
  config.view();
  // In either order: judging one file consults the other.
  assert.deepEqual(byFile(events), [
    { file: CONFIG, reason: "conflict" },
    { file: RULES, line: "default", reason: "adopted" },
  ]);
  events.length = 0;
  writeAt(join(dir, "lines", "default", "rules.json"), { version: 1 }, 4_000);
  config.view();
  rules.view("default");
  assert.deepEqual(byFile(events), [
    { file: CONFIG, reason: "adopted" },
    { file: RULES, line: "default", reason: "adopted" },
  ]);
});

// Fails if retiring a line (deleting its directory, no seats) or rules.forget is not
// reported, or forgetting a line that was never adopted is.
test("files: a line retired by deleting its directory, and rules.forget, are forgotten", (t) => {
  const dir = home(t);
  writeRules(dir, "ops", { version: 1 });
  writeRules(dir, "qa", { version: 1, extra: 1 });
  const { rules, events } = wire(dir);
  rules.view("ops");
  rules.view("qa");
  events.length = 0;
  rmSync(join(dir, "lines", "ops"), { recursive: true });
  rules.view("ops");
  rules.view("ops");
  assert.deepEqual(events, [{ file: "lines/ops/rules.json", line: "ops", reason: "forgotten" }]);
  events.length = 0;
  rules.forget("qa");
  assert.deepEqual(events, [], "qa was never adopted");
  writeRules(dir, "qa", { version: 1 });
  rules.view("qa");
  events.length = 0;
  rules.forget("qa");
  assert.deepEqual(events, [{ file: "lines/qa/rules.json", line: "qa", reason: "forgotten" }]);
});

// Fails if the local process's wiring does not write these events into the run log, or writes
// a line on config.json's.
test("files: the local process writes them to the run log", (t) => {
  const dir = home(t);
  writeConfig(dir, { version: 1, seats: [seat("dev")] });
  writeRules(dir, "default", { version: 1 });
  const store = Store.open(join(dir, "local.db"));
  t.after(() => store.close());
  const { rules } = openFileStores(dir, store, () => {}, now);
  rules.view("default");
  const ts = now().toISOString();
  assert.deepEqual(store.events(), [
    { ts, type: "files", file: CONFIG, reason: "adopted" },
    { ts, type: "files", line: "default", file: RULES, reason: "adopted" },
  ]);
});
