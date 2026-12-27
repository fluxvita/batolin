// The launcher's account of a seat in the state object (4.14 "状态对象", `launcher`):
// every code, times as RFC 3339, durations in ms; a $sys.seat notice never carries `path`.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Reason } from "../src/launcher/plan.ts";
import { launcherForOthers, launcherNoticeFields, launcherView } from "../src/launcher/view.ts";

const T = Date.parse("2026-12-02T10:00:00.000Z");

// Fails if another session gets the adapter's words on a failed launch, which may name a person's
// directories (4.14: for operators only); or a notice does; or they lose its class and time.
test("a launch's failure: its words are for the operator alone", () => {
  const failure = { at: T, reason: "not_started", message: "no /home/alice/bin/codex" };
  const at = "2026-12-02T10:00:00.000Z";
  for (const reason of [
    { code: "backoff", until: T, restarts: 2, ...failure },
    { code: "too_many_restarts", restarts: 5, window_ms: 600_000, ...failure },
    { code: "start_failed", retry: "none", ...failure },
  ] as const) {
    const view = launcherView(reason) as Record<string, unknown>;
    assert.deepEqual(
      [view["at"], view["reason"], view["message"]],
      [...[at, "not_started", "no /home/alice/bin/codex"]],
    );
    const { message: _m, ...others } = view;
    assert.deepEqual(launcherForOthers(view as never), others);
    assert.deepEqual(launcherNoticeFields(view as never), others);
  }
});

// Fails if a code's parameters are lost or not in the wire form.
test("each reason in the wire form", () => {
  const cases: [Reason, unknown][] = [
    [
      { code: "backoff", until: T, restarts: 2 },
      { code: "backoff", until: "2026-12-02T10:00:00.000Z", restarts: 2 },
    ],
    [
      { code: "limit_starts_per_hour", max: 30, next_at: T + 1000 },
      { code: "limit_starts_per_hour", max: 30, next_at: "2026-12-02T10:00:01.000Z" },
    ],
    [
      { code: "too_many_restarts", restarts: 5, window_ms: 600_000 },
      { code: "too_many_restarts", restarts: 5, window_ms: 600_000 },
    ],
    [
      { code: "requires_missing", path: "/srv/app" },
      { code: "requires_missing", path: "/srv/app" },
    ],
    [
      { code: "no_adapter", kind: "claude-code" },
      { code: "no_adapter", kind: "claude-code" },
    ],
    [
      { code: "host_settings_invalid", kind: "claude-code" },
      { code: "host_settings_invalid", kind: "claude-code" },
    ],
    [
      { code: "limit_instances", max: 8 },
      { code: "limit_instances", max: 8 },
    ],
  ];
  for (const code of [
    "config_invalid",
    "rules_invalid",
    "paused",
    "waiting_for_message",
    "start_changed",
    "not_declared",
    "stop_when_idle",
    "not_ours",
  ] as const) {
    cases.push([{ code }, { code }]);
  }
  for (const [reason, view] of cases) assert.deepEqual(launcherView(reason), view, reason.code);
  // not_registered with its last error and device (!213).
  const nr = { code: "not_registered", last_error: "name_taken", device: "desk" } as const;
  assert.deepEqual(launcherView(nr), nr);
  assert.equal(launcherView(null), null);
});

// Fails if a notice would carry `path` (free text from the local configuration, 4.6).
test("a notice carries the code, numbers, times and kind, never path", () => {
  assert.deepEqual(launcherNoticeFields(launcherView({ code: "requires_missing", path: "/x" })), {
    code: "requires_missing",
  });
  assert.deepEqual(launcherNoticeFields(launcherView({ code: "backoff", until: T, restarts: 1 })), {
    code: "backoff",
    until: "2026-12-02T10:00:00.000Z",
    restarts: 1,
  });
  assert.deepEqual(
    launcherNoticeFields(launcherView({ code: "host_untrusted", cwd: "/home/alice/projects/app" })),
    { code: "host_untrusted" },
  );
  assert.equal(launcherNoticeFields(null), null);
});

// Fails if a notice carries start_failed's message (the adapter's account, for the operator
// only, 4.14), or leaves out its code, time and retry.
test("start_failed in a notice: code, time, reason, retry; never message", () => {
  const view = launcherView({
    code: "start_failed",
    at: T,
    reason: "spawn_failed",
    retry: "none",
    message: "claude: not found in /home/alice/bin",
  });
  assert.equal((view as { message?: string }).message, "claude: not found in /home/alice/bin");
  assert.deepEqual(launcherNoticeFields(view), {
    code: "start_failed",
    at: "2026-12-02T10:00:00.000Z",
    reason: "spawn_failed",
    retry: "none",
  });
});

// Fails if what is installed on this computer goes to a session, or in a notice, which others read.
test("no_adapter: the command that was not found is the operator's alone", () => {
  const view = launcherView({ code: "no_adapter", kind: "codex", command: "codex" });
  assert.deepEqual(view, { code: "no_adapter", kind: "codex", command: "codex" });
  const others = { code: "no_adapter", kind: "codex" };
  assert.deepEqual(launcherForOthers(view), others);
  assert.deepEqual(launcherNoticeFields(view), others);
});
