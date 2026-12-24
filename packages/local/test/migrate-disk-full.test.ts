import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import { MIGRATIONS } from "../src/local/store/schema.ts";
import { migrate, StoreError } from "../src/sqlite.ts";

const versionOf = (db: DatabaseSync) =>
  (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
const schemaOf = (db: DatabaseSync) =>
  JSON.stringify(db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all());

const FROM = 40;
/** A store as an earlier batolin left it, some of its steps to come. */
function earlier(t: TestContext): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const step of MIGRATIONS.slice(0, FROM)) db.exec(step);
  db.exec(`PRAGMA user_version = ${FROM}`);
  return db;
}

// Fails if a disk that fills up in the middle of a store's migrations leaves some of their steps or
// a transaction open, or is not what is said; or if the store cannot be brought up to date once
// there is room.
it("the disk full in the middle of the migrations: the store as it was, and later done", (t) => {
  const db = earlier(t);
  const before = schemaOf(db);
  // No page more than it has and a few: the same error as a full disk's (SQLITE_FULL).
  const { page_count } = db.prepare("PRAGMA page_count").get() as { page_count: number };
  let furthest = 0;
  db.exec(`PRAGMA max_page_count = ${page_count + 4}`);
  assert.throws(
    () => migrate(db, "local.db", MIGRATIONS, (v) => (furthest = v)),
    (err: unknown) => err instanceof StoreError && /database or disk is full/.test(err.message),
  );
  assert.ok(furthest > FROM, "some steps had run before it was full");
  assert.deepEqual([versionOf(db), schemaOf(db), db.isTransaction], [FROM, before, false]);

  db.exec("PRAGMA max_page_count = 1000000");
  migrate(db, "local.db", MIGRATIONS);
  assert.equal(versionOf(db), MIGRATIONS.length);
});

// Fails if, SQLite having ended the transaction itself (as it may after a disk's error), what is
// said is that there was none to roll back, and not what went wrong.
it("the transaction ended by SQLite itself: said why, the store as it was", (t) => {
  const db = earlier(t);
  const before = schemaOf(db);
  assert.throws(
    () =>
      migrate(db, "local.db", MIGRATIONS, () => {
        db.exec("ROLLBACK");
        throw new Error("disk I/O error");
      }),
    (err: unknown) => err instanceof StoreError && /failed: disk I\/O error$/.test(err.message),
  );
  assert.deepEqual([versionOf(db), schemaOf(db), db.isTransaction], [FROM, before, false]);
});
