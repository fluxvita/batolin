// The rules files of a data directory (specification 4.15): the three file states, the record
// of adopted files, the last valid version kept in memory, restarts, retiring a line,
// rules.forget, judging again when seats change, the cache, and unsafe files.

import assert from "node:assert/strict";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { EMPTY_DIRECTORY, type SeatDirectory } from "@fluxvita/batolin-protocol/rules.ts";
import {
  adoptionFile,
  type FilesEvent,
  memoryAdoption,
  RulesStore,
} from "../src/local/rules-store.ts";
import { removeTree, writeFileSync } from "./helpers.ts";

function home(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "br-")));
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

/** Writes a rules file and makes sure its identity changes even within the same second. */
function write(dir: string, line: string, doc: unknown): void {
  const path = join(dir, "lines", line, "rules.json");
  writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc));
  const t = new Date(clock);
  utimesSync(path, t, t);
}

const VALID = { version: 1, names: ["dev"], sources: { gh: { publish: ["t.gh.>"] } } };
const BROKEN = '{"version": 1, "nams": []}';

function store(dir: string, over: { directory?: () => SeatDirectory } = {}) {
  return new RulesStore({ home: dir, now, adoption: adoptionFile(dir), ...over });
}

test("no file, never adopted: the defaults", (t) => {
  const s = store(home(t));
  const v = s.view("default");
  assert.equal(v.state, "ok");
  assert.equal(v.since, null);
  assert.equal(s.policy.nameAllowed("default", "anyone"), true);
  assert.equal(s.publish("default", { kind: "seat", name: "a" }, "seat.b").ok, true);
  assert.deepEqual(s.check(), { ok: true, problems: [] });
});

test("a valid file is adopted and recorded; broken while running, the last valid version stays in use", (t) => {
  const dir = home(t);
  const s = store(dir);
  write(dir, "default", VALID);
  const adoptedAt = now().toISOString();
  assert.deepEqual(s.state("default"), { state: "ok", since: adoptedAt });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "adopted.json"), "utf8")), {
    version: 1,
    files: ["lines/default/rules.json"],
  });
  assert.equal(s.policy.nameAllowed("default", "dev"), true);
  assert.equal(s.policy.nameAllowed("default", "qa"), false);

  tick();
  write(dir, "default", BROKEN);
  assert.deepEqual(s.state("default"), { state: "stale", since: adoptedAt });
  assert.equal(s.policy.nameAllowed("default", "dev"), true, "still the adopted version");
  const check = s.check();
  assert.equal(check.ok, false);
  assert.ok(check.problems.some((p) => p.path === "/nams" && p.severity === "error"));
  assert.ok(check.problems.some((p) => p.message.includes(`version adopted at ${adoptedAt}`)));

  tick();
  write(dir, "default", { version: 1 });
  assert.equal(s.state("default").state, "ok");
  assert.equal(s.policy.nameAllowed("default", "qa"), true, "the fixed file takes effect at once");
});

test("invalid at startup: the line refuses everything, and says so", (t) => {
  const dir = home(t);
  write(dir, "default", BROKEN);
  const s = store(dir);
  const v = s.view("default");
  assert.equal(v.state, "invalid");
  assert.equal(v.rules, null);
  const pub = s.publish("default", { kind: "seat", name: "a" }, "seat.b");
  assert.equal(pub.ok, false);
  assert.match(
    !pub.ok ? pub.reason : "",
    /lines\/default\/rules\.json is invalid \(\/nams: unknown key/,
  );
  assert.equal(s.subscribe("default", "a", "t.x.y").ok, false);
  assert.equal(s.policy.nameAllowed("default", "a"), false);
  assert.equal(s.policy.sourceListed("default", "gh"), false);
  assert.ok(s.check().problems.some((p) => p.message.startsWith("no valid version")));
  // Another line is not affected.
  assert.equal(s.policy.nameAllowed("other", "a"), true);
});

test("an adopted file that disappears: stale while running, invalid after a restart, unless the line is retired", (t) => {
  const dir = home(t);
  const seats: SeatDirectory = { ...EMPTY_DIRECTORY, lineHasSeats: (l) => l === "default" };
  const s = store(dir, { directory: () => seats });
  write(dir, "default", VALID);
  assert.equal(s.state("default").state, "ok");
  unlinkSync(join(dir, "lines", "default", "rules.json"));
  assert.equal(s.state("default").state, "stale");
  const restarted = store(dir, { directory: () => seats });
  assert.equal(restarted.state("default").state, "invalid");
  // rules.forget: back to "never adopted".
  restarted.forget("default");
  assert.equal(restarted.state("default").state, "ok");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "adopted.json"), "utf8")).files, []);

  // A line without seats: deleting its directory retires it (4.15); deleting only its rules
  // file is an adopted file gone.
  write(dir, "spare", VALID);
  assert.equal(restarted.state("spare").state, "ok");
  unlinkSync(join(dir, "lines", "spare", "rules.json"));
  assert.equal(restarted.state("spare").state, "stale", "the file alone gone: not retired");
  rmSync(join(dir, "lines", "spare"), { recursive: true });
  assert.equal(restarted.state("spare").state, "ok");
  assert.equal(store(dir).state("spare").state, "ok", "and stays retired after a restart");
});

test("a file replaced by rename (as editors save) is picked up; an unchanged one is not re-read", (t) => {
  const dir = home(t);
  const s = store(dir);
  write(dir, "default", VALID);
  const first = s.view("default");
  assert.equal(s.view("default"), first, "cached while the file is unchanged");
  const tmp = join(dir, "lines", "default", "rules.json.swp");
  writeFileSync(tmp, JSON.stringify({ version: 1, names: ["qa"] }));
  renameSync(tmp, join(dir, "lines", "default", "rules.json"));
  assert.notEqual(s.view("default"), first);
  assert.equal(s.policy.nameAllowed("default", "qa"), true);
});

test("unsafe files count as invalid: a symbolic link, a second hard link, an unsafe rules directory", (t) => {
  const dir = home(t);
  const outside = home(t);
  const target = join(outside, "lines", "x", "rules.json");
  writeFileSync(target, JSON.stringify({ version: 1 }));
  mkdirSync(join(dir, "lines", "default"), { recursive: true, mode: 0o700 });
  symlinkSync(target, join(dir, "lines", "default", "rules.json"));
  assert.equal(store(dir).state("default").state, "invalid");
  unlinkSync(join(dir, "lines", "default", "rules.json"));
  linkSync(target, join(dir, "lines", "default", "rules.json"));
  assert.equal(store(dir).state("default").state, "invalid");
  unlinkSync(join(dir, "lines", "default", "rules.json"));

  write(dir, "default", { version: 1 });
  for (const unsafe of [join(dir, "lines"), join(dir, "lines", "default")]) {
    chmodSync(unsafe, 0o770);
    const v = store(dir).view("default");
    assert.equal(v.state, "invalid", unsafe);
    assert.match(v.problems[0]?.message ?? "", /writable by group or other/);
    chmodSync(unsafe, 0o700);
  }

  // The line's directory a link, then lines/ itself.
  symlinkSync(join(outside, "lines", "x"), join(dir, "lines", "x"));
  assert.equal(store(dir).state("x").state, "invalid", "the line's directory is a link");
  rmSync(join(dir, "lines"), { recursive: true });
  symlinkSync(join(outside, "lines"), join(dir, "lines"));
  assert.equal(store(dir).state("x").state, "invalid", "lines/ is a link");
});

test("a source conflicting with a declared seat: shelved, and adopted again once the conflict is gone", (t) => {
  const dir = home(t);
  let declared = new Set(["gh"]);
  let revision = 1;
  const seats = (): SeatDirectory => ({
    ...EMPTY_DIRECTORY,
    revision,
    isDeclared: (_l, n) => declared.has(n),
  });
  write(dir, "default", VALID);
  const s = store(dir, { directory: seats });
  const v = s.view("default");
  assert.equal(v.state, "invalid", "at startup, the rules file is the one not adopted");
  assert.ok(v.problems.some((p) => p.path === "/sources/gh"));
  declared = new Set();
  revision++;
  assert.equal(s.state("default").state, "ok", "judged again when the seats change");

  // Adopted rules stay adopted when the configuration changes later: the conflict is the
  // configuration's (the file changed later is the one not adopted).
  declared = new Set(["gh"]);
  revision++;
  assert.equal(s.state("default").state, "ok");
});

test("an invalid local configuration is reported, not folded into nameAllowed; nobody takes a source name", (t) => {
  const dir = home(t);
  write(dir, "default", { version: 1, names: [], sources: { gh: { publish: ["t.gh.>"] } } });
  let state: "ok" | "invalid" = "ok";
  const s = store(dir, {
    directory: () => ({ ...EMPTY_DIRECTORY, state, isDeclared: (_l, n) => n === "dev" }),
  });
  assert.equal(s.policy.nameAllowed("default", "dev"), true, "a declared seat, despite names: []");
  assert.equal(s.policy.nameAllowed("default", "qa"), false);
  assert.equal(s.policy.nameAllowed("default", "gh"), false, "a source name");
  // Without names any name may be taken, but still not a source's.
  write(dir, "open", { version: 1, sources: { gh: { publish: ["t.gh.>"] } } });
  assert.equal(s.policy.nameAllowed("open", "anyone"), true);
  assert.equal(s.policy.nameAllowed("open", "gh"), false, "a source name, with no names list");
  assert.equal(s.policy.sourceListed("default", "gh"), true);
  assert.equal(s.policy.isDeclared("default", "dev"), true);
  assert.equal(s.policy.hasAdmin("default", "dev"), false);
  state = "invalid";
  assert.equal(s.configInvalid(), true, "the caller refuses sessions and adapters on this");
  // nameAllowed reflects the rules file only: the operator may still register (4.15).
  assert.equal(s.policy.nameAllowed("other", "anyone"), true);
  assert.equal(s.policy.nameAllowed("default", "qa"), false);
  assert.equal(s.policy.isDeclared("default", "dev"), false, "not relied on");
});

test("the adoption record: unreadable means every file counts as adopted (fail closed)", (t) => {
  const dir = home(t);
  writeFileSync(join(dir, "adopted.json"), "{not json");
  const record = adoptionFile(dir);
  assert.equal(record.wasAdopted("lines/default/rules.json"), true);
  const s = new RulesStore({
    home: dir,
    adoption: record,
    directory: () => ({ ...EMPTY_DIRECTORY, lineHasSeats: () => true }),
  });
  assert.equal(s.state("default").state, "invalid");
  assert.ok(s.check().problems.some((p) => p.file === "adopted.json" && p.severity === "error"));
  // A memory record for comparison: never adopted, the defaults.
  const m = new RulesStore({ home: dir, adoption: memoryAdoption() });
  void m;
  assert.equal(m.state("default").state, "ok");
});

test("rules check lists every rules file, and names stray files", (t) => {
  const dir = home(t);
  write(dir, "default", { version: 1, star: { hub: "boss" }, names: ["dev"] });
  write(dir, "ops", BROKEN);
  writeFileSync(join(dir, "lines", "Not A Line", "rules.json"), "{}");
  writeFileSync(join(dir, "lines", ".editor.swp"), "x");
  writeFileSync(join(dir, "lines", "notes.txt"), "x");
  const s = store(dir);
  const c = s.check();
  assert.equal(c.ok, false);
  const summary = c.problems.map((p) => `${p.severity} ${p.file} ${p.path}`).sort();
  assert.ok(summary.includes("warning lines/default/rules.json /star/hub"));
  assert.ok(summary.includes("error lines/ops/rules.json /nams"));
  assert.ok(summary.includes("warning lines/Not A Line "), "a directory not named as a line");
  assert.ok(summary.includes("warning lines/notes.txt "), "a file directly in lines/");
  assert.ok(!summary.some((x) => x.includes(".editor.swp")), "hidden files are left alone");
  assert.deepEqual(s.lines(), ["default", "ops"]);
});

test("a valid file is adopted at startup even if its line is never asked about; deleting it keeps the deny", (t) => {
  const dir = home(t);
  const seats: SeatDirectory = { ...EMPTY_DIRECTORY, lineHasSeats: (l) => l === "default" };
  write(dir, "default", {
    version: 1,
    seats: [{ match: ["dev"], publish: { deny: ["t.a.>"] } }],
  });
  const s = store(dir, { directory: () => seats });
  // Nobody has used the line yet; the file is deleted.
  unlinkSync(join(dir, "lines", "default", "rules.json"));
  const pub = s.publish("default", { kind: "seat", name: "dev" }, "t.a.x");
  assert.equal(pub.ok, false, "the deny is not lost");
  assert.equal(s.state("default").state, "stale");
  assert.equal(
    store(dir, { directory: () => seats }).publish(
      "default",
      { kind: "seat", name: "dev" },
      "t.a.x",
    ).ok,
    false,
    "nor after a restart",
  );
});

test("a file written after startup is adopted on the next question about any line", (t) => {
  const dir = home(t);
  const seats: SeatDirectory = { ...EMPTY_DIRECTORY, lineHasSeats: () => true };
  const s = store(dir, { directory: () => seats });
  write(dir, "ops", { version: 1, seats: [{ match: ["dev"], publish: { deny: ["t.a.>"] } }] });
  s.view("default"); // a question about another line
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "adopted.json"), "utf8")).files, [
    "lines/ops/rules.json",
  ]);
  unlinkSync(join(dir, "lines", "ops", "rules.json"));
  assert.equal(s.publish("ops", { kind: "seat", name: "dev" }, "t.a.x").ok, false);
});

test("a file broken before its line is first asked about keeps the version valid at startup", (t) => {
  const dir = home(t);
  write(dir, "default", { version: 1, seats: [{ match: ["dev"], publish: { deny: ["t.a.>"] } }] });
  const s = store(dir);
  tick();
  write(dir, "default", BROKEN);
  const v = s.view("default");
  assert.equal(v.state, "stale");
  assert.equal(s.publish("default", { kind: "seat", name: "dev" }, "t.a.x").ok, false);
});

test("a line name that is not a name is refused without reading or recording anything", (t) => {
  const dir = home(t);
  writeFileSync(join(dir, "other.json"), JSON.stringify({ version: 1 }));
  const s = store(dir);
  for (const line of ["../other", "", "Default", "a/b"]) {
    const v = s.view(line);
    assert.equal(v.state, "invalid", line);
    assert.equal(s.policy.nameAllowed(line, "x"), false);
  }
  s.forget("../other");
  assert.throws(() => readFileSync(join(dir, "adopted.json")), /ENOENT/, "nothing recorded");
});

// Fails if a new source named like a registered seat (a conflict, 4.15) is reported to the run
// log as plain stale, or a broken file as a conflict.
test("files: a source named like a registered seat is a conflict; a broken file is stale", (t) => {
  const dir = home(t);
  write(dir, "default", { version: 1 });
  const events: FilesEvent[] = [];
  const registered: SeatDirectory = {
    ...EMPTY_DIRECTORY,
    isRegistered: (_line, name) => name === "gh",
  };
  const s = new RulesStore({
    home: dir,
    adoption: memoryAdoption(),
    now,
    directory: () => registered,
    onState: (e) => events.push(e),
  });
  s.view("default");
  tick();
  write(dir, "default", VALID);
  assert.equal(s.view("default").state, "stale");
  tick();
  write(dir, "default", BROKEN);
  s.view("default");
  assert.deepEqual(
    events.map((e) => e.reason),
    ["adopted", "conflict", "stale"],
  );
});
