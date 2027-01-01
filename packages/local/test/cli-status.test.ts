// `batolin status`, `seat show` and `wait` (4.7, 4.13; 4.14 status.get, status.follow,
// seat.wait): through main in-process, against a local process run in-process, over the real
// socket. A seat with no host session reports its own state (seat.report `state`), which drives
// the changes here; a source is connected while a connection uses its credential.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import {
  followPrinter,
  SEAT_CELL,
  showSeat,
  status,
  row as statusRow,
  WAIT_DEFAULT_MS,
} from "../src/cli/commands/status.ts";
import { main } from "../src/cli/main.ts";
import { paint } from "../src/cli/waiting.ts";
import { AdapterDeclarations } from "../src/local/adapter-declarations.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { localParts } from "../src/local/process.ts";
import { Signals } from "../src/local/signals.ts";
import { States } from "../src/local/states.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";
import { GH, ok, world } from "./world.ts";

/** hours.get of a computer that takes work at any time. */
const OPEN_HOURS = { closed: false, waiting_long: [], ignored: [] };

assertNotRoot();

function start(argv: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = main(argv, {
    env,
    stdin: Readable.from([]),
    stdout,
    stderr,
    ...(signal === undefined ? {} : { signal }),
  });
  return { code, stdout: () => out.join(""), stderr: () => err.join("") };
}

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const r = start(argv, env);
  const code = await r.code;
  await new Promise((resolve) => setImmediate(resolve));
  return { code, stdout: r.stdout(), stderr: r.stderr() };
}

/**
 * Seat bot (connected, reporting its own state) and source gh (connected), as an operator sees
 * them.
 */
async function setup(t: TestContext) {
  const signals = new Signals({ home: null });
  const w = await world(t, { version: 1, sources: GH }, (store) => ({
    signals,
    states: new States({ store, declarations: new AdapterDeclarations(), signals }),
  }));
  const bot = await w.seat("bot");
  await w.source("gh");
  let seq = 0;
  const report = async (state: string) =>
    ok(await bot.request("seat.report", { seq: ++seq, state }));
  await report("idle");
  return { w, bot, report, env: { BATOLIN_HOME: w.sb.home } as NodeJS.ProcessEnv };
}

describe("batolin status", () => {
  // Fails if a seat or a source is missing from the table, a source shows seat-only columns, the
  // usage and same-name columns are missing, the default line is not the one shown, or --json
  // differs from status.get's result.
  it("lists the default line's seats and sources", async (t) => {
    const { env } = await setup(t);
    const all = await cli(["status"], env);
    assert.equal(all.code, EXIT.ok, all.stderr);
    assert.match(
      all.stdout,
      /^line default\nSEAT +KIND +STATE +SINCE +INSTANCE +UNDELIVERED +USAGE +SAME +NOTE\n/,
    );
    assert.match(all.stdout, /\nbot +seat +idle +\S+ +1\.\d+ +0 +- +-/);
    assert.match(all.stdout, /\ngh +source +connected +\S+ +- +- +- +-/);
    const json = JSON.parse((await cli(["status", "--json"], env)).stdout);
    assert.deepEqual(json.map((o: { seat: string }) => o.seat).sort(), ["bot", "gh"]);
    assert.equal((await cli(["status", "a", "b"], env)).code, EXIT.usage);
  });

  // Fails if the line argument does not choose the line (the connection's, 4.14 hello `line`),
  // or a seat may look at another line than its own.
  it("shows the given line; a seat may only show its own", async (t) => {
    const { env, w } = await setup(t);
    const same = await cli(["status", "default", "--json"], env);
    assert.deepEqual(
      JSON.parse(same.stdout)
        .map((o: { seat: string }) => o.seat)
        .sort(),
      ["bot", "gh"],
    );
    const other = await cli(["status", "ops"], env);
    assert.deepEqual(
      [other.code, other.stdout],
      [EXIT.ok, "line ops\nno seats or sources\n"],
      "an operator may look",
    );
    const credential = w.store.identities.issueCredential("seat", "default", "bot").credential;
    const asSeat = await cli(["status", "ops"], { ...env, BATOLIN_CREDENTIAL: credential });
    assert.equal(asSeat.code, EXIT.error);
    assert.match(asSeat.stderr, /^batolin: bad_request: /);
    assert.equal(
      (await cli(["status", "default"], { ...env, BATOLIN_CREDENTIAL: credential })).code,
      EXIT.ok,
    );
  });

  // Fails if --follow does not print the current states and then each change (as NDJSON stream
  // events with --json, synced among them), or does not end with 130 on interruption and with 4
  // when the local process stops.
  it("--follow prints the current states, then each change", async (t) => {
    const { w, report, env } = await setup(t);
    const stop = new AbortController();
    const text = start(["status", "--follow"], env, stop.signal);
    const json = start(["status", "--follow", "--json"], env);
    await until(() => /\bbot {2}idle\b/.test(text.stdout()) && /"synced"/.test(json.stdout()));
    assert.match(text.stdout(), /\bgh {2}connected\b/, "the source too");
    await report("working");
    await until(() => /\bbot {2}working\b/.test(text.stdout()) && /"working"/.test(json.stdout()));
    stop.abort();
    assert.equal(await text.code, 130);
    const events = json
      .stdout()
      .trimEnd()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.deepEqual([...new Set(events.map((e) => e.event))].sort(), ["state", "synced"]);
    assert.deepEqual(
      events.filter((e) => e.status?.seat === "bot").map((e) => e.status.state),
      ["idle", "working"],
    );
    await w.local.shutdown();
    assert.equal(await json.code, EXIT.unreachable);
    assert.match(json.stderr(), /the status stream ended: shutdown/);
  });

  // Fails if --follow on a line with nothing on it exits instead of saying it waits, a seat that
  // appears later is not shown, or one unregistered is not marked gone.
  it("--follow keeps following: waits, then seats that appear and go", async (t) => {
    const w = await world(t);
    const env = { BATOLIN_HOME: w.sb.home } as NodeJS.ProcessEnv;
    const stop = new AbortController();
    const text = start(["status", "--follow"], env, stop.signal);
    await until(() => text.stdout().includes("waiting for seats or sources on line default"));
    await w.seat("bot");
    await until(() => /\bbot {2}unknown\b/.test(text.stdout()));
    const op = await w.open();
    ok(await op.request("seat.unregister", { seat: "bot" }));
    await until(() => text.stdout().includes("bot  gone (released)"));
    await until(() => text.stdout().split("waiting for seats").length === 3, 3000);
    stop.abort();
    assert.equal(await text.code, 130);
  });
});

describe("batolin seat show", () => {
  // Fails if --follow prints the seat again for an event in which only its signals and when it was
  // last active differ (4.14: a session following pays for each), or not for a new state; or
  // --json leaves an event out.
  it("--follow: not again when only last active reads otherwise", async (t) => {
    const { bot, env } = await setup(t);
    const stop = new AbortController();
    const text = start(["seat", "show", "bot", "--follow"], env, stop.signal);
    const json = start(["seat", "show", "bot", "--follow", "--json"], env, stop.signal);
    const events = () =>
      json
        .stdout()
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l).status);
    await until(() => text.stdout().includes("state: idle") && events().length === 1);
    const context_window = { used_percentage: 42, context_window_size: 200_000 };
    const said = (seq: number, fields: Record<string, unknown>) =>
      bot.request("seat.report", { seq, ...fields });
    ok(await said(100, { observed: { context_window } }));
    await until(() => events().length === 2);
    assert.notEqual(events()[0].last_active, events()[1].last_active);
    ok(await said(101, { state: "working" }));
    await until(() => text.stdout().includes("state: working") && events().length === 3);
    assert.equal(text.stdout().split("seat: bot\n").length - 1, 2, text.stdout());
    stop.abort();
    assert.deepEqual([await text.code, await json.code], [130, 130]);
  });

  // Fails if a field of the seat's state object is not shown, or a source shows more than its
  // line, name, state, since and usage.
  it("shows a seat in full, and a source by its five fields", async (t) => {
    const { env } = await setup(t);
    const seat = await cli(["seat", "show", "bot"], env);
    assert.equal(seat.code, EXIT.ok, seat.stderr);
    const [head, ...lines] = seat.stdout.trimEnd().split("\n");
    assert.equal(head, "line default");
    assert.deepEqual(
      lines.map((l) => l.split(":")[0]),
      [
        "seat",
        "name",
        "about",
        "line",
        "state",
        "instance",
        "host",
        "session",
        "last active",
        "capabilities",
        "undelivered",
        "unconfirmed",
        "usage",
        "waiting for",
        "same-name sessions",
        "session name",
        "launcher",
        "open",
        "attach",
      ],
    );
    assert.equal(lines[0], "seat: bot");
    assert.match(lines[4] ?? "", /^state: idle \(since \d{4}-\d\d-\d\d \d\d:\d\d\)$/);
    assert.match(
      lines[9] ?? "",
      /^capabilities: push none; take now, turn, passive; no confirmation$/,
    );
    assert.equal(lines.at(-2), "open: -");
    assert.equal(lines.at(-1), "attach: -", "an operator's: no instance here, none");
    const source = await cli(["seat", "show", "gh"], env);
    assert.deepEqual(
      source.stdout
        .trimEnd()
        .split("\n")
        .slice(1)
        .map((l) => l.split(":")[0]),
      ["source", "line", "state", "usage"],
    );
    assert.match(
      source.stdout,
      /^line default\nsource: gh\nline: default\nstate: connected \(since \d{4}-\d\d-\d\d \d\d:\d\d\)\nusage: none\n$/,
    );
    const json = JSON.parse((await cli(["seat", "show", "gh", "--json"], env)).stdout);
    assert.deepEqual(Object.keys(json[0]).sort(), ["line", "seat", "since", "state", "usage"]);
    assert.equal((await cli(["seat", "show"], env)).code, EXIT.usage);
  });
});

describe("the launcher's account", () => {
  // Fails if a person has to look in the run log for why a seat does not come up, or is not told
  // what to do, while batolin still tries by itself; or if another session is told the host's words.
  it("a seat that could not be started: why, and what to do, while it backs off", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    const start = { argv: ["x"], cwd: sb.home, prompt: "p" };
    const seats = [{ line: "default", name: "dev", kind: "x", run: "always", start }];
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats }), {
      mode: 0o600,
    });
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const conn = await sb.raw();
    t.after(() => conn.close());
    const client = { kind: "adapter", version: "0" };
    await conn.helloReply({ client, adapter: testDeclaration("x") });
    await conn.request("adapter.attach");
    // Failed at each try, so it backs off for longer than this test takes to look.
    for (let n = 0; n < 3; n++) {
      const { launch } = await conn.next((f) => f["event"] === "launch");
      const reason = "no such file: /home/alice/bin/x";
      await conn.request("adapter.failed", { launch, reason, code: "not_started" });
    }
    const env = { BATOLIN_HOME: sb.home } as NodeJS.ProcessEnv;
    const said =
      /dev.*could not be started at \d{4}-\d\d-\d\d \d\d:\d\d \(not_started: no such file: \/home\/alice\/bin\/x\); it is tried again at \d{4}-\d\d-\d\d \d\d:\d\d, or now with batolin seat clear dev --line default/;
    for (const argv of [["status"], ["seat", "show", "dev"], ["doctor"]]) {
      const { stdout } = await cli(argv, env);
      assert.match(stdout.replaceAll("\n", " "), said, argv.join(" "));
    }
    const other = await sb.raw();
    t.after(() => other.close());
    const { caller } = (await other.helloReply({ client: { kind: "x" }, pid: undefined })) as {
      caller: { kind: string };
    };
    assert.equal(caller.kind, "unclaimed");
    const seen = JSON.stringify(await other.request("status.get", { seat: "dev" }));
    assert.match(seen, /"not_started"/);
    assert.doesNotMatch(seen, /alice/);
  });

  // Fails if the state object's launcher account (4.14 `launcher`) is not shown, in status's note
  // and in seat show, with its parameters.
  it("is shown with its parameters in status and seat show", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    const seat = {
      line: "default",
      name: "dev",
      kind: "claude-code",
      run: "always",
      start: { argv: ["claude"], cwd: "/srv" },
    };
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats: [seat] }), {
      mode: 0o600,
    });
    // Wired as runLocalProcess wires it: a launcher with no adapter online.
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const env = { BATOLIN_HOME: sb.home } as NodeJS.ProcessEnv;
    const status = await cli(["status"], env);
    assert.match(
      status.stdout,
      /\ndev +seat +\S+ +\S+ +- +0 +seat_hour 30, line_day 1000, \S.*? +- +launcher: no_adapter \(kind claude-code\)\n/,
    );
    const show = await cli(["seat", "show", "dev"], env);
    assert.match(show.stdout, /\nlauncher: no_adapter \(kind claude-code\)\n/);
  });
});

describe("batolin wait", () => {
  // Fails if wait does not return once the seat reaches a state in --until, or a timeout is not
  // exit 3, or a local process error (an unknown --after) is not exit 1 with its code.
  it("returns when the state is reached; times out with exit 3; errors are exit 1", async (t) => {
    const { report, env } = await setup(t);
    await report("working");
    const waiting = start(["wait", "bot", "--until", "idle,blocked", "--timeout", "10s"], env);
    await new Promise((r) => setTimeout(r, 100));
    await report("idle");
    assert.equal(await waiting.code, EXIT.ok, waiting.stderr());
    assert.match(waiting.stdout(), /^bot: idle \(since \d{4}-\d\d-\d\d \d\d:\d\d\)\n$/);
    const late = await cli(["wait", "bot", "--until", "blocked", "--timeout", "300ms"], env);
    assert.equal(late.code, EXIT.timeout);
    assert.match(late.stderr, /^batolin: timeout: /);
    const after = await cli(
      [
        "wait",
        "bot",
        "--until",
        "idle",
        "--after",
        "01JDZ3F0R8P2C6X1Z9Y3K7M5QB",
        "--timeout",
        "1s",
      ],
      env,
    );
    assert.equal(after.code, EXIT.error);
    assert.match(after.stderr, /^batolin: not_found: /);
  });

  // Fails if a source cannot be waited on for connected, or a seat-only state passes for it.
  it("a source waits for connected or disconnected only", async (t) => {
    const { env } = await setup(t);
    const r = await cli(["wait", "gh", "--until", "connected"], env);
    assert.deepEqual(
      [r.code, r.stdout.replace(/since [^)]+/, "since T")],
      [EXIT.ok, "gh: connected (since T)\n"],
    );
    const bad = await cli(["wait", "gh", "--until", "idle", "--timeout", "1s"], env);
    assert.equal(bad.code, EXIT.error);
    assert.match(bad.stderr, /^batolin: bad_request: /);
  });

  // Fails if the default limit (10 minutes), --timeout 0 (no timeout_ms) or a duration is not
  // turned into seat.wait's timeout_ms as 4.13 says, or --until and --after are not passed.
  it("turns its options into seat.wait's parameters", async (t) => {
    const sb = new Sandbox(t);
    const seen: Record<string, unknown>[] = [];
    const local = inProcessWithStore(t, sb, {
      requests: [
        [
          "seat.wait",
          (ctx: RequestContext) => {
            seen.push(ctx.request.frame);
            return {
              line: "default",
              seat: "bot",
              state: "idle",
              since: "2026-12-03T00:00:00.000Z",
            };
          },
        ],
      ],
    });
    await local.start(identity(sb.home));
    const env = { BATOLIN_HOME: sb.home } as NodeJS.ProcessEnv;
    const params = async (...argv: string[]) => {
      assert.equal((await cli(["wait", "bot", ...argv], env)).code, EXIT.ok);
      const { id: _id, op: _op, ...rest } = seen.at(-1) as Record<string, unknown>;
      return rest;
    };
    assert.deepEqual(await params("--until", "idle"), {
      seat: "bot",
      until: ["idle"],
      timeout_ms: WAIT_DEFAULT_MS,
    });
    assert.equal(WAIT_DEFAULT_MS, 600_000, "10 minutes (4.13)");
    assert.deepEqual(await params("--until", "idle,blocked", "--timeout", "0"), {
      seat: "bot",
      until: ["idle", "blocked"],
    });
    assert.equal((await params("--until", "idle", "--timeout", "30m"))["timeout_ms"], 1_800_000);
    assert.equal((await params("--until", "idle", "--timeout", "90"))["timeout_ms"], 90_000);
    assert.equal((await params("--until", "idle", "--timeout", "250ms"))["timeout_ms"], 250);
    assert.equal(
      (await params("--until", "idle", "--after", "01JDZ3F0R8P2C6X1Z9Y3K7M5QB"))["after"],
      "01JDZ3F0R8P2C6X1Z9Y3K7M5QB",
    );
    for (const bad of [["--until", "idle", "--timeout", "soon"], ["--until", ""], []]) {
      assert.equal((await cli(["wait", "bot", ...bad], env)).code, EXIT.usage, bad.join(" "));
    }
  });
});

describe("status --follow's output after lost", () => {
  // Fails if a name shown before a lost and not sent again before synced vanishes without a
  // line (the stream sends no gone for it, 4.14), or one sent again is marked gone.
  it("names not sent again are marked gone (unknown)", () => {
    const out: string[] = [];
    const err: string[] = [];
    const print = followPrinter(
      {
        json: false,
        emit: () => {},
        stdout: { write: (s: string) => out.push(s) } as never,
        stderr: { write: (s: string) => err.push(s) } as never,
      },
      "default",
      { out: "en", err: "en" },
    );
    const state = (seat: string) => ({
      event: "state",
      status: { line: "default", seat, state: "idle", since: "2026-12-08T10:00:00.000Z" },
    });
    print(state("a"));
    print(state("b"));
    print({ event: "synced" });
    out.length = 0;
    print({ event: "lost", count: 3 });
    print(state("a"));
    print({ event: "synced" });
    assert.deepEqual(
      out.filter((l) => l.includes("gone")),
      ["b  gone (unknown)\n"],
    );
    assert.match(err.join(""), /3 updates were dropped/);
    assert.ok(out[0]?.startsWith("2026-12-08T10:00:00.000Z  a  idle"), "the state again, as said");
  });

  // Fails if an event whose line would read the same as the last printed is printed (a session
  // following pays for each, 4.14); one that differs, or comes after a gone, is not; or --json
  // leaves one out.
  it("a line that would read the same is not printed again; --json gives every event", () => {
    const out: string[] = [];
    const events: unknown[] = [];
    const printer = (json: boolean) =>
      followPrinter(
        {
          json,
          emit: (e: unknown) => events.push(e),
          stdout: { write: (s: string) => out.push(s) } as never,
          stderr: { write: () => true } as never,
        },
        "default",
        { out: "en", err: "en" },
      );
    const state = (seat: string, state: string, used: number) => ({
      event: "state",
      status: {
        ...{ line: "default", seat, state, since: "2026-12-08T10:00:00.000Z", instance: "1.1" },
        signals: { context: { state: "known", used_percent: used } },
      },
    });
    const all = [
      state("a", "idle", 10),
      state("b", "idle", 10),
      state("a", "idle", 20),
      state("a", "working", 20),
      state("a", "idle", 20),
      { event: "gone", seat: "a", reason: "released" },
      state("a", "idle", 20),
    ];
    const text = printer(false);
    for (const e of all) text(e);
    assert.deepEqual(
      out.map((l) => l.trim().split(/ +/).slice(1, 3).join(" ")),
      ["a idle", "b idle", "a working", "a idle", "gone (released)", "a idle"],
    );
    const json = printer(true);
    for (const e of all) json(e);
    assert.equal(events.length, all.length);
  });
});

describe("batolin status: names on other devices (4.13, 4.14 remote_reason)", () => {
  const remote = (over: Record<string, unknown>) => ({
    line: "team",
    seat: "ops",
    state: "working",
    since: "2026-12-14T08:00:00.000Z",
    instance: "2.1",
    host: null,
    session_id: null,
    last_active: null,
    capabilities: null,
    undelivered: null,
    unconfirmed: null,
    usage: [],
    waiting_for: null,
    same_name: [],
    name_mismatch: null,
    batches_full: null,
    host_note: null,
    failed_deliveries: 0,
    launcher: null,
    open: null,
    device_name: "laptop",
    remote_reason: null,
    ...over,
  });

  // Fails if a person is not shown the name for people first, with the seat's; if a session, which
  // sends to what it reads there, is; or if a name passes for a state, to be painted as one.
  it("a seat's name for people first, for a person only", () => {
    const o = remote({ title: 'a" (x) seat ✗ failed' });
    assert.equal(statusRow(o, "en")[0], o.seat);
    const cell = statusRow(o, "en", true)[0] as string;
    assert.equal(cell, `"a\\" (x) seat ✗ failed" (${o.seat})`);
    const line = `${cell}  seat  ✗ failed`;
    const painted = paint({}, `${SEAT_CELL} +seat +`)(line);
    assert.equal(painted.indexOf("\u001b"), line.lastIndexOf("✗"));
    assert.equal(statusRow(remote({}), "en", true)[0], o.seat);
  });

  // Fails if status, looked at by a person, does not colour the state of a seat that has a name for
  // people, or shows that name to a session.
  it("status: the name and the state's colour, for a person", async () => {
    const seat = remote({ state: "failed", title: "Shop page" });
    const run = async (session: boolean) => {
      const out: string[] = [];
      const client = {
        caller: { kind: "operator", line: "team" },
        request: async (op: string) =>
          op === "status.get" ? [seat] : op === "hours.get" ? OPEN_HOURS : {},
        close: () => {},
      };
      const tty = Object.assign(new PassThrough(), { isTTY: true });
      const ctx = {
        ...{ json: false, env: { LANG: "en_US.UTF-8", TERM: "xterm" }, stdout: tty, stderr: tty },
        signal: new AbortController().signal,
        ...{ language: async () => "en", connect: async () => client },
        inHostSession: async () => session,
        emit: (_: unknown, text: () => string, paint?: (t: string) => string) =>
          out.push(paint === undefined ? text() : paint(text())),
      } as never;
      assert.equal(await status.run(ctx, { values: {} as never, positionals: [] }), EXIT.ok);
      return out.join("");
    };
    const marked = (text: string) => text.replaceAll("\u001b", "ESC");
    assert.match(marked(await run(false)), /^"Shop page" \(ops\) +seat +ESC\[\d+m✗/m);
    const read = marked(await run(true));
    assert.match(read, /^ops +seat +failed/m);
    assert.doesNotMatch(read, /ESC/);
  });

  // Fails if a session that was given its seat, and is named as another, is not said to stay, with
  // what moves it (0057); if that is said of one it does not work for (batolin started it, or it
  // follows its name); or if a name that is no seat's is made something to look at.
  it("a session named otherwise than its seat", () => {
    const note = (name_mismatch: string, follows_name: boolean | null) =>
      statusRow(
        remote({ device_name: null, remote_reason: null, name_mismatch, follows_name }),
        "en",
      ).join(" ");
    assert.match(note("team:qa", false), /it is still team:ops .*batolin join team:qa/);
    assert.doesNotMatch(note("notes", false), /notes/);
    for (const by of [true, null]) {
      assert.match(note("team:qa", by), /its session is named "?team:qa/);
      assert.doesNotMatch(note("team:qa", by), /batolin join/);
    }
  });

  // Fails if a seat on another device is not said to be on its device (on another device when
  // the device is not named: another user's), its state's absence not said with its reason, or
  // its undelivered and a missing since are shown as this device's numbers.
  it("on which device; why its state is unknown", () => {
    assert.deepEqual(statusRow(remote({}), "en"), [
      "ops",
      "seat",
      "working",
      "2026-12-14T08:00:00.000Z",
      "2.1",
      "-",
      "-",
      "-",
      "on laptop",
    ]);
    const never = statusRow(
      remote({ state: "unknown", since: null, instance: null, remote_reason: "not_reported" }),
      "en",
    );
    assert.equal(never[3], "-");
    assert.equal(never[8], "on laptop; state unknown: not reported yet");
    assert.equal(
      statusRow(
        remote({ device_name: null, state: "unknown", remote_reason: "holder_offline" }),
        "en",
      )[8],
      "on another device; state unknown: its device is offline",
    );
    assert.equal(
      statusRow(remote({ state: "unknown", remote_reason: "offline" }), "en")[8],
      "on laptop; state unknown: not connected to the hub (listed as last pulled)",
    );
    const source = statusRow(
      {
        line: "team",
        seat: "hook",
        state: "unknown",
        since: null,
        usage: null,
        remote_reason: "source",
      },
      "en",
    );
    assert.deepEqual(
      [source[1], source[8]],
      ["source", "on another device; state unknown: a source on another device"],
    );
  });

  // Fails if text another device reported (a collaborator's, through status.list) reaches the
  // terminal with its control characters, in status's table or in seat show.
  it("another device's text shown as data", () => {
    const evil = remote({
      seat: "ops",
      since: "\u001b]0;x\u0007",
      instance: "\u001b[2J",
      waiting_for: "\u001b[31mred\u009b",
      state: "blocked",
    });
    const texts = [...statusRow(evil, "en"), showSeat(evil)];
    // No C0 or C1 control character but the newlines seat show puts between its lines.
    const control = (c: string) => {
      const n = c.codePointAt(0) as number;
      return c !== "\n" && (n < 0x20 || (n >= 0x7f && n <= 0x9f));
    };
    for (const text of texts) {
      assert.ok(![...text].some(control), JSON.stringify(text));
    }
    assert.match(statusRow(evil, "en")[8] as string, /waiting for \?\[31mred\?/);
    assert.match(showSeat(evil), /where: on laptop/);
  });
});

describe("batolin status: this device's wildcard seats first (4.8)", () => {
  // Fails if the wildcard seats are not first in the text, or --json's result (status.get's)
  // gets them or asks for them.
  it("first, in the text only", async () => {
    const wildcard = {
      line: "default",
      prefix: "dev",
      kind: "claude-code",
      argv: ["claude"],
      cwd: "/srv",
      permission_mode: null,
      max_running: 2,
      max_names: 8,
      running: 0,
      names: [],
      hold: "local",
      hold_problem: null,
    };
    const run = async (json: boolean) => {
      const out: unknown[] = [];
      const asked: string[] = [];
      const client = {
        caller: { kind: "operator", line: "default" },
        request: async (op: string) => {
          asked.push(op);
          if (op === "status.get") return [];
          if (op === "local.status") {
            return {
              wildcard_seats: [wildcard],
              remote_wildcard_seats: [{ line: "team", prefix: "wk" }],
            };
          }
          if (op === "hours.get") return OPEN_HOURS;
          throw new Error(op);
        },
        close: () => {},
      };
      const ctx = {
        json,
        signal: new AbortController().signal,
        language: async () => "en",
        connect: async () => client,
        emit: (result: unknown, text: () => string) => out.push(json ? result : text()),
      } as never;
      assert.equal(await status.run(ctx, { values: {} as never, positionals: [] }), EXIT.ok);
      return { out, asked };
    };
    assert.equal(
      (await run(false)).out[0],
      "wildcard seat dev… on line default: claude in /srv; running 0/2, names 0/8; hold local\nwildcard seat wk… on line team: on another device (a new name under it is started there)\nline default\nno seats or sources",
    );
    const json = await run(true);
    assert.deepEqual(json.out, [[]]);
    assert.deepEqual(json.asked, ["status.get"]);
  });
});

describe("batolin status: sessions not back in the seat they joined (4.2)", () => {
  // Fails if they are not said after the seats, with who has the seat now; or --json asks for it.
  it("last, in the text only", async () => {
    const since = "2026-12-24T00:00:00.000Z";
    const seat = { line: "team", seat: "dev", state: "idle", since, session_name: "other" };
    const refused = {
      ...{ host: "claude-code", session_id: "s1", name: "notes", line: "team", seat: "dev" },
      reason: "superseded",
    };
    for (const json of [false, true]) {
      const out: unknown[] = [];
      const client = {
        caller: { kind: "operator", line: "team" },
        request: async (op: string) => {
          if (op === "status.get") return [seat];
          if (op === "local.status" && !json) return { joins_refused: [refused] };
          if (op === "hours.get") return OPEN_HOURS;
          throw new Error(op);
        },
        close: () => {},
      };
      const ctx = {
        json,
        signal: new AbortController().signal,
        language: async () => "en",
        connect: async () => client,
        emit: (result: unknown, text: () => string) => out.push(json ? result : text()),
      } as never;
      assert.equal(await status.run(ctx, { values: {} as never, positionals: [] }), EXIT.ok);
      if (json) assert.deepEqual(out, [[seat]]);
      else {
        const last = String(out[0]).split("\n").at(-1);
        assert.match(last ?? "", /“notes” is team:dev no more: “other” took the seat/);
      }
    }
  });
});

describe("batolin status: proposals waiting for this device (4.13 #258)", () => {
  /** status run against a stand-in local process: status.get none, local.status `cloud`. */
  const run = async (cloud: unknown, json: boolean) => {
    const out: unknown[] = [];
    const asked: string[] = [];
    const client = {
      caller: { kind: "operator", line: "team" },
      request: async (op: string) => {
        asked.push(op);
        if (op === "status.get") return [];
        if (op === "local.status") return { cloud };
        if (op === "hours.get") return OPEN_HOURS;
        throw new Error(op);
      },
      close: () => {},
    };
    const ctx = {
      json,
      signal: new AbortController().signal,
      language: async () => "en",
      connect: async () => client,
      emit: (result: unknown, text: () => string) => out.push(json ? result : text()),
    } as never;
    assert.equal(await status.run(ctx, { values: {} as never, positionals: [] }), EXIT.ok);
    return { out, asked };
  };

  // Fails if the line is not first when proposals wait for this device, is printed when none
  // do or the count is not known, or --json's result (status.get's) gets it or asks for it.
  it("first, in the text only", async () => {
    const two = await run({ confirmable: 2 }, false);
    assert.equal(
      two.out[0],
      "2 things wait for you to confirm: batolin confirm\nline team\nno seats or sources",
    );
    for (const cloud of [{ confirmable: 0 }, { confirmable: null }, {}]) {
      assert.equal((await run(cloud, false)).out[0], "line team\nno seats or sources");
    }
    const json = await run({ confirmable: 2 }, true);
    assert.deepEqual(json.out, [[]]);
    assert.deepEqual(json.asked, ["status.get"], "not asked for --json");
  });
});

describe("batolin status: what comes first, both (4.13, 4.8)", () => {
  // Fails if, with proposals waiting and a wildcard seat, the waiting line is not first and the
  // wildcard seat's next, or local.status is asked more than once for them.
  it("the proposals waiting, then the wildcard seats; one local.status", async () => {
    const asked: string[] = [];
    const out: string[] = [];
    const client = {
      caller: { kind: "operator", line: "default" },
      request: async (op: string) => {
        asked.push(op);
        if (op === "status.get") return [];
        if (op === "hours.get") return OPEN_HOURS;
        return {
          cloud: { confirmable: 1 },
          wildcard_seats: [
            {
              line: "default",
              prefix: "dev",
              kind: "claude-code",
              argv: ["claude"],
              cwd: "/srv",
              permission_mode: null,
              max_running: 2,
              max_names: 8,
              running: 0,
              names: [],
              hold: "local",
              hold_problem: null,
            },
          ],
        };
      },
      close: () => {},
    };
    const ctx = {
      json: false,
      language: async () => "en",
      signal: new AbortController().signal,
      connect: async () => client,
      emit: (_r: unknown, text: () => string) => out.push(text()),
    } as never;
    assert.equal(await status.run(ctx, { values: {} as never, positionals: [] }), EXIT.ok);
    assert.deepEqual(out[0]?.split("\n").slice(0, 2), [
      "1 thing waits for you to confirm: batolin confirm",
      "wildcard seat dev… on line default: claude in /srv; running 0/2, names 0/8; hold local",
    ]);
    assert.deepEqual(asked, ["status.get", "local.status", "line.describe", "hours.get"]);
  });
});
