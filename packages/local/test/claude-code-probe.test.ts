// `batolin doctor --probe`'s flow (4.11) with a played host: what the test session's hooks and
// command record is scripted on a fake clock. No session is started and no process is read.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type ProbeDeps,
  type ProbeEvent,
  type ProbeTimeouts,
  runProbe,
} from "../src/adapters/claude-code/probe.ts";
import { probeLine, probePrompt, probeSettings } from "../src/adapters/claude-code/probe-host.ts";

const TIMEOUTS: ProbeTimeouts = {
  turnStartedMs: 30,
  turnEndedMs: 60,
  commandMs: 30,
  pollMs: 1,
  marginMs: 2,
};

/**
 * The wait command around the first turn, as it runs in the foreground: it starts with the turn
 * and ends just before the turn does. A script that has hold events of its own keeps them.
 */
function withHold(script: ProbeEvent[]): ProbeEvent[] {
  if (script.some((e) => e.kind === "hold_start" || e.kind === "hold_end")) return script;
  const start = script.find((e) => e.kind === "turn_start");
  if (start === undefined) return script;
  const end = script.find((e) => e.kind === "turn_end" && e.at >= start.at);
  return [
    ...script,
    { kind: "hold_start", at: start.at },
    ...(end === undefined ? [] : [{ kind: "hold_end" as const, at: end.at - 1 }]),
  ];
}

/**
 * A played host: `script` gives the events (with their times) that become visible once the
 * fake clock reaches them; the clock moves only by sleep. The test session starts at 0 and the
 * line is written when the probe writes it. The wait command is added around the first turn
 * (withHold) unless the script says otherwise.
 */
function played(
  given: ProbeEvent[],
  over: Partial<ProbeDeps> = {},
): { deps: ProbeDeps; calls: string[] } {
  const script = withHold(given);
  let now = 0;
  const calls: string[] = [];
  const deps: ProbeDeps = {
    start: async (token) => {
      calls.push(`start ${token}`);
      return { sessionId: "37e39487-0594-427d-901d-fde89620dd6d", pid: 4242 };
    },
    write: async (_s, token) => {
      calls.push(`write ${token} at ${now}`);
    },
    events: async () => script.filter((e) => e.at <= now),
    cleanup: async () => {
      calls.push("cleanup");
    },
    token: () => "T1",
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    ...over,
  };
  return { deps, calls };
}

describe("doctor --probe's flow", () => {
  // Fails if a command run in a new turn after the first one ended is not a pass, or the test
  // session is not cleaned up.
  it("passes when the command runs after the turn, in a new turn", async () => {
    const { deps, calls } = played([
      { kind: "turn_start", at: 2 },
      { kind: "turn_end", at: 20 },
      { kind: "turn_start", at: 21 },
      { kind: "command", at: 22, token: "T1" },
    ]);
    assert.deepEqual(await runProbe(deps, TIMEOUTS), { ok: true, cleanup: { ok: true } });
    assert.deepEqual(calls, ["start T1", "write T1 at 2", "cleanup"]);
  });

  // Fails if a command run inside the first turn (later not honoured), or after its end but
  // with no new turn started first, passes; or the session is not cleaned up then.
  it("fails at compare when the command runs in the same turn", async () => {
    for (const script of [
      [
        { kind: "turn_start" as const, at: 2 },
        { kind: "command" as const, at: 10, token: "T1" },
        { kind: "turn_end" as const, at: 20 },
      ],
      [
        { kind: "turn_start" as const, at: 2 },
        { kind: "turn_end" as const, at: 20 },
        { kind: "command" as const, at: 22, token: "T1" },
        { kind: "turn_start" as const, at: 23 },
      ],
    ]) {
      const { deps, calls } = played(script);
      const r = await runProbe(deps, TIMEOUTS);
      assert.equal(r.ok, false);
      assert.equal(!r.ok && r.step, "compare");
      assert.deepEqual(r.cleanup, { ok: true });
      assert.equal(calls.at(-1), "cleanup");
    }
  });

  // Fails if a turn that started after the command (the command ran between the turns) is
  // taken for the new turn it should have run in: the new turn must start no later than it.
  it("fails at compare when the next turn starts only after the command", async () => {
    const script: ProbeEvent[] = [
      { kind: "turn_start", at: 2 },
      { kind: "turn_end", at: 20 },
      { kind: "command", at: 22, token: "T1" },
      { kind: "turn_start", at: 23 },
    ];
    let now = 0;
    const { deps } = played(script, {
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      // Records show up a moment late: the command's and the next turn's together.
      events: async () => withHold(script).filter((e) => (e.at >= 22 ? now >= 25 : e.at <= now)),
    });
    const r = await runProbe(deps, TIMEOUTS);
    assert.deepEqual([r.ok, !r.ok && r.step], [false, "compare"]);
  });

  // Fails if a wait command that never ran (blocked, or not executed), or one that did not keep
  // the turn running (moved to the background: the turn ended before it did, or while it ran)
  // is not a failure at turn with a warning saying which, or anything is written then.
  it("the wait command blocked, or in the background: failed at turn, with a warning", async () => {
    const NOT_RUN = /did not run in the turn/;
    const BACKGROUND = /moved to the background/;
    const cases: [ProbeEvent[], RegExp, boolean][] = [
      // Blocked: the turn ends without the wait ever starting.
      [
        [
          { kind: "turn_start", at: 2 },
          { kind: "hold_end", at: 99 },
          { kind: "turn_end", at: 5 },
        ],
        NOT_RUN,
        false,
      ],
      // Never started and the turn goes on: timed out.
      [
        [
          { kind: "turn_start", at: 2 },
          { kind: "hold_end", at: 99 },
        ],
        NOT_RUN,
        false,
      ],
      // Started, but the turn ended while it ran, before the line was written.
      [
        [
          { kind: "turn_start", at: 2 },
          { kind: "hold_start", at: 3 },
          { kind: "turn_end", at: 3 },
        ],
        BACKGROUND,
        false,
      ],
      // Started, the line written, then the turn ended before the wait did.
      [
        [
          { kind: "turn_start", at: 2 },
          { kind: "hold_start", at: 2 },
          { kind: "turn_end", at: 20 },
          { kind: "hold_end", at: 25 },
          { kind: "turn_start", at: 26 },
          { kind: "command", at: 27, token: "T1" },
        ],
        BACKGROUND,
        true,
      ],
    ];
    // The wait ended only as the turn did (not before it).
    cases.push([
      [
        { kind: "turn_start", at: 2 },
        { kind: "hold_start", at: 2 },
        { kind: "turn_end", at: 20 },
        { kind: "hold_end", at: 20 },
        { kind: "turn_start", at: 26 },
        { kind: "command", at: 27, token: "T1" },
      ],
      BACKGROUND,
      true,
    ]);
    for (const [script, warning, written] of cases) {
      const { deps, calls } = played(script);
      const r = await runProbe(deps, TIMEOUTS);
      assert.deepEqual([r.ok, !r.ok && r.step], [false, "turn"], JSON.stringify(script));
      assert.match(!r.ok ? (r.warning ?? "") : "", warning, JSON.stringify(script));
      assert.equal(
        calls.some((c) => c.startsWith("write")),
        written,
        JSON.stringify(script),
      );
      assert.equal(calls.at(-1), "cleanup");
    }
  });

  // Fails if a wait that started only after the first turn had ended (seen together) is taken
  // for the one that kept it running.
  it("a wait that started after the first turn ended: not run in it", async () => {
    const script: ProbeEvent[] = [
      { kind: "turn_start", at: 2 },
      { kind: "turn_end", at: 5 },
      { kind: "hold_start", at: 6 },
    ];
    let now = 0;
    const { deps, calls } = played(script, {
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      // Everything shows up at once, a little late.
      events: async () => (now >= 10 ? script : script.filter((e) => e.kind === "turn_start")),
    });
    const r = await runProbe(deps, TIMEOUTS);
    assert.deepEqual([r.ok, !r.ok && r.step], [false, "turn"]);
    assert.match(!r.ok ? (r.warning ?? "") : "", /did not run in the turn/);
    assert.equal(
      calls.some((c) => c.startsWith("write")),
      false,
    );
  });

  // Fails if a step that never comes is not named as where the probe stopped, nothing more is
  // done after it (no write before the turn started), or the session is left behind.
  it("names the step that timed out, and cleans up", async () => {
    const cases: [ProbeEvent[], string][] = [
      [[], "turn"],
      [[{ kind: "turn_start", at: 2 }], "turn"],
      [
        [
          { kind: "turn_start", at: 2 },
          { kind: "turn_end", at: 20 },
        ],
        "turn",
      ],
      // A command with another token (an earlier probe's) does not count.
      [
        [
          { kind: "turn_start", at: 2 },
          { kind: "turn_end", at: 20 },
          { kind: "turn_start", at: 21 },
          { kind: "command", at: 22, token: "T0" },
        ],
        "turn",
      ],
      // The first turn ended before the line could be written: nothing to compare.
      [
        [
          { kind: "turn_start", at: 0 },
          { kind: "turn_end", at: 0 },
        ],
        "turn",
      ],
    ];
    for (const [script, step] of cases) {
      const { deps, calls } = played(script);
      const r = await runProbe(deps, TIMEOUTS);
      assert.equal(!r.ok && r.step, step, JSON.stringify(script));
      assert.deepEqual(r.cleanup, { ok: true });
      if (script.length === 0) assert.deepEqual(calls, ["start T1", "cleanup"]);
    }
  });

  // Fails if a line written after the first turn had ended passes: written to an idle session
  // it starts a new turn at once (§10.4), so the order looks right though later was never
  // tested during a turn. The turn must end clearly after the write (marginMs).
  it("the first turn ended before the line was in: send failed, not a pass", async () => {
    let now = 0;
    const script: ProbeEvent[] = [
      { kind: "turn_start", at: 2 },
      { kind: "turn_end", at: 5 },
      { kind: "turn_start", at: 13 },
      { kind: "command", at: 14, token: "T1" },
    ];
    const { deps } = played(script, {
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      events: async () => withHold(script).filter((e) => e.at <= now),
      // The write takes until 12.
      write: async () => {
        now = 12;
      },
    });
    const r = await runProbe(deps, TIMEOUTS);
    assert.deepEqual([r.ok, !r.ok && r.step], [false, "send"]);
    assert.deepEqual(r.cleanup, { ok: true });
  });

  // Fails if a turn that ended exactly at the end of the margin passes: it must end after it.
  it("the turn ending exactly at the margin's end: failed at send", async () => {
    // Written at 2, margin 2: an end at 4 is not clearly after.
    const { deps } = played([
      { kind: "turn_start", at: 2 },
      { kind: "turn_end", at: 4 },
      { kind: "turn_start", at: 5 },
      { kind: "command", at: 6, token: "T1" },
    ]);
    const r = await runProbe(deps, TIMEOUTS);
    assert.deepEqual([r.ok, !r.ok && r.step], [false, "send"]);
  });

  // Fails if waiting goes past the probe's deadline or on after an interruption, the step it
  // stopped at is not named with why, or the session is not cleaned up then.
  it("stops at the deadline, or when interrupted, and cleans up", async () => {
    const turnOnly: ProbeEvent[] = [{ kind: "turn_start", at: 2 }];
    const late = played(turnOnly);
    const atDeadline = await runProbe(late.deps, TIMEOUTS, { deadline: 10 });
    assert.deepEqual([atDeadline.ok, !atDeadline.ok && atDeadline.step], [false, "turn"]);
    assert.match(!atDeadline.ok ? atDeadline.detail : "", /time limit/);
    assert.ok(late.deps.now() <= 11, "no waiting past the deadline");
    assert.equal(late.calls.at(-1), "cleanup");
    // Interrupted while waiting: the session is cleaned up.
    const abort = new AbortController();
    const stopped = played(turnOnly, {
      write: async () => {
        abort.abort();
      },
    });
    const interrupted = await runProbe(stopped.deps, TIMEOUTS, {
      deadline: Number.POSITIVE_INFINITY,
      signal: abort.signal,
    });
    assert.deepEqual([!interrupted.ok && interrupted.step], ["turn"]);
    assert.match(!interrupted.ok ? interrupted.detail : "", /interrupted/);
    assert.equal(stopped.calls.at(-1), "cleanup");
  });

  // Fails if a probe interrupted, or out of time, before its session starts starts one anyway
  // (it would use the person's usage for nothing).
  it("interrupted or out of time before the start: nothing started", async () => {
    const abort = new AbortController();
    abort.abort();
    const early = played([]);
    const r = await runProbe(early.deps, TIMEOUTS, {
      deadline: Number.POSITIVE_INFINITY,
      signal: abort.signal,
    });
    assert.deepEqual([r.ok, !r.ok && r.step, r.cleanup], [false, "start", null]);
    assert.deepEqual(early.calls, []);
    const late = played([]);
    const out = await runProbe(late.deps, TIMEOUTS, { deadline: 0 });
    assert.deepEqual([!out.ok && out.step], ["start"]);
    assert.deepEqual(late.calls, []);
  });

  // Fails if the records failing to be read is taken for a finding about later (compare)
  // instead of a step that failed, or a turn start between the first turn's start and the end
  // seen (the first end not recorded) lets a later turn's end stand for the first's.
  it("unreadable records, and a first turn end not recorded: failed at turn", async () => {
    const broken = played([{ kind: "turn_start", at: 2 }], {
      events: async () => {
        throw new Error("probe/ is not safe");
      },
    });
    const r = await runProbe(broken.deps, TIMEOUTS);
    assert.deepEqual([!r.ok && r.step, !r.ok && r.detail], ["turn", "probe/ is not safe"]);
    const missing = played([
      { kind: "turn_start", at: 2 },
      { kind: "turn_start", at: 15 },
      { kind: "turn_end", at: 20 },
      { kind: "turn_start", at: 21 },
      { kind: "command", at: 22, token: "T1" },
    ]);
    const m = await runProbe(missing.deps, TIMEOUTS);
    assert.deepEqual([m.ok, !m.ok && m.step], [false, "turn"]);
    assert.match(!m.ok ? m.detail : "", /not recorded/);
  });

  // Fails if a session that did not start is cleaned up or not reported at start, a write that
  // failed is not reported at write (and cleaned up), or a cleanup that failed hides the
  // outcome or goes unreported.
  it("a start, a write or a cleanup that fails", async () => {
    const noStart = played([], {
      start: async () => {
        throw new Error("Workspace not trusted.");
      },
    });
    assert.deepEqual(await runProbe(noStart.deps, TIMEOUTS), {
      ok: false,
      step: "start",
      detail: "Workspace not trusted.",
      cleanup: null,
    });
    assert.deepEqual(noStart.calls, []);

    const noWrite = played([{ kind: "turn_start", at: 2 }], {
      write: async () => {
        throw new Error("no_socket");
      },
    });
    const w = await runProbe(noWrite.deps, TIMEOUTS);
    assert.deepEqual([w.ok, !w.ok && w.step, w.cleanup], [false, "send", { ok: true }]);
    assert.equal(noWrite.calls.at(-1), "cleanup");

    const noCleanup = played(
      [
        { kind: "turn_start", at: 2 },
        { kind: "turn_end", at: 20 },
        { kind: "turn_start", at: 21 },
        { kind: "command", at: 22, token: "T1" },
      ],
      {
        cleanup: async () => {
          throw new Error("stop failed");
        },
      },
    );
    assert.deepEqual(await runProbe(noCleanup.deps, TIMEOUTS), {
      ok: true,
      cleanup: { ok: false, detail: "stop failed" },
    });
  });
});

describe("the test session's settings", () => {
  // Fails if the settings allow more or fewer than the hold and the probe's command, use a
  // mode that skips confirmation, lack the hooks for turn start and end (StopFailure too), or
  // lack the environment probe-mark needs; or the session variables are not emptied.
  it("hooks, exactly two allowed commands, the probe's environment", () => {
    const s = JSON.parse(
      probeSettings(
        {
          home: "/home/alice/.batolin",
          id: "0123456789abcdef",
          batolinArgv: ["/usr/bin/node", "/opt/batolin/cli.js"],
        },
        "fedcba9876543210",
      ),
    );
    // The default mode, above the person's and the project's settings; exactly the probe's
    // command with its token, nothing after it.
    assert.deepEqual(s.permissions, {
      defaultMode: "default",
      allow: [
        "Bash(/usr/bin/node /opt/batolin/cli.js probe-mark hold 20)",
        "Bash(/usr/bin/node /opt/batolin/cli.js probe-mark command fedcba9876543210)",
      ],
    });
    assert.deepEqual(Object.keys(s.hooks).sort(), ["Stop", "StopFailure", "UserPromptSubmit"]);
    assert.equal(
      s.hooks.UserPromptSubmit[0].hooks[0].command,
      "/usr/bin/node /opt/batolin/cli.js probe-mark turn_start",
    );
    assert.equal(s.hooks.StopFailure[0].hooks[0].command, s.hooks.Stop[0].hooks[0].command);
    assert.equal(s.env.BATOLIN_HOME, "/home/alice/.batolin");
    assert.equal(s.env.BATOLIN_PROBE, "0123456789abcdef");
    assert.equal(s.env.CLAUDECODE, "");
    // The first turn is kept running by the hold, in the foreground: no sleep, which the host
    // blocks when run on its own.
    const prompt = probePrompt(["/usr/bin/node", "/opt/batolin/cli.js"]);
    assert.match(prompt, /`\/usr\/bin\/node \/opt\/batolin\/cli\.js probe-mark hold 20`/);
    assert.match(prompt, /in the foreground \(not in the background\)/);
    assert.doesNotMatch(prompt, /sleep/);
    assert.match(
      probeLine(["/usr/bin/node", "/opt/batolin/cli.js"], "fedcba9876543210"),
      /`\/usr\/bin\/node \/opt\/batolin\/cli\.js probe-mark command fedcba9876543210`/,
    );
  });
});
