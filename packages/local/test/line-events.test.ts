// The run log's `line` events (4.14, decision 0022): a line appearing, removed, or becoming the
// current one; and log.query and log.follow, filtering by a line, showing every line's.

import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { LineEvents } from "../src/local/line-events.ts";
import { Signal } from "../src/local/process.ts";
import type { RunEvent } from "../src/local/store/store.ts";
import { assertNotRoot } from "./helpers.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

describe("LineEvents", () => {
  // Fails if the lines there at the start are told of as appearing, a new line is not told of
  // (or told of twice), a line gone is not told of as removed, or the events are not in order.
  it("compared with the last set: appeared, removed; none at the start", () => {
    let lines = ["default", "ops"];
    const events: RunEvent[] = [];
    const ev = new LineEvents({
      lines: () => lines,
      append: (e) => events.push(e),
      now: () => Date.parse("2026-12-12T00:00:00.000Z"),
      timers: null,
    });
    ev.check();
    assert.equal(events.length, 0, "nothing changed");
    lines = ["default", "qa", "beta"];
    ev.check();
    ev.check();
    assert.deepEqual(
      events.map((e) => [e.type, e.line, e.action]),
      [
        ["line", "beta", "appeared"],
        ["line", "qa", "appeared"],
        ["line", "ops", "removed"],
      ],
    );
    ev.current("qa");
    assert.deepEqual(events.at(-1), {
      ts: "2026-12-12T00:00:00.000Z",
      type: "line",
      line: "qa",
      action: "current",
    });
  });

  // Fails if a failing look at the lines (the store closing) throws out of the check, or makes
  // the next check tell of every line as new.
  it("a failing look is skipped", () => {
    let fail = false;
    const events: RunEvent[] = [];
    const ev = new LineEvents({
      lines: () => {
        if (fail) throw new Error("closed");
        return ["default"];
      },
      append: (e) => events.push(e),
      timers: null,
    });
    fail = true;
    ev.check();
    fail = false;
    ev.check();
    assert.deepEqual(events, []);
  });
});

describe("line events in the local process", () => {
  /** A local process whose periodic line check runs when `tick` is called. */
  async function setup(t: Parameters<typeof world>[0]) {
    let tick = () => {};
    const planned = new Signal();
    const w = await world(t, { version: 1 }, () => ({
      planned,
      lineCheckTimers: {
        setInterval: (fn: () => void) => {
          tick = fn;
          return 1;
        },
        clearInterval: () => {},
      },
    }));
    const lineEvents = () =>
      w.store
        .queryEvents({ line: "default", limit: 100 })
        .map((r) => r.event)
        .filter((e) => e.type === "line")
        .reverse()
        .map((e) => [e.line, e.action]);
    return { w, tick: () => tick(), lineEvents, planned };
  }

  // Fails if a directory made under lines/ by hand, and then removed, is not told of at the next
  // periodic check (nothing else tells of it), or is told of before.
  it("a directory under lines/: appeared, then removed, at the periodic check", async (t) => {
    const { w, tick, lineEvents } = await setup(t);
    const dir = join(w.sb.home, "lines", "ops");
    mkdirSync(dir, { mode: 0o700 });
    assert.deepEqual(lineEvents(), [], "not before the check");
    tick();
    assert.deepEqual(lineEvents(), [["ops", "appeared"]]);
    rmSync(dir, { recursive: true });
    tick();
    assert.deepEqual(lineEvents(), [
      ["ops", "appeared"],
      ["ops", "removed"],
    ]);
  });

  // Fails if a line joined on the control plane (device lines add, line share: cloud.lines) is
  // not told of at once as appeared, a leave with nothing of it here as removed, or a leave of a
  // line with a seat here is told as removed (4.15 "列出的 line"); or if line.list does not list
  // a line only joined, with local false, joined true and its counts 0.
  it("joined and left on the control plane: appeared, removed; line.list's local and joined", async (t) => {
    const { w, lineEvents } = await setup(t);
    w.store.identities.newInstance("both", "dev", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    w.store.cloudLines.setJoined(["shared", "both"]);
    assert.deepEqual(lineEvents(), [
      ["both", "appeared"],
      ["shared", "appeared"],
    ]);
    // A message seen on the line from another device: still 0 here, nothing of it being local.
    w.store.appendEvent({ ts: new Date().toISOString(), type: "accepted", line: "shared" });
    const op = await w.open();
    const listed = ok(await op.request("line.list")) as unknown as Record<string, unknown>[];
    const shared = listed.find((l) => l["line"] === "shared");
    assert.deepEqual(
      { ...shared, rules: undefined },
      {
        line: "shared",
        local: false,
        joined: true,
        seats: 0,
        sources: 0,
        messages_hour: 0,
        limited_hour: 0,
        blocked: 0,
        failed: 0,
        rules: undefined,
        title: null,
        about: null,
        pending: false,
      },
    );
    const both = listed.find((l) => l["line"] === "both");
    assert.equal(both?.["local"], true);
    assert.equal(both?.["joined"], true);
    w.store.cloudLines.setJoined([]);
    assert.deepEqual(
      lineEvents(),
      [
        ["both", "appeared"],
        ["shared", "appeared"],
        ["shared", "removed"],
      ],
      "both still has its seat here: not removed",
    );
  });

  // Fails if a seat registered on a new line does not make it appear at once (without the
  // periodic check).
  it("a seat registered on a new line: appeared at once", async (t) => {
    const { w, lineEvents } = await setup(t);
    w.store.identities.newInstance("qa", "dev", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    assert.deepEqual(lineEvents(), [["qa", "appeared"]]);
  });

  // Fails if a source registered on a new line does not make it appear at once (without the
  // periodic check): the onSourceAdded trigger.
  it("a source registered on a new line: appeared at once", async (t) => {
    const { w, lineEvents } = await setup(t);
    w.store.identities.issueCredential("source", "ci", "build");
    assert.deepEqual(lineEvents(), [["ci", "appeared"]]);
  });

  // Fails if a seat declared in config.json on a new line does not appear as soon as the
  // configuration is adopted (without the periodic check): its `files` event is the trigger.
  it("a seat declared on a new line: appeared when config.json is adopted", async (t) => {
    const { w, lineEvents, planned } = await setup(t);
    writeFileSync(
      join(w.sb.home, "config.json"),
      JSON.stringify({
        version: 1,
        seats: [
          {
            line: "ops",
            name: "dev",
            kind: "claude-code",
            run: "always",
            start: { argv: ["claude"], cwd: "/srv" },
          },
        ],
      }),
      { mode: 0o600 },
    );
    planned.fire();
    assert.deepEqual(lineEvents(), [["ops", "appeared"]]);
  });

  // Fails if a line directory removed by hand is not told of as removed once a rules file event
  // (`files`) comes for it (without the periodic check): the files trigger.
  it("a line directory removed: removed at the files event", async (t) => {
    const { w, tick, lineEvents } = await setup(t);
    const dir = join(w.sb.home, "lines", "ops");
    mkdirSync(dir, { mode: 0o700 });
    tick();
    rmSync(dir, { recursive: true });
    w.store.appendEvent({
      ts: new Date().toISOString(),
      type: "files",
      file: "lines/ops/rules.json",
      reason: "forgotten",
    });
    assert.deepEqual(lineEvents(), [
      ["ops", "appeared"],
      ["ops", "removed"],
    ]);
  });

  // Fails if line.use does not tell of the current line changing, or tells of it again when it
  // stays the same.
  it("line.use: current, once per change", async (t) => {
    const { w, tick, lineEvents } = await setup(t);
    mkdirSync(join(w.sb.home, "lines", "ops"), { mode: 0o700 });
    tick();
    const op = await w.open();
    ok(await op.request("line.use", { line: "ops" }));
    ok(await op.request("line.use", { line: "ops" }));
    assert.deepEqual(lineEvents(), [
      ["ops", "appeared"],
      ["ops", "current"],
    ]);
  });

  // Fails if log.query or log.follow on one line leaves out another line's `line` events (a view
  // of one line must hear of the others), or lets in that line's other events.
  it("log.query and log.follow on default: every line's line events", async (t) => {
    const { w, tick } = await setup(t);
    const op = await w.open();
    const opened = await op.request("log.follow", {});
    assert.equal(opened["ok"], true);
    w.store.appendEvent({ ts: new Date().toISOString(), type: "state", line: "ops", seat: "x" });
    mkdirSync(join(w.sb.home, "lines", "ops"), { mode: 0o700 });
    tick();
    const followed = (await op.next((f) => f["event"] === "log"))["record"] as RunEvent;
    assert.deepEqual([followed.type, followed.line, followed.action], ["line", "ops", "appeared"]);
    const queried = ok(await op.request("log.query", {})) as { events: RunEvent[] };
    const ops = queried.events.filter((e) => e.line === "ops");
    assert.deepEqual(
      ops.map((e) => e.type),
      ["line"],
      "the line event, not ops's state event",
    );
  });
});

// Fails if a seat (not an operator) is shown another line's `line` events, by log.follow or
// log.query: it learns of no other line (line.list gives a seat its own only); its own line's
// still come.
it("a seat: its own line's line events only", async (t) => {
  let tick = () => {};
  const w = await world(t, { version: 1 }, () => ({
    lineCheckTimers: {
      setInterval: (fn: () => void) => {
        tick = fn;
        return 1;
      },
      clearInterval: () => {},
    },
  }));
  const dev = await w.seat("dev");
  const opened = await dev.request("log.follow", {});
  assert.equal(opened["ok"], true);
  mkdirSync(join(w.sb.home, "lines", "ops"), { mode: 0o700 });
  tick();
  w.store.appendEvent({
    ts: new Date().toISOString(),
    type: "line",
    line: "default",
    action: "current",
  });
  const followed = (await dev.next((f) => f["event"] === "log"))["record"] as RunEvent;
  assert.deepEqual([followed.type, followed.line], ["line", "default"], "not ops's first");
  const queried = ok(await dev.request("log.query", {})) as { events: RunEvent[] };
  assert.deepEqual(
    queried.events.filter((e) => e.type === "line").map((e) => e.line),
    ["default"],
  );
});
