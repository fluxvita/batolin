// The launcher's planner (specification 4.8), rule by rule.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Action,
  BACKOFF,
  type Current,
  EMPTY_HISTORY,
  type History,
  HOUR_MS,
  type PlanInput,
  plan,
  type SeatInput,
  type SeatSpec,
  startFingerprint,
} from "../src/launcher/plan.ts";
import { digestWith } from "../src/launcher/start-env.ts";

const T = 1_800_000_000_000; // a fixed "now"
const START = "start-v1";

function spec(over: Partial<SeatSpec> = {}): SeatSpec {
  return {
    line: "default",
    name: "dev",
    kind: "claude-code",
    run: "always",
    restart: "transient",
    start: START,
    requires: [],
    ...over,
  };
}

function seat(over: Partial<SeatInput> & { spec?: SeatSpec | null } = {}): SeatInput {
  const s = over.spec === undefined ? spec() : over.spec;
  return {
    line: s?.line ?? "default",
    name: s?.name ?? "dev",
    control: { paused: false, failed: null },
    current: null,
    history: EMPTY_HISTORY,
    wake: false,
    ...over,
    spec: s,
  };
}

function running(over: Partial<Current> = {}): Current {
  return { instance: "1.1", ours: true, phase: "running", start: START, idle: true, ...over };
}

const history = (over: Partial<History>): History => ({ ...EMPTY_HISTORY, ...over });

function run(seats: SeatInput[], over: Partial<PlanInput> = {}) {
  return plan({
    now: T,
    random: () => 0.5,
    seats,
    starts: [],
    limits: { max_instances: 8, starts_per_hour: 30 },
    configInvalid: false,
    rulesInvalid: () => false,
    hostSettingsInvalid: () => false,
    exists: () => true,
    hostReady: () => true,
    ...over,
  });
}

/** The only action of a plan, for one seat. */
function only(seats: SeatInput[], over: Partial<PlanInput> = {}): Action | undefined {
  const p = run(seats, over);
  assert.ok(p.actions.length <= 1, JSON.stringify(p.actions));
  return p.actions[0];
}

const launch = (
  mode: Action & { kind: "launch" } extends { mode: infer M } ? M : never = { kind: "fresh" },
  restart = false,
) => ({
  kind: "launch",
  line: "default",
  seat: "dev",
  mode,
  restart,
});

// ---- run ----

test("run always: no instance and never started → launched afresh", () => {
  assert.deepEqual(only([seat()]), launch());
});

test("run always: an instance running or starting → nothing", () => {
  assert.equal(only([seat({ current: running() })]), undefined);
  assert.equal(only([seat({ current: running({ phase: "starting" }) })]), undefined);
});

test("run manual: never started, and an instance of ours is not stopped", () => {
  assert.equal(only([seat({ spec: spec({ run: "manual", start: null }) })]), undefined);
  assert.equal(only([seat({ spec: spec({ run: "manual" }), current: running() })]), undefined);
  // It ended: not started again.
  assert.equal(
    only([
      seat({
        spec: spec({ run: "manual" }),
        history: history({ lastExit: { at: T - 1, abnormal: true } }),
      }),
    ]),
    undefined,
  );
});

test("run on_message: waits for a wakeable message, also after an exit", () => {
  const s = spec({ run: "on_message" });
  assert.deepEqual(only([seat({ spec: s })]), {
    kind: "report",
    line: "default",
    seat: "dev",
    reason: { code: "waiting_for_message" },
  });
  assert.deepEqual(only([seat({ spec: s, wake: true })]), launch());
  const crashed = history({ lastExit: { at: T - 60_000, abnormal: true } });
  assert.equal(
    only([seat({ spec: s, history: crashed })])?.kind,
    "report",
    "no immediate restart after an abnormal exit",
  );
  assert.deepEqual(
    only([seat({ spec: s, history: crashed, wake: true })]),
    launch({ kind: "fresh" }, true),
    "a wake after a crash is a restart, under backoff",
  );
  // temporary does not stop a wakeable message from starting it.
  const temp = spec({ run: "on_message", restart: "temporary" });
  assert.deepEqual(
    only([
      seat({
        spec: temp,
        wake: true,
        history: history({ lastExit: { at: T - 60_000, abnormal: false } }),
      }),
    ]),
    launch(),
  );
});

// ---- restart ----

test("restart after an exit, run always: permanent, transient, temporary × normal, abnormal", () => {
  const exit = (abnormal: boolean) => history({ lastExit: { at: T - 60_000, abnormal } });
  const cases: [SeatSpec["restart"], boolean, Action | undefined][] = [
    ["permanent", false, launch({ kind: "fresh" }, true) as Action],
    ["permanent", true, launch({ kind: "fresh" }, true) as Action],
    ["transient", false, undefined],
    ["transient", true, launch({ kind: "fresh" }, true) as Action],
    ["temporary", false, undefined],
    ["temporary", true, undefined],
  ];
  for (const [restart, abnormal, expected] of cases) {
    assert.deepEqual(
      only([seat({ spec: spec({ restart }), history: exit(abnormal) })]),
      expected,
      `${restart} ${abnormal}`,
    );
  }
});

test("backoff: 1 s, doubling per restart in the window, from the exit; next_at says when", () => {
  const exitAt = T - 500;
  const p = run([seat({ history: history({ lastExit: { at: exitAt, abnormal: true } }) })]);
  assert.deepEqual(p.actions, [
    {
      kind: "report",
      line: "default",
      seat: "dev",
      reason: { code: "backoff", until: exitAt + 1_000, restarts: 0 },
    },
  ]);
  assert.equal(p.next_at, exitAt + 1_000);
  assert.deepEqual(
    only([seat({ history: history({ lastExit: { at: T - 1_000, abnormal: true } }) })]),
    launch({ kind: "fresh" }, true),
  );
  // Two restarts in the window: 4 s.
  const two = history({
    lastExit: { at: T - 3_000, abnormal: true },
    restarts: [T - 60_000, T - 30_000],
  });
  assert.deepEqual(only([seat({ history: two })]), {
    kind: "report",
    line: "default",
    seat: "dev",
    reason: { code: "backoff", until: T + 1_000, restarts: 2 },
  });
  // Restarts older than the window do not count.
  const old = history({
    lastExit: { at: T - 1_000, abnormal: true },
    restarts: [T - BACKOFF.windowMs - 1, T - BACKOFF.windowMs - 2],
  });
  assert.deepEqual(only([seat({ history: old })]), launch({ kind: "fresh" }, true));
  assert.equal(BACKOFF.maxMs, 5 * 60_000);
});

test("more than 5 restarts in 10 minutes: failed", () => {
  const five = history({
    lastExit: { at: T - 60_000, abnormal: true },
    restarts: [1, 2, 3, 4, 5].map((i) => T - i * 60_000),
  });
  assert.deepEqual(only([seat({ history: five })]), {
    kind: "mark_failed",
    line: "default",
    seat: "dev",
    reason: { code: "too_many_restarts", restarts: 5, window_ms: BACKOFF.windowMs },
  });
  // With why, when the last of them was a launch that failed; so too while it backs off.
  const startFailed = { at: T - 60_000, reason: "not_started", message: "no such file" };
  const { reason } = only([seat({ history: { ...five, startFailed } })]) as { reason: object };
  assert.deepEqual(reason, {
    ...{ code: "too_many_restarts", restarts: 5, window_ms: BACKOFF.windowMs },
    ...startFailed,
  });
  const lastExit = { at: T - 500, abnormal: true };
  assert.deepEqual(
    (only([seat({ history: history({ lastExit, startFailed }) })]) as { reason: object }).reason,
    { code: "backoff", until: T + 500, restarts: 0, ...startFailed },
  );
  const fourInWindow = history({
    lastExit: { at: T - 60_000, abnormal: true },
    restarts: [T - 11 * 60_000, ...[1, 2, 3, 4].map((i) => T - i * 60_000)],
  });
  assert.equal(only([seat({ history: fourInWindow })])?.kind, "launch");
});

// ---- the seat's control, the files ----

test("failed stays failed; paused is reported; invalid configuration or rules start nothing", () => {
  assert.equal(
    only([seat({ control: { paused: false, failed: { code: "requires_missing", path: "/x" } } })]),
    undefined,
  );
  assert.deepEqual(
    only([seat({ control: { paused: true, failed: null } })])?.kind === "report" &&
      only([seat({ control: { paused: true, failed: null } })]),
    {
      kind: "report",
      line: "default",
      seat: "dev",
      reason: { code: "paused" },
    },
  );
  assert.deepEqual((only([seat()], { configInvalid: true }) as { reason: unknown }).reason, {
    code: "config_invalid",
  });
  const ops = seat({ spec: spec({ line: "ops" }) });
  const p = run([seat(), ops], { rulesInvalid: (l) => l === "ops" });
  assert.deepEqual(
    p.actions.map((a) => [a.kind, a.line]),
    [
      ["report", "ops"],
      ["launch", "default"],
    ],
  );
});

test("requires: a missing path fails the seat and says which", () => {
  const s = spec({ requires: ["/srv/app/.git", "/srv/app/missing"] });
  assert.deepEqual(only([seat({ spec: s })], { exists: (p) => p !== "/srv/app/missing" }), {
    kind: "mark_failed",
    line: "default",
    seat: "dev",
    reason: { code: "requires_missing", path: "/srv/app/missing" },
  });
  assert.equal(only([seat({ spec: s })])?.kind, "launch");
});

// ---- the shared limits ----

test("max_instances: instances no seat holds (detached by a rebind) count too", () => {
  const others = Array.from({ length: 7 }, (_, i) =>
    seat({ spec: spec({ name: `s${i}` }), current: running({ instance: `1.${i}` }) }),
  );
  assert.deepEqual(only([...others, seat()], { others: 1 }), {
    kind: "report",
    line: "default",
    seat: "dev",
    reason: { code: "limit_instances", max: 8 },
  });
  assert.equal(only([...others, seat()])?.kind, "launch", "without it, room for one");
});

test("max_running: a wildcard seat's seats running at once (4.8); another's not counted", () => {
  const group = { key: "default\u0000dev", prefix: "dev", max: 2 };
  const other = { key: "default\u0000qa", prefix: "qa", max: 2 };
  const busy = [0, 1].map((i) =>
    seat({ spec: spec({ name: `dev00${i}`, group }), current: running({ instance: `1.${i}` }) }),
  );
  const waiting = seat({ spec: spec({ name: "dev009", group }) });
  assert.deepEqual(only([...busy, waiting]), {
    kind: "report",
    line: "default",
    seat: "dev009",
    reason: { code: "limit_running", prefix: "dev", max: 2 },
  });
  // Another wildcard seat's, or a plain seat: not held by it.
  assert.equal(
    only([...busy, seat({ spec: spec({ name: "qa1", group: other }) })])?.kind,
    "launch",
  );
  assert.equal(only([...busy, seat({ spec: spec({ name: "plain" }) })])?.kind, "launch");
  // Two waiting with room for one: one launched, the other reported.
  const p = run([busy[0] as SeatInput, waiting, seat({ spec: spec({ name: "dev010", group }) })]);
  assert.deepEqual(p.actions.map((a) => a.kind).sort(), ["launch", "report"]);
});

test("max_instances: no start while that many run; reported, not counted in backoff", () => {
  const others = Array.from({ length: 8 }, (_, i) =>
    seat({ spec: spec({ name: `s${i}` }), current: running({ instance: `1.${i}` }) }),
  );
  const p = run([
    ...others,
    seat({ history: history({ lastExit: { at: T - 60_000, abnormal: true } }) }),
  ]);
  assert.deepEqual(p.actions, [
    { kind: "report", line: "default", seat: "dev", reason: { code: "limit_instances", max: 8 } },
  ]);
});

// Fails if a per_batch instance (a conversation run one batch per process, 4.8) counts towards
// max_instances while idle, between batches, when nothing of it runs; or does not count while a
// batch runs (not idle) or while it is starting; or a resident instance stops counting when idle.
test("max_instances: a per_batch instance counts only while a batch runs", () => {
  const eight = (over: Partial<Current>) =>
    Array.from({ length: 8 }, (_, i) =>
      seat({ spec: spec({ name: `s${i}` }), current: running({ instance: `1.${i}`, ...over }) }),
    );
  const waiting = seat({ history: history({ lastExit: { at: T - 60_000, abnormal: true } }) });
  const limited = {
    kind: "report",
    line: "default",
    seat: "dev",
    reason: { code: "limit_instances", max: 8 },
  };
  // Between batches: none of them runs, so there is room.
  assert.equal(run([...eight({ perBatch: true, idle: true }), waiting]).actions[0]?.kind, "launch");
  // A batch running, or a launch out: they count.
  assert.deepEqual(run([...eight({ perBatch: true, idle: false }), waiting]).actions, [limited]);
  assert.deepEqual(
    run([...eight({ perBatch: true, idle: true, phase: "starting" }), waiting]).actions,
    [limited],
  );
  // Resident instances count whether idle or not, as before.
  assert.deepEqual(run([...eight({ idle: true }), waiting]).actions, [limited]);
});

test("starts_per_hour: counted over the last hour, resumes included; next_at when one ages out", () => {
  const starts = Array.from({ length: 30 }, (_, i) => T - HOUR_MS + 1_000 + i);
  const p = run([seat()], { starts });
  assert.deepEqual(p.actions, [
    {
      kind: "report",
      line: "default",
      seat: "dev",
      reason: { code: "limit_starts_per_hour", max: 30, next_at: (starts[0] as number) + HOUR_MS },
    },
  ]);
  assert.equal(p.next_at, (starts[0] as number) + HOUR_MS);
  assert.equal(
    only([seat()], { starts: starts.map((t) => t - 2_000) })?.kind,
    "launch",
    "an hour old: no longer counted",
  );
});

test("the limits hold across one plan, and the random order decides who gets the slot", () => {
  const a = seat({ spec: spec({ name: "a" }) });
  const b = seat({ spec: spec({ name: "b" }) });
  const limits = { max_instances: 1, starts_per_hour: 30 };
  const draws = (xs: number[]) => {
    let i = 0;
    return () => xs[i++] ?? 0;
  };
  const first = run([a, b], { limits, random: draws([0.1, 0.9]) });
  assert.deepEqual(
    first.actions.map((x) => [x.kind, x.seat]),
    [
      ["launch", "a"],
      ["report", "b"],
    ],
  );
  const second = run([a, b], { limits, random: draws([0.9, 0.1]) });
  assert.deepEqual(
    second.actions.map((x) => [x.kind, x.seat]),
    [
      ["launch", "b"],
      ["report", "a"],
    ],
  );
  const hourly = run([a, b], { limits: { max_instances: 8, starts_per_hour: 1 } });
  assert.deepEqual(hourly.actions.map((x) => x.kind).sort(), ["launch", "report"]);
});

// ---- resume ----

test("resume the last session when the start is unchanged; afresh if it changed or the resume failed", () => {
  const last = { session_id: "37e39487-0594-427d-901d-fde89620dd6d", start: START };
  const exit = { at: T - 60_000, abnormal: false };
  const permanent = spec({ restart: "permanent" });
  assert.deepEqual(
    only([seat({ spec: permanent, history: history({ lastSession: last, lastExit: exit }) })]),
    launch({ kind: "resume", session_id: last.session_id }, true),
  );
  assert.deepEqual(
    only([
      seat({
        spec: spec({ restart: "permanent", start: "start-v2" }),
        history: history({ lastSession: last, lastExit: exit }),
      }),
    ]),
    launch(),
  );
  assert.deepEqual(
    only([
      seat({
        spec: permanent,
        history: history({ lastSession: last, lastExit: exit, resumeFailed: last.session_id }),
      }),
    ]),
    launch({ kind: "fresh" }, true),
  );
  // A resume after an abnormal exit is a restart.
  assert.deepEqual(
    only([
      seat({
        history: history({ lastSession: last, lastExit: { at: T - 60_000, abnormal: true } }),
      }),
    ]),
    launch({ kind: "resume", session_id: last.session_id }, true),
  );
  // A session recorded without its first launch (before it was kept) starts afresh: a resume
  // would not reach it with its credential (4.11).
  assert.deepEqual(
    only([
      seat({
        spec: permanent,
        history: history({ lastSession: { ...last, first_launch: null }, lastExit: exit }),
      }),
    ]),
    launch({ kind: "fresh" }, true),
  );
});

// ---- running instances ----

test("start changed while ours runs: reported, takes effect at the next start; not for others", () => {
  assert.deepEqual(only([seat({ spec: spec({ start: "start-v2" }), current: running() })]), {
    kind: "report",
    line: "default",
    seat: "dev",
    reason: { code: "start_changed" },
  });
  assert.equal(
    only([
      seat({ spec: spec({ start: "start-v2" }), current: running({ ours: false, start: null }) }),
    ]),
    undefined,
  );
});

test("no longer declared: ours is stopped once idle; someone else's never", () => {
  assert.deepEqual(only([seat({ spec: null, current: running() })]), {
    kind: "stop",
    line: "default",
    seat: "dev",
    instance: "1.1",
    reason: { code: "not_declared" },
  });
  assert.deepEqual(
    (only([seat({ spec: null, current: running({ idle: false }) })]) as { reason: unknown }).reason,
    { code: "stop_when_idle" },
  );
  assert.equal(only([seat({ spec: null, current: running({ phase: "starting" }) })]), undefined);
  assert.deepEqual(
    (only([seat({ spec: null, current: running({ ours: false }) })]) as { reason: unknown }).reason,
    { code: "not_ours" },
  );
});

test("nothing waits: next_at is null; several waits: the earliest", () => {
  assert.equal(run([seat({ current: running() })]).next_at, null);
  const a = seat({
    spec: spec({ name: "a" }),
    history: history({ lastExit: { at: T - 100, abnormal: true } }),
  });
  const b = seat({
    spec: spec({ name: "b" }),
    history: history({ lastExit: { at: T - 900, abnormal: true } }),
  });
  assert.equal(run([a, b]).next_at, T - 900 + 1_000);
});

// ---- the fingerprint ----

test("the start fingerprint: kind and the declared fields; env and env_pass in any order", () => {
  const digest = digestWith(new Uint8Array(32));
  const base = {
    argv: ["claude"],
    cwd: "/srv",
    permission_mode: "auto",
    prompt: "p",
    env: { A: "1", B: "2" },
    env_pass: ["X", "Y"],
    requires: [],
  };
  const fp = startFingerprint("claude-code", base, digest);
  assert.equal(
    startFingerprint(
      "claude-code",
      { ...base, env: { B: "2", A: "1" }, env_pass: ["Y", "X"] },
      digest,
    ),
    fp,
  );
  assert.notEqual(startFingerprint("dsh", base, digest), fp, "the kind is part of it");
  for (const change of [
    { argv: ["claude", "-v"] },
    { cwd: "/srv2" },
    { permission_mode: null },
    { prompt: "q" },
    { env: { A: "1" } },
    { env_pass: ["X"] },
    { requires: ["/x"] },
  ]) {
    assert.notEqual(
      startFingerprint("claude-code", { ...base, ...change }, digest),
      fp,
      JSON.stringify(change),
    );
  }
});

test("starting again after a normal exit is a restart too: a seat that keeps exiting normally ends up failed", () => {
  const permanent = spec({ restart: "permanent" });
  // Just after a normal exit: backoff, not an immediate start.
  const fresh = history({ lastExit: { at: T - 200, abnormal: false } });
  assert.deepEqual(
    (only([seat({ spec: permanent, history: fresh })]) as { reason: unknown }).reason,
    {
      code: "backoff",
      until: T - 200 + 1_000,
      restarts: 0,
    },
  );
  // Five restarts in the window, all after normal exits: failed.
  const looping = history({
    lastExit: { at: T - 60_000, abnormal: false },
    restarts: [1, 2, 3, 4, 5].map((i) => T - i * 60_000),
  });
  assert.deepEqual(only([seat({ spec: permanent, history: looping })]), {
    kind: "mark_failed",
    line: "default",
    seat: "dev",
    reason: { code: "too_many_restarts", restarts: 5, window_ms: BACKOFF.windowMs },
  });
});

test("not a restart: the first start, and a start after the declared start changed", () => {
  assert.deepEqual(only([seat({ spec: spec({ restart: "permanent" }) })]), launch());
  const last = { session_id: "s-1", start: "start-v1" };
  const changed = history({
    lastSession: last,
    lastExit: { at: T - 200, abnormal: true },
    restarts: [T - 60_000],
  });
  // Within what would be the backoff, and with a crash: still started at once, afresh.
  assert.deepEqual(
    only([seat({ spec: spec({ start: "start-v2" }), history: changed })]),
    launch({ kind: "fresh" }, false),
  );
});

test("an on_message seat started by a message after a normal exit is not a restart: it never fails for exiting normally", () => {
  const onMessage = spec({ run: "on_message", restart: "permanent" });
  const many = history({
    lastExit: { at: T - 200, abnormal: false },
    restarts: [1, 2, 3, 4, 5, 6].map((i) => T - i * 60_000),
  });
  assert.deepEqual(
    only([seat({ spec: onMessage, wake: true, history: many })]),
    launch({ kind: "fresh" }, false),
  );
  // After an abnormal exit it is a restart, under backoff and the window limit.
  const crashed = history({ lastExit: { at: T - 200, abnormal: true } });
  assert.equal(
    (
      only([seat({ spec: onMessage, wake: true, history: crashed })]) as {
        reason: { code: string };
      }
    ).reason.code,
    "backoff",
  );
  const crashing = history({
    lastExit: { at: T - 60_000, abnormal: true },
    restarts: [1, 2, 3, 4, 5].map((i) => T - i * 60_000),
  });
  assert.equal(
    only([seat({ spec: onMessage, wake: true, history: crashing })])?.kind,
    "mark_failed",
  );
});

// Fails if a seat whose host has no adapter online is launched, spends a start, counts towards
// its backoff, or is not reported (4.14: the seat stays stopped with the reason).
test("no adapter online for the host: no launch, reported, no start spent, no backoff", () => {
  const offline = (kind: string) => kind !== "claude-code";
  const p = run([seat()], { hostReady: offline });
  assert.deepEqual(p.actions, [
    {
      kind: "report",
      line: "default",
      seat: "dev",
      reason: { code: "no_adapter", kind: "claude-code" },
    },
  ]);
  assert.equal(p.next_at, null, "the adapter coming online triggers the next plan");
  // With the program that was not found, when that is why (#924).
  const missing = run([seat()], { hostReady: offline, programMissing: () => "claude" });
  assert.deepEqual(
    missing.actions.map((a) => ("reason" in a ? a.reason : null)),
    [{ code: "no_adapter", kind: "claude-code", command: "claude" }],
  );
  // A seat of another host still starts, and is not limited by the one that could not.
  const other = seat({ spec: spec({ name: "ops", kind: "dsh" }), name: "ops" });
  const both = run([seat(), other], {
    hostReady: offline,
    limits: { max_instances: 1, starts_per_hour: 1 },
  });
  assert.deepEqual(
    both.actions.map((a) => [a.kind, a.seat]),
    [
      ["report", "dev"],
      ["launch", "ops"],
    ],
  );
});

// Fails if every launch of a changed start that never comes up counts as "the first start after
// start changed": it would be launched again and again with no backoff, and never fail.
test("the first start after start changed is not a restart only once, even if it never started", () => {
  const changed = spec({ start: "start-v2" });
  // The first launch with the new start: the last one sent used the old start.
  const first = history({
    lastSession: { session_id: "s-1", start: START },
    lastLaunchStart: START,
    lastExit: { at: T - 10, abnormal: true },
  });
  assert.deepEqual(
    only([seat({ spec: changed, history: first })]),
    launch({ kind: "fresh" }, false),
  );
  // It failed: the last launch sent used the new start, though no session started with it.
  const failed = history({
    lastSession: { session_id: "s-1", start: START },
    lastLaunchStart: "start-v2",
    lastExit: { at: T - 10, abnormal: true },
  });
  assert.equal(
    (only([seat({ spec: changed, history: failed })]) as { reason: { code: string } }).reason.code,
    "backoff",
  );
  const failing = history({
    lastSession: { session_id: "s-1", start: START },
    lastLaunchStart: "start-v2",
    lastExit: { at: T - 60_000, abnormal: true },
    restarts: [1, 2, 3, 4, 5].map((i) => T - i * 60_000),
  });
  assert.equal(only([seat({ spec: changed, history: failing })])?.kind, "mark_failed");
});

// Fails if a paused seat keeps our instance running (one whose launch was out when the seat was
// paused), or a paused seat's instance that batolin did not start is stopped.
test("a paused seat: our running instance is stopped; one we did not start is not", () => {
  const paused = { paused: true, failed: null };
  assert.deepEqual(only([seat({ control: paused, current: running({ idle: false }) })]), {
    kind: "stop",
    line: "default",
    seat: "dev",
    instance: "1.1",
    reason: { code: "paused" },
  });
  assert.equal(only([seat({ control: paused, current: running({ ours: false }) })]), undefined);
  assert.equal(
    only([seat({ control: paused, current: running({ phase: "starting" }) })]),
    undefined,
    "stopped once it has started",
  );
});

// Fails if a seat of a host whose settings fail the checks against its adapter (4.15) is started,
// is not reported with the host's kind, or a seat of another host is held back too.
test("a host whose settings fail its adapter's checks: its seats are not started", () => {
  const other = seat({ spec: spec({ name: "ops", kind: "dsh" }), name: "ops" });
  const p = run([seat(), other], { hostSettingsInvalid: (kind) => kind === "claude-code" });
  assert.deepEqual(p.actions, [
    {
      kind: "report",
      line: "default",
      seat: "dev",
      reason: { code: "host_settings_invalid", kind: "claude-code" },
    },
    { kind: "launch", line: "default", seat: "ops", mode: { kind: "fresh" }, restart: false },
  ]);
});

// Fails if a declared seat on a line on the cloud that the control plane has not registered for
// this device is started (5.0), or is not reported as not_registered.
test("not registered on the cloud: not started, reported not_registered", () => {
  const notRegistered = (line: string, name: string) => line === "default" && name === "dev";
  assert.deepEqual(only([seat()], { notRegistered }), {
    kind: "report",
    line: "default",
    seat: "dev",
    reason: { code: "not_registered", last_error: null, device: null },
  });
  // With the last automatic registration's error (launcher.not_registered, !213).
  assert.deepEqual(
    only([seat()], {
      notRegistered,
      lastRegistrationError: () => ({ code: "name_taken", device: "desk" }),
    }),
    {
      kind: "report",
      line: "default",
      seat: "dev",
      reason: { code: "not_registered", last_error: "name_taken", device: "desk" },
    },
  );
  assert.equal(only([seat()], { notRegistered: () => false })?.kind, "launch");
});

// Fails if batolin starts an always seat, the first time or after an exit, while it takes no work
// from the owner's own either (0061); stops one that runs; or holds back one that a message is to
// wake.
test("its hours without work: none started, none stopped", () => {
  const always = spec({ run: "always" });
  const closed = { kind: "report", line: "default", seat: "dev", reason: { code: "closed" } };
  const crashed = history({ lastExit: { at: T - 60_000, abnormal: true } });
  assert.deepEqual(only([seat({ spec: always, notNow: true })]), closed);
  assert.deepEqual(only([seat({ spec: always, notNow: true, history: crashed })]), closed);
  assert.deepEqual(only([seat({ spec: always, notNow: false })]), launch());
  assert.notEqual(only([seat({ spec: always, notNow: true, current: running() })])?.kind, "stop");
  const woken = seat({ spec: spec({ run: "on_message" }), wake: true, notNow: true });
  assert.deepEqual(only([woken]), launch());
});
