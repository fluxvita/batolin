// The launcher's records in the local store (specification 4.8): the migration, the seat state,
// the restart window, the hour of starts, and what pruning keeps.

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { BACKOFF, HOUR_MS } from "../src/launcher/plan.ts";
import { LAUNCHER_INDEX, MIGRATIONS } from "../src/local/store/schema.ts";
import { Store } from "../src/local/store/store.ts";
import { removeTree } from "./helpers.ts";

const T = Date.parse("2026-12-02T10:00:00.000Z");

function scratch(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blr-")));
  t.after(() => removeTree(dir));
  return dir;
}

function open(t: TestContext): Store {
  const store = Store.open(join(scratch(t), "local.db"));
  t.after(() => store.close());
  return store;
}

const launch = (id: string, seat: string, requested: number) => ({
  launch: id,
  line: "default",
  seat,
  kind: "claude-code",
  mode: "fresh" as const,
  resumeSession: null,
  start: "fp",
  requested,
  firstLaunch: id,
});

// Fails if the migration does not apply over a store as it was before it, or loses its data.
test("the migration applies over the store as it was before it, keeping its data", (t) => {
  const path = join(scratch(t), "local.db");
  const raw = new DatabaseSync(path);
  for (const m of MIGRATIONS.slice(0, LAUNCHER_INDEX)) raw.exec(m);
  raw.exec(`PRAGMA user_version = ${LAUNCHER_INDEX}`);
  raw
    .prepare("INSERT INTO events (ts, type, line, seat, reason) VALUES (?, ?, ?, ?, ?)")
    .run("2026-12-01T00:00:00.000Z", "state", "default", "dev", "idle");
  raw.close();
  chmodSync(path, 0o600);
  const store = Store.open(path);
  t.after(() => store.close());
  assert.equal(store.events().length, 1);
  store.launcher.updateSeat("default", "dev", { paused: true });
  assert.equal(store.launcher.seat("default", "dev").paused, true);
});

// Fails if a field of the seat state is lost on a round trip, or an update clobbers the others.
test("seat state: defaults, round trip, partial updates", (t) => {
  const r = open(t).launcher;
  assert.deepEqual(r.seat("default", "dev"), {
    paused: false,
    failed: null,
    failedAt: null,
    lastSession: null,
    lastLaunchStart: null,
    resumeFailed: null,
    lastExit: null,
    startFailed: null,
  });
  r.updateSeat("default", "dev", {
    failed: { code: "requires_missing", path: "/x" },
    failedAt: T,
    lastSession: { session_id: "s-1", start: "fp", first_launch: "L1" },
    lastLaunchStart: "fp2",
    resumeFailed: "s-0",
    lastExit: { at: T, abnormal: false },
    startFailed: { at: T, reason: "spawn_failed", message: "claude: not found" },
  });
  r.updateSeat("default", "dev", { paused: true });
  assert.deepEqual(r.seat("default", "dev"), {
    paused: true,
    failed: { code: "requires_missing", path: "/x" },
    failedAt: T,
    lastSession: { session_id: "s-1", start: "fp", first_launch: "L1" },
    lastLaunchStart: "fp2",
    resumeFailed: "s-0",
    lastExit: { at: T, abnormal: false },
    startFailed: { at: T, reason: "spawn_failed", message: "claude: not found" },
  });
  assert.equal(r.seat("default", "other").paused, false, "per seat");
});

// Fails if restarts outside the window are counted, or kept forever.
test("restarts: only those inside the window count", (t) => {
  const r = open(t).launcher;
  r.addRestart("default", "dev", T - BACKOFF.windowMs);
  r.addRestart("default", "dev", T - 1);
  r.addRestart("default", "ops", T - 1);
  assert.deepEqual(r.restarts("default", "dev", T), [T - 1]);
  r.addRestart("default", "dev", T);
  assert.deepEqual(r.restarts("default", "dev", T - BACKOFF.windowMs + 1), [T - 1, T]);
  r.clearRestarts("default", "dev");
  assert.deepEqual(r.restarts("default", "dev", T), []);
  assert.deepEqual(r.restarts("default", "ops", T), [T - 1]);
});

// Fails if the hour of starts counts old launches, or pruning drops a running launch, a
// pending one, or a seat's latest (needed to recognise our instances and resume sessions).
test("launches: the starts of the last hour; pruning keeps running, pending and each seat's latest", (t) => {
  const r = open(t).launcher;
  const old = T - HOUR_MS - 1;
  r.addLaunch(launch("done", "dev", old - 2));
  r.settle("done", "started", old - 1, { instance: "1.1", sessionId: "s-1" });
  r.markExited("done", old);
  r.addLaunch(launch("failed", "dev", old));
  r.settle("failed", "timeout", old);
  r.addLaunch(launch("latest", "dev", old + 1));
  r.settle("latest", "failed", old + 1);
  r.addLaunch(launch("running", "ops", old - 5));
  r.settle("running", "started", old - 4, { instance: "1.2", sessionId: "s-2" });
  r.addLaunch(launch("ops-later", "ops", old - 3));
  r.settle("ops-later", "failed", old - 3);
  r.addLaunch(launch("pending", "qa", old - 3));
  r.addLaunch(launch("recent", "qa", T - 10));
  assert.deepEqual(r.startsSince(T), [T - 10]);
  r.prune(T);
  for (const id of ["done", "failed"]) assert.equal(r.launch(id), null, id);
  for (const id of ["latest", "running", "ops-later", "pending", "recent"])
    assert.ok(r.launch(id), id);
  assert.deepEqual(
    r.active().map((l) => l.launch),
    ["running", "pending", "recent"],
  );
  assert.equal(r.running("default", "ops", "1.2")?.launch, "running");
  r.markStopping("running");
  assert.equal(r.launch("running")?.stoppedByUs, true);
});

// Fails if a session that may still be resumed (its resume failed too: it may be resumed later,
// or still be running), a pending or running launch, or a seat's latest launch that timed out
// loses its settings file, or one that will not be resumed keeps it: the last session of a seat
// no longer declared; a failed launch; a timed-out launch that is no longer its seat's latest;
// an exited one.
test("live first launches: whose sessions' settings files are kept (4.11)", (t) => {
  const r = open(t).launcher;
  const declared = (_line: string, seat: string) => seat !== "gone";
  r.updateSeat("default", "dev", {
    lastSession: { session_id: "s-1", start: "fp", first_launch: "F1" },
  });
  r.updateSeat("default", "gone", {
    lastSession: { session_id: "s-2", start: "fp", first_launch: "F2" },
  });
  r.updateSeat("default", "broken", {
    lastSession: { session_id: "s-3", start: "fp", first_launch: "F3" },
    resumeFailed: "s-3",
  });
  r.addLaunch(launch("pending", "a", T));
  r.addLaunch(launch("running", "b", T));
  r.settle("running", "started", T, { instance: "1.1", sessionId: "s-4" });
  r.addLaunch(launch("exited", "c", T));
  r.settle("exited", "started", T, { instance: "1.2", sessionId: "s-5" });
  r.markExited("exited", T);
  r.addLaunch(launch("failed", "d", T));
  r.settle("failed", "failed", T);
  r.addLaunch(launch("timed-out-old", "e", T));
  r.settle("timed-out-old", "timeout", T);
  r.addLaunch(launch("later", "e", T + 1));
  r.settle("later", "failed", T + 1);
  r.addLaunch(launch("timed-out", "f", T));
  r.settle("timed-out", "timeout", T);
  r.addLaunch({
    ...launch("resumed", "g", T),
    mode: "resume",
    resumeSession: "s-6",
    firstLaunch: "G1",
  });
  assert.deepEqual([...r.liveFirstLaunches(declared)].sort(), [
    "F1",
    "F3",
    "G1",
    "pending",
    "running",
    "timed-out",
  ]);
});
