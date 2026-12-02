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
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { ConfigStore } from "../src/local/config-store.ts";
import { adoptionFile, RulesStore } from "../src/local/rules-store.ts";
import { EMPTY_DIRECTORY } from "../src/protocol/rules.ts";
import { removeTree } from "./helpers.ts";

function home(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bc-")));
  chmodSync(dir, 0o700);
  mkdirSync(join(dir, "rules"), { mode: 0o700 });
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
  const path = join(dir, "rules", `${line}.json`);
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
function wire(dir: string) {
  const adoption = adoptionFile(dir);
  const config = new ConfigStore({ home: dir, adoption, now });
  const rules = new RulesStore({
    home: dir,
    adoption,
    now,
    config,
    directory: () => ({ ...EMPTY_DIRECTORY, ...config.declared() }),
  });
  config.connectRules(rules);
  return { config, rules };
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
    "rules/default.json",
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
  writeAt(join(dir, "rules", "default.json"), { version: 1 }, 1_000);
  const stores = wire(dir);
  assert.equal(stores.config.view().state, "ok");
  assert.equal(stores.rules.state("default").state, "ok");
  writeAt(join(dir, "config.json"), DECLARES_GH, configAt);
  writeAt(join(dir, "rules", "default.json"), SOURCE, rulesAt);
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
  writeAt(join(dir, "rules", "default.json"), SOURCE, 1_000);
  const { config } = wire(dir);
  writeAt(join(dir, "config.json"), DECLARES_GH, 3_000);
  assert.equal(config.view().state, "stale");
  writeAt(join(dir, "rules", "default.json"), { version: 1 }, 4_000);
  assert.equal(config.view().state, "ok", "judged again because the rules file changed");
  assert.equal(config.declared().isDeclared("default", "gh"), true);
});

test("at startup the configuration is judged without the cross-file check, even with the rules passed in", (t) => {
  const dir = home(t);
  writeAt(join(dir, "rules", "default.json"), SOURCE, 1_000);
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
  writeAt(join(dir, "rules", "default.json"), SOURCE, 1_000);
  writeAt(join(dir, "config.json"), DECLARES_GH, 2_000);
  const { config, rules } = wire(dir);
  assert.equal(rules.state("default").state, "invalid");
  assert.equal(config.view().state, "ok", "not judged again just because the rules got connected");
  assert.equal(config.declared().isDeclared("default", "gh"), true);
});

test("cross-file while running: a conflict on another line does not count", (t) => {
  const dir = home(t);
  writeAt(join(dir, "rules", "default.json"), SOURCE, 1_000);
  writeAt(join(dir, "config.json"), { version: 1, seats: [seat("dev")] }, 1_000);
  const { config, rules } = wire(dir);
  assert.equal(rules.state("default").state, "ok");
  writeAt(join(dir, "config.json"), { version: 1, seats: [seat("dev"), seat("gh", "ops")] }, 5_000);
  assert.equal(config.view().state, "ok");
  assert.equal(rules.state("default").state, "ok");
});
