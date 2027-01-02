// Who may not change batolin's configuration (4.13 "改配置的六个请求"): a caller nobody can place,
// and a seat batolin started read-only, by whatever name one of its commands calls itself.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { keyInEnvChecks, modeInArgvChecks } from "../src/cli/commands/doctor.ts";
import { startCommand } from "../src/cli/commands/start.ts";
import { SetupRecorder } from "../src/cli/setup-run.ts";
import { RequestError } from "../src/client.ts";
import { CONFIG_REQUESTS, modeOf, readOnlyModes } from "../src/local/config-guard.ts";
import { localParts, type Registry } from "../src/local/process.ts";
import { parseLstart } from "../src/local/process-start.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { PsError } from "../src/local/ps.ts";
import type { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, Sandbox, testDeclaration } from "./helpers.ts";
import { NO_PROCESSES } from "./test-commands.ts";

const EUID = process.geteuid?.() ?? 0;
const T = "Wed Dec 23 10:00:00 2026";
const row = (pid: number, ppid: number, comm: string, args: string) =>
  `${pid} ${ppid} ${EUID} ${T} ${comm} ${args}`;

/** 300: a person's command; 400: one under dsh; 500: one under claude (seat's process 510). */
const TABLE = [
  row(100, 1, "zsh", "-zsh"),
  row(300, 100, "node", "node /opt/bin/batolin status"),
  row(410, 1, "node", "node /opt/bin/dsh web"),
  row(400, 410, "zsh", "zsh -c batolin status"),
  row(610, 1, "codex", "codex exec --json -"),
  row(600, 610, "zsh", "zsh -c batolin status"),
  row(510, 1, "claude", "claude"),
  row(500, 510, "zsh", "zsh -c batolin status"),
].join("\n");

const REQUESTS: [string, Record<string, unknown>][] = [
  ["account.add", { host: "dsh", host_env: { DSH_HOME: "/nowhere" } }],
  ["account.remove", { host: "dsh", host_env: { DSH_HOME: "/nowhere" } }],
  ["line.use", { line: "other" }],
  ["setup.record", { command: "hook install", files: ["/x"] }],
  ["local.stop", {}],
  ["seat.add", {}],
  ["seat.remove", { name: "dev" }],
  ["setup.ask", {}],
  ["hours.set", { spans: [] }],
  ["hours.now", { state: "open" }],
];

async function serve(t: TestContext, read: () => Promise<string>, extra: Partial<Registry> = {}) {
  const sb = new Sandbox(t);
  let clock = 0;
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots: new ProcessSnapshots({ now: () => (clock += 5_000), read }),
    // Each of them is served, and says it was reached: the guard alone decides here.
    requests: [...CONFIG_REQUESTS].map((op) => [op, () => ({ reached: true })]),
    ...extra,
  }));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  /** What each of them answers this caller: "reached", or the refusal. */
  const ask = async (hello: Record<string, unknown>) => {
    const out: string[] = [];
    for (const [op, params] of REQUESTS) {
      const conn = await sb.raw();
      const said = await conn.helloReply(hello);
      assert.equal(said["ok"], true, JSON.stringify(said));
      const r = await conn.request(op, params);
      const error = r["error"] as { code: string; message: string } | undefined;
      out.push(error === undefined ? "reached" : `${error.code}: ${error.message}`);
      conn.close();
    }
    return out;
  };
  /** A seat with an instance batolin started in `mode`; its credential. */
  const started = (
    name: string,
    kind: string,
    mode: string | null,
    sessionId: string,
    hostPid: number | null = null,
    start = T,
  ) => {
    const issued = store.identities.issueCredential("seat", "default", name);
    const instance = store.identities.newInstance(
      "default",
      name,
      "operator",
      { push: ["turn"], take: [], confirms: false },
      { host: kind, sessionId, hostPid, hostStart: hostPid === null ? null : parseLstart(start) },
    );
    const launch = `launch-${name}`;
    store.launcher.addLaunch({
      launch,
      line: "default",
      seat: name,
      kind,
      mode: "fresh",
      resumeSession: null,
      start: "x",
      requested: 1,
      firstLaunch: launch,
      runSpec: JSON.stringify({
        argv: [kind],
        cwd: "/srv",
        permission_mode: mode,
        prompt: null,
        env: {},
        env_pass: [],
        options: {},
      }),
    });
    store.launcher.settle(launch, "started", 2, { instance: instance.instance, sessionId });
    return { credential: issued.credential, launch };
  };
  return { sb, store, ask, started, local };
}

const all = (answers: string[], what: RegExp) => {
  assert.equal(answers.length, REQUESTS.length);
  for (const a of answers) assert.match(a, what);
};

describe("the requests that change batolin's configuration, and setup.ask (4.13)", () => {
  // Fails if one of those the specification names is left out, or others are caught too.
  it("are these, and no other request", async (t) => {
    assert.deepEqual([...CONFIG_REQUESTS].sort(), REQUESTS.map(([op]) => op).sort());
    const s = await serve(t, async () => TABLE);
    const conn = await s.sb.raw();
    t.after(() => conn.close());
    await conn.helloReply({ pid: undefined });
    assert.equal((await conn.request("status.get", {}))["ok"], true);
  });

  // Fails if one of them is served under another name than the guard has, so that it guards
  // nothing (the other tests answer them all themselves), or a refused seat.add writes a seat.
  it("the local process's own are the ones guarded", async (t) => {
    const s = await serve(t, async () => TABLE, { requests: [] });
    const config = join(s.sb.home, "config.json");
    const before = readFileSync(config, "utf8");
    const seat = { line: "default", name: "new", host: "claude-code", cwd: s.sb.home };
    const send = async (hello: Record<string, unknown>, op: string, params: object) => {
      const conn = await s.sb.raw();
      t.after(() => conn.close());
      await conn.helloReply(hello);
      const r = await conn.request(op, params as Record<string, unknown>);
      return r["ok"] === true ? "ok" : (r["error"] as { code: string }).code;
    };
    for (const op of CONFIG_REQUESTS) {
      // A person's, of the wrong shape: it reaches the request, which refuses that.
      const wrong = { instances: "x", line: 7, name: 7, host: 7, command: 7 };
      assert.equal(await send({ pid: 300 }, op, wrong), "bad_request", op);
      assert.equal(await send({ pid: undefined }, op, wrong), "not_allowed", op);
    }
    const reader = s.started("reader", "dsh", "read-only", "s1");
    for (const hello of [{ pid: undefined }, { pid: 400 }, { credential: reader.credential }]) {
      assert.equal(await send(hello, "seat.add", seat), "not_allowed", JSON.stringify(hello));
      assert.equal(await send(hello, "seat.add", { ...seat, check: true }), "not_allowed");
    }
    assert.equal(readFileSync(config, "utf8"), before, "nothing written");
    assert.equal(await send({ pid: 500 }, "seat.add", seat), "ok");
    assert.match(readFileSync(config, "utf8"), /"new"/);
  });

  // Fails if a person, or a session known to be one, no longer can: Agents install batolin.
  it("a person's command and a session's: as before", async (t) => {
    const s = await serve(t, async () => TABLE);
    all(await s.ask({ pid: 300 }), /^reached$/);
    all(await s.ask({ pid: 400 }), /^reached$/);
    all(await s.ask({ pid: 500 }), /^reached$/);
  });

  // Fails if leaving the pid out, or giving a false one, gets past what a read-only seat is held
  // to; or the refusal does not say what is missing.
  it("a caller nobody can place: refused, and told why", async (t) => {
    const s = await serve(t, async () => TABLE);
    all(await s.ask({ pid: undefined }), /^not_allowed: \S+ changes .* gave no pid/);
    all(await s.ask({ pid: 77_777 }), /^not_allowed: .* could not be checked/);
    const session_hint = { host: "dsh", session_id: "s1" };
    all(await s.ask({ pid: undefined, session_hint }), /^not_allowed: .* gave no pid/);
  });

  // Fails if the person is not told whether to wait or to install ps, or how to stop the local
  // process meanwhile.
  it("no process table: refused; what to do about it", async (t) => {
    let why = new PsError("timed_out", "ps did not finish within 2000 ms");
    let broken = false;
    const s = await serve(t, () => (broken ? Promise.reject(why) : Promise.resolve(TABLE)));
    const { credential } = s.started("dev", "claude-code", null, "s1");
    broken = true;
    const slow = await s.ask({ pid: 300 });
    all(
      slow,
      /^not_allowed: .*your own commands are refused too \(ps did not finish within 2000 ms\): try again in a while/,
    );
    const byHand = slow.filter((a) => a.includes(join(s.sb.home, "local.pid")));
    assert.equal(byHand.length, 1);
    assert.match(byHand[0] ?? "", /: local\.stop .*ps -p <pid> -o command=.*only then kill/);
    why = new PsError("missing", "ps was not found");
    all(await s.ask({ pid: 300 }), /^not_allowed: .*install it \(on Debian and Ubuntu .*procps\)/);
    all(await s.ask({ pid: 300, credential }), /^reached$/);
  });

  // Fails if a process above the caller that cannot be read lets it change the configuration.
  it("a process above not read: refused", async (t) => {
    let clock = 0;
    const s = await serve(t, async () => TABLE, {
      snapshots: new ProcessSnapshots({
        now: () => (clock += 5_000),
        read: async () => TABLE,
        readCommands: async () => "",
      }),
    });
    all(await s.ask({ pid: 300 }), /^not_allowed: .* a process above this one could not be read/);
  });

  // Fails if a seat started read-only changes the configuration through batolin, or one started
  // otherwise no longer can; or the mode config.json has by now counts.
  it("a seat started read-only: refused by its credential", async (t) => {
    const s = await serve(t, async () => TABLE);
    const plan = s.started("reader", "claude-code", "plan", "s1");
    const auto = s.started("writer", "claude-code", "acceptEdits", "s2");
    const none = s.started("plain", "claude-code", null, "s3");
    all(await s.ask({ pid: 300, credential: plan.credential }), /^not_allowed: .*read-only/);
    all(await s.ask({ pid: 300, credential: auto.credential }), /^reached$/);
    all(await s.ask({ pid: 300, credential: none.credential }), /^reached$/);
  });

  // Fails if a session started read-only may change the configuration once another took its seat
  // (seat rebind) and it is not stopped yet: a session known, and no seat's, or another seat's by
  // now; known by its id, or by its process when it has another id by now (/clear).
  it("a read-only session replaced in its seat, still running: refused", async (t) => {
    let sessionId = "s1";
    const listed = () => ({ host: "claude-code", sessionId, pid: 510, claimed: null });
    const s = await serve(t, async () => TABLE, {
      hostSessions: {
        byPid: (p) => (p === 510 ? listed() : null),
        bySessionId: (_, id) => (id === sessionId ? listed() : null),
      },
    });
    // An instance before it, so that its number is not the holder's too.
    s.started("first", "claude-code", null, "s0");
    const { launch } = s.started("reader", "claude-code", "plan", "s1", 510);
    const caps = { push: [], take: [], confirms: false };
    const other = { host: "claude-code", sessionId: "s9", hostPid: null, hostStart: null };
    s.store.identities.newInstance("default", "reader", "operator", caps, other);
    s.store.launcher.markDetached(launch);
    const refused =
      /^not_allowed: .*session batolin started read-only \(for the seat default:reader\)/;
    all(await s.ask({ pid: 500 }), refused);
    sessionId = "s2";
    all(await s.ask({ pid: 500 }), refused);
    // Another seat's by now.
    const now = { host: "claude-code", sessionId: "s1", hostPid: 510, hostStart: parseLstart(T) };
    s.store.identities.newInstance("default", "second", "operator", caps, now);
    sessionId = "s1";
    const conn = await s.sb.raw();
    t.after(() => conn.close());
    const caller = (await conn.helloReply({ pid: 500 }))["caller"] as { name?: string };
    assert.equal(caller.name, "second");
    all(await s.ask({ pid: 500 }), refused);
    // Over; a person who resumes it has a session of their own.
    s.store.launcher.markExited(launch, 3);
    all(await s.ask({ pid: 500 }), /^reached$/);
  });

  // Fails if a replaced session with no process on record is not known by its id, or a process that
  // has its pid by now is taken for it.
  it("a replaced session: by its id alone; not by a pid used again", async (t) => {
    const listed = { host: "claude-code", sessionId: "s1", pid: 510, claimed: null };
    const hostSessions = {
      byPid: (p: number) => (p === 510 ? listed : null),
      bySessionId: () => null,
    };
    const caps = { push: [], take: [], confirms: false };
    const other = { host: "claude-code", sessionId: "s9", hostPid: null, hostStart: null };
    const byId = await serve(t, async () => TABLE, { hostSessions });
    byId.started("reader", "claude-code", "plan", "s1");
    byId.store.identities.newInstance("default", "reader", "operator", caps, other);
    all(await byId.ask({ pid: 500 }), /^not_allowed: .*for the seat default:reader/);
    const again = await serve(t, async () => TABLE, { hostSessions });
    again.started("reader", "claude-code", "plan", "s7", 510, "Wed Dec 23 08:00:00 2026");
    again.store.identities.newInstance("default", "reader", "operator", caps, other);
    all(await again.ask({ pid: 500 }), /^reached$/);
  });

  // Fails if a command of a dsh seat started read-only gets past by leaving its credential out: its
  // batches' processes are on no record, so it is then in some dsh session. Nor by a marker.
  it("some session of a host with a read-only seat: refused, whatever its marker says", async (t) => {
    const s = await serve(t, async () => TABLE);
    const reader = s.started("reader", "dsh", "read-only", "s1");
    const writer = s.started("writer", "dsh", "workspace-write", "s2");
    const refused = /^not_allowed: .*session of dsh.*seat default:reader/;
    all(await s.ask({ pid: 400 }), refused);
    for (const session_id of ["s2", "none-such"]) {
      all(await s.ask({ pid: 400, session_hint: { host: "dsh", session_id } }), refused);
    }
    // Known for certain, another host's, or a person: not that seat.
    all(await s.ask({ pid: 400, credential: writer.credential }), /^reached$/);
    all(await s.ask({ pid: 500 }), /^reached$/);
    all(await s.ask({ pid: 300 }), /^reached$/);
    // It is over: as before.
    s.store.launcher.markExited(reader.launch, 3);
    all(await s.ask({ pid: 400 }), /^reached$/);
  });

  // Fails if a Codex seat that writes no mode, which runs read-only (4.11), is not held to it; or
  // one that says otherwise is.
  it("a Codex seat: read-only also when it writes no mode", async (t) => {
    const s = await serve(t, async () => TABLE);
    all(await s.ask({ pid: 600 }), /^reached$/);
    const free = s.started("free", "codex", "danger-full-access", "c0");
    all(await s.ask({ pid: 300, credential: free.credential }), /^reached$/);
    all(await s.ask({ pid: 600 }), /^reached$/);
    const none = s.started("none", "codex", null, "c1");
    all(await s.ask({ pid: 300, credential: none.credential }), /^not_allowed: .*read-only/);
    all(await s.ask({ pid: 600 }), /^not_allowed: .*session of codex.*seat default:none/);
  });

  // Fails if a dsh seat's first batch, which may run before its launch has a result, is not held to
  // the seat's mode without its credential.
  it("a read-only dsh seat being started: refused already", async (t) => {
    const s = await serve(t, async () => TABLE);
    const runSpec = {
      argv: ["dsh"],
      cwd: "/srv",
      permission_mode: "read-only",
      prompt: null,
      env: {},
      env_pass: [],
      options: {},
    };
    s.store.launcher.addLaunch({
      launch: "pending",
      line: "default",
      seat: "reader",
      kind: "dsh",
      mode: "fresh",
      resumeSession: null,
      start: "x",
      requested: 1,
      firstLaunch: "pending",
      runSpec: JSON.stringify(runSpec),
    });
    all(await s.ask({ pid: 400 }), /^not_allowed: .*seat default:reader/);
    s.store.launcher.settle("pending", "failed", 2);
    all(await s.ask({ pid: 400 }), /^reached$/);
  });

  // Fails if a built-in host's modes are not known while its adapter is away, or an adapter's own
  // word is not taken while it is there.
  it("which modes are read-only", () => {
    const old = testDeclaration("dsh");
    const other = { ...testDeclaration("x"), read_only_permission_modes: ["look"] };
    assert.deepEqual(readOnlyModes("dsh", false, undefined), ["read-only"]);
    assert.deepEqual(readOnlyModes("dsh", false, old), ["read-only"]);
    assert.deepEqual(readOnlyModes("dsh", true, old), []);
    assert.deepEqual(readOnlyModes("claude-code", false, undefined), ["plan"]);
    assert.deepEqual(readOnlyModes("codex", false, undefined), ["read-only"]);
    assert.deepEqual(modeOf("claude-code", null), null);
    assert.deepEqual(readOnlyModes("x", false, other), ["look"]);
    assert.deepEqual(readOnlyModes("x", false, undefined), []);
    assert.deepEqual(readOnlyModes("constructor", false, undefined), []);
  });

  // Fails if the declaration's field is dropped, or one that names an unknown mode is taken.
  it("the declaration's read_only_permission_modes", async (t) => {
    const s = await serve(t, async () => TABLE);
    const say = async (over: Record<string, unknown>) => {
      const conn = await s.sb.raw();
      t.after(() => conn.close());
      return conn.helloReply({
        client: { kind: "adapter", version: "0" },
        pid: 300,
        adapter: { ...testDeclaration("x"), permission_modes: ["look", "do"], ...over },
      });
    };
    const bad = await say({ read_only_permission_modes: ["peek"] });
    assert.equal((bad["error"] as { code: string }).code, "bad_request");
    assert.equal((await say({ read_only_permission_modes: ["look"] }))["ok"], true);
    assert.deepEqual(s.local.declarations.get("x")?.read_only_permission_modes, ["look"]);
  });

  // Fails if a setup command that takes itself for a person's goes on writing files after the local
  // process refused the record; or one whose record failed for another reason no longer does.
  it("a refused setup.record stops the command, whoever it takes itself for", async () => {
    const recorder = (code: string) =>
      new SetupRecorder(
        { signal: new AbortController().signal } as never,
        {
          request: () => Promise.reject(new RequestError({ code, message: "no" } as never)),
        } as never,
        false,
        "hook install",
      );
    await assert.rejects(
      recorder("not_allowed").before(["/x"]),
      (e: RequestError) => e.code === "not_allowed" && /nothing was changed/.test(e.message),
    );
    await recorder("internal").before(["/x"]);
  });

  // Fails if batolin start goes ahead on a computer without ps, where all it does next is refused
  // or taken for a session's; or stops for a ps that only failed this once.
  it("batolin start without ps: stops before anything", async () => {
    let asked = 0;
    const run = (why: PsError["why"]) =>
      startCommand({
        // Never the accounts of the hosts running on this computer, were it to go on.
        ...NO_PROCESSES,
        snapshots: () =>
          new ProcessSnapshots({ read: () => Promise.reject(new PsError(why, why)) }),
      }).run(
        {
          env: {},
          language: async () => "en",
          connect: async () => {
            asked++;
            throw new Error("went on");
          },
        } as never,
        { values: { yes: true }, positionals: [] },
      ) as Promise<unknown>;
    await assert.rejects(run("missing"), /batolin needs ps.*procps.*nothing was changed/);
    assert.equal(asked, 0);
    await assert.rejects(run("timed_out"), /went on/);
  });

  // Fails if a read-only seat batolin cannot know for one is not pointed out, or others are.
  it("doctor: a mode given in start.argv", () => {
    const seat = (argv: string[], permission_mode: string | null, kind = "claude-code") =>
      ({ line: "default", name: "dev", kind, start: { argv, permission_mode } }) as never;
    assert.equal(
      modeInArgvChecks("en", [seat(["claude", "--permission-mode", "plan"], null)]).length,
      1,
    );
    assert.equal(
      modeInArgvChecks("en", [seat(["claude", "--permission-mode=plan"], null)]).length,
      1,
    );
    assert.deepEqual(
      modeInArgvChecks("en", [
        seat(["claude"], null),
        seat(["claude", "--permission-mode", "plan"], "plan"),
        seat(["x", "--permission-mode", "plan"], null, "other"),
      ]),
      [],
    );
  });
});

// Fails if a key in a seat's start.env is not told of, or its value is; or if a variable that only
// counts tokens, or names a file, is taken for one.
it("doctor: a key written into a seat's start.env, by its name; its value never shown", () => {
  const start = (env: Record<string, string>) => ({ argv: ["dsh"], cwd: "/w", env });
  const seat = (env: Record<string, string>) => ({
    ...{ line: "default", name: "dev", kind: "dsh", start: start(env) },
  });
  const found = (env: Record<string, string>) =>
    keyInEnvChecks("en", { seats: [seat(env)], wildcards: [] });
  for (const name of [
    ...["DEEPSEEK_API_KEY", "ANTHROPIC_AUTH_TOKEN", "SECRET", "db_password", "MY_APIKEY"],
    ...["AWS_SECRET_ACCESS_KEY", "TOKEN_FOR_CI"],
  ]) {
    const [one, ...more] = found({ [name]: "value-of-it", HTTPS_PROXY: "http://192.0.2.1" });
    assert.deepEqual([one?.level, one?.code, one?.host], ["warning", "key_in_env", "dsh"], name);
    assert.ok(one?.message.includes(`has ${name} written`), one?.message);
    assert.ok(!one?.message.includes("value-of-it"));
    assert.deepEqual(more, []);
  }
  for (const env of [
    { MAX_OUTPUT_TOKENS: "8000" },
    { SSH_KEY_PATH: "/k" },
    { AWS_ACCESS_KEY_ID: "x" },
    { API_KEY: "" },
    { MONKEY: "x", KEYBOARD: "us" },
    { SSH_PUBLIC_KEY: "x" },
    {},
  ])
    assert.deepEqual(found(env as Record<string, string>), [], JSON.stringify(env));

  // Two in one finding; a wildcard's, by its prefix; a seat that names no start has none.
  assert.match(
    found({ A_KEY: "1", B_TOKEN: "2" })[0]?.message ?? "",
    /has A_KEY(?:,| and) B_TOKEN /,
  );
  const wild = { line: "team", prefix: "qa", kind: "dsh", start: start({ A_KEY: "1" }) };
  const bare = { line: "default", name: "own", kind: "dsh", start: null };
  const both = keyInEnvChecks("zh", { seats: [bare], wildcards: [wild] });
  assert.equal(both.length, 1);
  assert.match(both[0]?.message ?? "", /qa….*A_KEY.*start\.env_pass/);
});
