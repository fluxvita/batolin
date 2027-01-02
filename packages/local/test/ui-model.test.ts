// What batolin ui's views show (4.13 "看到什么"), from the local protocol's results and events:
// model.js's plain functions, run in Node.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  context,
  contextHealth,
  contextReading,
  contextTokens,
  formatCompactTokens,
  formatContextTokens,
  seatLines,
} from "../src/ui/page/graph.js";
import {
  accountGroups,
  applyStatus,
  doctorGroups,
  latestOnly,
  lineChange,
  lineRows,
  logParams,
  logRow,
  markDefaults,
  queueRows,
  queueStale,
  refresher,
  rulesView,
  seatRow,
  statusView,
} from "../src/ui/page/model.js";

describe("the lines", () => {
  // Fails if the current line is not marked, or a never-set current line (null) does not mean
  // default.
  it("the current line marked; never set: default", () => {
    const list = [
      { line: "default", seats: 1, sources: 0, rules: { state: "ok" } },
      { line: "ops", seats: 2, sources: 1, rules: { state: "invalid" } },
    ];
    assert.deepEqual(
      lineRows(list, "ops").map((r) => [r.line, r.current, r.text]),
      [
        ["default", false, "default: 1 seat, 0 sources"],
        ["ops", true, "ops (current): 2 seats, 1 source, rules invalid"],
      ],
    );
    assert.equal(lineRows(list, null)[0]?.current, true);
  });

  // Fails if a `line` event does not make the list be fetched again, a `current` one does not
  // change the current line, or another record does either.
  it("line events: the list fetched again, the current line changed", () => {
    assert.deepEqual(lineChange({ type: "line", line: "qa", action: "appeared" }), {
      refetch: true,
    });
    assert.deepEqual(lineChange({ type: "line", line: "qa", action: "removed" }), {
      refetch: true,
    });
    assert.deepEqual(lineChange({ type: "line", line: "zz", action: "current" }), {
      refetch: true,
      current: "zz",
    });
    assert.deepEqual(lineChange({ type: "state", line: "qa" }), { refetch: false });
    assert.deepEqual(lineChange({ type: "line" }), { refetch: false });
    assert.deepEqual(lineChange({ type: "described", line: "ops", action: "title" }), {
      refetch: true,
    });
    assert.deepEqual(lineChange({ type: "described", line: "ops", seat: "api", action: "title" }), {
      refetch: false,
    });
    const namedRows = lineRows(
      [{ line: "ops", title: "Release Team", pending: true, seats: 2, sources: 0 }],
      "ops",
    );
    assert.equal(
      namedRows[0]?.text,
      '"Release Team" (ops) (current): 2 seats, 0 sources (not on the hub yet)',
    );
    const spoofRows = lineRows(
      [{ line: "ops", title: 'x" (other)', pending: false, seats: 1, sources: 0 }],
      "default",
    );
    assert.equal(spoofRows[0]?.text, '"x\\" (other)" (ops): 1 seat, 0 sources');
  });
});

describe("a line's seats and sources", () => {
  // Fails if a state event does not set the object by name, gone does not remove it, or synced
  // without a lost before it changes anything.
  it("status.follow's events kept by name", () => {
    const v = statusView();
    const m = v.objects;
    assert.equal(applyStatus(v, { event: "state", status: { seat: "dev", state: "idle" } }), true);
    assert.equal(
      applyStatus(v, { event: "state", status: { seat: "dev", state: "working" } }),
      true,
    );
    assert.equal(applyStatus(v, { event: "synced" }), false);
    assert.equal(m.get("dev")?.["state"], "working");
    assert.equal(applyStatus(v, { event: "gone", seat: "dev", reason: "released" }), true);
    assert.equal(m.size, 0);
    assert.equal(applyStatus(v, { event: "state", status: {} }), false);
  });

  // Fails if, after lost, a name not sent again by synced is kept (its gone was in the lost
  // window), or a name sent again is removed, or a name that appeared meanwhile is removed.
  it("after lost: those not sent again by synced are gone", () => {
    const v = statusView();
    for (const seat of ["a", "b", "c"]) applyStatus(v, { event: "state", status: { seat } });
    assert.equal(applyStatus(v, { event: "lost" }), false);
    applyStatus(v, { event: "state", status: { seat: "a", state: "idle" } });
    applyStatus(v, { event: "state", status: { seat: "d" } });
    applyStatus(v, { event: "gone", seat: "c" });
    assert.equal(applyStatus(v, { event: "synced" }), true);
    assert.deepEqual([...v.objects.keys()].sort(), ["a", "d"]);
    // A later synced (no lost) removes nothing.
    assert.equal(applyStatus(v, { event: "synced" }), false);
    assert.deepEqual([...v.objects.keys()].sort(), ["a", "d"]);
  });

  // Fails if a seat's row leaves out what 4.13 lists (host, session name, account, running,
  // waiting for, usage, the name mismatch) or a source's row is shown as a seat's.
  it("a seat's row and a source's", () => {
    const seat = seatRow({
      seat: "dev",
      state: "blocked",
      instance: "dev#3",
      host: "claude-code",
      session_id: "s-1",
      session_name: "default:dev",
      account: "/Users/someone/.claude-work",
      waiting_for: "a question",
      usage: [{ limit: "seat_hour", left: 4, resets_at: null }],
      undelivered: 2,
      unconfirmed: 1,
      name_mismatch: "devv",
      launcher: null,
    });
    assert.equal(seat.kind, "seat");
    assert.deepEqual(Object.fromEntries(seat.cells), {
      state: "blocked",
      host: "claude-code",
      session: "default:dev",
      account: "/Users/someone/.claude-work",
      running: "yes",
      "waiting for": "a question",
      usage: "seat_hour 4 left",
      queued: "2 undelivered, 1 unconfirmed",
      name: "session named devv, not dev",
      launcher: "-",
    });
    const stopped = seatRow({
      seat: "x",
      state: "stopped",
      instance: null,
      launcher: { code: "backoff" },
    });
    assert.equal(Object.fromEntries(stopped.cells)["running"], "no");
    assert.equal(Object.fromEntries(stopped.cells)["session"], "-");
    assert.equal(Object.fromEntries(stopped.cells)["account"], "-");
    const unnamed = seatRow({ seat: "y", state: "idle", instance: "y#1", session_id: "s-2" });
    assert.equal(Object.fromEntries(unnamed.cells)["session"], "s-2", "no name: the id");
    assert.equal(Object.fromEntries(stopped.cells)["launcher"], "backoff");
    const source = seatRow({ seat: "ci", state: "connected", usage: [] });
    assert.equal(source.kind, "source");
    assert.deepEqual(source.cells, [
      ["state", "connected"],
      ["usage", "-"],
    ]);
  });
});

describe("the run log and the queue", () => {
  // Fails if a record's message id is not kept for opening its body, or its fields are lost.
  it("a record as a row", () => {
    const row = logRow({
      ts: "2026-12-12T00:00:00Z",
      type: "accepted",
      line: "default",
      seat: "dev",
      subject: "t.gh.pr",
      message_id: "m1",
      from: { kind: "source", name: "gh" },
    });
    assert.deepEqual(row, {
      ts: "2026-12-12T00:00:00Z",
      text: "accepted line=default seat=dev subject=t.gh.pr from=gh",
      messageId: "m1",
    });
    assert.equal(logRow({ type: "files", file: "config.json" }).messageId, null);
  });

  // Fails if an empty filter is sent (log.follow would filter on "") or a given one is dropped.
  it("the filters as parameters", () => {
    assert.deepEqual(logParams({ seat: "", subject: "" }), {});
    assert.deepEqual(logParams({ seat: "dev", subject: "t.>" }), { seat: "dev", subject: "t.>" });
  });

  // Fails if the queue is not fetched again on a lost stream, on the events 4.13 names (lost,
  // state, exited, files) and the delivery ones, or is fetched again for another seat's event.
  it("when the queue is fetched again", () => {
    assert.equal(queueStale({ event: "lost" }, "dev"), true);
    for (const type of [
      "accepted",
      "handed",
      "confirmed",
      "unconfirmed",
      "failed",
      "expired",
      "state",
      "exited",
      "files",
    ]) {
      assert.equal(queueStale({ event: "log", record: { type, seat: "dev" } }, "dev"), true, type);
    }
    assert.equal(
      queueStale({ event: "log", record: { type: "files" } }, "dev"),
      true,
      "no seat: every queue",
    );
    assert.equal(
      queueStale({ event: "log", record: { type: "accepted", seat: "ops" } }, "dev"),
      false,
    );
    assert.equal(queueStale({ event: "log", record: { type: "line", line: "x" } }, "dev"), false);
    assert.equal(queueStale({ event: "synced" }, "dev"), false);
  });

  // Fails if a queued message's id (to open it) or stage is not shown.
  it("queue.list's rows", () => {
    assert.deepEqual(
      queueRows([
        { message: { id: "m1", subject: "t.x" }, stage: "hold", mode: "passive" },
        {
          message: { id: "m2", subject: "t.y" },
          stage: "closed",
          mode: "turn",
          until: "2026-12-30T08:00:00Z",
        },
      ]),
      [
        { messageId: "m1", stage: "hold", until: null, text: "hold (passive) m1 on t.x" },
        {
          messageId: "m2",
          stage: "closed",
          until: "2026-12-30T08:00:00Z",
          text: "Waiting (closed) (turn) m2 on t.y",
        },
      ],
    );
  });
});

describe("accounts, doctor, rules", () => {
  // Fails if checks are not grouped by level, error first, or an unknown level is lost.
  it("doctor by level", () => {
    const g = doctorGroups([
      { level: "info", code: "a", message: "1" },
      { level: "error", code: "b", message: "2" },
      { level: "warning", code: "c", message: "3" },
      { level: "odd", code: "d", message: "4" },
    ]);
    assert.deepEqual(Object.keys(g), ["error", "warning", "info"]);
    assert.deepEqual(g.error, [{ code: "b", message: "2" }]);
    assert.deepEqual(
      g.info.map((c) => c.code),
      ["a", "d"],
    );
  });

  // Fails if accounts are not grouped by host, or the default one is not marked.
  it("accounts by host", () => {
    const g = accountGroups([
      {
        host: "claude-code",
        config_dir: "/a",
        default: true,
        hook: "installed",
        sessions: "listed",
      },
      {
        host: "claude-code",
        config_dir: "/b",
        default: false,
        hook: "not installed",
        sessions: "cannot list",
      },
    ]);
    assert.deepEqual(
      [...g],
      [
        [
          "claude-code",
          [
            "/a (default): hook installed, sessions listed",
            "/b: hook not installed, sessions cannot list",
          ],
        ],
      ],
    );
  });

  // Fails if a key filled in by default is not marked, one written is marked, or a key left at
  // its unwritten default is not listed.
  it("the rules with their defaults marked", () => {
    const v = rulesView({
      line: "ops",
      source: "file",
      rules: { version: 1, limits: { seat_hour: 20, line_hour: 5 }, grants: [] },
      defaulted: [
        { path: "/limits/seat_hour", written: true },
        { path: "/names", written: false },
      ],
    });
    assert.equal(v.heading, "ops: file");
    assert.equal(
      v.json,
      [
        "{",
        '  "version": 1,',
        '  "limits": {',
        '    "seat_hour": 20,  (default)',
        '    "line_hour": 5',
        "  },",
        '  "grants": []',
        "}",
      ].join("\n"),
    );
    assert.deepEqual(v.unwritten, ["/names: not written (its default)"]);
    assert.equal(
      rulesView({ line: "x", source: "invalid", rules: null, defaulted: [] }).json,
      "no usable rules",
    );
    assert.equal(
      markDefaults({ "a/b": { "c~": 1 } }, new Set(["/a~1b/c~0"])),
      '{\n  "a/b": {\n    "c~": 1  (default)\n  }\n}',
    );
  });
});

describe("fetching the queue", () => {
  /** Timers run by hand. */
  function manual() {
    const timeouts = new Map<number, () => void>();
    const intervals = new Map<number, () => void>();
    let n = 0;
    return {
      timers: {
        setTimeout: (fn: () => void) => {
          timeouts.set(++n, fn);
          return n;
        },
        clearTimeout: (h: unknown) => {
          timeouts.delete(h as number);
        },
        setInterval: (fn: () => void) => {
          intervals.set(++n, fn);
          return n;
        },
        clearInterval: (h: unknown) => {
          intervals.delete(h as number);
        },
      },
      fireTimeouts() {
        for (const [k, fn] of [...timeouts]) {
          timeouts.delete(k);
          fn();
        }
      },
      fireIntervals() {
        for (const fn of intervals.values()) fn();
      },
      pending: () => timeouts.size + intervals.size,
    };
  }

  // Fails if a burst of events fetches the queue more than once, an event after the fetch does
  // not fetch it again, the 30-second fetch does not happen, or stop leaves a timer behind.
  it("a burst: one fetch; and every 30 seconds", () => {
    const m = manual();
    let loads = 0;
    const r = refresher(m.timers, () => {
      loads++;
    });
    r.soon();
    r.soon();
    r.soon();
    assert.equal(loads, 0, "not at once");
    m.fireTimeouts();
    assert.equal(loads, 1);
    r.soon();
    m.fireTimeouts();
    assert.equal(loads, 2);
    m.fireIntervals();
    assert.equal(loads, 3);
    r.soon();
    r.stop();
    assert.equal(m.pending(), 0);
  });

  // Fails if an older answer that arrives after a newer one is drawn, or an answer for another
  // line or seat than the one shown now (the same seat name on another line included).
  it("only the latest answer, for the queue still shown", () => {
    const g = latestOnly();
    const shown = (line: string, seat: string) => JSON.stringify([line, seat]);
    const first = g.begin(shown("ops", "dev"));
    const second = g.begin(shown("ops", "dev"));
    assert.equal(g.current(first, shown("ops", "dev")), false, "an older answer");
    assert.equal(g.current(second, shown("ops", "dev")), true);
    const other = g.begin(shown("ops", "dev"));
    assert.equal(g.current(other, shown("qa", "dev")), false, "another line now shown");
  });
});

describe("multi-host context signals (known window vs numerator-only tokens)", () => {
  it("formats compact token counts across sub-1k, k, and M ranges including edge boundaries", () => {
    assert.equal(formatCompactTokens(0), "0");
    assert.equal(formatCompactTokens(-42), "0");
    assert.equal(formatCompactTokens(Number.NaN), "0");
    assert.equal(formatCompactTokens(Number.POSITIVE_INFINITY), "0");
    assert.equal(formatCompactTokens(845), "845");
    assert.equal(formatCompactTokens(1_000), "1k");
    assert.equal(formatCompactTokens(1_260), "1.3k");
    assert.equal(formatCompactTokens(9_950), "10k");
    assert.equal(formatCompactTokens(128_400), "128k");
    assert.equal(formatCompactTokens(1_000_000), "1M");
    assert.equal(formatCompactTokens(1_250_000), "1.3M");
    assert.equal(formatCompactTokens(9_950_000), "10M");
    assert.equal(formatCompactTokens(12_400_000), "12M");
    assert.equal(formatContextTokens(128_400), "128k tok");
  });

  it("reads known window percentages and numerator-only tokens without guessing percentages", () => {
    const knownWithTokens = {
      seat: "lead",
      state: "idle",
      instance: "inst-lead",
      host: "codex",
      signals: {
        context: {
          state: "known",
          used_percent: 62.7,
          window_tokens: 200_000,
          used_tokens: 125_400,
          source: "rollout",
          observed_at: "2026-12-31T03:00:00Z",
        },
      },
    };
    const rKnown = contextReading(knownWithTokens);
    assert.deepEqual(rKnown, {
      kind: "known",
      pct: 62,
      ratio: 0.627,
      tier: "healthy",
      label: "healthy",
      usedTokens: 125_400,
      windowTokens: 200_000,
      shortLabel: "62%",
      detailLabel: "62% (125k / 200k tok)",
    });
    assert.equal(contextTokens(knownWithTokens), 125_400);
    assert.equal(seatLines(knownWithTokens).meta, "context 62%");
    assert.equal(
      Object.fromEntries(seatRow(knownWithTokens).cells)["context"],
      "62% (125k / 200k tok)",
    );

    const knownPercentOnly = {
      seat: "cc",
      state: "working",
      instance: "inst-cc",
      host: "claude-code",
      signals: {
        context: {
          state: "known",
          used_percent: 74.2,
          window_tokens: 200_000,
          source: "statusline",
          observed_at: "2026-12-31T03:00:00Z",
        },
      },
    };
    assert.equal(contextReading(knownPercentOnly)?.detailLabel, "74% of 200k tok");
    assert.equal(Object.fromEntries(seatRow(knownPercentOnly).cells)["context"], "74% of 200k tok");

    const tokensOnly = {
      seat: "frontend",
      state: "idle",
      instance: "inst-fe",
      host: "antigravity",
      signals: {
        context: {
          state: "unknown",
          reason: "no_window_size",
          used_tokens: 128_400,
          source: "transcript",
          observed_at: "2026-12-31T03:00:00Z",
        },
      },
    };
    assert.equal(context(tokensOnly), null, "numerator-only host must never expose a 0..1 ratio");
    assert.equal(
      contextHealth(tokensOnly),
      null,
      "numerator-only host must never fabricate a health tier",
    );
    assert.equal(contextTokens(tokensOnly), 128_400);
    assert.deepEqual(contextReading(tokensOnly), {
      kind: "tokens_only",
      pct: null,
      ratio: null,
      tier: null,
      label: "measured",
      usedTokens: 128_400,
      windowTokens: null,
      shortLabel: "128k tok",
      detailLabel: "128k tok (window size not reported)",
    });
    assert.equal(seatLines(tokensOnly).meta, "context 128k tok");
    assert.equal(
      Object.fromEntries(seatRow(tokensOnly).cells)["context"],
      "128k tok (window size not reported)",
    );

    const errored = {
      seat: "broken",
      state: "idle",
      instance: "inst-b",
      host: "antigravity",
      signals: {
        context: {
          state: "unknown",
          reason: "error",
          used_tokens: 50_000,
        },
      },
    };
    assert.equal(contextTokens(errored), null);
    assert.equal(contextReading(errored), null);
    assert.equal("context" in Object.fromEntries(seatRow(errored).cells), false);
  });
});
