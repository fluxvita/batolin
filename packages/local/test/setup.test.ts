import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { eventText } from "../src/cli/text.ts";
import { DATA_ID_FILE, dataDirId } from "../src/data-id.ts";
import type { Conn } from "../src/local/connections.ts";
import { ownSetupEvent, setupCaller } from "../src/local/setup.ts";
import { compareVersions } from "../src/semver.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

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
    for (const bad of [
      { files: [] },
      { command: "x", files: "a" },
      { command: "x", files: [""] },
      { command: "x", files: [], outcome: "done" },
      { command: "x", files: [], message: "only with failed" },
      { command: "x", files: [], accounts: [{ host: "h", config_dir: "/d", action: "move" }] },
      { command: "x", files: [], accounts: [{ host: "h", config_dir: "/d", action: "add", x: 1 }] },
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
    assert.deepEqual(setupCaller(caller, conn), { session_id: null });
    const e = { ts: "", type: "setup", caller: { session_id: null } };
    assert.equal(ownSetupEvent(e, caller, conn), false);
    assert.equal(ownSetupEvent({ ...e, caller: "operator" }, caller, conn), false);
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
      "caller=seat:default:dev",
      "command=hook install",
      "outcome=failed",
      'file="/home/alice/.claude/settings.json"',
      'file="/tmp/x\\n2026 setup forged"',
      'account=add:claude-code:"/home/alice/.claude"',
      'message="it changed\\nwhile this ran"',
    ]) {
      assert.ok(text.includes(part), part);
    }
    assert.ok(eventText({ ts: "", type: "setup", caller: "operator" }).includes("caller=operator"));
    assert.ok(
      eventText({ ts: "", type: "setup", caller: { session_id: null } }).includes(
        "caller=session:null",
      ),
    );
  });
});
