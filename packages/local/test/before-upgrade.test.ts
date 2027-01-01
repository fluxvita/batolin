// What a store was before an upgrade changed its form (4.13; decision 0066): kept before the first
// step, read back, and let go after its time.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import {
  AFTER_UPGRADE,
  aboutCopies,
  BEFORE_UPGRADE,
  COPY_KEPT_MS,
  dropCopies,
  dropOldCopies,
  keepBeforeSteps,
  missingRoom,
  NoRoomError,
} from "../src/before-upgrade.ts";
import { MIGRATIONS } from "../src/local/store/schema.ts";
import { Store } from "../src/local/store/store.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

const T = Date.parse("2026-12-30T08:00:00.000Z");
const STEPS = MIGRATIONS.length;

function rig(t: TestContext) {
  const { home } = new Sandbox(t);
  const path = join(home, "local.db");
  const o = { home, part: "local" as const, to: "9.9.9", now: () => T };
  /** This version's store with `says` in it; open still when `open`, so not all is in the file. */
  const store = (says: string) => {
    const s = Store.open(path);
    s.appendEvent({ ts: new Date(T).toISOString(), type: "files", reason: says });
    return s;
  };
  const kept = join(home, BEFORE_UPGRADE, "local.db");
  const said = () => {
    const db = new DatabaseSync(kept, { readOnly: true });
    const all = db.prepare("SELECT reason FROM events WHERE type = 'files' ORDER BY seq").all();
    const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    db.close();
    return [user_version, ...all.map((r) => (r as { reason: string }).reason)];
  };
  /** As a version with one more step would. */
  const keep = (more: object = {}) =>
    keepBeforeSteps(path, "local.db", STEPS + 1, { ...o, ...more });
  return { home, path, store, kept, said, keep, o };
}

// Fails if what is written ahead and not in the file yet is missing from the copy, if anybody else
// may read it, or if files are left beside it.
it("kept before a step is taken: whole, and its owner's", async (t) => {
  const r = rig(t);
  const s = r.store("one");
  t.after(() => s.close());
  assert.ok(lstatSync(`${r.path}-wal`).size > 0, "some of it is written ahead");
  assert.equal(await r.keep(), true);
  assert.deepEqual(r.said(), [STEPS, "one"]);
  assert.deepEqual(readdirSync(join(r.home, BEFORE_UPGRADE)).sort(), ["about.json", "local.db"]);
  assert.equal(lstatSync(r.kept).mode & 0o777, 0o600);
  assert.equal(lstatSync(join(r.home, BEFORE_UPGRADE)).mode & 0o777, 0o700);
  const local = { from: "0.6.1", to: "9.9.9", at: new Date(T).toISOString() };
  assert.deepEqual(aboutCopies(r.home), { local });
  // A version that writes down which it is.
  s.appendEvent({ ts: new Date(T).toISOString(), type: "process_started", message: "0.7.3" });
  await r.keep();
  assert.equal(aboutCopies(r.home).local?.from, "0.7.3");
});

// Fails if a copy is made where nothing changes its form, of a new store, or of one from a newer
// version, which is refused as it is.
it("only where the form is about to change", async (t) => {
  const r = rig(t);
  assert.equal(await r.keep(), false, "none there");
  assert.ok(!existsSync(r.path), "and none made");
  writeFileSync(r.path, "", { mode: 0o600 });
  assert.equal(await r.keep(), false, "a new one");
  r.store("one").close();
  for (const steps of [STEPS, STEPS - 1])
    assert.equal(await keepBeforeSteps(r.path, "local.db", steps, r.o), false, String(steps));
  assert.ok(!existsSync(join(r.home, BEFORE_UPGRADE)));
});

// Fails if the store goes on to be changed without a copy, if the copy there was is lost for one
// that does not come out, or if how much is missing cannot be told.
it("no room, or it does not come out: nothing changed, and the earlier copy stays", async (t) => {
  const r = rig(t);
  r.store("one").close();
  await r.keep();
  r.store("two").close();
  const about = aboutCopies(r.home);
  const failed = (e: Error) =>
    e instanceof NoRoomError && missingRoom(`batolin: ${e.message}`) === e.missing;
  await assert.rejects(r.keep({ free: () => 10 }), failed);
  assert.equal(missingRoom("another reason"), null);
  const dir = join(r.home, BEFORE_UPGRADE);
  chmodSync(dir, 0o500);
  await assert.rejects(r.keep(), /nothing was changed: the data could not be copied/);
  chmodSync(dir, 0o700);
  assert.deepEqual([r.said(), aboutCopies(r.home)], [[STEPS, "one"], about]);
  assert.deepEqual(readdirSync(dir).sort(), ["about.json", "local.db"], "nothing left behind");
  assert.equal(await r.keep(), true);
  assert.deepEqual(r.said(), [STEPS, "one", "two"], "the newest alone");
});

// Fails if a copy is written where somebody's link points.
it("not through a link", async (t) => {
  const r = rig(t);
  r.store("one").close();
  const elsewhere = join(r.home, "elsewhere");
  mkdirSync(elsewhere, { mode: 0o700 });
  symlinkSync(elsewhere, join(r.home, BEFORE_UPGRADE));
  await assert.rejects(r.keep(), /symbolic link/);
  assert.deepEqual(readdirSync(elsewhere), []);
});

// Fails if a copy is kept for ever, goes too early, or takes the other part's with it.
it("each part for its time", async (t) => {
  const r = rig(t);
  r.store("one").close();
  await r.keep();
  const dir = join(r.home, BEFORE_UPGRADE);
  mkdirSync(join(dir, "hub"), { mode: 0o700 });
  const later = new Date(T + 1000).toISOString();
  const all = { ...aboutCopies(r.home), hub: { from: "0.6.1", to: "9.9.9", at: later } };
  writeFileSync(join(dir, "about.json"), JSON.stringify(all), { mode: 0o600 });
  dropOldCopies(r.home, T + COPY_KEPT_MS - 1);
  assert.deepEqual(readdirSync(dir).sort(), ["about.json", "hub", "local.db"]);
  dropOldCopies(r.home, T + COPY_KEPT_MS);
  assert.deepEqual(readdirSync(dir).sort(), ["about.json", "hub"]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, "about.json"), "utf8"))), ["hub"]);
  dropOldCopies(r.home, T + COPY_KEPT_MS + 1000);
  assert.ok(!existsSync(dir));
  // What somebody deleted is in them: both go at once.
  await r.keep();
  mkdirSync(join(r.home, AFTER_UPGRADE), { mode: 0o700 });
  dropCopies(r.home);
  assert.deepEqual(
    readdirSync(r.home).filter((n) => /upgrade/.test(n)),
    [],
  );
});
