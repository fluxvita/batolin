import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { eventText } from "../src/cli/text.ts";
import { DATA_ID_FILE, dataDirId } from "../src/data-id.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import type { Conn } from "../src/local/connections.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { FRAME_MARGIN } from "../src/local/queries.ts";
import { ownSetupEvent, setupCaller } from "../src/local/setup.ts";
import type { RunEvent } from "../src/local/store/store.ts";
import { compareVersions } from "../src/semver.ts";
import { workTreeOf } from "../src/work-tree.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

const EUID = process.geteuid?.() ?? 0;

// setup.record and the run log's setup events (4.13 "接入命令", 4.14), the data directory's
// identifier, and the version order local.stop from a session relies on.

const records = (w: Awaited<ReturnType<typeof world>>) =>
  w.store.events().filter((e) => e.type === "setup");

const logOf = async (conn: Awaited<ReturnType<Awaited<ReturnType<typeof world>>["open"]>>) =>
  (ok(await conn.request("log.query", {}))["events"] as { type: string }[]).filter(
    (e) => e.type === "setup",
  );

describe("setup.record (4.14)", () => {
  // Fails if the record names the caller the command line says instead of the connection's
  // identification, takes a source, or takes a malformed report.
  it("the caller from the connection; sources refused; shapes checked", async (t) => {
    const w = await world(t, { version: 1, sources: { ci: { publish: ["t.ci.>"] } } });
    const op = await w.open();
    const dev = await w.seat("dev");
    const u = await w.open({ session_hint: { host: "claude-code", session_id: "u1" } });
    const report = {
      command: "hook install",
      files: ["/home/alice/.claude/settings.json"],
      accounts: [{ host: "claude-code", config_dir: "/home/alice/.claude", action: "add" }],
      caller: "operator",
    };
    ok(await dev.request("setup.record", report));
    ok(await u.request("setup.record", { ...report, command: "line use", accounts: undefined }));
    ok(
      await op.request("setup.record", {
        command: "account add",
        files: ["/home/alice/.batolin/config.json"],
        outcome: "failed",
        message: "it changed while this ran",
      }),
    );
    const got = records(w);
    assert.deepEqual(
      got.map((e) => [e.caller, e.command, e.outcome, e.message]),
      [
        [{ seat: "dev", line: "default" }, "hook install", "intended", undefined],
        [{ session_id: "u1" }, "line use", "intended", undefined],
        ["operator", "account add", "failed", "it changed while this ran"],
      ],
    );
    assert.deepEqual(got[0]?.accounts, report.accounts);
    assert.equal(got[0]?.line, undefined, "no line: device-wide");
    const ci = await w.source("ci");
    assert.equal(code(await ci.request("setup.record", report)), "not_allowed");
    const many = Array.from({ length: 64 }, (_, i) => `/${"d".repeat(4000)}/${i}`);
    for (const bad of [
      { files: [] },
      { command: "x", files: [] },
      { command: "start\ncaller=operator", files: [] },
      { command: "local.stop", files: [] },
      { command: "start", files: "a" },
      { command: "start", files: [""] },
      { command: "start", files: ["x".repeat(4097)] },
      { command: "start", files: Array.from({ length: 65 }, () => "/f") },
      { command: "start", files: many },
      { command: "start", files: [], outcome: "done" },
      { command: "start", files: [], message: "only with failed" },
      { command: "start", files: [], accounts: [{ host: "h", config_dir: "/d", action: "move" }] },
      { command: "start", files: [], accounts: [{ host: "h", config_dir: "", action: "add" }] },
      { command: "start", files: [], accounts: [{ host: "H x", config_dir: "/d", action: "add" }] },
      {
        command: "start",
        files: [],
        accounts: [{ host: "h", config_dir: "/d", action: "add", x: 1 }],
      },
    ]) {
      assert.equal(code(await op.request("setup.record", bad)), "bad_request", JSON.stringify(bad));
    }
    assert.equal(records(w).length, 3, "nothing written for a refused report");
  });

  // Fails if a seat or an unclaimed session sees another caller's setup events (they name files
  // and account directories), or an operator does not see them all, also filtered by a line.
  it("who sees which setup events", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const dev = await w.seat("dev");
    const qa = await w.seat("qa");
    const u1 = await w.open({ session_hint: { host: "claude-code", session_id: "u1" } });
    const u2 = await w.open({ session_hint: { host: "claude-code", session_id: "u2" } });
    for (const c of [op, dev, qa, u1, u2]) {
      ok(await c.request("setup.record", { command: "line use", files: [] }));
    }
    assert.equal((await logOf(op)).length, 5);
    assert.equal((await logOf(await w.open({ line: "other" }))).length, 5, "any line");
    for (const [c, who] of [
      [dev, { seat: "dev", line: "default" }],
      [qa, { seat: "qa", line: "default" }],
      [u1, { session_id: "u1" }],
      [u2, { session_id: "u2" }],
    ] as const) {
      assert.deepEqual(
        (await logOf(c)).map((e) => (e as { caller?: unknown }).caller),
        [who],
      );
    }
  });

  // Fails if an unclaimed session with no session marker is named by anything but null, or sees
  // another such session's events (null is no one's).
  it("no session marker: session_id null, owning nothing", () => {
    const conn = { hello: { client: { kind: "cli" } } } as unknown as Conn;
    const caller = { kind: "unclaimed", line: "default" } as const;
    const none = () => null;
    assert.deepEqual(setupCaller(caller, conn, none), { session_id: null });
    const e = { ts: "", type: "setup", caller: { session_id: null } };
    assert.equal(ownSetupEvent(e, caller, conn, none), false);
    assert.equal(ownSetupEvent({ ...e, caller: "operator" }, caller, conn, none), false);
  });
});

describe("compareVersions", () => {
  // Fails if the precedence is not semantic versioning's: a prerelease below its release,
  // numbers compared numerically, numeric identifiers below words; or a non-version compares.
  it("semantic versioning precedence; anything else is null", () => {
    const order = [
      "0.0.9",
      "0.1.0-alpha",
      "0.1.0-alpha.1",
      "0.1.0-rc.2",
      "0.1.0-rc.10",
      "0.1.0",
      "0.1.1",
      "0.10.0",
      "1.0.0",
    ];
    for (let i = 0; i < order.length; i++) {
      for (let j = 0; j < order.length; j++) {
        assert.equal(
          compareVersions(order[i], order[j]),
          Math.sign(i - j),
          `${order[i]} ${order[j]}`,
        );
      }
    }
    assert.equal(compareVersions("0.1.0+build.7", "0.1.0"), 0);
    assert.equal(compareVersions("1.0.0-1", "1.0.0-a"), -1);
    for (const bad of ["1.0", "01.0.0", "v1.0.0", "1.0.0-", "", 7, undefined]) {
      assert.equal(compareVersions(bad, "1.0.0"), null, String(bad));
      assert.equal(compareVersions("1.0.0", bad), null, String(bad));
    }
  });
});

describe("the data directory's identifier", () => {
  // Fails if the identifier is not 16 hexadecimal characters, changes once made, is readable by
  // others, or a file that is not one is taken as one.
  it("made once, owner only, kept; a bad file refused", (t) => {
    const dir = (name: string) => {
      const d = join(new Sandbox(t).home, name);
      mkdirSync(d, { mode: 0o700 });
      return d;
    };
    const home = dir("a");
    const id = dataDirId(home);
    assert.match(id, /^[0-9a-f]{16}$/);
    assert.equal(dataDirId(home), id);
    assert.equal(statSync(join(home, DATA_ID_FILE)).mode & 0o777, 0o600);
    assert.equal(readFileSync(join(home, DATA_ID_FILE), "utf8"), `${id}\n`);
    assert.notEqual(dataDirId(dir("b")), id);
    const odd = dir("c");
    writeFileSync(join(odd, DATA_ID_FILE), "/home/alice\n", { mode: 0o600 });
    assert.throws(() => dataDirId(odd), /not 16 hexadecimal characters/);
  });
});

describe("batolin log's text of a setup event", () => {
  // Fails if a setup event's own fields are not shown, or a path or message with a line break
  // can start another line of the output.
  it("who, the command, the outcome, each file and account; one line", () => {
    const text = eventText({
      ts: "2026-12-12T10:00:00.000Z",
      type: "setup",
      caller: { seat: "dev", line: "default" },
      command: "hook install",
      files: ["/home/alice/.claude/settings.json", "/tmp/x\n2026 setup forged"],
      accounts: [{ host: "claude-code", config_dir: "/home/alice/.claude", action: "add" }],
      outcome: "failed",
      message: "it changed\nwhile this ran",
    });
    assert.equal(text.includes("\n"), false, text);
    for (const part of [
      'caller=seat:"default":"dev"',
      'command="hook install"',
      'outcome="failed"',
      'file="/home/alice/.claude/settings.json"',
      'file="/tmp/x\\n2026 setup forged"',
      'account="add":"claude-code":"/home/alice/.claude"',
      'message="it changed\\nwhile this ran"',
    ]) {
      assert.ok(text.includes(part), part);
    }
    assert.ok(eventText({ ts: "", type: "setup", caller: "operator" }).includes("caller=operator"));
    // Fields a caller could choose cannot start a line either (a stored event, whatever it says).
    const forged = eventText({
      ts: "",
      type: "setup",
      caller: { seat: "x\nfake", line: "l" },
      command: "start\n2026 setup caller=operator",
      accounts: [{ host: "h\nx", config_dir: "/d", action: "add\n" }],
    });
    assert.equal(forged.includes("\n"), false, forged);
    assert.ok(
      eventText({ ts: "", type: "setup", caller: { session_id: null } }).includes(
        "caller=session:null",
      ),
    );
  });
});

describe("setup events: whose and how large (4.2, 4.14)", () => {
  // Fails if an unclaimed session is named by its hello's hint instead of the session 4.2
  // identifies by the process tree (300 → 200, a host session "inner"), so it could record as
  // another session (victim) and read that one's events, with its file paths.
  it("the session the process tree gives, not the hint", async (t) => {
    const w = await world(
      t,
      { version: 1 },
      {
        snapshots: new ProcessSnapshots({
          read: async () => `300 200 ${EUID} a\n200 1 ${EUID} b`,
        }),
        hostSessions: {
          byPid: (pid) =>
            pid === 200
              ? { host: "claude-code", sessionId: "inner", pid: 200, claimed: null }
              : null,
          bySessionId: () => null,
        },
      },
    );
    w.store.appendEvent({
      ts: new Date().toISOString(),
      type: "setup",
      caller: { session_id: "victim" },
      command: "hook install",
      files: ["/home/victim/.claude/settings.json"],
      outcome: "intended",
    });
    const u = await w.open({
      pid: 300,
      session_hint: { host: "claude-code", session_id: "victim" },
    });
    ok(await u.request("setup.record", { command: "line use", files: [] }));
    assert.deepEqual(records(w).at(-1)?.caller, { session_id: "inner" });
    assert.deepEqual(
      (await logOf(u)).map((e) => (e as { caller?: unknown }).caller),
      [{ session_id: "inner" }],
      "not the victim's",
    );
  });

  // Fails if seats of the same name on two lines see each other's setup events, or log.follow
  // shows a seat another caller's.
  it("a seat's own only: by line too; in log.follow as well", async (t) => {
    const w = await world(t);
    const onLine = (line: string) => {
      w.store.identities.newInstance(line, "dev", "operator", DEFAULT_SEAT_CAPABILITIES, {
        host: null,
        sessionId: null,
        hostPid: null,
        hostStart: null,
      });
      return w.open({
        credential: w.store.identities.issueCredential("seat", line, "dev").credential,
      });
    };
    const here = await onLine("default");
    const there = await onLine("other");
    ok(await here.request("log.follow", {}));
    ok(await there.request("setup.record", { command: "line use", files: [] }));
    ok(await here.request("setup.record", { command: "start", files: [] }));
    const followed = (await here.next((f) => f["event"] === "log"))["record"] as RunEvent;
    assert.deepEqual(
      [followed.command, followed.caller],
      ["start", { seat: "dev", line: "default" }],
    );
    assert.deepEqual(
      (await logOf(there)).map((e) => (e as RunEvent).command),
      ["line use"],
    );
  });

  // Fails if a hello's session_hint is unbounded (it can be recorded and named in events), or a
  // run log event larger than a page stops log.query (the same next for ever) or goes whole
  // into a log.follow frame.
  it("bounded hints; an event over a page given as its stub, the page moving on", async (t) => {
    const w = await world(t, { version: 1 }, { frameBytes: FRAME_MARGIN + 2048 });
    const conn = await w.sb.raw();
    t.after(() => conn.close());
    const r = await conn.helloReply({
      session_hint: { host: "claude-code", session_id: "x".repeat(257) },
    });
    assert.equal((r["error"] as { code?: string } | undefined)?.code, "bad_request");
    const op = await w.open();
    ok(await op.request("setup.record", { command: "start", files: ["/before"] }));
    ok(await op.request("log.follow", {}));
    w.store.appendEvent({
      ts: new Date().toISOString(),
      type: "setup",
      caller: "operator",
      command: "start",
      files: ["/big".repeat(2000)],
      outcome: "intended",
    });
    const followed = (await op.next((f) => f["event"] === "log"))["record"] as RunEvent;
    assert.deepEqual(
      [followed.type, followed.truncated, followed.files],
      ["setup", true, undefined],
    );
    const first = ok(await op.request("log.query", { limit: 1 })) as {
      events: RunEvent[];
      next: string | null;
    };
    assert.deepEqual(
      first.events.map((e) => e.truncated),
      [true],
    );
    const rest = ok(await op.request("log.query", { before: first.next })) as {
      events: RunEvent[];
    };
    assert.ok(
      rest.events.some((e) => e.files?.[0] === "/before"),
      "the page moved on",
    );
  });
});

describe("version-controlled working trees (4.13)", () => {
  // Fails if a .git file (a worktree, a submodule), .hg, .jj or .svn is not taken as a working
  // tree, one above is missed, or a directory outside any is taken as in one.
  it("any of the marks, anywhere up to the root", (t) => {
    const root = realpathSync(new Sandbox(t).home);
    mkdirSync(join(root, "a", "b", "c"), { recursive: true });
    assert.equal(workTreeOf(join(root, "a", "b", "c")), null);
    for (const mark of [".git", ".hg", ".jj", ".svn"]) {
      const at = join(root, `p${mark}`);
      mkdirSync(join(at, "x", "y"), { recursive: true });
      mkdirSync(join(at, mark));
      assert.equal(workTreeOf(join(at, "x", "y")), at, mark);
    }
    writeFileSync(join(root, "a", ".git"), "gitdir: /elsewhere\n");
    assert.equal(workTreeOf(join(root, "a", "b", "c")), join(root, "a"), "a .git file");
  });
});
