import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { INITIAL_LIMITS, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import {
  DefaultRules,
  defaultRulesText,
  rulesFileOf,
  sweepTemporaryFiles,
  writeDefaultRules,
} from "../src/local/line-files.ts";
import { localParts } from "../src/local/process.ts";
import { memoryAdoption, RulesStore } from "../src/local/rules-store.ts";
import { Store } from "../src/local/store/store.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";
import { world } from "./world.ts";

assertNotRoot();

// The default rules file of a line that appears (4.15 "默认规则文件", 0020): what it says, that
// it never replaces anything, which lines get one, a failure recorded; and the local process
// writing it when a seat or source appears, and again after rules.forget.

const home = (t: TestContext) => new Sandbox(t).home;

describe("the default rules file", () => {
  // Fails if the file is not a valid rules file of version 1, which every batolin reads, with the
  // limits that version has at their initial values and the $comment notes (the one it has not told
  // of there); or it has any other key (it must say what no file would).
  it("valid; the limits at their initial values; the rest in $comment notes", () => {
    const text = defaultRulesText();
    const v = validateRules(text, "ops", rulesFileOf("ops"), undefined, { localOnly: true });
    assert.deepEqual(v.problems, []);
    const { person_seat_hour, ...limits } = INITIAL_LIMITS;
    assert.deepEqual(v.rules?.limits, limits);
    const said = /person_seat_hour \(your own messages to each seat an hour\), (\d+)\b/.exec(text);
    assert.equal(said?.[1], String(person_seat_hour));
    const doc = JSON.parse(text) as Record<string, unknown>;
    assert.deepEqual(
      Object.keys(doc).filter((k) => !k.startsWith("$comment")),
      ["version", "limits"],
    );
    assert.ok(text.endsWith("}\n") && text.includes('\n  "version": 1,'), "2-space JSON");
  });

  // Fails if a file, a broken one, or a symbolic link at the path is replaced, or the line's
  // directory is not made owner-only.
  it("never replaces what is there", (t) => {
    const dir = home(t);
    assert.equal(writeDefaultRules(dir, "ops"), true);
    const path = join(dir, rulesFileOf("ops"));
    assert.equal(readFileSync(path, "utf8"), defaultRulesText());
    writeFileSync(path, "{ broken");
    assert.equal(writeDefaultRules(dir, "ops"), false);
    assert.equal(readFileSync(path, "utf8"), "{ broken");
    unlinkSync(path);
    symlinkSync("/nonexistent", path);
    assert.equal(writeDefaultRules(dir, "ops"), false, "a dangling link is something there");
  });

  // Fails if a line on the cloud, an adopted file gone, or a line already with a file gets one;
  // a new one is not recorded as adopted; or a failure is not recorded (degraded
  // rules_file_write_failed with the line) and kept from stopping anything.
  it("which lines; recorded as adopted; a failure recorded", (t) => {
    const dir = home(t);
    const adoption = memoryAdoption();
    const records: unknown[] = [];
    const d = new DefaultRules({
      home: dir,
      adoption,
      isJoined: (line) => line === "net",
      record: (e) => records.push(e),
    });
    assert.deepEqual(d.ensure("net"), { created: false, reason: "on_cloud" });
    assert.deepEqual(d.ensure("ops"), { created: true, reason: null });
    assert.ok(adoption.wasAdopted(rulesFileOf("ops")));
    assert.deepEqual(d.ensure("ops"), { created: false, reason: "exists" });
    unlinkSync(join(dir, rulesFileOf("ops")));
    assert.deepEqual(d.ensure("ops"), { created: false, reason: "adopted_missing" });
    assert.equal(existsSync(join(dir, rulesFileOf("ops"))), false);
    chmodSync(join(dir, "lines"), 0o500);
    try {
      d.appeared("qa");
    } finally {
      chmodSync(join(dir, "lines"), 0o700);
    }
    assert.equal(records.length, 1);
    assert.deepEqual(
      { ...(records[0] as Record<string, unknown>), ts: "-" },
      { ts: "-", type: "degraded", reason: "rules_file_write_failed", line: "qa" },
    );
    d.appeared("qa");
    assert.ok(existsSync(join(dir, rulesFileOf("qa"))), "tried again at the next appearance");
    assert.equal(records.length, 1);
  });
});

describe("the local process writes it", () => {
  // Fails if a seat registered, or a source registered, on a new line does not get its line the
  // default rules file; a line on the cloud gets one; or rules.forget on a line that still has
  // seats does not write it again once it is gone.
  it("when a seat or source appears; again after rules.forget", async (t) => {
    const w = await world(t);
    w.store.cloudLines.setJoined(["net"]);
    const caps = DEFAULT_SEAT_CAPABILITIES;
    const session = { host: null, sessionId: null, hostPid: null, hostStart: null };
    w.store.identities.newInstance("ops", "dev", "operator", caps, session);
    const ops = join(w.sb.home, rulesFileOf("ops"));
    assert.equal(readFileSync(ops, "utf8"), defaultRulesText());
    w.store.identities.issueCredential("source", "qa", "gh");
    assert.ok(existsSync(join(w.sb.home, rulesFileOf("qa"))), "a source registered");
    w.store.identities.newInstance("net", "dev", "operator", caps, session);
    assert.equal(existsSync(join(w.sb.home, rulesFileOf("net"))), false, "not on the cloud");
    const op = await w.open();
    unlinkSync(ops);
    const gone = await op.request("rules.check");
    assert.ok(JSON.stringify(gone).includes("adopted before and is gone"));
    const r = await op.request("rules.forget", { line: "ops" });
    assert.equal(r["ok"], true, JSON.stringify(r));
    assert.equal(readFileSync(ops, "utf8"), defaultRulesText(), "written again");
    // A line with no seats whose directory was deleted: retired; appearing again (another
    // source), it is new and gets the default file again (4.15 "撤掉一个 line").
    rmSync(join(w.sb.home, "lines", "qa"), { recursive: true });
    w.store.identities.issueCredential("source", "qa", "gh2");
    assert.equal(readFileSync(join(w.sb.home, rulesFileOf("qa")), "utf8"), defaultRulesText());
  });
});

describe("at startup", () => {
  // Fails if a line the local configuration declares a seat on, or one an earlier run registered
  // a seat on, gets no default rules file when the local process starts (as runLocalProcess
  // wires it), or one that has a file is changed.
  it("a declared seat's line gets one; a line with a file keeps it", async (t) => {
    const sb = new Sandbox(t);
    const seat = (line: string) => ({
      line,
      name: "dev",
      kind: "claude-code",
      run: "manual",
      start: { argv: ["claude"], cwd: "/srv" },
    });
    writeFileSync(
      join(sb.home, "config.json"),
      JSON.stringify({ version: 1, seats: [seat("planned"), seat("default")] }),
      { mode: 0o600 },
    );
    writeFileSync(join(sb.home, rulesFileOf("default")), '{"version": 1}\n', { mode: 0o600 });
    // A seat registered by an earlier run, on a line with no file (one this run never sees
    // appear): its line gets one at startup.
    const earlier = Store.open(sb.paths.store);
    earlier.identities.newInstance("older", "w-1", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    earlier.close();
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    assert.equal(readFileSync(join(sb.home, rulesFileOf("planned")), "utf8"), defaultRulesText());
    assert.equal(readFileSync(join(sb.home, rulesFileOf("older")), "utf8"), defaultRulesText());
    assert.equal(readFileSync(join(sb.home, rulesFileOf("default")), "utf8"), '{"version": 1}\n');
  });
});

describe("after review", () => {
  const caps = DEFAULT_SEAT_CAPABILITIES;
  const session = { host: null, sessionId: null, hostPid: null, hostStart: null };

  // Fails if, once the default file is written and adopted, the rules store keeps what it judged
  // before (the defaults, no file): with the directory then deleted while a seat is on the line,
  // the line must count as an adopted file gone, not as never having had one.
  it("written and adopted: what was judged before is not kept", async (t) => {
    const w = await world(t);
    w.store.identities.newInstance("ops", "a", "operator", caps, session);
    w.store.identities.removeSeat("ops", "a");
    rmSync(join(w.sb.home, "lines", "ops"), { recursive: true });
    w.store.identities.newInstance("ops", "b", "operator", caps, session);
    const op = await w.open();
    const check = await op.request("rules.check");
    assert.match(JSON.stringify(check), /lines\/ops\/rules\.json.*adopted before and is gone/);
    assert.equal(existsSync(join(w.sb.home, rulesFileOf("ops"))), false);
  });

  // Fails if a failure that goes on is recorded at every seat change instead of once, or a new
  // failure after a success is not recorded again.
  it("a failure recorded once until it is written", async (t) => {
    const w = await world(t);
    const lines = join(w.sb.home, "lines");
    chmodSync(lines, 0o500);
    try {
      w.store.identities.newInstance("ops", "a", "operator", caps, session);
      for (let i = 0; i < 5; i++)
        w.store.identities.newInstance("ops", "a", "operator", caps, session);
    } finally {
      chmodSync(lines, 0o700);
    }
    const failed = () =>
      w.store
        .events()
        .filter((e) => e.type === "degraded" && e.reason === "rules_file_write_failed");
    assert.equal(failed().length, 1);
    assert.equal(failed()[0]?.line, "ops");
    w.store.identities.newInstance("ops", "a", "operator", caps, session);
    assert.ok(existsSync(join(w.sb.home, rulesFileOf("ops"))), "written once it can be");
    chmodSync(lines, 0o500);
    try {
      w.store.identities.newInstance("qa", "a", "operator", caps, session);
    } finally {
      chmodSync(lines, 0o700);
    }
    assert.equal(failed().length, 2, "another line, another record");
  });

  // Fails if a file put in place whose temporary name cannot be removed is left (two hard links:
  // refused by 4.2 for good), not taken back, or reported written.
  it("the temporary name cannot be removed: taken back, a failure", (t) => {
    const dir = home(t);
    // The temporary name turned into a directory: it cannot be unlinked, the target can.
    assert.throws(() =>
      writeDefaultRules(dir, "ops", {
        afterLink: (temp) => {
          unlinkSync(temp);
          mkdirSync(temp);
        },
      }),
    );
    assert.equal(existsSync(join(dir, rulesFileOf("ops"))), false);
  });

  // Fails if a target that appears just before the link (a person's file) is replaced, or the
  // temporary file is left.
  it("a file made just before the link is kept", (t) => {
    const dir = home(t);
    const path = join(dir, rulesFileOf("ops"));
    const made = writeDefaultRules(dir, "ops", {
      beforeLink: () => writeFileSync(path, '{"version": 1, "names": ["mine"]}'),
    });
    assert.equal(made, false);
    assert.equal(readFileSync(path, "utf8"), '{"version": 1, "names": ["mine"]}');
    assert.deepEqual(readdirSync(join(dir, "lines", "ops")), ["rules.json"]);
  });

  // Fails if a line directory that is a symbolic link, or lines/ writable by others, is written
  // into; a name that is no line name is written at all; or the link is not pointed out.
  it("unsafe directories and bad names: nothing written", (t) => {
    const dir = home(t);
    const outside = join(home(t), "elsewhere");
    mkdirSync(outside, { mode: 0o700 });
    mkdirSync(join(dir, "lines"), { mode: 0o700 });
    symlinkSync(outside, join(dir, "lines", "linky"));
    assert.throws(() => writeDefaultRules(dir, "linky"));
    assert.deepEqual(readdirSync(outside), [], "nothing written through the link");
    const s = new RulesStore({ home: dir, adoption: memoryAdoption() });
    assert.ok(
      s.check().problems.some((p) => p.file === "lines/linky" && /a symbolic link/.test(p.message)),
    );
    const open = home(t);
    mkdirSync(join(open, "lines"), { mode: 0o700 });
    chmodSync(join(open, "lines"), 0o777);
    assert.throws(() => writeDefaultRules(open, "ops"));
    assert.equal(existsSync(join(open, rulesFileOf("ops"))), false);
    const d = new DefaultRules({ home: dir, adoption: memoryAdoption(), isJoined: () => false });
    assert.deepEqual(d.ensure("../evil"), { created: false, reason: "not_a_line" });
    assert.equal(existsSync(join(dir, "evil")), false);
  });

  // Fails if a temporary file a stop left in a line directory is not removed, or anything else is.
  it("temporary files left behind are swept", (t) => {
    const dir = home(t);
    writeDefaultRules(dir, "ops");
    const left = join(dir, "lines", "ops", ".rules.json.123.456.tmp");
    writeFileSync(left, "{");
    writeFileSync(join(dir, "lines", "ops", "notes.txt"), "mine");
    sweepTemporaryFiles(dir);
    assert.deepEqual(readdirSync(join(dir, "lines", "ops")).sort(), ["notes.txt", "rules.json"]);
  });
});
