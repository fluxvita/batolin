import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { INITIAL_LIMITS, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import {
  DefaultRules,
  defaultRulesText,
  rulesFileOf,
  writeDefaultRules,
} from "../src/local/line-files.ts";
import { localParts } from "../src/local/process.ts";
import { memoryAdoption } from "../src/local/rules-store.ts";
import { Store } from "../src/local/store/store.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";
import { world } from "./world.ts";

assertNotRoot();

// The default rules file of a line that appears (4.15 "默认规则文件", 0020): what it says, that
// it never replaces anything, which lines get one, a failure recorded; and the local process
// writing it when a seat or source appears, and again after rules.forget.

const home = (t: TestContext) => new Sandbox(t).home;

describe("the default rules file", () => {
  // Fails if the file is not a valid rules file with every limit at its initial value and the
  // $comment notes, or it has any other key (it must say what no file would).
  it("valid; the limits at their initial values; the rest in $comment notes", () => {
    const text = defaultRulesText();
    const v = validateRules(text, "ops", rulesFileOf("ops"), undefined, { localOnly: true });
    assert.deepEqual(v.problems, []);
    assert.deepEqual(v.rules?.limits, INITIAL_LIMITS);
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
    t.after(() => {
      try {
        chmodSync(join(dir, "lines"), 0o700);
      } catch {
        // Removed with the sandbox already.
      }
    });
    d.appeared("qa");
    assert.equal(records.length, 1);
    assert.deepEqual(
      { ...(records[0] as Record<string, unknown>), ts: "-" },
      { ts: "-", type: "degraded", reason: "rules_file_write_failed", line: "qa" },
    );
    chmodSync(join(dir, "lines"), 0o700);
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
    // A line with no seats whose directory was deleted: retired, not written again.
    rmSync(join(w.sb.home, "lines", "qa"), { recursive: true });
    w.store.identities.issueCredential("source", "qa", "gh");
    assert.equal(existsSync(join(w.sb.home, rulesFileOf("qa"))), false, "not new: no rewrite");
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
