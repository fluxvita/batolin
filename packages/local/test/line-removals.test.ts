import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { CLEARED, KEPT } from "../src/local/store/line-removals.ts";
import { Store, storeFaults } from "../src/local/store/store.ts";
import { Sandbox } from "./helpers.ts";

// Removing a line from this device, the store's part (4.13, decision 0047): exactly that line's
// rows, all or none, and how far it has come.

/** Values the tables' CHECKs ask for, by column. */
const VALUES: Record<string, string | number> = {
  "seats.registered_by": "operator",
  "declared_names.registered_by": "operator",
  "launches.state": "started",
  "launcher_launches.mode": "fresh",
  "launcher_launches.result": "started",
  "caps.mode": "now",
  "deliveries.ceiling": "now",
  "deliveries.stage": "queued",
  "joins.joined_by": "session",
  "credentials.kind": "seat",
  "cloud_sub_queue.action": "add",
  "seat_descriptions.title_by": "person",
  "seat_descriptions.about_by": "session",
  "cloud_sub_queue.fallback": 0,
};

interface Column {
  name: string;
  type: string;
  notnull: number;
  pk: number;
}

/** A store, and a second connection to its file, to write and read any table. */
function opened(t: TestContext) {
  const sb = new Sandbox(t);
  const store = Store.open(sb.paths.store, { fullfsync: false });
  t.after(() => store.close());
  const db = new DatabaseSync(sb.paths.store);
  t.after(() => db.close());
  const columns = (table: string) =>
    db.prepare(`SELECT * FROM pragma_table_info('${table}')`).all() as unknown as Column[];
  /** Every table with a `line`. */
  const tables = (
    db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as {
      name: string;
    }[]
  )
    .map((r) => r.name)
    .filter((n) => columns(n).some((c) => c.name === "line"));
  /** A row of `line` in every such table, but those of a line on a hub and of a removal. */
  const fill = (line: string) => {
    for (const table of tables) {
      if (["cloud_lines", "line_removals", "removed_lines"].includes(table)) continue;
      const row = columns(table).filter((c) => !(c.pk > 0 && c.type === "INTEGER"));
      const values = row.map((c) => {
        if (c.name === "line") return line;
        const given = VALUES[`${table}.${c.name}`];
        if (given !== undefined) return given;
        if (c.name === "message_id" || c.name === "id") return `${line}-m`;
        if (c.type === "INTEGER") return 1;
        return c.type === "BLOB" ? Buffer.from(line) : `${line}-x`;
      });
      db.prepare(
        `INSERT INTO ${table} (${row.map((c) => c.name).join(", ")})
         VALUES (${row.map(() => "?").join(", ")})`,
      ).run(...values);
    }
  };
  const rows = (line: string) =>
    Object.fromEntries(
      tables.map((table) => [
        table,
        db
          .prepare(`SELECT * FROM ${table} WHERE line = ? ORDER BY rowid`)
          .all(line)
          .map((r) => ({ ...r })),
      ]),
    );
  return { store, db, tables, fill, rows };
}

describe("clearing a line", () => {
  // Fails if a table with a line is in neither list: whoever adds one decides whether a removed
  // line's rows go (and a table forgotten here would keep them for good).
  it("every table with a line is cleared or kept, by name", (t) => {
    const { tables } = opened(t);
    assert.deepEqual([...CLEARED, ...KEPT].sort(), tables);
  });

  // Fails if a row of the line stays where it should go, a credential can still be used, the
  // run log loses what it had, or anything at all of another line changes.
  it("all of the line's, and nothing of another's", (t) => {
    const { store, fill, rows, db } = opened(t);
    fill("old");
    fill("other");
    const before = rows("other");
    const log = rows("old")["events"];
    for (const table of CLEARED) assert.equal(before[table]?.length, 1, `${table} has a row`);
    store.lineRemovals.begin("old", null);
    store.lineRemovals.advance("old", "let_go");
    db.prepare("UPDATE credentials SET revoked = NULL").run();
    before["credentials"] = rows("other")["credentials"] ?? [];
    const its = (line: string) => ({ line, seat: "ci", closed: [] });
    store.hours.write({ seats: [its("old"), its("other")] });
    store.clearLine("old");
    // What its user set for its seats is no seat's of another line of the name (0061).
    assert.deepEqual(store.hours.usual().hours.seats, [its("other")]);
    const after = rows("old");
    for (const table of CLEARED) assert.deepEqual(after[table], [], table);
    assert.notEqual(after["credentials"]?.[0]?.["revoked"], null);
    assert.deepEqual(after["events"]?.slice(0, 1), log);
    assert.deepEqual(rows("other"), before);
    const r = store.lineRemovals.get("old");
    assert.deepEqual(
      [r?.step, r?.seats, r?.sources, r?.dropped],
      ["cleared", ["old-x"], ["old-x"], 1],
    );
    // The message that was not delivered is told of.
    assert.deepEqual(
      after["events"]?.slice(1).map((e) => [e["type"], e["message_id"], e["reason"]]),
      [["expired", "old-m", "unregistered"]],
    );
  });

  // Fails if one cut short in the middle keeps any of it done, or says it was; or if done again
  // it does not go through.
  it("cut short: nothing done; again: all", (t) => {
    const { store, fill, rows } = opened(t);
    fill("old");
    store.lineRemovals.begin("old", null);
    store.lineRemovals.advance("old", "let_go");
    const before = rows("old");
    const hours = { seats: [{ line: "old", seat: "ci", closed: [] }] };
    store.hours.write(hours);
    storeFaults.midClear = () => {
      throw new Error("cut short");
    };
    t.after(() => {
      storeFaults.midClear = null;
    });
    assert.throws(() => store.clearLine("old"), /cut short/);
    assert.deepEqual(store.hours.usual().hours.seats, hours.seats);
    assert.deepEqual(rows("old"), before);
    storeFaults.midClear = null;
    store.clearLine("old");
    assert.deepEqual(rows("old")["messages"], []);
  });

  // Fails if a line can be cleared that nobody began to remove, one still on a hub here, or one
  // whose sessions were not let go yet; or if any of those takes a row away.
  it("only a line being removed, that far, and left on the hub", (t) => {
    const { store, fill, rows, db } = opened(t);
    fill("old");
    const before = rows("old");
    assert.throws(() => store.clearLine("old"), /is not being removed/);
    assert.deepEqual(rows("old"), before);
    store.lineRemovals.begin("old", null);
    assert.throws(() => store.clearLine("old"), /not cleared next/);
    store.lineRemovals.advance("old", "let_go");
    db.prepare("INSERT INTO cloud_lines (line) VALUES ('old')").run();
    assert.throws(() => store.clearLine("old"), /still shared here/);
    assert.deepEqual(rows("old")["messages"], before["messages"]);
    assert.equal(store.lineRemovals.get("old")?.step, "let_go");
  });
});

describe("how far a removal has come", () => {
  // Fails if a restart loses it, beginning again changes the line named to follow it, a step can
  // be left out, or one not all done is finished.
  it("kept over a restart; one step after another", (t) => {
    const sb = new Sandbox(t);
    let store = Store.open(sb.paths.store, { fullfsync: false });
    store.lineRemovals.begin("old", "next");
    store.lineRemovals.advance("old", "let_go");
    store.close();
    store = Store.open(sb.paths.store, { fullfsync: false });
    t.after(() => store.close());
    const l = store.lineRemovals;
    assert.deepEqual(
      l.underWay().map((r) => [r.line, r.step, r.use]),
      [["old", "let_go", "next"]],
    );
    assert.equal(l.begin("old", "another").use, "next");
    assert.equal(l.get("old")?.step, "let_go");
    assert.throws(() => l.advance("old", "undeclared"), /not undeclared next/);
    assert.throws(() => store.finishRemoval("old"), /not all removed yet/);
    assert.throws(() => l.begin("x", "x"));
  });

  const through = (store: Store, line: string, use: string | null) => {
    const l = store.lineRemovals;
    l.begin(line, use);
    l.advance(line, "let_go");
    store.clearLine(line);
    l.advance(line, "undeclared");
    l.advance(line, "moved", { moved_to: "/x" });
    return store.finishRemoval(line);
  };

  // Fails if a finished one is still under way or is not remembered; if the current line stays a
  // line that is gone, or changes when it was another; or if a line made again is still taken
  // for removed.
  it("finished: remembered, the current line follows", (t) => {
    const { store } = opened(t);
    store.setCurrentLine("a");
    assert.equal(through(store, "b", "c"), null);
    assert.equal(store.currentLine(), "a", "not the one removed: as it was");
    assert.equal(through(store, "a", "c"), "c");
    assert.equal(store.currentLine(), "c");
    assert.equal(through(store, "c", null), "default");
    assert.equal(store.currentLine(), "default");
    assert.deepEqual(store.lineRemovals.underWay(), []);
    assert.equal(store.lineRemovals.wasRemoved("a"), true);
    assert.equal(store.lineRemovals.wasRemoved("default"), false);
    store.lineRemovals.madeAgain("a");
    assert.equal(store.lineRemovals.wasRemoved("a"), false);
    assert.equal(store.lineRemovals.wasRemoved("b"), true);
  });
});
