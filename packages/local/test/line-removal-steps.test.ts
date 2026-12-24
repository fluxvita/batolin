import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { configEditor } from "../src/local/accounts.ts";
import { ConfigStore } from "../src/local/config-store.ts";
import { LineRemoval, undeclareLine } from "../src/local/line-removal.ts";
import { adoptionFile } from "../src/local/rules-store.ts";
import { Store } from "../src/local/store/store.ts";
import { ulid } from "../src/ulid.ts";
import { Sandbox } from "./helpers.ts";

// The steps of removing a line from this device (4.13, decision 0047): cut short anywhere, it
// goes on to the same end, and never takes anything of another line.

const seat = (o: { name: string; line?: string }) => ({
  kind: "claude-code",
  run: "manual",
  start: { argv: ["claude"], cwd: "/tmp" },
  ...o,
});
const CONFIG = {
  version: 1,
  seats: [
    seat({ name: "dev", line: "old" }),
    seat({ name: "dev", line: "other" }),
    seat({ name: "ops" }),
  ],
};
const T0 = Date.parse("2026-12-24T05:06:07.089Z");

/** Two lines, `old` and `other`, each with a seat, a message waiting and a rules file. */
function setUp(t: TestContext) {
  const sb = new Sandbox(t);
  const { home } = sb;
  const configText = JSON.stringify(CONFIG);
  writeFileSync(join(home, "config.json"), configText, { mode: 0o600 });
  for (const line of ["old", "other"]) {
    mkdirSync(join(home, "lines", line), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, "lines", line, "rules.json"), `{"version": 1} `, { mode: 0o600 });
  }
  let store = Store.open(sb.paths.store, { fullfsync: false, now: () => T0 });
  t.after(() => store.close());
  store.setCurrentLine("old");
  for (const line of ["old", "other"]) {
    const m = {
      id: ulid(),
      line,
      ts: new Date(T0).toISOString(),
      subject: "seat.dev",
      from: { kind: "system" as const },
      origin: "system",
      deliver: "now",
      reply_to: null,
      refs: [],
      body: `text of ${line}`,
      sig: null,
    };
    store.accept(m, [{ seat: "dev", sender: "system", bytes: 1, ceiling: "now" } as never]);
  }
  /** What is there of `line`, as a person would find it. */
  const of = (line: string) => ({
    messages: store.history(line, "seat.dev", 10).map((m) => m.body),
    waiting: store.messaging.counts(line, "dev").undelivered,
    rules: existsSync(join(home, "lines", line, "rules.json"))
      ? readFileSync(join(home, "lines", line, "rules.json"), "utf8")
      : null,
    declared: (
      JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as typeof CONFIG
    ).seats.filter((s) => (s.line ?? "default") === line),
  });
  /** A local process's LineRemoval over the files as they are; `cut` throws after that call. */
  const process = (cut: { after?: string } = {}) => {
    store.close();
    store = Store.open(sb.paths.store, { fullfsync: false, now: () => T0 });
    const adoption = adoptionFile(home);
    const config = new ConfigStore({ home, adoption });
    const { editDoc } = configEditor({ home, config, adoption });
    const did: string[] = [];
    const step = (name: string, fn: () => void = () => {}) => {
      fn();
      did.push(name);
      if (cut.after === name) throw new Error(`cut after ${name}`);
    };
    const real = store;
    const removal = new LineRemoval({
      home,
      store: {
        lineRemovals: real.lineRemovals,
        clearLine: (line) => step("clear", () => real.clearLine(line)),
        finishRemoval: (line) => {
          let current: string | null = null;
          step("finish", () => {
            current = real.finishRemoval(line);
          });
          return current;
        },
      },
      letGo: async () => step("letGo"),
      cleared: () => step("cleared"),
      undeclare: (line) => step("undeclare", () => undeclareLine(editDoc, line)),
      forgetRules: () => step("forgetRules"),
      finished: (line, current) => step(`finished ${line} ${current}`),
      log: () => {},
    });
    return { removal, did, config };
  };
  return { home, of, process, store: () => store, configText };
}

const GONE = { messages: [], waiting: 0, rules: null, declared: [] };
const MOVED = "old-20261224T050607089Z";

describe("a line removed from this device", () => {
  // Fails if anything of it stays, its rules file is not kept aside, config.json has no backup,
  // the reply says otherwise, or the other lines are not as they were.
  it("all of it, its rules kept aside, nothing of another", async (t) => {
    const s = setUp(t);
    const other = s.of("other");
    const mine = s.of("default");
    assert.deepEqual([other.messages.length, other.waiting, other.declared.length], [1, 1, 1]);
    const { removal } = s.process();
    const r = await removal.remove("old", "other");
    const moved = join(s.home, "removed", MOVED);
    assert.deepEqual(r, {
      line: "old",
      seats: [],
      sources: [],
      dropped: 1,
      moved_to: moved,
      current: "other",
    });
    assert.deepEqual(s.of("old"), GONE);
    assert.equal(readFileSync(join(moved, "rules.json"), "utf8"), `{"version": 1} `);
    assert.equal(readFileSync(join(s.home, "config.json.bak"), "utf8"), s.configText);
    assert.deepEqual(s.of("other"), other);
    assert.deepEqual(s.of("default"), mine);
    assert.equal(s.store().lineRemovals.wasRemoved("old"), true);
    assert.equal(removal.isRemoving("old"), false);
  });

  // Fails if a removal cut short after any of its steps does not come to the same end once the
  // local process is started again, or takes anything of another line on the way.
  for (const after of ["letGo", "clear", "cleared", "undeclare", "forgetRules", "finish"]) {
    it(`cut short after ${after}: goes on to the same end`, { timeout: 20_000 }, async (t) => {
      const s = setUp(t);
      const other = s.of("other");
      const first = s.process({ after });
      await assert.rejects(first.removal.remove("old", "other"), new RegExp(`cut after ${after}`));
      assert.deepEqual(s.of("other"), other, "the other line, cut short");
      const again = s.process();
      again.removal.resume();
      // The reply too, to who asks for the one going on. Not after `letGo`, where nobody asks and
      // the start alone must do it; after `finish` there is nothing left to do.
      if (after !== "finish" && after !== "letGo") {
        const done = await again.removal.remove("old", null);
        assert.equal(done.moved_to, join(s.home, "removed", MOVED));
        assert.deepEqual([done.dropped, done.current], [1, "other"]);
      }
      const until = Date.now() + 5000;
      while (again.removal.isRemoving("old") && Date.now() < until) {
        assert.deepEqual(again.removal.stopped(), []);
        await new Promise((r) => setTimeout(r, 1));
      }
      assert.deepEqual(s.of("old"), GONE);
      assert.ok(existsSync(join(s.home, "removed", MOVED, "rules.json")));
      assert.deepEqual(s.of("other"), other);
      assert.equal(s.store().currentLine(), "other");
      assert.equal(s.store().lineRemovals.wasRemoved("old"), true);
      assert.deepEqual(again.removal.stopped(), []);
    });
  }

  // Fails if config.json broken half way is written over, the removal goes past it, doctor has
  // nothing to say (or quotes the file), or it does not go on once the file is mended.
  it("config.json broken half way: waits there, then goes on", async (t) => {
    const s = setUp(t);
    const p = s.process({ after: "clear" });
    await assert.rejects(p.removal.remove("old", null));
    // A seat with a key batolin does not know: its text is in the error a check gives.
    const broken = s.configText.replace('"kind"', '"my-secret": 1, "kind"');
    writeFileSync(join(s.home, "config.json"), broken, { mode: 0o600 });
    const { removal } = s.process();
    await assert.rejects(removal.remove("old", null), /config\.json/);
    assert.equal(readFileSync(join(s.home, "config.json"), "utf8"), broken);
    assert.deepEqual(
      removal.stopped().map((x) => [x.line, x.after]),
      [["old", "cleared"]],
    );
    assert.match(removal.stopped()[0]?.why ?? "", /^config\.json cannot be changed as it is now/);
    assert.doesNotMatch(JSON.stringify(removal.stopped()), /my-secret/, "nothing of the file");
    assert.ok(existsSync(join(s.home, "lines", "old", "rules.json")), "not past it");
    writeFileSync(join(s.home, "config.json"), s.configText, { mode: 0o600 });
    const r = await removal.remove("old", null);
    assert.equal(r.current, "default");
    // Nor when the line, made again, is removed again: the old reason is not that one's.
    s.store().lineRemovals.begin("old", null);
    assert.deepEqual(removal.stopped(), []);
    assert.deepEqual(s.of("old"), GONE);
  });

  // Fails if a line's directory that is a link is followed or moved: what it points to is not
  // batolin's.
  it("its directory a link: left, and said", async (t) => {
    const s = setUp(t);
    const elsewhere = join(s.home, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o700 });
    writeFileSync(join(elsewhere, "keep"), "x");
    symlinkSync(elsewhere, join(s.home, "lines", "linked"));
    const { removal } = s.process();
    await assert.rejects(removal.remove("linked", null));
    assert.equal(removal.stopped()[0]?.after, "undeclared");
    assert.equal(readFileSync(join(elsewhere, "keep"), "utf8"), "x");
  });

  // Fails if two asked for at once are carried out twice.
  it("asked again meanwhile: once", async (t) => {
    const s = setUp(t);
    const { removal, did } = s.process();
    const [a, b] = await Promise.all([removal.remove("old", null), removal.remove("old", null)]);
    assert.deepEqual(a, b);
    assert.equal(did.filter((d) => d === "letGo").length, 1);
  });
});
