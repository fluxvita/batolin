import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { applyPlugin, planPluginInstall } from "../src/cli/antigravity-plugin.ts";
import type { CommandContext } from "../src/cli/command.ts";
import { EXIT } from "../src/cli/command.ts";
import {
  claimedLeft,
  hooksText,
  notStopped,
  type UninstallResult,
  uninstallCommand,
} from "../src/cli/commands/uninstall.ts";
import { main } from "../src/cli/main.ts";
import { AbortedError, LocalUnavailable, RequestError } from "../src/client.ts";
import { JOIN_ASK_FILE } from "../src/cloud/admission-wait.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { CONFIRM_KEY_NONE_FILE, noteNoConfirmKey } from "../src/confirm-key-none.ts";
import { dataDirId } from "../src/data-id.ts";
import { deviceKey } from "../src/device-key.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { Store } from "../src/local/store/store.ts";
import {
  alive,
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  writeFileSync,
} from "./helpers.ts";
import { TEST_COMMANDS } from "./test-commands.ts";

assertNotRoot();

// batolin uninstall (4.13; 0021), with a temporary HOME: the hooks taken out, the disabled mark,
// the local process stopped, the data directory kept or purged; refusals.

async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-unhome-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // The in-process local process takes the default account from its own home directory
  // (4.14 config_dir): the same throwaway one as the command line's here.
  const before = process.env["HOME"];
  process.env["HOME"] = home;
  t.after(() => {
    process.env["HOME"] = before;
  });
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  const env: NodeJS.ProcessEnv = { BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin" };
  return { sb, local, home, env };
}

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr }, TEST_COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

describe("batolin uninstall", () => {
  // Fails if, not in a terminal and without --yes, it is not a usage error, or a session may
  // run it.
  it("refused: no terminal without --yes, a session", async (t) => {
    const s = await serve(t);
    assert.equal((await cli(["uninstall"], s.env)).code, EXIT.usage);
    const session = await cli(["uninstall", "--yes"], { ...s.env, CLAUDE_CODE_SESSION_ID: "x" });
    assert.equal(session.code, EXIT.error);
    assert.match(session.stderr, /for operators, not sessions/);
    // Said to the person; nothing an agent could follow around the guardrail (clearing them).
    assert.match(session.stderr, /run it in your own terminal/);
    assert.doesNotMatch(session.stderr, /\b(clear|unset|env -u)\b/i);
  });

  // Fails if the hook start installed is not taken out, the disabled mark not written, the local
  // process not stopped, the data directory not kept, or the last step not said.
  it("--yes: hooks out, the mark, stopped, the data kept", async (t) => {
    const s = await serve(t);
    assert.ok(
      ([EXIT.ok, EXIT.problems] as number[]).includes((await cli(["start", "--yes"], s.env)).code),
    );
    const settings = join(s.home, ".claude", "settings.json");
    assert.ok(readFileSync(settings, "utf8").includes("hook claude-code"));
    noteNoConfirmKey(s.sb.home, "d");
    writeFileSync(join(s.sb.home, JOIN_ASK_FILE), "{}", { mode: 0o600 });
    const r = await cli(["uninstall", "--yes"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.ok(!readFileSync(settings, "utf8").includes("hook claude-code"), "the hook taken out");
    assert.match(r.stdout, /settings\.json: batolin's hooks taken out \(the file as it was: \//);
    assert.ok(existsSync(join(s.sb.home, "disabled")), "the mark");
    await s.local.stopped;
    assert.ok(existsSync(join(s.sb.home, "config.json")), "the data directory kept");
    // Fails if somebody can still be let in, or "not set yet" turns into "lost" by the next start.
    assert.equal(existsSync(join(s.sb.home, JOIN_ASK_FILE)), false);
    assert.equal(existsSync(join(s.sb.home, CONFIRM_KEY_NONE_FILE)), true);
    assert.match(r.stdout, /batolin start enables it again/);
    assert.match(r.stdout, /npm uninstall --global @fluxvita\/batolin/);
    const again = await cli(["status"], s.env);
    assert.equal(again.code, EXIT.unreachable, "nothing starts it now");
  });

  // Fails if batolin's permission in a directory only hook install --config-dir wrote into is
  // left when batolin goes, also with --purge, which deletes the record of it (4.13).
  it("--purge: what batolin allowed is taken out, wherever it was put", async (t) => {
    const s = await serve(t);
    const other = join(s.home, "elsewhere");
    mkdirSync(other);
    const file = join(other, "settings.json");
    await cli(["hook", "install", "--config-dir", other, "--allow-batolin", "--yes"], s.env);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).permissions.allow, ["Bash(batolin:*)"]);
    const r = await cli(["uninstall", "--yes", "--purge"], s.env);
    assert.equal(existsSync(s.sb.home), false, r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { hooks: {} });
  });

  // Fails if batolin's Antigravity plugin, this data directory's, is not taken out with the hooks
  // (whether Antigravity is enabled or not), or another data directory's is (4.13).
  it("--yes: this data directory's Antigravity plugin out, another's kept", async (t) => {
    for (const mine of [true, false]) {
      const s = await serve(t);
      const gemini = join(s.home, ".gemini", "config");
      mkdirSync(gemini, { recursive: true });
      const id = mine ? dataDirId(s.sb.home) : "fedcba9876543210";
      const plan = planPluginInstall(realpathSync(gemini), "0.2.1", id, "/x/bin/batolin");
      applyPlugin(plan, realpathSync(gemini));
      assert.equal(plan.result, "added");
      const r = await cli(["uninstall", "--yes", "--json"], s.env);
      assert.equal(r.code, EXIT.ok, r.stderr);
      const own = join(realpathSync(gemini), "plugins", "batolin");
      assert.equal(existsSync(join(own, "plugin.json")), !mine, mine ? "taken out" : "kept");
      const result = JSON.parse(r.stdout) as UninstallResult;
      assert.equal(result.hooks.plugin?.result, mine ? "removed" : "kept");
      await s.local.stopped;
    }
  });

  // Fails if --purge does not delete the data directory; or, with cloud.json and its cloud not
  // reachable (here a name that does not resolve: the link goes offline), keeps it, or deletes it
  // without saying the device stays registered there and how to revoke it (0035); or says it
  // waited 10 s for a cloud found offline at once; or exits 0 (not revoked is the person's to
  // finish), or does not say so last.
  it("--purge: deleted; the cloud not reached: deleted, the way to revoke said", async (t) => {
    const s = await serve(t);
    assert.equal((await cli(["uninstall", "--yes", "--purge"], s.env)).code, EXIT.ok);
    assert.equal(existsSync(s.sb.home), false);
    const joined = await serve(t);
    writeCloudFile(joined.sb.home, {
      origin: "https://cloud.example.test",
      device_id: deviceKey(joined.sb.home).thumbprint,
      device_name: "box",
    });
    const r = await cli(["uninstall", "--yes", "--purge"], joined.env);
    assert.equal(r.code, EXIT.error, r.stdout + r.stderr);
    assert.match(
      r.stderr,
      /this computer is not revoked\. It stays registered on https:\/\/cloud\.example\.test.*batolin device revoke box/s,
    );
    assert.match(r.stderr, /the cloud cannot be reached now \(offline\)/);
    assert.doesNotMatch(r.stderr, /within 10 s/);
    assert.equal(
      r.stdout.trimEnd().split("\n").at(-1),
      "the data directory is deleted; this computer is not revoked yet: run on another computer of yours: batolin device revoke box",
    );
    assert.equal(existsSync(joined.sb.home), false);
  });
});

describe("batolin uninstall: sessions a person opened", () => {
  // Fails if a seat whose instance local.stop is stopping is named as still claimed, or one it
  // is not stopping (a session a person opened) is not.
  it("claimedLeft: those not being stopped", () => {
    const live = [
      { line: "default", seat: "orch", session_id: "s1" },
      { line: "default", seat: "tester", session_id: "s2" },
      { line: "proj", seat: "orch", session_id: "s3" },
    ];
    assert.deepEqual(
      claimedLeft(live, [{ line: "default", seat: "tester" }]).map((l) => l.session_id),
      ["s1", "s3"],
    );
  });
});

describe("batolin uninstall: the stop step, with a fake local process", () => {
  /**
   * A ctx whose local process answers as given: two seats with live instances on default (one
   * batolin started, one a person opened), stopping when asked unless `sticks`.
   */
  function fake(
    t: TestContext,
    o: { sticks?: boolean; propose?: () => never; cloud?: string; pid?: number } = {},
  ) {
    const sb = new Sandbox(t);
    const asked: { op: string; params: unknown }[] = [];
    let stopped = false;
    const client = (line: string) => ({
      caller: { kind: "operator", line },
      request: async (op: string, params: unknown = {}) => {
        asked.push({ op, params });
        if (op === "line.list") return [{ line: "default" }, { line: "proj" }];
        if (op === "status.get") {
          return line === "default"
            ? [
                { seat: "me", instance: "1.1", session_id: "s1" },
                { seat: "bot", instance: "1.2", session_id: "s2" },
              ]
            : [{ seat: "src", instance: null, session_id: null }];
        }
        if (op === "local.stop") {
          if (!o.sticks) stopped = true;
          return { stopping: [{ line: "default", seat: "bot", instance: "1.2" }] };
        }
        if (op === "local.status") return { cloud: { state: o.cloud ?? "connected" }, pid: o.pid };
        if (op === "cloud.propose" && o.propose !== undefined) o.propose();
        return {};
      },
      close: () => {},
    });
    let result: unknown = null;
    const stderr: string[] = [];
    const err = new PassThrough();
    err.on("data", (d: Buffer) => stderr.push(d.toString()));
    const ctx = {
      env: { BATOLIN_HOME: sb.home, HOME: sb.home },
      stdin: Readable.from([]),
      stdout: new PassThrough().resume(),
      stderr: err,
      json: true,
      signal: new AbortController().signal,
      language: async () => "en",
      emit: (r: unknown) => {
        result = r;
      },
      connect: async (c: { line?: string; autospawn?: boolean } = {}) => {
        if (stopped && c.autospawn === false) throw new LocalUnavailable("gone");
        return client(c.line ?? "default");
      },
    } as unknown as CommandContext;
    return { sb, ctx, asked, result: () => result as UninstallResult, stderr };
  }

  // Fails if local.stop is not asked with instances, the session a person opened is not named
  // as still claimed (or the one batolin stops is), or --json does not give each step.
  it("instances asked for; still claimed named; --json", async (t) => {
    const f = fake(t);
    await uninstallCommand({ stopWaitMs: 1000 }).run(f.ctx, {
      values: { yes: true },
      positionals: [],
    });
    const stop = f.asked.find((a) => a.op === "local.stop");
    assert.deepEqual(stop?.params, { instances: true });
    const r = f.result();
    assert.deepEqual(r.stop.still_claimed, [{ line: "default", seat: "me", session_id: "s1" }]);
    assert.deepEqual(r.stop.stopping, [{ line: "default", seat: "bot", instance: "1.2" }]);
    assert.equal(r.stop.ok, true);
    assert.deepEqual(r.data_dir, { path: f.sb.home, deleted: false });
    assert.equal(r.revoke, null);
  });

  // Fails if, the local process still running after the wait, --purge deletes the data
  // directory anyway or the command does not fail.
  it("not stopped: the data directory kept even with --purge", async (t) => {
    const f = fake(t, { sticks: true });
    const code = await uninstallCommand({ stopWaitMs: 300 }).run(f.ctx, {
      values: { yes: true, purge: true },
      positionals: [],
    });
    assert.equal(code, EXIT.error);
    assert.equal(f.result().stop.ok, false);
    assert.equal(f.result().data_dir.deleted, false);
    assert.ok(existsSync(f.sb.home));
  });

  // Fails if --purge deletes the data directory once the local process no longer answers, its
  // process still there with files to finish with; or if one that does not exit in time does not
  // keep the directory.
  it("--purge: deleted only once the process has exited", async (t) => {
    const lingering = (ms: number) => {
      const child = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${ms})`]);
      t.after(() => child.kill("SIGKILL"));
      return child.pid as number;
    };
    const purge = { values: { yes: true, purge: true }, positionals: [] };
    const pid = lingering(800);
    const f = fake(t, { pid });
    let early = false;
    const watch = setInterval(() => {
      if (!existsSync(f.sb.home) && alive(pid)) early = true;
    }, 5);
    t.after(() => clearInterval(watch));
    await uninstallCommand({ stopWaitMs: 20_000 }).run(f.ctx, purge);
    assert.equal(f.result().data_dir.deleted, true);
    assert.equal(alive(pid), false);
    assert.equal(early, false, "not before it exited");
    const stuck = fake(t, { pid: lingering(60_000) });
    assert.equal(await uninstallCommand({ stopWaitMs: 300 }).run(stuck.ctx, purge), EXIT.error);
    assert.equal(stuck.result().data_dir.deleted, false);
  });

  // Fails if what is not certain is taken for "not running" and --purge deletes the data
  // directory: the local process started after the first look and refusing (stopping, for longer
  // than is waited for), or not answering while its process still has the directory open; or if a
  // leftover lock, its pid another program's by now, keeps the directory for ever.
  it("--purge: not deleted unless it is certain that none runs", async (t) => {
    const purge = { values: { yes: true, purge: true }, positionals: [] };
    const gone = new LocalUnavailable("not running");
    const stopping = new RequestError({ code: "internal", message: "it is stopping" });
    /** Uninstall where connecting gives `gone`, once at the stop step `then`; `pid` in the lock. */
    let said = "";
    let lock = "";
    const run = async (
      then: Error,
      pid: number | null,
      stopWaitMs = 300,
      snapshots?: ProcessSnapshots,
    ) => {
      const f = fake(t);
      lock = join(f.sb.home, "local.pid");
      if (pid !== null) writeFileSync(join(f.sb.home, "local.pid"), `${pid}\n`, { mode: 0o600 });
      const connect = async () => {
        throw existsSync(join(f.sb.home, "disabled")) ? then : gone;
      };
      // As a person sees it (--json leaves the text out).
      said = "";
      const stdout = new PassThrough().on("data", (d: Buffer) => {
        said += d.toString();
      });
      const ctx = { ...f.ctx, connect, stdout, json: false } as unknown as CommandContext;
      const deps = { stopWaitMs, ...(snapshots === undefined ? {} : { snapshots }) };
      const code = await uninstallCommand(deps).run(ctx, purge);
      await new Promise((done) => setImmediate(done));
      said += f.stderr.join("");
      return { code, deleted: !existsSync(f.sb.home) };
    };
    /** A process looking like a local process (its entry point), or not, living `ms`. */
    const lives = (ms: number, local = true) => {
      const dir = join(new Sandbox(t).home, local ? "local" : "other");
      mkdirSync(dir);
      const entry = join(dir, "main.js");
      writeFileSync(entry, `setTimeout(() => {}, ${ms})`);
      const child = spawn(process.execPath, [entry]);
      t.after(() => child.kill("SIGKILL"));
      return child.pid as number;
    };
    const kept = { code: EXIT.error, deleted: false };
    const deleted = { code: EXIT.ok, deleted: true };
    assert.deepEqual(await run(stopping, null), kept, "refused");
    assert.match(said, /still running: batolin local stop, then this again/);
    const silent = lives(60_000);
    assert.deepEqual(await run(gone, silent), kept, "no answer, its process there");
    // batolin local stop would say that none runs: the way out is another.
    assert.doesNotMatch(said, /batolin local stop/);
    assert.ok(said.includes(`process ${silent} still holds`), said);
    assert.ok(said.includes(lock), "the lock file named");
    assert.match(
      said,
      /If it is not this data directory's batolin .*delete that lock file, then run this again/,
    );
    const finishing = lives(700);
    const waited = await run(gone, finishing, 20_000);
    assert.deepEqual(waited, deleted, "waited for, then deleted");
    assert.equal(alive(finishing), false);
    const other = await run(gone, lives(60_000, false));
    assert.deepEqual(other, deleted, "another program's pid");
    // What it is cannot be told: taken for a local process, whatever it is.
    const unread = new ProcessSnapshots({
      read: async () => {
        throw new Error("ps failed");
      },
    });
    const absent = new ProcessSnapshots({ read: async () => "" });
    for (const table of [unread, absent]) {
      const program = lives(60_000, false);
      assert.deepEqual(await run(gone, program, 300, table), kept, "the process table not read");
    }
    const none = await run(gone, null);
    assert.deepEqual(none, deleted, "none runs");
  });

  // Fails if an interruption while submitting the revocation is taken for a failure to submit
  // (exit 1) rather than going on as an interruption (130).
  it("interrupted while submitting: an interruption", async (t) => {
    const f = fake(t, {
      propose: () => {
        throw new AbortedError("cloud.propose", null);
      },
    });
    writeCloudFile(f.sb.home, {
      origin: "https://cloud.example.test",
      device_id: deviceKey(f.sb.home).thumbprint,
      device_name: "box",
    });
    await assert.rejects(
      uninstallCommand().run(f.ctx, {
        values: { yes: true, purge: true },
        positionals: [],
      }) as Promise<number>,
      AbortedError,
    );
  });

  // A fake joined to a cloud. Its hooks step fails in the sandbox (no account), so the exit code
  // is 1 whatever step 2 does: the tests read the result instead.
  const joinedFake = (t: TestContext, o: Parameters<typeof fake>[1]) => {
    const f = fake(t, o);
    writeCloudFile(f.sb.home, {
      origin: "https://cloud.example.test",
      device_id: deviceKey(f.sb.home).thumbprint,
      device_name: "box",
    });
    return f;
  };

  /** What a person reads of an uninstall of `f`, line by line. */
  const page = async (
    f: ReturnType<typeof fake>,
    language: "en" | "zh",
    values: Record<string, boolean>,
  ) => {
    const said: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (d: Buffer) => said.push(d.toString()));
    const ctx = { ...f.ctx, stdout, json: false, language: async () => language };
    await uninstallCommand({ reachMs: 50, stopWaitMs: 200 }).run(ctx as unknown as CommandContext, {
      values: { yes: true, ...values },
      positionals: [],
    });
    await new Promise((r) => setImmediate(r));
    return said.join("").trimEnd().split("\n");
  };

  // Fails if what the revocation drops is not said where the data directory stays (a hub/ in it,
  // no --purge-hub); if that directory is said to be deleted then; if --force, which does not wait
  // for the confirmation, has it released at once; or if any of it is said without --purge.
  it("what is lost: each said when it is, and only then", async (t) => {
    const deleted = /is deleted, for good/;
    const released = /^Lines that are on a hub go on there.* are released, and what waits/;
    const hubStays = joinedFake(t, { cloud: "offline" });
    mkdirSync(join(hubStays.sb.home, "hub"), { mode: 0o700 });
    const kept = await page(hubStays, "en", { purge: true });
    assert.match(kept[0] ?? "", released);
    assert.doesNotMatch(kept.join("\n"), deleted);
    assert.ok(existsSync(hubStays.sb.home), "kept indeed");
    const forced = await page(joinedFake(t, { cloud: "offline" }), "en", {
      ...{ purge: true, force: true },
    });
    assert.match(forced[0] ?? "", deleted);
    assert.match(forced[1] ?? "", /Once the revocation of this computer is confirmed, the names/);
    const alone = await page(fake(t, { cloud: "offline" }), "en", { purge: true });
    assert.match(alone[0] ?? "", deleted);
    assert.doesNotMatch(alone.join("\n"), released);
    const plain = await page(joinedFake(t, { cloud: "offline" }), "en", {});
    assert.equal(plain[0], "batolin uninstall will:");
  });

  // Fails if a person whose system is Chinese reads an English sentence on the way, or is not told
  // first what --purge deletes, and that what is on a hub goes on without this computer's seats.
  it("in Chinese, whole: what is lost first", async (t) => {
    const f = joinedFake(t, { cloud: "offline" });
    const lines = await page(f, "zh", { purge: true });
    assert.match(lines[0] ?? "", /^加了 --purge，.*找不回来：.*line、席位、消息、规则/);
    assert.match(lines[1] ?? "", /^放在中枢上的 line 还在.*名字会放掉.*消息会丢。$/);
    assert.equal(lines[2], "batolin uninstall 会依次做：");
    for (const line of lines.filter((l) => !/^ {5}\//.test(l))) {
      assert.match(line, /\p{Script=Han}/u, line);
    }
    assert.match(f.stderr.join(""), /这台电脑没有吊销.*batolin device revoke box/);
    assert.doesNotMatch(f.stderr.join(""), /this computer|revoked/);
  });

  // Fails if what became of the hooks, batolin's skill or its permission is left out or said of
  // another file; or if a step that failed does not say why.
  it("the hooks' step: what was done, in each directory", () => {
    const r = { config_dir: "/h/.claude", settings: "/h/.claude/settings.json", message: "" };
    const results = [
      ...[{ ...r, result: "removed", backup: "/h/b", skill: "removed", allowed: "removed" }],
      ...[{ ...r, result: "unchanged", backup: null, skill: "unchanged", allowed: null }],
      ...[
        { ...r, result: "failed", backup: null, skill: "kept", allowed: "kept", message: "busy" },
      ],
      // Only the permission was there (account allow-batolin): the file changed all the same.
      ...[{ ...r, result: "unchanged", backup: "/h/c", skill: "unchanged", allowed: "removed" }],
    ] as const;
    assert.deepEqual(hooksText(results, "en"), [
      "/h/.claude/settings.json: batolin's hooks taken out (the file as it was: /h/b)",
      "  batolin's skill taken out",
      "  batolin's commands are no longer allowed without asking",
      "/h/.claude/settings.json: no hooks of this data directory",
      "/h/.claude/settings.json: failed: busy",
      "  batolin's skill: kept",
      "  batolin's commands stay allowed: not known to be put there by batolin",
      "/h/.claude/settings.json: no hooks of this data directory",
      "  the file as it was: /h/c",
      "  batolin's commands are no longer allowed without asking",
    ]);
    assert.equal(hooksText(results, "zh").length, 10);
  });

  // Fails if, the cloud reached, the revocation is not submitted first, or its refusal (no
  // --force) does not keep the data directory and end with 1 (4.13 as before 0035).
  it("the cloud reached: revoked first; refused: the data directory kept", async (t) => {
    const f = joinedFake(t, {
      propose: () => {
        throw new RequestError({ code: "not_allowed", message: "no" });
      },
    });
    const code = await uninstallCommand({ stopWaitMs: 1000 }).run(f.ctx, {
      values: { yes: true, purge: true },
      positionals: [],
    });
    assert.equal(code, EXIT.error);
    assert.ok(
      f.asked.some((a) => a.op === "cloud.propose"),
      "submitted",
    );
    assert.equal(f.result().revoke, "failed");
    assert.equal(f.result().data_dir.deleted, false);
    assert.ok(existsSync(join(f.sb.home, "cloud.json")));
  });

  // Fails if a cloud still not connected after the wait is waited for longer, the revocation is
  // still submitted, or the data directory is kept; or the result does not say unreachable, or
  // why (not connected within the time waited).
  it("the cloud not connected in time: not submitted, deleted, unreachable", async (t) => {
    const f = joinedFake(t, { cloud: "connecting" });
    await uninstallCommand({ stopWaitMs: 1000, reachMs: 200, pollMs: 20 }).run(f.ctx, {
      values: { yes: true, purge: true },
      positionals: [],
    });
    assert.ok(!f.asked.some((a) => a.op === "cloud.propose"), "not submitted");
    assert.equal(f.result().revoke, "unreachable");
    assert.equal(f.result().data_dir.deleted, true);
    assert.match(f.stderr.join(""), /batolin device revoke box/);
    assert.match(f.stderr.join(""), /did not connect within 0\.2 s/);
    assert.equal(existsSync(f.sb.home), false);
  });

  // Fails if the cloud going offline as the revocation is submitted (not sent) is taken for a
  // refusal that keeps the data directory.
  it("offline as it is submitted: unreachable, deleted", async (t) => {
    const f = joinedFake(t, {
      propose: () => {
        throw new RequestError({ code: "offline", message: "not connected" });
      },
    });
    await uninstallCommand({ stopWaitMs: 1000 }).run(f.ctx, {
      values: { yes: true, purge: true },
      positionals: [],
    });
    assert.equal(f.result().revoke, "unreachable");
    assert.equal(existsSync(f.sb.home), false);
  });

  // Fails if --force with the cloud reached does not warn loudly that the device is not revoked.
  it("--force, the cloud reached: the loud warning, deleted", async (t) => {
    const f = joinedFake(t, {});
    await uninstallCommand({ stopWaitMs: 1000 }).run(f.ctx, {
      values: { yes: true, purge: true, force: true },
      positionals: [],
    });
    assert.equal(f.result().revoke, "forced");
    assert.match(f.stderr.join(""), /WARNING: this computer is not revoked/);
    assert.equal(existsSync(f.sb.home), false);
  });

  // Fails if the instances recorded as not stopped (since the stop) are not read back.
  it("notStopped: read from the store", (t) => {
    const sb = new Sandbox(t);
    const store = Store.open(join(sb.home, "local.db"));
    const at = (ts: string) => ({
      ts,
      type: "degraded" as const,
      reason: "instance_not_stopped",
      line: "default",
      seat: "bot",
      instance: "1.2",
    });
    store.appendEvent(at("2026-01-01T00:00:00.000Z"));
    store.appendEvent(at("2026-06-01T00:00:00.000Z"));
    store.close();
    assert.deepEqual(notStopped(sb.home, "2026-03-01T00:00:00.000Z"), ["default:bot (1.2)"]);
  });
});

describe("batolin uninstall: what it says", () => {
  // Fails if a config.json that cannot be read is skipped without a word, --force does not go
  // on without the revocation (warning loudly, deleting), or --purge in a terminal is done on
  // Enter (its default must be no).
  it("config.json unreadable said; --force; --purge asks with no as the default", async (t) => {
    const s = await serve(t);
    writeFileSync(join(s.sb.home, "config.json"), "{ not json");
    const bad = await cli(["uninstall", "--yes"], s.env);
    assert.match(bad.stderr, /batolin: warning: .*config\.json/);

    const joined = await serve(t);
    writeCloudFile(joined.sb.home, {
      origin: "https://cloud.example.test",
      device_id: deviceKey(joined.sb.home).thumbprint,
      device_name: "box",
    });
    // Its cloud not reachable: deleted with or without --force (--force's warning is for a cloud
    // reached: "--force, the cloud reached" above).
    const forced = await cli(["uninstall", "--yes", "--purge", "--force"], joined.env);
    assert.equal(forced.code, EXIT.error, forced.stdout);
    assert.match(forced.stderr, /this computer is not revoked/);
    assert.equal(existsSync(joined.sb.home), false);

    const asked = await serve(t);
    const stdin = new PassThrough();
    (stdin as unknown as { isTTY: boolean }).isTTY = true;
    stdin.end("\n");
    const out: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    const code = await main(["uninstall", "--purge"], {
      env: asked.env,
      stdin,
      stdout,
      stderr: new PassThrough(),
    });
    assert.equal(code, EXIT.ok);
    assert.match(out.join(""), /nothing done/);
    assert.ok(existsSync(join(asked.sb.home, "config.json")));
  });
});

describe("batolin uninstall: batolin's dsh plugin (4.11 dsh)", () => {
  /** A fake dsh, and a dsh account taken in with its plugin put into `web` (account add). */
  async function prepare(s: Awaited<ReturnType<typeof serve>>, version: string) {
    const dshHome = join(s.home, ".dsh");
    mkdirSync(join(dshHome, "profiles", "web"), { recursive: true });
    const log = join(s.home, "dsh-calls.jsonl");
    const exe = join(s.home, "dsh");
    writeFileSync(
      exe,
      `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("0.3.0-rc.4"); process.exit(0); }
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, home: process.env.DSH_HOME }) + "\\n");
`,
      { mode: 0o755 },
    );
    const calls = () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l) as unknown)
        : [];
    // Taken in with a dsh 0.3 (the fake says 0.3 for this), then the version the test wants.
    const add = await cli(
      ["account", "add", "--host", "dsh", "--profile", "web", "--dsh", exe, "--yes"],
      s.env,
    );
    assert.equal(add.code, EXIT.ok, add.stderr);
    writeFileSync(exe, readFileSync(exe, "utf8").replace("0.3.0-rc.4", version), { mode: 0o755 });
    const added = calls().length;
    return { dshHome, exe, calls: () => calls().slice(added) };
  }

  // Fails if uninstall does not list the dsh plugin, or does not take it out of the profile
  // accounts.json records, with dsh's own command under that account's DSH_HOME, run by the dsh
  // recorded as having put it there (without --dsh; hosts.json names another dsh 0.3 here).
  it("listed, and taken out of the recorded profile by the recorded dsh", async (t) => {
    const s = await serve(t);
    const d = await prepare(s, "0.3.0-rc.4");
    const otherLog = join(s.home, "other-calls.log");
    const other = join(s.home, "other", "dsh");
    mkdirSync(join(s.home, "other"));
    writeFileSync(other, `#!/bin/sh\necho "$*" >> ${JSON.stringify(otherLog)}\necho 0.3.0\n`, {
      mode: 0o755,
    });
    writeFileSync(
      join(s.sb.home, "hosts.json"),
      JSON.stringify({
        version: 1,
        hosts: { dsh: { exe: other, version: "0.3.0", found_by: "path" } },
      }),
      { mode: 0o600 },
    );
    const r = await cli(["uninstall", "--yes"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(
      r.stdout,
      new RegExp(`take batolin's dsh plugin out of profile web of ${d.dshHome}`),
    );
    assert.deepEqual(d.calls(), [
      { args: ["plugin", "--profile", "web", "remove", "batolin-dsh-plugin"], home: d.dshHome },
    ]);
    assert.equal(existsSync(otherLog), false, "the other dsh not run");
    await s.local.stopped;
  });

  // Fails if a dsh other than 0.3 is used to take it out, or the person is not told how to.
  it("not dsh 0.3: left in, with the command to take it out", async (t) => {
    const s = await serve(t);
    const d = await prepare(s, "0.2.2-rc.1");
    const r = await cli(["uninstall", "--yes", "--json", "--dsh", d.exe], s.env);
    assert.deepEqual(d.calls(), [], "no plugin command run");
    assert.match(r.stderr, /dsh plugin is still in web/);
    assert.match(
      r.stderr,
      new RegExp(`DSH_HOME=${d.dshHome} dsh plugin --profile web remove batolin-dsh-plugin`),
    );
    const result = JSON.parse(r.stdout) as UninstallResult;
    assert.equal(result.hooks.dsh?.[0]?.removed, false);
    await s.local.stopped;
  });
});
