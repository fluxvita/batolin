import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { EMPTY_DIRECTORY } from "@fluxvita/batolin-protocol/rules.ts";
import { ConfigStore } from "../src/local/config-store.ts";
import { localParts } from "../src/local/process.ts";
import {
  adoptionFile,
  type FilesEvent,
  memoryAdoption,
  RulesStore,
} from "../src/local/rules-store.ts";
import type { CachedLine } from "../src/local/store/cloud-lines.ts";
import { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, removeTree, Sandbox, writeFileSync } from "./helpers.ts";

// The lines taken part in on the cloud go by its rules, from the cache (5.0; !198 for pending):
// pending until pulled, ok, stale when the latest cannot be read, invalid when none could; the
// rules file is only a draft then; lines not taken part in still go by their files.

function home(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blrc-")));
  t.after(() => removeTree(dir));
  mkdirSync(join(dir, "lines"), { mode: 0o700 });
  return dir;
}

/** A rules file that allows anything a seat may publish (the defaults). */
function writeFile(dir: string, line: string, doc: unknown): void {
  writeFileSync(join(dir, "lines", line, "rules.json"), JSON.stringify(doc), { mode: 0o600 });
}

const CLOUD_RULES = {
  version: 1,
  seats: [{ match: [{ prefix: "w-" }], publish: { deny: ["t.x.>"] } }],
};
const T = Date.parse("2026-12-05T10:00:00.000Z");

/** A cache of the cloud's lines, by line. */
function cache(lines: Record<string, Partial<CachedLine> | null>) {
  const get = (line: string): CachedLine | null => {
    if (!(line in lines)) return null;
    return {
      line,
      version: null,
      retentionDays: null,
      rulesText: null,
      goodRulesText: null,
      goodVersion: null,
      goodAt: null,
      rulesVersion: null,
      view: null,
      owner: null,
      collaborators: [],
      draftBase: null,
      draftPushed: null,
      rulesProblem: null,
      names: [],
      subscriptions: [],
      pulledAt: null,
      ...lines[line],
    };
  };
  // Every look at the fake is a new revision: the store judges again whenever asked.
  let rev = 0;
  return {
    isJoined: (line: string) => line in lines,
    get,
    rulesOf: (line: string) => get(line),
    revision: () => ++rev,
    lines,
  };
}

const w1 = { kind: "seat" as const, name: "w-1" };

// Fails if a line taken part in but not pulled yet goes by its rules file or the defaults
// instead of refusing everything with state pending.
test("not pulled yet: pending, everything refused, the rules file not used", (t) => {
  const dir = home(t);
  writeFile(dir, "ops", { version: 1 });
  const s = new RulesStore({ home: dir, adoption: memoryAdoption(), cloud: cache({ ops: {} }) });
  assert.deepEqual(s.state("ops"), { state: "pending", since: null });
  const pub = s.publish("ops", w1, "t.y.z");
  assert.equal(pub.ok, false);
  assert.match(
    pub.ok ? "" : pub.reason,
    /^the rules of line ops are not pulled from the cloud yet/,
  );
  assert.equal(s.subscribe("ops", "w-1", "t.y.z").ok, false);
  assert.equal(s.policy.nameAllowed("ops", "w-1"), false);
  assert.equal(s.rules("ops").rules, null);
});

// Fails if a pulled line does not go by the cloud's rules (over a more open rules file), or its
// since is not when those rules were adopted.
test("pulled: the cloud's rules, over the rules file", (t) => {
  const dir = home(t);
  writeFile(dir, "ops", { version: 1 });
  const text = JSON.stringify(CLOUD_RULES);
  const s = new RulesStore({
    home: dir,
    adoption: memoryAdoption(),
    cloud: cache({
      ops: {
        version: 2,
        rulesText: text,
        goodRulesText: text,
        goodVersion: 2,
        goodAt: T,
        pulledAt: T + 5,
      },
    }),
  });
  assert.deepEqual(s.state("ops"), { state: "ok", since: new Date(T).toISOString() });
  assert.equal(s.publish("ops", w1, "t.x.y").ok, false, "denied by the cloud's rules");
  assert.equal(s.publish("ops", w1, "t.y.z").ok, true);
  assert.equal(s.view("ops").file, "cloud:ops");
});

// Fails if rules that cannot be read replace the last good ones (stale, with a warning), or a
// line whose rules never could be read is not invalid.
test("latest unreadable: stale on the last good; never readable: invalid", (t) => {
  const dir = home(t);
  const text = JSON.stringify(CLOUD_RULES);
  const c = cache({
    ops: {
      version: 3,
      rulesText: '{"version":99}',
      goodRulesText: text,
      goodVersion: 2,
      goodAt: T,
      rulesProblem: "/version: not supported",
      pulledAt: T + 9,
    },
    dev: { version: 1, rulesText: '{"version":99}', rulesProblem: "not supported", pulledAt: T },
  });
  const s = new RulesStore({ home: dir, adoption: memoryAdoption(), cloud: c });
  assert.deepEqual(s.state("ops"), { state: "stale", since: new Date(T).toISOString() });
  assert.equal(s.publish("ops", w1, "t.x.y").ok, false, "the good rules still in effect");
  assert.ok(s.view("ops").problems.some((p) => p.severity === "warning"));
  assert.equal(s.state("dev").state, "invalid");
  assert.equal(s.publish("dev", w1, "t.y.z").ok, false);
});

// Fails if the view is not judged again when the cache changes (pulled, a new version).
test("judged again when the cache changes", (t) => {
  const dir = home(t);
  const c = cache({ ops: {} });
  const s = new RulesStore({ home: dir, adoption: memoryAdoption(), cloud: c });
  assert.equal(s.state("ops").state, "pending");
  const text = JSON.stringify({ version: 1 });
  c.lines["ops"] = {
    version: 1,
    rulesText: text,
    goodRulesText: text,
    goodVersion: 1,
    goodAt: T,
    pulledAt: T,
  };
  assert.equal(s.state("ops").state, "ok");
  assert.equal(s.publish("ops", w1, "t.x.y").ok, true);
  const strict = JSON.stringify(CLOUD_RULES);
  c.lines["ops"] = {
    version: 2,
    rulesText: strict,
    goodRulesText: strict,
    goodVersion: 2,
    goodAt: T,
    pulledAt: T,
  };
  assert.equal(s.publish("ops", w1, "t.x.y").ok, false);
});

// Fails if a line not taken part in stops going by its rules file, or rules.check stops
// checking the rules file of a line on the cloud (a draft, 4.13) or reports the cloud's state.
test("other lines: their files; rules.check: the files, drafts included", (t) => {
  const dir = home(t);
  writeFile(dir, "dev", CLOUD_RULES);
  writeFileSync(join(dir, "lines", "ops", "rules.json"), '{"version": 1, "nams": []}', {
    mode: 0o600,
  });
  const s = new RulesStore({ home: dir, adoption: memoryAdoption(), cloud: cache({ ops: {} }) });
  assert.equal(s.state("dev").state, "ok");
  assert.equal(s.view("dev").file, "lines/dev/rules.json");
  assert.equal(s.publish("dev", w1, "t.x.y").ok, false);
  const problems = s.check().problems;
  assert.ok(
    problems.some((p) => p.file === "lines/ops/rules.json" && p.severity === "error"),
    "the draft checked",
  );
  assert.ok(
    !problems.some((p) => p.file === "cloud:ops"),
    "the cloud's state is not a file problem",
  );
});

// Fails if the local process's rules are not given the store's cache of the cloud's lines.
test("the local process: its rules go by the store's cache", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  let joined: (lines: string[]) => void = () => {};
  const local = inProcessWithStore(t, sb, (store) => {
    joined = (lines) => store.cloudLines.setJoined(lines);
    return localParts(sb.paths, store, () => {});
  });
  await local.start(identity(sb.home));
  assert.equal(local.rules?.state("ops").state, "ok", "not taken part in: the defaults");
  joined(["ops"]);
  assert.equal(local.rules?.state("ops").state, "pending");
});

/** The config and rules stores wired as the local process wires them, with a cloud cache. */
function wired(dir: string, c: ReturnType<typeof cache>, events: FilesEvent[] = []) {
  const adoption = adoptionFile(dir);
  const onState = (e: FilesEvent) => events.push(e);
  const config = new ConfigStore({ home: dir, adoption, onState });
  const rules = new RulesStore({
    home: dir,
    adoption,
    config,
    onState,
    cloud: c,
    directory: () => ({ ...EMPTY_DIRECTORY, ...config.declared() }),
  });
  config.connectRules(rules);
  return { config, rules, events };
}

const declared = (name: string, line: string) => ({
  line,
  name,
  kind: "claude-code",
  run: "always",
  start: { argv: ["claude"], cwd: "/srv" },
});

// Fails if the draft of a line on the cloud still takes part in the cross-file check (a source
// in the draft named like a seat declared in config.json would shelve the configuration).
test("a line on the cloud: its draft's sources do not touch config.json", (t) => {
  const dir = home(t);
  writeFile(dir, "ops", { version: 1, sources: { gh: { publish: ["t.gh.>"] } } });
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({ version: 1, seats: [declared("gh", "ops")] }),
    { mode: 0o600 },
  );
  const text = JSON.stringify({ version: 1 });
  const c = cache({ ops: { version: 1, goodRulesText: text, goodAt: T, pulledAt: T } });
  const { config, rules } = wired(dir, c);
  rules.view("ops");
  assert.equal(config.view().state, "ok");
  // config.json changed after the draft: in a cross-file conflict the later file is the one
  // shelved (4.15), so only a draft kept out of the check leaves it adopted.
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({ version: 1, seats: [declared("gh", "ops"), declared("w-2", "ops")] }),
    { mode: 0o600 },
  );
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(dir, "config.json"), later, later);
  assert.equal(config.view().state, "ok");
  assert.equal(rules.policy.sourceListed("ops", "gh"), false, "sourceListed goes by the cloud");
});

// Fails if the draft of a line on the cloud is recorded as adopted, or makes run log events.
test("a line on the cloud: its draft never recorded as adopted, no events", (t) => {
  const dir = home(t);
  writeFile(dir, "ops", { version: 1 });
  const events: FilesEvent[] = [];
  const joined = cache({ ops: {} });
  const { rules } = wired(dir, joined, events);
  const rulesCache = (_: unknown) => joined;
  const c = rulesCache(rules);
  rules.view("ops");
  rules.check();
  const adoptedFiles = () =>
    existsSync(join(dir, "adopted.json"))
      ? (JSON.parse(readFileSync(join(dir, "adopted.json"), "utf8")).files as string[])
      : [];
  assert.ok(!adoptedFiles().includes("lines/ops/rules.json"), `adopted: ${adoptedFiles()}`);
  assert.ok(!events.some((e) => e.line === "ops"), JSON.stringify(events));
  // Left: the file is in effect again, and now recorded as adopted.
  delete c.lines["ops"];
  assert.equal(rules.state("ops").state, "ok");
  assert.ok(adoptedFiles().includes("lines/ops/rules.json"), "adopted once left");
});

// Fails if a line left goes on by the cloud's rules, instead of its rules file again.
test("left: the rules file again", (t) => {
  const dir = home(t);
  writeFile(dir, "ops", { version: 1, seats: [{ match: ["w-1"], publish: { deny: ["t.y.>"] } }] });
  const c = cache({ ops: {} });
  const s = new RulesStore({ home: dir, adoption: memoryAdoption(), cloud: c });
  assert.equal(s.state("ops").state, "pending");
  delete c.lines["ops"];
  assert.equal(s.state("ops").state, "ok");
  assert.equal(s.view("ops").file, "lines/ops/rules.json");
  assert.equal(s.publish("ops", w1, "t.y.z").ok, false, "the file's rules");
});

// Fails if invalid's since moves with every pull instead of staying when it became invalid.
test("invalid since: when it became invalid, kept across pulls", (t) => {
  const dir = home(t);
  let clock = T;
  const c = cache({ ops: { version: 1, rulesText: "{}", rulesProblem: "bad", pulledAt: T } });
  const s = new RulesStore({
    home: dir,
    adoption: memoryAdoption(),
    cloud: c,
    now: () => new Date(clock),
  });
  const first = s.state("ops");
  assert.equal(first.state, "invalid");
  assert.equal(first.since, new Date(T).toISOString());
  clock = T + 60_000;
  c.lines["ops"] = { version: 2, rulesText: "{}", rulesProblem: "bad", pulledAt: T + 60_000 };
  assert.equal(s.state("ops").since, new Date(T).toISOString());
});

// Fails if a restarted local process with no connection does not go by the cached rules.
test("restarted, offline: the cache's rules", (t) => {
  const dir = home(t);
  const store = Store.open(join(dir, "local.db"));
  t.after(() => store.close());
  store.cloudLines.setJoined(["ops"]);
  store.cloudLines.put({
    line: "ops",
    version: 1,
    retention_days: 14,
    rulesText: JSON.stringify(CLOUD_RULES),
    rulesProblem: null,
    names: [],
    subscriptions: [],
  });
  // A new rules store on the same cache, as after a restart: nothing pulled since.
  let reads = 0;
  const rulesOf = store.cloudLines.rulesOf.bind(store.cloudLines);
  store.cloudLines.rulesOf = (line) => {
    reads++;
    return rulesOf(line);
  };
  const s = new RulesStore({ home: dir, adoption: memoryAdoption(), cloud: store.cloudLines });
  assert.equal(s.state("ops").state, "ok");
  assert.equal(s.publish("ops", w1, "t.x.y").ok, false);
  // An unchanged cache is not read again, however often the rules are asked.
  for (let i = 0; i < 100; i++) s.publish("ops", w1, "t.y.z");
  assert.equal(reads, 1);
  // A new pull is seen at once.
  store.cloudLines.put({
    line: "ops",
    version: 2,
    retention_days: 14,
    rulesText: JSON.stringify({ version: 1 }),
    rulesProblem: null,
    names: [],
    subscriptions: [],
  });
  assert.equal(s.publish("ops", w1, "t.x.y").ok, true);
});

// Fails if rows from before good_at existed never get one (since would follow every pull).
test("good_at filled in for a row that has none", (t) => {
  const dir = home(t);
  let clock = 1_000;
  const store = Store.open(join(dir, "local.db"), { now: () => clock });
  t.after(() => store.close());
  store.cloudLines.setJoined(["ops"]);
  const text = JSON.stringify(CLOUD_RULES);
  const snap = {
    line: "ops",
    version: 1,
    retention_days: 14,
    rulesText: text,
    rulesProblem: null,
    names: [],
    subscriptions: [],
  };
  store.cloudLines.put(snap);
  // As the migration leaves an existing row: good_at null.
  (store as unknown as { db: { exec(s: string): void } }).db.exec(
    "UPDATE cloud_lines SET good_at = NULL",
  );
  clock = 2_000;
  store.cloudLines.put({ ...snap, version: 2 });
  assert.equal(store.cloudLines.get("ops")?.goodAt, 2_000);
});

// Fails if draftView does not give the rules file of a line on the cloud as judged (for doctor
// to compare), or gives one for a line not on the cloud, whose file is in effect.
test("draftView: the draft of a line on the cloud; null for other lines", (t) => {
  const dir = home(t);
  writeFileSync(join(dir, "lines", "ops", "rules.json"), '{"version": 1, "nope": 1}', {
    mode: 0o600,
  });
  writeFile(dir, "dev", { version: 1 });
  const s = new RulesStore({ home: dir, adoption: memoryAdoption(), cloud: cache({ ops: {} }) });
  const draft = s.draftView("ops");
  assert.equal(draft?.file, "lines/ops/rules.json");
  assert.equal(draft?.state, "invalid");
  assert.ok(draft?.problems.some((p) => p.path === "/nope"));
  assert.equal(s.draftView("dev"), null);
  assert.equal(s.draftView("Bad Name"), null);
});

// Fails if devices (4.15, version 2) in the rules file of a line only on this device is not
// pointed out as having no effect, is pointed out in the draft of a line on the cloud (where it
// is what push sends), or the cloud's own rules of version 2 with devices are not used.
test("devices: a warning on a line only here; none in a draft; the cloud's version 2 used", (t) => {
  const dir = home(t);
  const withDevices = {
    version: 2,
    seats: [{ match: [{ prefix: "w-" }], publish: { deny: ["t.x.>"] } }],
    devices: [{ device: `${"A".repeat(42)}a`, match: ["w-1"] }],
  };
  writeFile(dir, "dev", withDevices);
  writeFile(dir, "ops", withDevices);
  const s = new RulesStore({
    home: dir,
    adoption: memoryAdoption(),
    cloud: cache({
      ops: {
        version: 7,
        rulesText: JSON.stringify(withDevices),
        goodRulesText: JSON.stringify(withDevices),
        goodVersion: 7,
        goodAt: T,
        pulledAt: T + 5,
      },
    }),
  });
  assert.equal(s.state("dev").state, "ok", "adopted all the same");
  const problems = s.check().problems;
  assert.deepEqual(
    problems.filter((p) => p.path === "/devices").map((p) => [p.file, p.severity]),
    [["lines/dev/rules.json", "warning"]],
  );
  assert.equal(s.state("ops").state, "ok");
  assert.equal(s.publish("ops", w1, "t.x.y").ok, false, "the cloud's rules apply");
  assert.equal(s.publish("ops", w1, "t.y.z").ok, true);
});

// Fails if the rules a collaborator's device is given are not read as a view (6.2: an absent key
// is not seen, not its default), or an owner's as full rules.
test("a collaborator's rules are read as a view; the owner's as full rules", (t) => {
  const dir = home(t);
  const s = new RulesStore({
    home: dir,
    adoption: memoryAdoption(),
    cloud: cache({
      ops: { goodRulesText: JSON.stringify({ version: 3 }), pulledAt: 1, view: "collaborator" },
      own: { goodRulesText: JSON.stringify({ version: 3 }), pulledAt: 1, view: "owner" },
    }),
  });
  assert.equal(s.view("ops").rules?.view, "collaborator");
  assert.equal(s.view("own").rules?.view, "full");
});

// Fails if a line newly taken part in does not get its draft's base when this device's rules
// file is the very rules pulled (as after rules pull: line share's), or gets one when the file
// differs, the view is a collaborator's, or a base is there already (5.0 "第一次参加一条 line");
// or if the file is read when no base could be recorded from it.
test("a new line's draft base: recorded only when the file is these rules", (t) => {
  const dir = home(t);
  const store = Store.open(join(dir, "local.db"));
  t.after(() => store.close());
  store.cloudLines.setJoined(["same", "other", "view", "based", "lone"]);
  const text = JSON.stringify(CLOUD_RULES);
  const reads: string[] = [];
  const snap = (line: string, draftText: string | null, extra = {}) => ({
    line,
    version: 1,
    retention_days: 14,
    rulesText: text,
    rulesProblem: null,
    rulesVersion: "rv-1",
    names: [],
    subscriptions: [],
    draftText: () => {
      reads.push(line);
      return draftText;
    },
    ...extra,
  });
  // The same rules, written otherwise (indented, top-level keys reversed): the same document.
  const reversed = Object.fromEntries(Object.entries(CLOUD_RULES).reverse());
  const reordered = `${JSON.stringify(reversed, null, 4)}\n`;
  store.cloudLines.put(snap("same", reordered));
  assert.equal(store.cloudLines.get("same")?.draftBase, "rv-1");
  store.cloudLines.put(snap("other", '{"version": 1}'));
  assert.equal(store.cloudLines.get("other")?.draftBase, null);
  // No file: nothing.
  store.cloudLines.put(snap("other", null, { rulesVersion: "rv-2" }));
  assert.equal(store.cloudLines.get("other")?.draftBase, null);
  assert.deepEqual(reads, ["same", "other", "other"]);
  // Not read at all: a collaborator's view, a base there already (kept).
  reads.length = 0;
  store.cloudLines.put(snap("view", text, { view: "collaborator" }));
  assert.equal(store.cloudLines.get("view")?.draftBase, null);
  store.cloudLines.setDraft("based", { base: "rv-0" });
  store.cloudLines.put(snap("based", text));
  assert.equal(store.cloudLines.get("based")?.draftBase, "rv-0", "a base there is kept");
  store.cloudLines.put(snap("same", reordered, { rulesVersion: "rv-3" }));
  assert.equal(store.cloudLines.get("same")?.draftBase, "rv-1");
  assert.deepEqual(reads, [], "the file read only when a base could come of it");
  // Rules with a lone surrogate (no JCS form): no crash, no base.
  const lone = '{"version": 1, "names": ["a\\ud800"]}';
  assert.doesNotThrow(() => store.cloudLines.put(snap("lone", lone, { rulesText: lone })));
  assert.equal(store.cloudLines.get("lone")?.draftBase, null);
});
