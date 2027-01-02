import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { collectNewLiveSeatAlerts } from "../src/ui/page/app.js";
import { evaluateLiveNudges } from "../src/ui/page/notify.js";

describe("batolin ui: #1315 live alert promotion during backfill and seeding", () => {
  it("emits live post-synced alerts even while backfill or message fetches are still draining, while still absorbing non-live baseline alerts", () => {
    const seenKeys = new Set<string>();
    const baselineAlert = { key: "quota:pm" };
    const liveBlocker = { key: "seat:api:permission:Approve deploy command" };
    const liveAlertKeys = new Set<string>([liveBlocker.key]);

    // Case 1: backfill still running (backfillDone=false, inFlightCount=3) when live blocker arrives
    const duringBackfill = evaluateLiveNudges({
      seeded: false,
      backfillDone: false,
      inFlightCount: 3,
      queueLength: 2,
      seenKeys,
      liveAlertKeys,
      lineActivatedAt: Date.now(),
      alerts: [baselineAlert, liveBlocker],
      doneThreads: [],
    });
    assert.equal(duringBackfill.nextSeeded, false, "line stays unseeded while backfill runs");
    assert.deepEqual(
      duringBackfill.freshAlerts,
      [liveBlocker],
      "live blocker must be emitted immediately instead of absorbed during backfill",
    );
    assert.equal(
      seenKeys.has(baselineAlert.key),
      true,
      "baseline alert is still silently absorbed",
    );
    assert.equal(seenKeys.has(liveBlocker.key), true, "emitted live blocker is marked seen");

    // Subsequent frame after backfill completes must NOT emit the same live blocker a second time
    const afterBackfill = evaluateLiveNudges({
      seeded: false,
      backfillDone: true,
      inFlightCount: 0,
      queueLength: 0,
      seenKeys,
      liveAlertKeys: new Set<string>(),
      lineActivatedAt: Date.now(),
      alerts: [baselineAlert, liveBlocker],
      doneThreads: [],
    });
    assert.equal(afterBackfill.nextSeeded, true);
    assert.deepEqual(afterBackfill.freshAlerts, []);

    // Case 2: live blocker arrives in the rAF gap right after backfillDone=true before first seeded frame
    const seenGap = new Set<string>();
    const gapEval = evaluateLiveNudges({
      seeded: false,
      backfillDone: true,
      inFlightCount: 0,
      queueLength: 0,
      seenKeys: seenGap,
      liveAlertKeys: new Set([liveBlocker.key]),
      lineActivatedAt: Date.now(),
      alerts: [baselineAlert, liveBlocker],
      doneThreads: [],
    });
    assert.equal(gapEval.nextSeeded, true);
    assert.deepEqual(gapEval.freshAlerts, [liveBlocker]);
  });

  it("collectNewLiveSeatAlerts reports only newly introduced own-seat alerts and ignores duplicates or foreign seats", () => {
    const opts = { localDevice: "alice-laptop", me: "alice" };
    const idleApi = {
      seat: "api",
      user: "alice",
      state: "idle",
      instance: "2.1",
      device_name: "alice-desktop",
      remote_reason: null,
    };
    const blockedApi = {
      ...idleApi,
      state: "blocked",
      waiting_for: "Approve deploy command",
      signals: {
        question: {
          kind: "permission",
          text: "Approve deploy command",
          since: "2026-12-30T02:00:00Z",
        },
      },
    };

    // Transition idle -> blocked produces exact new attention item
    const fresh = collectNewLiveSeatAlerts(idleApi, blockedApi, opts);
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0]?.key, "seat:api:permission:Approve deploy command");

    // Repeated heartbeat with same blocker produces zero new alerts
    const dup = collectNewLiveSeatAlerts(blockedApi, { ...blockedApi }, opts);
    assert.deepEqual(dup, []);

    // Transition to a different question produces the new key
    const nextQ = {
      ...blockedApi,
      waiting_for: "Confirm rollback",
      signals: {
        question: {
          kind: "permission",
          text: "Confirm rollback",
          since: "2026-12-30T02:05:00Z",
        },
      },
    };
    const changed = collectNewLiveSeatAlerts(blockedApi, nextQ, opts);
    assert.equal(changed.length, 1);
    assert.equal(changed[0]?.key, "seat:api:permission:Confirm rollback");

    // Foreign collaborator seat becoming blocked produces zero alerts for this person
    const foreignBlocked = {
      seat: "sam-core",
      user: "lan:sam",
      state: "blocked",
      waiting_for: "Approve Sam command",
      instance: "3.1",
      device_name: null,
      remote_reason: null,
    };
    assert.deepEqual(collectNewLiveSeatAlerts(undefined, foreignBlocked, opts), []);
  });
});
