// Requests about the local process and its files (specification 4.13, 4.14): local.status,
// local.stop, rules.check, rules.explain, rules.forget. Against a local process run in-process
// with its store and files, over the real socket.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { CloudLink, type Link } from "../src/cloud/cloud-link.ts";
import { BUILTIN_SESSION_VARIABLES } from "../src/env.ts";
import { testHooks, UnsafeHomeError } from "../src/home.ts";
import type { AdapterPort, InstanceRef, LaunchEvent } from "../src/launcher/driver.ts";
import { accountDir } from "../src/local/accounts.ts";
import { AdapterDeclarations } from "../src/local/adapter-declarations.ts";
import { acquireLock } from "../src/local/lock.ts";
import { localParts, type Registry } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { VERSION } from "../src/version.ts";
import {
  alive,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";

const EUID = process.geteuid?.() ?? 0;

function write(sb: Sandbox, path: string, doc: unknown): void {
  writeFileSync(join(sb.home, path), typeof doc === "string" ? doc : JSON.stringify(doc), {
    mode: 0o600,
  });
}

/** A local process over `files`, wired as runLocalProcess wires it. */
async function serve(
  t: TestContext,
  files: Record<string, unknown> = {},
  extra: Partial<Registry> = {},
  adapters?: AdapterPort,
) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  for (const [path, doc] of Object.entries(files)) write(sb, path, doc);
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}, adapters),
    // pid 400 belongs to another user: a hello naming it is an unclaimed session (4.2).
    snapshots: new ProcessSnapshots({ read: async () => `400 1 ${EUID + 1} x` }),
    ...extra,
  }));
  await local.start(identity(sb.home));
  return { sb, local };
}

async function operator(t: TestContext, sb: Sandbox): Promise<RawConn> {
  const conn = await sb.raw();
  t.after(() => conn.close());
  await conn.hello();
  return conn;
}

async function unclaimed(t: TestContext, sb: Sandbox): Promise<RawConn> {
  const conn = await sb.raw();
  t.after(() => conn.close());
  const r = await conn.hello({ pid: 400 });
  assert.equal((r["caller"] as Record<string, unknown>)["kind"], "unclaimed");
  return conn;
}

/** A seat registered by the operator, connected with its credential. */
async function seat(t: TestContext, sb: Sandbox, op: RawConn, name: string): Promise<RawConn> {
  const reg = await op.request("seat.register", { name });
  const credential = (reg["result"] as Record<string, string>)["credential"];
  const conn = await sb.raw();
  t.after(() => conn.close());
  await conn.hello({ credential });
  return conn;
}

const code = (r: Record<string, unknown>) =>
  (r["error"] as Record<string, unknown> | undefined)?.["code"];
const result = (r: Record<string, unknown>) => r["result"] as Record<string, unknown>;

describe("local.status (4.14)", () => {
  // Fails if a field is missing or wrong, or a caller outside S, U, O gets it.
  it("reports the pid, version, protocols, data directory and start time", async (t) => {
    const { sb } = await serve(t, {
      "lines/default/rules.json": { version: 1, sources: { gh: { publish: ["t.gh.>"] } } },
    });
    const op = await operator(t, sb);
    const r = result(await op.request("local.status"));
    // A random identifier (accounts.json, 4.13).
    const ref = (r["configured_accounts"] as { account_ref: string }[])[0]?.account_ref;
    assert.match(ref ?? "", /^[A-Za-z0-9_-]{22}$/);
    // This process's name as the system gives it.
    const command = (r["connections"] as { operator: { top: { command: string }[] } }).operator
      .top[0]?.command;
    assert.deepEqual(
      { ...r, started_at: undefined },
      {
        pid: process.pid,
        version: VERSION,
        protocols: [1],
        data_dir: sb.home,
        started_at: undefined,
        user: null,
        current_line: null,
        // No adapter is online in this test, none has ever declared itself, no seat is declared.
        adapters: [],
        builtin_adapters: [],
        declared_hosts: [],
        configured_accounts: [
          {
            host: "claude-code",
            env: {},
            config_dir: accountDir("claude-code", {}),
            account_ref: ref,
            account_label: "default",
          },
        ],
        // No cloud: no other device's account (5.10 account.list).
        remote_accounts: [],
        // The accounts taken in (4.14, 0033): the default one, its quota not read yet.
        accounts: [
          {
            account_ref: ref,
            host: "claude-code",
            account_label: "default",
            config_dir: accountDir("claude-code", {}),
            quota: { state: "unknown", reason: "not_read" },
          },
        ],
        // Every built-in host's, by host (4.11, 4.14).
        session_only_env: BUILTIN_SESSION_VARIABLES.flatMap(({ host, names }) =>
          names.map((name) => ({ host, name, builtin: true })),
        ),
        // No adapter is online: no resident process is read.
        resident_processes: [],
        paused_accounts: [],
        joins_refused: [],
        ending_lines: [],
        left_lines: [],
        notices: { waiting: 0, rev: 0 },
        hours: { closed: false, until: null, why: null, rev: 0 },
        not_delivered: { count: 0, messages: [] },
        undeclared_seats: [],
        old_values: null,
        for_you: { unread: 0, questions: 0 },
        invites: [],
        openings: [],
        stopped_removals: [],
        unclaimed_names: [],
        host_plugins: [],
        // No wildcard seat in the configuration (4.8).
        wildcard_seats: [],
        remote_wildcard_seats: [],
        declared_elsewhere: [],
        // This connection, an operator's (4.14).
        connections: {
          operator: { open: 1, max: 256, top: [{ pid: process.pid, command, open: 1 }] },
          sessions: { open: 0, max: 256, top: [] },
          adapters: { open: 0, max: 32, top: [] },
          waiting: { open: 0, max: 64, top: [] },
        },
        cloud: {
          state: "none",
          origin: null,
          device_id: null,
          problem: null,
          skew_ms: null,
          mode: null,
          last_connected_at: null,
          last_failure: null,
          not_followed: null,
          hub_waiting: false,
          not_known: false,
          other_hubs: [],
          hub_followed: null,
          user_reset_at: null,
          hub_went_back_at: null,
          hub_superseded_at: null,
          remote_follow_dropped: [],
          lines: [],
          leaving_problem: null,
          not_asked: [],
          given: [],
          registering: [],
          confirmable: null,
          joins_waiting: null,
          inbox_rev: null,
        },
      },
    );
    assert.ok(!Number.isNaN(Date.parse(r["started_at"] as string)));
    assert.equal((await (await unclaimed(t, sb)).request("local.status"))["ok"], true);
    const src = await op.request("source.register", { name: "gh" });
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello({ credential: result(src)["credential"] });
    assert.equal(code(await conn.request("local.status")), "not_allowed", "a source");
  });
});

describe("device.connect (4.14)", () => {
  // Fails if anyone but an operator may ask, a device that has not joined is not answered with
  // not_found, or a joined one does not connect again; or local.status does not give the
  // cloud's state, origin and device id.
  it("operators only; not joined: not_found; joined: connects again", async (t) => {
    const plain = await serve(t);
    const op = await operator(t, plain.sb);
    assert.equal(code(await op.request("device.connect")), "not_found");
    assert.equal(
      code(await (await unclaimed(t, plain.sb)).request("device.connect")),
      "not_allowed",
    );
    assert.equal(
      code(await (await seat(t, plain.sb, op, "dev")).request("device.connect")),
      "not_allowed",
    );

    const id = "A".repeat(43);
    let reconnects = 0;
    const link: Link = {
      state: "replaced",
      start: () => {},
      stop: () => {},
      wake: () => {},
      request: async () => ({}) as never,
      skew: () => null,
      connectNow: () => {
        reconnects++;
      },
    };
    const joinedSb = new Sandbox(t);
    const cloud = new CloudLink({
      home: joinedSb.home,
      version: VERSION,
      log: () => {},
      readFile: () => ({
        kind: "present",
        file: { origin: "https://batolin.example.com", device_id: id, device_name: "laptop" },
      }),
      readKey: () => ({
        kind: "present",
        key: { jwk: { kty: "EC", crv: "P-256", x: "", y: "", d: "" }, thumbprint: id },
      }),
      makeLink: () => link,
      addresses: () => "",
    });
    const joined = await serve(t, {}, { cloud });
    const jop = await operator(t, joined.sb);
    assert.deepEqual(result(await jop.request("local.status"))["cloud"], {
      state: "replaced",
      origin: "https://batolin.example.com",
      device_id: id,
      problem: null,
      skew_ms: null,
      mode: "cloud",
      last_connected_at: null,
      last_failure: null,
      not_followed: null,
      hub_waiting: false,
      not_known: false,
      other_hubs: [],
      hub_followed: null,
      user_reset_at: null,
      hub_went_back_at: null,
      hub_superseded_at: null,
      remote_follow_dropped: [],
      lines: [],
      leaving_problem: null,
      not_asked: [],
      given: [],
      registering: [],
      confirmable: null,
      joins_waiting: null,
      inbox_rev: null,
    });
    // What its hub said of this device is its person's to know, not a session's (4.14).
    const status = cloud.status.bind(cloud);
    cloud.status = () => ({ ...status(), not_known: true });
    const dev = await seat(t, joined.sb, jop, "dev");
    for (const [who, said] of [
      [jop, true],
      [dev, false],
    ] as const) {
      const its = result(await who.request("local.status"))["cloud"] as { not_known: boolean };
      assert.equal(its.not_known, said);
    }
    assert.equal((await jop.request("device.connect"))["ok"], true);
    assert.equal(reconnects, 1);

    // cloud.json there but refused: not_found too, saying so and pointing at doctor.
    const refusedSb = new Sandbox(t);
    const refusedCloud = new CloudLink({
      home: refusedSb.home,
      version: VERSION,
      log: () => {},
      readFile: () => ({ kind: "unusable", reason: "mode 644" }),
      addresses: () => "",
    });
    const refused = await serve(t, {}, { cloud: refusedCloud });
    const rop = await operator(t, refused.sb);
    const answer = await rop.request("device.connect");
    assert.equal(code(answer), "not_found");
    assert.match(
      String((answer["error"] as Record<string, unknown>)["message"]),
      /cannot be used; see batolin doctor/,
    );
    // local.status says unusable, and why (4.14 as of !220).
    assert.deepEqual(result(await rop.request("local.status"))["cloud"], {
      state: "unusable",
      origin: null,
      device_id: null,
      problem: "cloud.json refused: mode 644",
      skew_ms: null,
      mode: null,
      last_connected_at: null,
      last_failure: null,
      not_followed: null,
      hub_waiting: false,
      not_known: false,
      other_hubs: [],
      hub_followed: null,
      user_reset_at: null,
      hub_went_back_at: null,
      hub_superseded_at: null,
      remote_follow_dropped: [],
      lines: [],
      leaving_problem: null,
      not_asked: [],
      given: [],
      registering: [],
      confirmable: null,
      joins_waiting: null,
      inbox_rev: null,
    });
  });
});

/** An adapter port with one online host kind, recording launches and stops. */
function onlineAdapters() {
  const launches: LaunchEvent[] = [];
  const stops: InstanceRef[] = [];
  const port: AdapterPort = {
    online: () => true,
    launch: (_kind, e) => launches.push(e),
    stop: (_kind, ref) => stops.push(ref),
  };
  return { port, launches, stops };
}

describe("local.stop (4.13, 4.14)", () => {
  // Fails if a session can stop the local process other than to put a newer version in place
  // (the same, an older or no version; with its instances), or one refused stops it anyway.
  it("a session: only for a newer version, never with the instances", async (t) => {
    const { sb, local } = await serve(t);
    const op = await operator(t, sb);
    const newer = `${Number(VERSION.split(".")[0]) + 1}.0.0`;
    const as = async (version: unknown, fields: Record<string, unknown> = { pid: 400 }) => {
      const conn = await sb.raw();
      t.after(() => conn.close());
      await conn.hello({ ...fields, client: { kind: "cli", version } });
      return conn;
    };
    for (const version of [VERSION, "0.0.1", "1.0", undefined, "99.0.0-"]) {
      const r = await (await as(version)).request("local.stop");
      assert.equal(code(r), "not_allowed", String(version));
    }
    const credential = (
      (await op.request("seat.register", { name: "dev" }))["result"] as Record<string, string>
    )["credential"];
    const all = await (await as(newer, { credential })).request("local.stop", { instances: true });
    assert.equal(code(all), "not_allowed");
    assert.equal(code(await (await unclaimed(t, sb)).request("local.stop")), "not_allowed");
    assert.equal(existsSync(sb.paths.socket), true, "still running");
    const setups = () => local.store?.events().filter((e) => e.type === "setup") ?? [];
    assert.equal(setups().length, 0);
    assert.equal((await (await as(newer, { credential })).request("local.stop"))["ok"], true);
    assert.deepEqual(
      setups().map((e) => [e.caller, e.command]),
      [[{ seat: "dev", line: "default" }, "local.stop"]],
      "written by the local process itself",
    );
  });

  // Fails if a request in flight goes unanswered, a stream ends without reason shutdown (or
  // not at all), the process does not stop, or an instance batolin started is stopped with it.
  it("answers the requests in flight, ends the streams with shutdown, keeps instances, stops", async (t) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const adapters = onlineAdapters();
    const { sb, local } = await serve(
      t,
      {
        "config.json": {
          version: 1,
          seats: [
            {
              line: "default",
              name: "dev",
              kind: "claude-code",
              run: "always",
              start: { argv: ["claude"], cwd: "/srv" },
            },
          ],
        },
      },
      {
        requests: [
          [
            "test.slow",
            async () => {
              await gate;
              return { done: true };
            },
          ],
        ],
        streams: [["test.follow", { policy: "lossy", open: () => ({}) }]],
      },
      adapters.port,
    );
    // The seat's instance is up, started by batolin.
    const launch = adapters.launches[0];
    assert.ok(launch);
    local.launcher?.started({
      launch: launch.launch,
      host: "claude-code",
      session_id: "s-1",
      pid: 4242,
    });

    const watcher = await operator(t, sb);
    const opened = await watcher.request("test.follow");
    assert.equal(opened["ok"], true);
    const busy = await operator(t, sb);
    busy.write(`${JSON.stringify({ id: "slow", op: "test.slow" })}\n`);
    const op = await operator(t, sb);
    const stopped = await op.request("local.stop");
    assert.deepEqual(stopped, { id: stopped["id"], ok: true, result: {} });
    // Stopping (a new connection is refused): a new request on an open connection gets an
    // error with its own id, not silence.
    const probe = await sb.raw();
    t.after(() => probe.close());
    await probe.next(() => true);
    const late = await busy.request("local.status");
    assert.deepEqual(late, {
      id: late["id"],
      ok: false,
      error: { code: "internal", message: "the local process is stopping" },
    });

    // Still answering the request in flight; then the stream ends.
    setTimeout(release, 50);
    assert.deepEqual(await busy.next((f) => f["id"] === "slow"), {
      id: "slow",
      ok: true,
      result: { done: true },
    });
    const end = await watcher.next((f) => f["event"] === "end");
    assert.equal(end["reason"], "shutdown");
    assert.equal(end["stream"], opened["id"]);
    await local.stopped;
    assert.equal(existsSync(sb.paths.socket), false, "the socket is gone");
    assert.deepEqual(adapters.stops, [], "batolin's instances keep running");
  });
});

describe("local.stop on a real local process", () => {
  // Fails if the entry point does not exit once the local process has stopped on request.
  it("the process exits after local.stop", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello(); // starts the local process
    const pid = sb.localPid();
    const op = await operator(t, sb);
    assert.equal((await op.request("local.stop"))["ok"], true);
    await until(() => !alive(pid), 10_000);
    assert.equal(existsSync(sb.paths.socket), false);
  });
});

describe("rules.check (4.14)", () => {
  // Fails if either file's problems are missing, or ok is true with an error.
  it("checks every rules file and the local configuration", async (t) => {
    const { sb } = await serve(t, {
      "lines/default/rules.json": { version: 1, nope: 1 },
      "config.json": '{"version": 1, "seats": [}',
    });
    const r = result(await (await unclaimed(t, sb)).request("rules.check"));
    assert.equal(r["ok"], false);
    const files = new Set((r["problems"] as { file: string }[]).map((p) => p.file));
    assert.deepEqual([...files].sort(), ["config.json", "lines/default/rules.json"]);
    assert.ok((r["problems"] as { path: string }[]).some((p) => p.path === "/nope"));
  });

  // Fails if valid files are reported as problems.
  it("valid files: ok, no problems", async (t) => {
    const { sb } = await serve(t, {
      "lines/default/rules.json": { version: 1 },
      "config.json": { version: 1 },
    });
    assert.deepEqual(result(await (await operator(t, sb)).request("rules.check")), {
      ok: true,
      problems: [],
    });
  });
});

describe("rules.check: the host-dependent checks (4.15)", () => {
  const config = {
    version: 1,
    adapters: { "claude-code": { env: { STRAY: "1" } } },
    seats: [
      {
        line: "default",
        name: "dev",
        kind: "claude-code",
        run: "manual",
        start: {
          argv: ["claude"],
          cwd: "/srv",
          permission_mode: "nope",
          env: { S: "x" },
          env_pass: ["T"],
        },
      },
    ],
  };

  // Fails if a host's declared facts are not checked against config.json (an adapter variable
  // that is not an account variable, an unknown permission mode, a session variable set or
  // passed), or the problems are not errors at the item's path.
  it("checks config.json against what the host's adapter declared", async (t) => {
    const declarations = new AdapterDeclarations();
    declarations.record(
      testDeclaration("claude-code", {
        account_env: ["CLAUDE_CONFIG_DIR"],
        permission_modes: ["auto"],
        session_env: ["S"],
        session_only_env: ["S", "T"],
      }),
    );
    const { sb } = await serve(t, { "config.json": config }, { declarations });
    const r = result(await (await operator(t, sb)).request("rules.check"));
    assert.equal(r["ok"], false);
    const host = (r["problems"] as { path: string; severity: string; file: string }[]).filter((p) =>
      /^\/(adapters|seats\/0\/start)/.test(p.path),
    );
    assert.deepEqual(host.map((p) => [p.file, p.severity, p.path]).sort(), [
      ["config.json", "error", "/adapters/claude-code/env/STRAY"],
      ["config.json", "error", "/seats/0/start/env/S"],
      ["config.json", "error", "/seats/0/start/env_pass/0"],
      ["config.json", "error", "/seats/0/start/permission_mode"],
    ]);
  });

  // Fails if a host no adapter has declared is checked against nothing (and so reported).
  it("a host no adapter has declared is not checked", async (t) => {
    const { sb } = await serve(t, { "config.json": config });
    const r = result(await (await operator(t, sb)).request("rules.check"));
    const host = (r["problems"] as { path: string }[]).filter((p) =>
      /^\/(adapters|seats\/0\/start)/.test(p.path),
    );
    assert.deepEqual(host, []);
  });
});

describe("rules.explain (4.14)", () => {
  // Fails if the explanation is not of the caller's line and the named seat, a bad name is
  // accepted, or rules with no valid version are explained as if they allowed something.
  it("explains what the rules let a seat do, on the caller's line", async (t) => {
    const { sb } = await serve(t, {
      "lines/default/rules.json": {
        version: 1,
        names: ["dev"],
        seats: [{ match: ["dev"], publish: { allow: ["t.a.>"] } }],
      },
      "lines/ops/rules.json": { version: 1, nope: 1 },
    });
    const op = await operator(t, sb);
    const text = result(await op.request("rules.explain", { seat: "dev" }))["text"] as string;
    assert.match(text, /^Rules for seat dev on line default:/);
    assert.match(text, /may publish to: .*t\.a\.>/);
    assert.equal(code(await op.request("rules.explain", { seat: "Not A Name" })), "bad_request");
    const onOps = await sb.raw();
    t.after(() => onOps.close());
    await onOps.hello({ line: "ops" });
    const broken = result(await onOps.request("rules.explain", { seat: "dev" }))["text"] as string;
    assert.match(broken, /line ops have no valid version/);
  });

  // Fails if a line on the cloud whose rules are not usable is explained by pointing at rules
  // check (which checks only the files) instead of saying the cloud's state and why.
  it("a line on the cloud not pulled yet: its state and why", async (t) => {
    const { sb, local } = await serve(t);
    local.store?.cloudLines.setJoined(["ops"]);
    const onOps = await sb.raw();
    t.after(() => onOps.close());
    await onOps.hello({ line: "ops" });
    const text = result(await onOps.request("rules.explain", { seat: "dev" }))["text"] as string;
    assert.match(
      text,
      /^The cloud's rules of line ops are pending: .*not pulled from the cloud yet/,
    );
    assert.doesNotMatch(text, /rules check/);
  });
});

describe("rules.forget (4.14, 4.15)", () => {
  // Fails if forgetting does not take a line whose adopted file is gone back to the defaults
  // (checked through what the rules allow, not only through rules.check), a bad line is
  // accepted, or a seat or a session can forget.
  it("an operator forgets that a line's rules file was adopted", async (t) => {
    const { sb } = await serve(t, { "lines/default/rules.json": { version: 1, names: ["only"] } });
    const op = await operator(t, sb);
    const keeper = await seat(t, sb, op, "only"); // the line has a seat: no retiring
    unlinkSync(join(sb.home, "lines", "default", "rules.json"));
    const explainDev = async () =>
      result(await op.request("rules.explain", { seat: "dev" }))["text"] as string;
    assert.match(await explainDev(), /this name is not allowed/, "the adopted version still holds");
    assert.equal(
      code(await (await unclaimed(t, sb)).request("rules.forget", { line: "default" })),
      "not_allowed",
    );
    assert.equal(
      code(await keeper.request("rules.forget", { line: "default" })),
      "not_allowed",
      "a seat",
    );
    assert.equal(code(await op.request("rules.forget", { line: "../x" })), "bad_request");
    assert.match(await explainDev(), /this name is not allowed/, "nothing forgotten yet");
    assert.deepEqual(result(await op.request("rules.forget", { line: "default" })), {});
    assert.match(await explainDev(), /any name may register/, "back to the defaults");
    assert.deepEqual(result(await op.request("rules.check")), { ok: true, problems: [] });
  });

  // Fails if forgetting replies as if it worked while the record of adopted files cannot be
  // read (nothing can be forgotten then), or the error does not name the record.
  it("the record of adopted files cannot be read: an error naming it", async (t) => {
    const { sb } = await serve(t, { "adopted.json": "not json" });
    const op = await operator(t, sb);
    const r = await op.request("rules.forget", { line: "default" });
    assert.equal(code(r), "internal");
    assert.match(String((r["error"] as Record<string, unknown>)["message"]), /adopted\.json/);
  });
});

describe("rules.check after a restart (4.15)", () => {
  // Fails if a line whose adopted rules file is gone is reported ok because this local process
  // never saw the file (the record of adopted files is not consulted).
  it("a line whose adopted file is gone is reported, though this process never saw it", async (t) => {
    // A seat is declared on ops, so deleting its rules file does not retire the line (4.15).
    const declared = { line: "ops", name: "dev", kind: "claude-code", run: "manual" };
    const { sb } = await serve(t, {
      "adopted.json": { version: 1, files: ["config.json", "lines/ops/rules.json"] },
      "config.json": { version: 1, seats: [declared] },
    });
    const r = result(await (await operator(t, sb)).request("rules.check"));
    assert.equal(r["ok"], false);
    assert.ok(
      (r["problems"] as { file: string }[]).some((p) => p.file === "lines/ops/rules.json"),
      JSON.stringify(r),
    );
  });
});

describe('adapters (4.14 "谁能用")', () => {
  // Fails if an adapter may use any of these requests: none lists A.
  it("an adapter may use none of the five requests", async (t) => {
    const { sb } = await serve(t);
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello({ client: { kind: "adapter" }, adapter: testDeclaration("claude-code") });
    for (const [op, params] of [
      ["local.status", {}],
      ["local.stop", {}],
      ["rules.check", {}],
      ["rules.explain", { seat: "dev" }],
      ["rules.forget", { line: "default" }],
    ] as const) {
      assert.equal(code(await conn.request(op, params)), "not_allowed", op);
    }
  });
});

describe("the socket when stopping (4.13)", () => {
  // Fails if stopping removes a socket that replaced this process's own: another local process
  // would be left holding the lock with no endpoint.
  it("a socket that replaced this process's own is left alone", async (t) => {
    const { sb, local } = await serve(t);
    unlinkSync(sb.paths.socket);
    const other = createServer();
    await new Promise<void>((r) => other.listen(sb.paths.socket, r));
    t.after(() => other.close());
    local.stop();
    assert.equal(existsSync(sb.paths.socket), true);
  });
});

describe("refusing while stopping, on a real local process", () => {
  // Fails if the socket is gone while the local process is still stopping (a client would then
  // start a second local process on the same store, whose socket the first one later removes),
  // or if a connection or a request arriving meanwhile is not refused with an error.
  it("the socket stays bound and refuses until the process has stopped", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    const pid = sb.localPid();
    // A connection that never closes its side keeps the local process stopping for a while.
    const halfOpen = createConnection({ path: sb.paths.socket, allowHalfOpen: true });
    halfOpen.on("error", () => {});
    t.after(() => halfOpen.destroy());
    await new Promise<void>((r) => halfOpen.once("connect", () => r()));
    const busy = await operator(t, sb);
    const op = await operator(t, sb);
    assert.equal((await op.request("local.stop"))["ok"], true);
    // Stopping: the socket is still there, and refuses.
    await until(() => busy.closed, 5_000);
    assert.equal(existsSync(sb.paths.socket), true);
    assert.equal(sb.localPid(), pid, "no other local process took over");
    const late = await sb.raw();
    t.after(() => late.close());
    const refused = await late.next(() => true);
    assert.deepEqual(refused, {
      id: null,
      ok: false,
      error: { code: "internal", message: "the local process is stopping" },
    });
    await until(() => !alive(pid), 15_000);
    assert.equal(existsSync(sb.paths.socket), false, "removed once stopped");
  });
});

describe("leftover bind names (4.2)", () => {
  // Fails if a socket an earlier local process left under its bind name (a crash between
  // binding and renaming) is not removed at the next start, or if anything that is not such a
  // socket (a regular file under that name, another name) is removed.
  it("the next local process removes the sockets left under bind names, nothing else", async (t) => {
    const sb = new Sandbox(t);
    const leftover = join(sb.home, "batolin.sock.99999.bind");
    // A socket file with nothing listening: bound under another name, renamed, then closed
    // (closing removes only the name it was bound to).
    const deadSocket = async (path: string) => {
      const server = createServer();
      await new Promise<void>((r) => server.listen(join(sb.home, "x.sock"), r));
      renameSync(join(sb.home, "x.sock"), path);
      await new Promise<void>((r) => server.close(() => r()));
    };
    await deadSocket(leftover);
    const otherSocket = join(sb.home, "other.sock");
    await deadSocket(otherSocket);
    const regular = join(sb.home, "batolin.sock.88888.bind");
    writeFileSync(regular, "", { mode: 0o600 });
    const other = join(sb.home, "batolin.sock.bind");
    writeFileSync(other, "", { mode: 0o600 });
    assert.equal(existsSync(leftover), true);
    const local = inProcessWithStore(t, sb);
    await local.start(identity(sb.home));
    assert.equal(existsSync(leftover), false, "the leftover socket is removed");
    assert.equal(existsSync(regular), true, "not a socket: kept");
    assert.equal(existsSync(other), true, "another name: kept");
    assert.equal(existsSync(otherSocket), true, "a socket under another name: kept");
  });
});

describe("the order of stopping (4.13)", () => {
  // Fails if the socket is removed, or the lock released, before the store is closed: another
  // local process could then start and open the store while this one still has it open.
  it("the store closes while the socket and the lock are still this process's", async (t) => {
    const sb = new Sandbox(t);
    assert.equal(await acquireLock(sb.paths), true);
    const local = inProcessWithStore(t, sb);
    await local.start(identity(sb.home));
    const store = local.store;
    assert.ok(store);
    const close = store.close.bind(store);
    let seen: { socket: boolean; pid: string | null } | null = null;
    store.close = () => {
      // Reads nothing that could throw here: a failure inside stop() would leave it half done.
      const pid = existsSync(sb.paths.pid) ? readFileSync(sb.paths.pid, "utf8").trim() : null;
      seen = { socket: existsSync(sb.paths.socket), pid };
      close();
    };
    local.stop();
    assert.deepEqual(seen, { socket: true, pid: String(process.pid) });
    assert.equal(existsSync(sb.paths.socket), false, "removed afterwards");
    assert.equal(existsSync(sb.paths.pid), false, "released afterwards");
  });
});

describe("a failed check after binding (4.2)", () => {
  // Fails if a start refused after the socket was renamed into place leaves that socket (or its
  // bind name) behind.
  it("leaves neither the socket nor its bind name", async (t) => {
    const sb = new Sandbox(t);
    t.after(() => {
      testHooks.afterBind = null;
    });
    testHooks.afterBind = () => {
      throw new UnsafeHomeError("refused for the test");
    };
    await assert.rejects(
      inProcessWithStore(t, sb).start(identity(sb.home)),
      /refused for the test/,
    );
    assert.equal(existsSync(sb.paths.socket), false);
    assert.deepEqual(
      readdirSync(sb.home).filter((n) => n.endsWith(".bind")),
      [],
    );
  });
});
