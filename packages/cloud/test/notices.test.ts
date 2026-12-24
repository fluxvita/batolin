// Notices for a user's devices (5.10): numbered per user, given to a device past its cursor, the
// cursor moved only by its acknowledgement, a new device starting after its own device.added,
// polled for pushing, and kept until every device that is not revoked has them (90 days at most).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ControlError } from "@fluxvita/batolin/src/hub/control/errors.ts";
import {
  addNotice,
  NOTICE_KEEP_MS,
  Notices,
  renumberNotices,
} from "@fluxvita/batolin/src/hub/device/notices.ts";
import { openDatabase } from "@fluxvita/batolin/src/sqlite.ts";
import { CONTROL_MIGRATIONS } from "../src/storage.ts";

type T = { after: (fn: () => void | Promise<void>) => void };

/** control.db in a fresh directory: users alice and bob; alice's devices a1, a2; bob's b1. */
function rig(t: T) {
  const dir = mkdtempSync(join(tmpdir(), "bl-notices-"));
  const path = join(dir, "control.db");
  const db = openDatabase(path, { migrations: CONTROL_MIGRATIONS });
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let now = 1_800_000_000_000;
  const clock = () => now;
  for (const u of ["alice", "bob"]) {
    db.prepare("INSERT INTO users (id, created) VALUES (?, 'x')").run(u);
  }
  const device = (id: string, user: string) =>
    db
      .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, 'x')")
      .run(id, user, id);
  device("a1", "alice");
  device("a2", "alice");
  device("b1", "bob");
  const notices = new Notices(db, clock);
  const note = (user: string, event: string) => addNotice(db, user, { event }, now);
  const seqs = (d: string) => notices.noticesFor(d).map((n) => n.seq);
  return {
    db,
    path,
    dir,
    notices,
    note,
    seqs,
    device,
    advance: (ms: number) => (now += ms),
    clock,
  };
}

// Fails if a numbering that has gone on from the first is given a name, or one begun anew has not
// another than before.
test("the numbering's name: none until numbered anew, then another each time", (t) => {
  const r = rig(t);
  assert.equal(r.notices.numbering(), null);
  renumberNotices(r.db);
  const first = r.notices.numbering();
  assert.match(String(first), /^[A-Za-z0-9_-]{22}$/);
  renumberNotices(r.db);
  assert.notEqual(r.notices.numbering(), first);
});

// Fails if seq is not counted per user from 1, a device is not given what it has not
// acknowledged with its fields, or the cursor moves backwards, past the latest notice, or on
// anything but a non-negative integer.
test("seq per user; given past the cursor; acknowledged forward only", (t) => {
  const r = rig(t);
  r.note("alice", "passkey.added");
  r.note("bob", "passkey.reset");
  r.note("alice", "passkey.removed");
  assert.deepEqual(r.notices.noticesFor("a1"), [
    { event: "passkey.added", at: Math.floor(r.clock() / 1000), seq: 1 },
    { event: "passkey.removed", at: Math.floor(r.clock() / 1000), seq: 2 },
  ]);
  assert.deepEqual(r.seqs("b1"), [1], "bob's own numbering");
  r.notices.acknowledge("a1", 1);
  assert.deepEqual(r.seqs("a1"), [2]);
  assert.deepEqual(r.seqs("a2"), [1, 2], "each device its own cursor");
  r.notices.acknowledge("a1", 0);
  assert.deepEqual(r.seqs("a1"), [2], "never backwards");
  // Past the latest: cut to it (5.10 does not say otherwise), so a later notice is still given.
  r.notices.acknowledge("a1", 99);
  assert.deepEqual(r.seqs("a1"), []);
  r.note("alice", "passkey.added");
  assert.deepEqual(r.seqs("a1"), [3], "not swallowed by an acknowledgement ahead of it");
  for (const bad of [-1, 1.5, "2", null, Number.NaN]) {
    assert.throws(
      () => r.notices.acknowledge("a1", bad),
      (err: unknown) => err instanceof ControlError && err.code === "bad_request",
      String(bad),
    );
  }
  assert.deepEqual(r.notices.noticesFor("nope"), [], "no such device: nothing");
});

// Fails if a newly registered device is given notices from before it, or its own device.added
// (written in the registration's transaction just before its cursor starts), or if another
// device is not given that device.added.
test("a new device starts after its own device.added", (t) => {
  const r = rig(t);
  r.note("alice", "passkey.added");
  r.db.exec("BEGIN IMMEDIATE");
  r.device("a3", "alice");
  addNotice(
    r.db,
    "alice",
    { event: "device.added", device_name: "a3", method: "device_code" },
    r.clock(),
  );
  r.notices.startCursor("a3");
  r.db.exec("COMMIT");
  assert.deepEqual(r.seqs("a3"), [], "nothing from before it, nor its own");
  assert.deepEqual(
    r.notices.noticesFor("a1").map((n) => n.event),
    ["passkey.added", "device.added"],
  );
  r.note("alice", "passkey.removed");
  assert.deepEqual(r.seqs("a3"), [3], "what comes after it");
  // Started again on a device that has a cursor: it never moves back.
  r.db.prepare("UPDATE device_notice_cursors SET delivered_to = 99 WHERE device = 'a3'").run();
  r.notices.startCursor("a3");
  const cursor = r.db
    .prepare("SELECT delivered_to FROM device_notice_cursors WHERE device = 'a3'")
    .get() as { delivered_to: number };
  assert.equal(cursor.delivered_to, 99, "not moved back");
});

// Fails if polling does not give every user's notices in order once each, with their user and
// where to go on from.
test("polled for pushing: in order, each once, with its user", (t) => {
  const r = rig(t);
  const start = r.notices.latest();
  r.note("alice", "passkey.added");
  r.note("bob", "passkey.reset");
  const first = r.notices.pollNotices(start);
  assert.deepEqual(
    first.notices.map((n) => [n.user, n.notice.event, n.notice.seq]),
    [
      ["alice", "passkey.added", 1],
      ["bob", "passkey.reset", 1],
    ],
  );
  assert.deepEqual(r.notices.pollNotices(first.next).notices, [], "each once");
  assert.equal(r.notices.pollNotices(first.next).next, first.next);
  r.note("alice", "passkey.removed");
  assert.deepEqual(
    r.notices.pollNotices(first.next).notices.map((n) => n.notice.seq),
    [2],
  );
  assert.equal(r.notices.latest(), r.notices.pollNotices(first.next).next);
});

// Fails if a notice goes before every device of its user that is not revoked has acknowledged
// it, if a revoked device holds it, or if one is kept past 90 days, even by a device long
// offline that would hold it for ever.
test("kept until every device that is not revoked has it, 90 days at most", (t) => {
  const r = rig(t);
  r.note("alice", "passkey.added");
  r.note("alice", "passkey.removed");
  const kept = () =>
    (
      r.db.prepare("SELECT seq FROM user_notices WHERE user_id = 'alice' ORDER BY seq").all() as {
        seq: number;
      }[]
    ).map((x) => x.seq);
  r.notices.acknowledge("a1", 2);
  r.notices.purge();
  assert.deepEqual(kept(), [1, 2], "a2 has not acknowledged (no cursor yet)");
  r.notices.acknowledge("a2", 1);
  r.notices.purge();
  assert.deepEqual(kept(), [2], "both have the first");
  // A revoked device holds nothing back.
  r.device("a3", "alice");
  r.notices.purge();
  assert.deepEqual(kept(), [2], "a3, not revoked, holds it");
  r.db.prepare("UPDATE devices SET revoked_at = 'x' WHERE id = 'a3'").run();
  r.notices.acknowledge("a2", 2);
  r.notices.purge();
  assert.deepEqual(kept(), [], "a3 revoked: everyone else has them");
  // A device offline for good holds them, but 90 days at most.
  r.note("alice", "passkey.added");
  r.notices.acknowledge("a1", 3);
  r.advance(NOTICE_KEEP_MS - 1);
  r.notices.purge();
  assert.deepEqual(kept(), [3], "a2 has not acknowledged it");
  r.advance(1);
  r.notices.purge();
  assert.deepEqual(kept(), [], "90 days");
  // All purged: the next is numbered on, not from 1 again (a1 has acknowledged 3 already).
  r.note("alice", "passkey.removed");
  assert.deepEqual(r.seqs("a1"), [4], "numbered on after a purge");
  // A user with no device keeps them until then too.
  r.db.prepare("INSERT INTO users (id, created) VALUES ('carol', 'x')").run();
  r.note("carol", "passkey.reset");
  r.notices.purge();
  assert.equal(
    r.notices.pollNotices(0).notices.some((n) => n.user === "carol"),
    true,
  );
});

// Fails if two writers on two processes take the same seq for a user, leave a gap, or meet any
// error but SQLite's "database is locked". That one is SQLite's answer when the other process
// has held the write lock for the whole busy timeout (5 s): it waits by sleeping and trying again,
// with no queue, so a writer committing back to back for that long starves the other (on a loaded
// machine 200 commits of ~4 ms each can last that long). It is counted, never retried; the
// property under test is the numbering, and that both processes did write.
test("seq under the write lock: two processes, no repeat, no gap", async (t) => {
  const r = rig(t);
  const sqlite = new URL("../../local/src/sqlite.ts", import.meta.url).href;
  const storage = new URL("../src/storage.ts", import.meta.url).href;
  const notices = import.meta.resolve("@fluxvita/batolin/src/hub/device/notices.ts");
  const script = `
    import { openDatabase } from ${JSON.stringify(sqlite)};
    import { CONTROL_MIGRATIONS } from ${JSON.stringify(storage)};
    import { addNotice } from ${JSON.stringify(notices)};
    const db = openDatabase(${JSON.stringify(r.path)}, { migrations: CONTROL_MIGRATIONS });
    process.stdout.write("ready\\n");
    const pause = new Int32Array(new SharedArrayBuffer(4));
    let wrote = 0;
    let locked = 0;
    for (let i = 0; i < 200; i++) {
      try {
        addNotice(db, "alice", { event: "child" }, Date.now());
        wrote++;
      } catch (err) {
        if (!/database is locked/.test(String(err))) throw err;
        locked++;
      }
      // A pause between writes, as real writers have, so the other gets the lock most times.
      Atomics.wait(pause, 0, 0, 1);
    }
    db.close();
    process.stdout.write(JSON.stringify({ wrote, locked }) + "\\n");
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    child.kill("SIGKILL");
  });
  let stdout = "";
  let stderr = "";
  child.stderr.on("data", (c) => {
    stderr += c;
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (c) => {
      stdout += c;
      if (stdout.includes("ready")) resolve();
    });
    child.once("exit", () => reject(new Error(`the child exited early: ${stderr}`)));
  });
  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
  let wrote = 0;
  let locked = 0;
  for (let i = 0; i < 200; i++) {
    try {
      addNotice(r.db, "alice", { event: "parent" }, r.clock());
      wrote++;
    } catch (err) {
      if (!/database is locked/.test(String(err))) throw err;
      locked++;
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.equal(await exited, 0, stderr);
  const theirs = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}") as {
    wrote: number;
    locked: number;
  };
  assert.ok(wrote > 0 && theirs.wrote > 0, "both processes wrote");
  const total = wrote + theirs.wrote;
  const rows = r.db
    .prepare("SELECT seq FROM user_notices WHERE user_id = 'alice' ORDER BY seq")
    .all() as { seq: number }[];
  assert.deepEqual(
    rows.map((x) => x.seq),
    Array.from({ length: total }, (_, i) => i + 1),
    `1 to ${total}, none twice, none missing (locked: ${locked} here, ${theirs.locked} there)`,
  );
});

// Fails if notices recorded before seq existed are not numbered per user in the order they were
// recorded when control.db is migrated.
test("migrated: earlier notices numbered per user in their order", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-notices-mig-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "control.db");
  const index = CONTROL_MIGRATIONS.findIndex((m) => m.includes("ADD COLUMN seq"));
  assert.ok(index > 0);
  let db: DatabaseSync = openDatabase(path, { migrations: CONTROL_MIGRATIONS.slice(0, index) });
  for (const u of ["alice", "bob"])
    db.prepare("INSERT INTO users (id, created) VALUES (?, 'x')").run(u);
  const earlier: [string, string][] = [
    ["alice", "a"],
    ["bob", "b"],
    ["alice", "c"],
    ["alice", "d"],
    ["bob", "e"],
  ];
  for (const [u, e] of earlier) {
    db.prepare("INSERT INTO user_notices (user_id, event, at) VALUES (?, ?, 0)").run(
      u,
      JSON.stringify({ event: e }),
    );
  }
  db.close();
  db = openDatabase(path, { migrations: CONTROL_MIGRATIONS });
  t.after(() => db.close());
  const rows = db.prepare("SELECT user_id, seq, event FROM user_notices ORDER BY id").all() as {
    user_id: string;
    seq: number;
    event: string;
  }[];
  assert.deepEqual(
    rows.map((x) => [x.user_id, x.seq, JSON.parse(x.event).event]),
    [
      ["alice", 1, "a"],
      ["bob", 1, "b"],
      ["alice", 2, "c"],
      ["alice", 3, "d"],
      ["bob", 2, "e"],
    ],
  );
  addNotice(db, "alice", { event: "next" }, 0);
  assert.equal(
    (
      db.prepare("SELECT max(seq) AS s FROM user_notices WHERE user_id = 'alice'").get() as {
        s: number;
      }
    ).s,
    4,
  );
});

// Fails if one stored notice that cannot be read holds up the others (given at hello, or pushed)
// instead of being skipped and logged, or keeps polling from moving past it.
test("a notice that cannot be read: skipped and logged, the rest given", (t) => {
  const r = rig(t);
  const logs: string[] = [];
  const notices = new Notices(r.db, r.clock, (line) => logs.push(line));
  r.note("alice", "passkey.added");
  r.note("alice", "passkey.removed");
  r.db.prepare("UPDATE user_notices SET event = '{nope' WHERE seq = 1").run();
  assert.deepEqual(
    notices.noticesFor("a1").map((n) => n.seq),
    [2],
  );
  const polled = notices.pollNotices(0);
  assert.deepEqual(
    polled.notices.map((p) => p.notice.seq),
    [2],
  );
  assert.equal(polled.next, notices.latest(), "polling moves past it");
  assert.ok(logs.some((l) => l.includes("notice 1")));
});
