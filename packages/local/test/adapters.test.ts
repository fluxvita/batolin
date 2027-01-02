import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { seatChecks } from "../src/cli/commands/doctor.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import type { Link } from "../src/cloud/cloud-link.ts";
import { deviceKey } from "../src/device-key.ts";
import { AdapterDeclarations } from "../src/local/adapter-declarations.ts";
import { Adapters, SESSION_LIST_MAX } from "../src/local/adapters.ts";
import type { Conn, RequestContext } from "../src/local/connections.ts";
import { MAX_PENDING_BATCHES } from "../src/local/delivery.ts";
import { DEFAULT_POLICY, type NamePolicy } from "../src/local/policy.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Store } from "../src/local/store/store.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

assertNotRoot();

// The local process's side of the adapters (4.8, 4.11, 4.14 "适配器"): the adapter.attach stream
// and the adapter's requests, with the launcher behind them as the local process wires it.

const raw = (store: Store) => (store as unknown as { db: DatabaseSync }).db;
const ACCOUNT = "CLAUDE_CONFIG_DIR";
/** Every environment the tests use: each list reads them all unless a test says otherwise. */
const LISTED = ["", "/acct", "/me", "/other"].map((v) => ({ [ACCOUNT]: v }));
const DECLARATION = testDeclaration("claude-code", {
  account_env: [ACCOUNT],
  default_capabilities: { push: ["now", "turn"], take: ["passive"], confirms: false },
  open_command: ["claude", "--resume", "{session_id}"],
});

/**
 * This computer's processes with the test's own alone, at the top: every connection here is its. A
 * busy computer may not give the real ones in time (ps.ts).
 */
const ALONE = () =>
  new ProcessSnapshots({
    read: async () =>
      `${process.pid} 1 ${process.geteuid?.() ?? 0} Wed Dec 23 10:00:00 2026 node node\n`,
  });

/** A local process over `config` (config.json), as the local process wires it. */
async function serve(
  t: TestContext,
  config: Record<string, unknown> = { version: 1 },
  /** Joined to a cloud (cloud.json, this device's key) whose connection answers ok. */
  cloud = false,
  /** This computer's processes read with the real ps, not the one made up. */
  realPs = false,
) {
  const sb = new Sandbox(t);
  const device = cloud ? deviceKey(sb.home).thumbprint : null;
  if (device !== null) {
    writeCloudFile(sb.home, {
      origin: "https://batolin.example.com",
      device_id: device,
      device_name: "box",
    });
  }
  const makeLink = (): Link =>
    ({
      state: "connected",
      start() {},
      stop() {},
      wake() {},
      connectNow() {},
      request: async () => ({ id: "1", ok: true, result: {} }),
      skew: () => null,
    }) as unknown as Link;
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  writeFileSync(
    join(sb.home, "lines/default/rules.json"),
    JSON.stringify({ version: 1, sources: { gh: { publish: ["t.gh.>"] } } }),
    {
      mode: 0o600,
    },
  );
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}, undefined, cloud ? makeLink : undefined),
    ...(realPs ? {} : { snapshots: ALONE() }),
  }));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Record<string, unknown> = {}) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  /** An adapter connection, attached: its stream id. */
  const adapter = async (declaration = DECLARATION) => {
    const conn = await open({ client: { kind: "adapter", version: "9.9" }, adapter: declaration });
    const attached = await conn.request("adapter.attach");
    assert.equal(attached["ok"], true, JSON.stringify(attached));
    const stream = attached["id"];
    const event = (name: string, ms?: number) =>
      conn.next((f) => f["stream"] === stream && f["event"] === name, ms);
    return { conn, stream, event };
  };
  return { sb, local, store, open, adapter, device };
}

/** dsh's, as its own adapter declares it. */
const DSH = testDeclaration("dsh", {
  account_env: ["DSH_HOME"],
  default_account: "explicit",
  install_dirs: ["~/.local/share/dsh/bin"],
  instances: "per_batch",
});

const DEV = {
  line: "default",
  name: "dev",
  kind: "claude-code",
  run: "always",
  start: { argv: ["claude"], cwd: "/srv", env: { [ACCOUNT]: "/acct" } },
};

describe("adapter.attach (4.14)", () => {
  // Fails if the stream does not start with the instances and the scan set, a second stream for
  // the same host is opened, anyone but an adapter may attach, or local.status does not list the
  // adapter online with its declaration and scan set.
  it("instances first; one per host; online in local.status", async (t) => {
    const s = await serve(t);
    const op = await s.open();
    assert.equal(code(await op.request("adapter.attach")), "not_allowed");
    const a = await s.adapter();
    const first = await a.event("instances");
    assert.deepEqual(first["instances"], []);
    assert.deepEqual(first["scan"], [{ [ACCOUNT]: "" }]);
    assert.equal(code(await a.conn.request("adapter.attach")), "taken");
    const status = ok(await op.request("local.status"));
    const adapters = status["adapters"] as Record<string, unknown>[];
    assert.equal(adapters.length, 1);
    assert.deepEqual(
      { ...adapters[0], online_since: undefined },
      {
        host: "claude-code",
        version: "9.9",
        builtin: false,
        online_since: undefined,
        host_process: DECLARATION.host_process,
        default_capabilities: DECLARATION.default_capabilities,
        account_env: [ACCOUNT],
        // Not declared: reported as the values in effect (4.14).
        accounts: "config_dir",
        instances: "resident",
        session_start_hint: true,
        permission_modes: [],
        skip_permission_modes: [],
        session_permission_modes: [],
        session_env: [],
        session_only_env: [],
        host_tags: [],
        open_command: DECLARATION.open_command,
        // Not declared by this adapter: listed as none.
        attach_command: null,
        scan: [{ [ACCOUNT]: "" }],
        unlisted: [],
      },
    );
    a.conn.close();
    await until(
      async () => (ok(await op.request("local.status"))["adapters"] as unknown[]).length === 0,
    );
  });
});

describe("dsh's scan list (4.11 dsh)", () => {
  // Fails if dsh's default account (~/.dsh) is in its adapter's scan list without being taken in
  // itself (adapters.dsh.env written), or is left out once it is.
  it("the default only when adapters.dsh.env is written", async (t) => {
    const only = await serve(t, {
      version: 1,
      adapters: { dsh: { scan: [{ DSH_HOME: "/work" }] } },
    });
    const a = await only.adapter(DSH);
    assert.deepEqual((await a.event("instances"))["scan"], [{ DSH_HOME: "/work" }]);
    const both = await serve(t, {
      version: 1,
      adapters: { dsh: { env: {}, scan: [{ DSH_HOME: "/work" }] } },
    });
    const b = await both.adapter(DSH);
    assert.deepEqual((await b.event("instances"))["scan"], [
      { DSH_HOME: "" },
      { DSH_HOME: "/work" },
    ]);
  });

  // Fails if a builtin host's adapter may say hello with another default_account than the one
  // registered for it (4.14): dsh's explicit, Claude Code's implicit (absent).
  it("a hello whose default_account differs from the builtin one is refused", async (t) => {
    const s = await serve(t, { version: 1, adapters: { dsh: { env: {} } } });
    await assert.rejects(
      s.adapter(testDeclaration("dsh", { account_env: ["DSH_HOME"] })),
      /default_account for dsh is explicit, not implicit/,
    );
    await assert.rejects(
      s.adapter(testDeclaration("claude-code", { default_account: "explicit" })),
      /default_account for claude-code is implicit, not explicit/,
    );
    // The same for install_dirs (4.14): known before any hello, so a hello may not move them.
    await assert.rejects(
      s.adapter(
        testDeclaration("dsh", {
          account_env: ["DSH_HOME"],
          default_account: "explicit",
          install_dirs: ["/tmp/elsewhere"],
        }),
      ),
      /install_dirs for dsh/,
    );
  });

  // Fails if an external adapter's explicit default_account is not followed where accounts are
  // listed and taken in (4.14): its default account in configured_accounts without
  // adapters.<host>.env written, or account.add of the default going into scan, or env not
  // written for it, as for an implicit host.
  it("an external explicit host: its default only once taken in, as dsh's", async (t) => {
    const s = await serve(t, { version: 1 });
    await s.adapter(
      testDeclaration("other", { account_env: ["OTHER_HOME"], default_account: "explicit" }),
    );
    const op = await s.open();
    const listed = async () =>
      (
        ok(await op.request("local.status"))["configured_accounts"] as {
          host: string;
          env: Record<string, string>;
        }[]
      )
        .filter((a) => a.host === "other")
        .map((a) => a.env);
    const file = () =>
      JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8")).adapters?.other;
    // A named account goes into scan: env stays unwritten, the default not taken in.
    ok(await op.request("account.add", { host: "other", env: { OTHER_HOME: "/w" } }));
    assert.deepEqual(file(), { scan: [{ OTHER_HOME: "/w" }] });
    await until(async () => (await listed()).length > 0);
    assert.deepEqual(await listed(), [{ OTHER_HOME: "/w" }], "the default not taken in");
    ok(await op.request("account.remove", { host: "other", env: { OTHER_HOME: "/w" } }));
    assert.equal(file(), undefined, "nothing left: adapters.other out");
  });

  // Fails if an explicit host's adapter may claim a session of an account not taken in, a claim
  // brings a new environment into its scan, or a seat's environment is scanned (4.14
  // default_account): a directory a person did not take in is neither read nor written.
  it("an explicit host: claims only from accounts taken in, scan never grows", async (t) => {
    const s = await serve(t, {
      version: 1,
      adapters: { dsh: { scan: [{ DSH_HOME: "/work" }] } },
      seats: [
        {
          name: "rev",
          kind: "dsh",
          run: "always",
          // Without a sandbox: a test's data directory is in a temporary one (4.8).
          start: {
            ...{ argv: ["dsh"], cwd: "/srv", env: { DSH_HOME: "/seat-home" } },
            permission_mode: "danger-full-access",
          },
        },
      ],
    });
    const a = await s.adapter({ ...DSH, permission_modes: ["danger-full-access"] });
    assert.deepEqual((await a.event("instances"))["scan"], [{ DSH_HOME: "/work" }]);
    // A seat of batolin's under an environment not taken in is not started (4.8), and its
    // environment is not scanned either.
    const rev = ok(await (await s.open()).request("status.get", { seat: "rev" })) as unknown as {
      launcher: { code: string };
    }[];
    assert.equal(rev[0]?.launcher.code, "account_not_taken_in");
    const claim = (session: string, home: string) =>
      a.conn.request("adapter.claim", {
        line: "default",
        seat: `dev-${session}`,
        session_id: session,
        pid: null,
        host_env: { DSH_HOME: home },
        capabilities: { push: ["turn"], confirms: false },
      });
    assert.equal(code(await claim("s1", "/elsewhere")), "not_allowed", "not taken in");
    assert.equal(code(await claim("s2", "")), "not_allowed", "the default, not taken in");
    assert.equal(s.store.identities.seat("default", "dev-s1"), null);
    ok(await claim("s3", "/work"));
    ok(
      await a.conn.request("adapter.sessions", {
        sessions: [
          {
            session_id: "s3",
            pid: null,
            name: "dev-s3",
            status: "idle",
            state: "idle",
            host_env: { DSH_HOME: "/work" },
          },
        ],
        listed: [{ DSH_HOME: "/work" }],
      }),
    );
    assert.deepEqual(
      (ok(await (await s.open()).request("local.status"))["adapters"] as { scan: unknown }[])[0]
        ?.scan,
      [{ DSH_HOME: "/work" }],
      "the same scan: neither the seat's environment nor a claim's came in",
    );
    // The account out: out of scan, though an instance of it is still here.
    writeFileSync(
      join(s.sb.home, "config.json"),
      JSON.stringify({ version: 1, adapters: { dsh: { scan: [{ DSH_HOME: "/other" }] } } }),
      { mode: 0o600 },
    );
    assert.deepEqual((await a.event("scan"))["scan"], [{ DSH_HOME: "/other" }]);
  });
});

describe("a launch through the adapter (4.8, 4.14)", () => {
  // Fails if the launcher's launch does not reach the attached adapter, adapter.started does not
  // make the instance (its account environment from the launch, the host's id, push and
  // confirms from the report and no take), the seat is not starting, or open is not filled.
  it("launch, started: the instance, starting, open", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    const first = await a.event("instances");
    assert.deepEqual(first["scan"], [{ [ACCOUNT]: "" }, { [ACCOUNT]: "/acct" }]);
    const launch = await a.event("launch");
    assert.equal(launch["seat"], "dev");
    const env = (launch["start"] as Record<string, Record<string, string>>)["env"];
    assert.equal(env?.[ACCOUNT], "/acct");
    assert.ok(env?.["BATOLIN_CREDENTIAL"]);
    assert.equal(
      code(
        await a.conn.request("adapter.started", {
          launch: launch["launch"],
          session_id: "s1",
          pid: 4242,
          capabilities: { push: ["now"], take: ["passive"], confirms: false },
        }),
      ),
      "not_allowed",
      "take is not the adapter's",
    );
    const started = ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities: { push: ["now", "turn"], confirms: false },
        host_id: "abc",
      }),
    );
    const instance = s.store.identities.seat("default", "dev")?.instance;
    assert.equal(started["instance"], instance?.instance);
    assert.deepEqual(instance?.hostEnv, { [ACCOUNT]: "/acct" });
    assert.equal(instance?.hostId, "abc");
    assert.deepEqual(instance?.capabilities, { push: ["now", "turn"], take: [], confirms: false });
    const op = await s.open();
    const object = (
      ok(await op.request("status.get", { seat: "dev" })) as unknown as Record<string, unknown>[]
    )[0];
    assert.equal(object?.["state"], "starting");
    assert.deepEqual(object?.["open"], {
      argv: ["claude", "--resume", "s1"],
      env: { [ACCOUNT]: "/acct" },
    });
    // Asked again (an adapter retrying): the same instance.
    assert.equal(
      ok(
        await a.conn.request("adapter.started", {
          launch: launch["launch"],
          session_id: "s1",
          pid: 4242,
          capabilities: { push: ["now", "turn"], confirms: false },
        }),
      )["instance"],
      instance?.instance,
    );
  });

  // Fails if a launch's started makes an instance for a name not registered on the cloud yet
  // (4.14 as of !234: the holder is fixed when made), or anything is written then; or, once it
  // is, the instance does not carry the holder.
  it("started for a name not registered on the cloud: not_registered, nothing made", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    let holder: number | null = null;
    s.store.identities.holderOf = () => holder;
    const report = {
      launch: launch["launch"],
      session_id: "s1",
      pid: 4242,
      capabilities: { push: ["now"], confirms: false },
    };
    assert.equal(code(await a.conn.request("adapter.started", report)), "not_registered");
    assert.equal(s.store.identities.seat("default", "dev")?.instance ?? null, null);
    holder = 3;
    assert.match(String(ok(await a.conn.request("adapter.started", report))["instance"]), /^3\./);
  });

  // Fails if an adapter's claim may take the reserved name system (4.3): other adapters send
  // adapter.claim themselves, so this check is the only one on their path.
  it("a claim for seat system: not_allowed, no seat", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    const claim = {
      line: "default",
      seat: "system",
      session_id: "s8",
      pid: 4848,
      host_env: { [ACCOUNT]: "/acct" },
      capabilities: { push: ["now"], confirms: false },
    };
    assert.equal(code(await a.conn.request("adapter.claim", claim)), "not_allowed");
    assert.equal(s.store.identities.seat("default", "system"), null);
  });

  // Fails if a claim may take source as a new seat's name (0037), or one for a seat named source
  // from before (its record here) is refused: it goes on working until released (4.3).
  it("a claim for seat source: refused new, taken while its seat is still here", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    const claim = {
      line: "default",
      seat: "source",
      session_id: "s7",
      pid: 4747,
      host_env: { [ACCOUNT]: "/acct" },
      capabilities: { push: ["now"], confirms: false },
    };
    assert.equal(code(await a.conn.request("adapter.claim", claim)), "not_allowed");
    assert.equal(s.store.identities.seat("default", "source"), null);
    // A seat named source from before the upgrade: its record, as its first instance left it.
    (s.store as unknown as { db: DatabaseSync }).db
      .prepare("INSERT INTO seats (line, name, registered_by, created) VALUES (?, ?, ?, ?)")
      .run("default", "source", "declared", new Date(0).toISOString());
    assert.match(String(ok(await a.conn.request("adapter.claim", claim))["instance"]), /^1\./);
  });

  // Fails if an adapter's claim makes an instance for a name not registered on the cloud yet:
  // the session stays unclaimed (claimed at a later scan, once it is).
  it("a claim for a name not registered on the cloud: not_registered, unclaimed", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    let holder: number | null = null;
    s.store.identities.holderOf = () => holder;
    const claim = {
      line: "default",
      seat: "pal",
      session_id: "s9",
      pid: 4949,
      host_env: { [ACCOUNT]: "/acct" },
      capabilities: { push: ["now"], confirms: false },
    };
    assert.equal(code(await a.conn.request("adapter.claim", claim)), "not_registered");
    assert.equal(s.store.identities.seat("default", "pal"), null);
    holder = 2;
    assert.match(String(ok(await a.conn.request("adapter.claim", claim))["instance"]), /^2\./);
  });

  // Fails if a session that was here when the line was joined is let go because its name had been
  // registered there before (another holder, 5.0): it goes on as the seat, a new instance, its
  // adapter told; what it was handed and did not finish is unconfirmed. Fails too if one that
  // came after the line was joined is taken for one that was here, or a second pull renews it.
  it("here when the line was joined, another holder: renewed, its adapter told", async (t) => {
    const s = await serve(t, { version: 1, seats: [] }, true);
    const put = (names: Record<string, number>) =>
      s.store.cloudLines.put({
        line: "ops",
        version: 1,
        retention_days: 14,
        rulesText: JSON.stringify({ version: 1 }),
        rulesProblem: null,
        names: Object.entries(names).map(([name, holder]) => ({
          kind: "seat",
          name,
          device: s.device as string,
          holder,
        })),
        subscriptions: [],
      });
    const a = await s.adapter();
    await a.event("instances");
    const take = async (seat: string) =>
      ok(
        await a.conn.request("adapter.claim", {
          line: "ops",
          seat,
          session_id: `session-${seat}`,
          pid: seat === "dev" ? 4242 : 4243,
          host_env: { CLAUDE_CONFIG_DIR: "/c" },
          capabilities: { push: ["now"], confirms: true },
        }),
      );
    const now = (seat: string) => s.store.identities.seat("ops", seat)?.instance ?? null;
    assert.match(String((await take("dev"))["instance"]), /^1\./);
    const before = now("dev");
    const id = s.store.identities.issueCredential("seat", "ops", "dev").credential;
    const own = await s.sb.raw();
    t.after(() => own.close());
    assert.equal((await own.helloReply({ credential: id }))["ok"], true);
    s.store.cloudLines.setJoined(["ops"]);
    put({ dev: 3 });
    const after = now("dev");
    assert.match(after?.instance ?? "", /^3\./);
    assert.notEqual(s.store.identities.instance(before?.seq as number)?.ended, null);
    const kept = (x: typeof before) => {
      const { seq: _s, instance: _i, holder: _h, ended: _e, created: _c, ...rest } = x ?? {};
      return rest;
    };
    assert.deepEqual(kept(after), kept(before), "all that is known of the session");
    assert.equal(after?.ended, null);
    // Its connections were the earlier instance: told to connect again.
    const cut = await own.next((f) => f["id"] === null, 3000).catch(() => ({}));
    assert.equal(code(cut), "caller_changed");
    assert.equal(s.store.identities.verifyCredential(id)?.name, "dev", "its credential");
    const told = await a.event("assigned").catch(() => ({}) as Record<string, unknown>);
    assert.deepEqual(
      [told["seat"], told["session_id"], told["instance"]],
      ["dev", "session-dev", after?.instance],
    );
    put({ dev: 3 });
    assert.equal(now("dev")?.instance, after?.instance, "once");
    // Come after the line was joined: its holder changed since, it is let go.
    put({ dev: 3, late: 1 });
    await take("late");
    put({ dev: 3, late: 2 });
    assert.notEqual(now("late")?.ended, null);
    assert.equal(now("dev")?.ended, null);
  });

  // Fails if an instance batolin started on a line on the cloud is kept once its holder is no
  // longer the control plane's (4.14 as of !234, !245): ended, detached, with a state entry
  // naming both holders, once only; the seat waits for it (stopping_previous), then resumes it.
  // Started before the line was joined or after: the same.
  for (const joined of ["before", "after"]) {
    it(`a started instance whose holder is stale: ended and detached (joined ${joined})`, async (t) => {
      const s = await serve(t, { version: 1, seats: [{ ...DEV, line: "ops" }] }, true);
      const put = (holder: number) =>
        s.store.cloudLines.put({
          line: "ops",
          version: holder,
          retention_days: 14,
          rulesText: JSON.stringify({ version: 1 }),
          rulesProblem: null,
          names: [{ kind: "seat", name: "dev", device: s.device as string, holder }],
          subscriptions: [],
        });
      const join = () => {
        s.store.cloudLines.setJoined(["ops"]);
        put(1);
      };
      if (joined === "before") join();
      const a = await s.adapter();
      await a.event("instances");
      const launch = await a.event("launch");
      const started = ok(
        await a.conn.request("adapter.started", {
          launch: launch["launch"],
          session_id: "s1",
          pid: 4242,
          capabilities: { push: ["now"], confirms: false },
        }),
      );
      assert.match(String(started["instance"]), /^1\./);
      if (joined === "after") s.store.cloudLines.setJoined(["ops"]);
      put(2);
      assert.notEqual(s.store.identities.seat("ops", "dev")?.instance?.ended, null);
      const launcher = s.local.launcher;
      assert.ok(launcher);
      assert.deepEqual(
        launcher.detached("claude-code").map((d) => d.instance),
        [started["instance"]],
      );
      const ended = () =>
        s.store
          .events()
          .filter((e) => e.type === "state" && e.seat === "dev" && /holder/.test(e.reason ?? ""));
      assert.equal(ended().length, 1);
      assert.match(ended()[0]?.reason ?? "", /holder 1 is not the control plane's 2/);
      // The same snapshot again, or another pull: ended once only.
      put(2);
      assert.equal(ended().length, 1, "once");
      // Not started while its previous session runs (4.14 as of !245): stopping_previous.
      launcher.poke();
      await assert.rejects(a.event("launch", 1000), /timed out/);
      assert.deepEqual(launcher.reason("ops", "dev"), { code: "stopping_previous" });
      // Once it has exited, the same session is resumed.
      ok(
        await a.conn.request("adapter.exited", {
          line: "ops",
          seat: "dev",
          instance: started["instance"],
        }),
      );
      launcher.poke();
      const again = await a.event("launch");
      assert.equal(again["seat"], "dev");
      assert.equal(again["resume"], "s1", JSON.stringify(again));
    });
  }

  /** A declared seat dev started through the adapter: its instance. */
  async function startedDev(t: TestContext) {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    const instance = s.store.identities.seat("default", "dev")?.instance?.instance as string;
    /** A delivery to dev, handed on the push path and not finished. */
    const handed = async () => {
      const orch = await s.open();
      ok(await orch.request("seat.register", { name: "orch" }));
      const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
      const o = await s.open({ credential });
      const id = ok(await o.request("msg.publish", { subject: "seat.dev", body: "x" }))[
        "id"
      ] as string;
      raw(s.store)
        .prepare(
          `UPDATE deliveries SET stage = 'handed', mode_used = 'turn', awaits_ack = 0,
             turn_seen = 0, handed_at = ? WHERE message_id = ?`,
        )
        .run(new Date().toISOString(), id);
      return id;
    };
    const listed = (present: boolean) =>
      a.conn.request("adapter.sessions", {
        listed: LISTED,
        sessions: present
          ? [
              {
                session_id: "s1",
                pid: 4242,
                name: "default:dev",
                status: "busy",
                state: null,
                host_env: { [ACCOUNT]: "/acct" },
              },
            ]
          : [],
      });
    return { ...s, a, instance, handed, listed };
  }

  // Fails if connections left identified as a seat's earlier instance stay so once a launch
  // starts its next one (their takes would come back empty with no word why).
  it("started: the earlier instance's connections get caller_changed", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const first = await a.event("launch");
    const credential = (first["start"] as Record<string, Record<string, string>>)["env"]?.[
      "BATOLIN_CREDENTIAL"
    ] as string;
    const started = (launch: unknown, sessionId: string) =>
      a.conn.request("adapter.started", {
        launch,
        session_id: sessionId,
        pid: 4242,
        capabilities: { push: ["now"], confirms: false },
      });
    const one = ok(await started(first["launch"], "s1"))["instance"];
    const hook = await s.open({ credential });
    ok(await a.conn.request("adapter.exited", { line: "default", seat: "dev", instance: one }));
    const again = await a.conn.next((f) => f["event"] === "launch", 10_000);
    ok(await started(again["launch"], "s1"));
    const changed = await hook.next((f) => f["id"] === null);
    assert.equal((changed["error"] as Record<string, unknown>)["code"], "caller_changed");
  });

  // Fails if an instance missing from one full list is taken for exited (a list read before it
  // started), one missing from two in a row is not, or its exit leaves what it was handed and
  // did not finish anything but unconfirmed, or the launcher unaware.
  it("missing from two lists in a row: exited, unconfirmed", async (t) => {
    const s = await startedDev(t);
    const id = await s.handed();
    ok(await s.listed(false));
    assert.equal(s.store.identities.seat("default", "dev")?.instance?.ended, null, "one list");
    ok(await s.listed(true));
    ok(await s.listed(false));
    assert.equal(s.store.identities.seat("default", "dev")?.instance?.ended, null, "reset");
    ok(await s.listed(false));
    assert.notEqual(s.store.identities.seat("default", "dev")?.instance?.ended, null);
    assert.equal(s.store.messaging.delivery(id, "dev")?.stage, "unconfirmed");
    assert.ok(s.store.events().some((e) => e.type === "exited" && e.seat === "dev"));
  });

  /** Stops follow-up launcher backoff/recheck timers while a test asserts post-exit state. */
  function holdLauncher(local: { launcher: unknown }): void {
    const launcher = local.launcher as {
      o: { now: () => number };
      timer: unknown;
      launchTimers: Map<unknown, unknown>;
      timers: { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void };
    } | null;
    if (launcher === null) return;
    const heldAt = launcher.o.now();
    launcher.o.now = () => heldAt;
    if (launcher.timer !== null) launcher.timers.clear(launcher.timer);
    launcher.timer = null;
    for (const h of launcher.launchTimers.values()) launcher.timers.clear(h);
    launcher.launchTimers.clear();
    launcher.timers = { set: () => 0, clear: () => {} };
  }

  // Fails if adapter.exited does not end the instance (unconfirmed first, the launcher told), is
  // not idempotent, or an adapter may report another host's instance.
  it("adapter.exited", async (t) => {
    const s = await startedDev(t);
    const id = await s.handed();
    // Hold the launcher's clock and restart timer so a pause after adapter.exited cannot issue a
    // new pending launch before the claim below.
    holdLauncher(s.local);
    const exited = { line: "default", seat: "dev", instance: s.instance };
    ok(await s.a.conn.request("adapter.exited", exited));
    assert.notEqual(s.store.identities.seat("default", "dev")?.instance?.ended, null);
    assert.equal(s.store.messaging.delivery(id, "dev")?.stage, "unconfirmed");
    assert.ok(s.store.events().some((e) => e.type === "exited" && e.seat === "dev"));
    ok(await s.a.conn.request("adapter.exited", exited), "again");
    assert.equal(
      code(await s.a.conn.request("adapter.exited", { ...exited, instance: "1.999" })),
      "not_found",
    );
    // dev gets another instance, handed a message; the earlier one reported exited again must
    // not mark what the new one was handed.
    ok(
      await s.a.conn.request("adapter.claim", {
        line: "default",
        seat: "dev",
        session_id: "s2",
        pid: 4244,
        host_env: { [ACCOUNT]: "/acct" },
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    const later = await s.handed();
    ok(await s.a.conn.request("adapter.exited", exited));
    assert.equal(s.store.messaging.delivery(later, "dev")?.stage, "handed");
    // Another host's instance: not this adapter's to report.
    const theirs = s.store.identities.newInstance(
      "default",
      "x",
      "session",
      { push: [], take: [], confirms: false },
      { host: "other-host", sessionId: "o1", hostPid: 5000, hostStart: null },
    );
    assert.equal(
      code(
        await s.a.conn.request("adapter.exited", {
          line: "default",
          seat: "x",
          instance: theirs.instance,
        }),
      ),
      "not_allowed",
    );
    assert.equal(s.store.identities.seat("default", "x")?.instance?.ended, null);
  });

  // Fails if an adapter's ack does not name its instance (line, seat, instance), may name one
  // it does not serve or no current one, or changes another seat's delivery of the same message.
  it("inbox.ack from the adapter: by its instance", async (t) => {
    const s = await startedDev(t);
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    // pal: another instance of the same host, claimed; both get one message on a Thread.
    const pal = ok(
      await s.a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s9",
        pid: 4343,
        host_env: { [ACCOUNT]: "" },
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    )["instance"] as string;
    for (const seat of ["dev", "pal"]) {
      s.store.messaging.putSubscription("default", seat, "t.work.both", false);
    }
    const id = ok(await orch.request("msg.publish", { subject: "t.work.both", body: "x" }))[
      "id"
    ] as string;
    raw(s.store)
      .prepare(
        `UPDATE deliveries SET stage = 'handed', mode_used = 'turn', awaits_ack = 0, turn_seen = 0,
           handed_at = ? WHERE message_id = ?`,
      )
      .run(new Date().toISOString(), id);
    const ack = (over: Record<string, unknown>) =>
      s.a.conn.request("inbox.ack", { ids: [id], stage: "failed", reason: "no_socket", ...over });
    ok(await ack({ line: "default", seat: "pal", instance: pal }));
    assert.equal(s.store.messaging.delivery(id, "pal")?.stage, "queued", "pal's back in its queue");
    assert.equal(s.store.messaging.delivery(id, "pal")?.attempts, 1);
    assert.equal(s.store.messaging.delivery(id, "dev")?.stage, "handed", "dev's untouched");
    assert.equal(s.store.messaging.delivery(id, "dev")?.attempts, 0);
    ok(await ack({ line: "default", seat: "dev", instance: s.instance, stage: "confirmed" }));
    assert.equal(s.store.messaging.delivery(id, "dev")?.stage, "confirmed");
    // An id that is no delivery to the instance named: unknown.
    s.store.identities.newInstance(
      "default",
      "other",
      "operator",
      { push: [], take: ["passive"], confirms: false },
      { host: null, sessionId: null, hostPid: null, hostStart: null },
    );
    const foreign = ok(await orch.request("msg.publish", { subject: "seat.other", body: "y" }))[
      "id"
    ] as string;
    assert.deepEqual(
      ok(
        await ack({
          ids: [foreign],
          line: "default",
          seat: "dev",
          instance: s.instance,
          stage: "confirmed",
        }),
      ),
      { unknown: [foreign] },
    );
    assert.equal(code(await ack({})), "bad_request", "no instance named");
    assert.equal(code(await ack({ line: "default", seat: "dev" })), "bad_request");
    assert.equal(code(await ack({ line: "default", seat: "dev", instance: "1.999" })), "not_found");
    assert.equal(
      code(
        await ack({
          line: "default",
          seat: "other",
          instance: s.store.identities.seat("default", "other")?.instance?.instance,
        }),
      ),
      "not_allowed",
      "an instance it does not serve",
    );
  });

  // Fails if the launcher's stop does not reach the adapter with the instance's session, pid and
  // account environment.
  it("stop", async (t) => {
    const s = await startedDev(t);
    const op = await s.open();
    ok(await op.request("seat.stop", { seat: "dev" }));
    const stop = await s.a.event("stop");
    assert.deepEqual(
      { ...stop, stream: undefined },
      {
        event: "stop",
        stream: undefined,
        line: "default",
        seat: "dev",
        instance: s.instance,
        session_id: "s1",
        pid: 4242,
        host_env: { [ACCOUNT]: "/acct" },
      },
    );
  });

  // Fails if the sessions an adapter lists are not what identifies callers (by pid, by session
  // id), with the instance a listed session is claimed as.
  it("the listed sessions identify callers", async (t) => {
    const s = await startedDev(t);
    ok(await s.listed(true));
    const adapters = s.local.adapters;
    assert.ok(adapters);
    assert.deepEqual(adapters.byPid(4242), {
      host: "claude-code",
      sessionId: "s1",
      pid: 4242,
      claimed: { line: "default", seat: "dev", instance: s.instance },
    });
    assert.equal(adapters.bySessionId("claude-code", "s1")?.pid, 4242);
    assert.equal(adapters.byPid(1), null);
  });

  // Fails if closing the attach stream (the connection staying) keeps the adapter online, or a
  // connection that never attached keeps its sessions listed once it is gone.
  it("the attach stream closed: offline; a list from a connection gone: void", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    ok(await a.conn.request("stream.close", { stream: a.stream }));
    await until(() => s.local.adapters?.online("claude-code") === false);
    const other = await s.open({
      client: { kind: "adapter" },
      adapter: testDeclaration("other-host"),
    });
    ok(
      await other.request("adapter.sessions", {
        listed: LISTED,
        sessions: [{ session_id: "z1", pid: 6000, name: null, status: "idle", state: null }],
      }),
    );
    assert.equal(s.local.adapters?.byPid(6000)?.host, "other-host");
    other.close();
    await until(() => s.local.adapters?.byPid(6000) === null);
  });

  // Fails if a session claimed after its launch was left without a result (the adapter gone
  // before it reported) does not take that launch's place: its credential bound to it (4.14).
  it("a claim binds an orphaned launch", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    // Hold the launcher's clock and restart timer so a pause while b reconnects cannot replace the
    // orphaned launch with a new pending one before claim("dev", ...) binds it.
    holdLauncher(s.local);
    a.conn.close();
    await until(() => s.store.identities.launch(launch["launch"] as string)?.state === "orphaned");
    const b = await s.adapter();
    await b.event("instances");
    const claimed = ok(
      await b.conn.request("adapter.claim", {
        line: "default",
        seat: "dev",
        session_id: "s1",
        pid: 4242,
        host_env: { [ACCOUNT]: "/acct" },
        capabilities: { push: ["now"], confirms: false },
      }),
    );
    assert.equal(s.store.identities.launch(launch["launch"] as string)?.state, "started");
    assert.equal(
      s.store.identities.seat("default", "dev")?.instance?.instance,
      claimed["instance"],
    );
  });

  // Fails if claim: launched (4.15) keeps batolin's own launch from being bound when its session
  // is claimed after the launch was orphaned (it is batolin's instance, not one claimed by its
  // name), or lets a claim by name through for a host other than Antigravity.
  it("claim: launched still binds an orphaned launch; nothing else, on any host", async (t) => {
    const s = await serve(t, {
      version: 1,
      seats: [DEV],
      adapters: { "claude-code": { claim: "launched" } },
    });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    // Hold the launcher's clock and restart timer so a pause while b reconnects cannot replace the
    // orphaned launch with a new pending one before claim("dev", ...) binds it.
    holdLauncher(s.local);
    a.conn.close();
    await until(() => s.store.identities.launch(launch["launch"] as string)?.state === "orphaned");
    const b = await s.adapter();
    await b.event("instances");
    const claim = (seat: string, session: string, pid: number) =>
      b.conn.request("adapter.claim", {
        line: "default",
        seat,
        session_id: session,
        pid,
        host_env: { [ACCOUNT]: "/acct" },
        capabilities: { push: ["now"], confirms: false },
      });
    assert.equal(code(await claim("qa", "s2", 4343)), "not_allowed", "by its name: no");
    ok(await claim("dev", "s1", 4242));
    assert.equal(s.store.identities.launch(launch["launch"] as string)?.state, "started");
  });

  /**
   * account rm <配置目录> (4.13): config.json with these scan accounts, an adapter online, the
   * accounts recorded, and three sessions claimed: in /work, in /acct, and in /hooked (an account
   * never in the list: its hook installed by hook install).
   */
  async function threeAccounts(t: TestContext) {
    const config = (scan: string[]) => ({
      version: 1,
      adapters: { "claude-code": { scan: scan.map((d) => ({ [ACCOUNT]: d })) } },
      launcher: { recheck_seconds: 1 },
    });
    const s = await serve(t, config(["/work", "/acct"]));
    const a = await s.adapter();
    await a.event("instances");
    await until(() => s.store.adoptedAccounts()?.["claude-code"] !== undefined, 10_000);
    const claim = (seat: string, session: string, pid: number, dir: string) =>
      a.conn.request("adapter.claim", {
        line: "default",
        seat,
        session_id: session,
        pid,
        host_env: { [ACCOUNT]: dir },
        capabilities: { push: [], confirms: false },
      });
    ok(await claim("w1", "s1", 4101, "/work"));
    ok(await claim("a1", "s2", 4102, "/acct"));
    ok(await claim("h1", "s3", 4103, "/hooked"));
    const write = (scan: string[]) =>
      writeFileSync(join(s.sb.home, "config.json"), JSON.stringify(config(scan)), { mode: 0o600 });
    return { s, a, write };
  }

  /** When the seat's instance ended: null while it is alive, "none" when it has none. */
  const ended = (store: Store, seat: string) => {
    const instance = store.identities.seat("default", seat)?.instance;
    return instance === null || instance === undefined ? "none" : instance.ended;
  };

  // Fails if taking an account out of config.json (account rm) leaves its sessions claimed (the
  // seat stuck `taken` for the next session by that name), or ends any other: one of an account
  // still listed, or of one never listed (registered with its hook installed by hook install).
  it("account rm: the account's sessions end; others, and never-listed ones, do not", async (t) => {
    const { s, write } = await threeAccounts(t);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    assert.equal(ended(s.store, "w1"), null, "nothing ends while nothing is taken out");
    assert.equal(ended(s.store, "h1"), null, "never listed: not ended for that");
    write(["/acct"]);
    await until(() => ended(s.store, "w1") !== null, 10_000);
    assert.equal(ended(s.store, "a1"), null, "still listed");
    assert.equal(ended(s.store, "h1"), null, "never listed");
    assert.notEqual(s.store.identities.seat("default", "w1"), null, "the seat keeps its name");
  });

  // Fails if an account taken out while the local process was not running is not found when it
  // starts again (the accounts adopted before must be kept in the store), or that start ends
  // sessions of other accounts.
  it("account rm while stopped: found at the next start", async (t) => {
    const { s, a, write } = await threeAccounts(t);
    a.conn.close();
    s.local.stop();
    write(["/acct"]);
    const again = inProcessWithStore(t, s.sb, (store) => localParts(s.sb.paths, store, () => {}));
    await again.start(identity(s.sb.home));
    const store = again.store as Store;
    await until(() => ended(store, "w1") !== null, 10_000);
    assert.equal(ended(store, "a1"), null);
    assert.equal(ended(store, "h1"), null);
  });

  // Fails if the environments adapters.<host>.scan lists are not in the scan set (deduplicated
  // with the default one and the declared seats'), or a change of them does not reach the adapter
  // as a scan event (4.14 as of !260).
  it("adapters.<host>.scan: in the scan set; changed, a scan event", async (t) => {
    // The configuration is read again when the launcher plans: every second here.
    const config = (scan: Record<string, string>[]) => ({
      version: 1,
      seats: [DEV],
      adapters: { "claude-code": { scan } },
      launcher: { recheck_seconds: 1 },
    });
    const s = await serve(t, config([{ [ACCOUNT]: "/work" }, { [ACCOUNT]: "/acct" }, {}]));
    const a = await s.adapter();
    const first = await a.event("instances");
    assert.deepEqual(first["scan"], [
      { [ACCOUNT]: "" },
      { [ACCOUNT]: "/acct" },
      { [ACCOUNT]: "/work" },
    ]);
    writeFileSync(join(s.sb.home, "config.json"), JSON.stringify(config([{ [ACCOUNT]: "/me" }])), {
      mode: 0o600,
    });
    const scan = await a.event("scan");
    assert.deepEqual(scan["scan"], [
      { [ACCOUNT]: "" },
      { [ACCOUNT]: "/acct" },
      { [ACCOUNT]: "/me" },
    ]);
  });

  // Fails if a new instance's account environment does not reach the adapter as a new scan set.
  it("a new environment: a scan event", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s9",
        pid: 4343,
        host_env: { [ACCOUNT]: "/other" },
        capabilities: { push: [], confirms: false },
      }),
    );
    const scan = await a.event("scan");
    assert.deepEqual(scan["scan"], [{ [ACCOUNT]: "" }, { [ACCOUNT]: "/other" }]);
  });

  // Fails if an open_command with {host_id} is filled for an instance whose adapter gave no
  // host_id.
  it("open needs the host_id its command names", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter({ ...DECLARATION, open_command: ["claude", "attach", "{host_id}"] });
    await a.event("instances");
    const launch = await a.event("launch");
    ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities: { push: ["now"], confirms: false },
      }),
    );
    const op = await s.open();
    const object = (
      ok(await op.request("status.get", { seat: "dev" })) as unknown as Record<string, unknown>[]
    )[0];
    assert.equal(object?.["open"], null);
  });

  // Fails if a session claimed by its name (not batolin's) is given no attach once its adapter
  // lists its host id (4.14: any instance here with one), if attach is given to anyone but an
  // operator, or a host id not shaped as one word is put into the command line.
  it("attach: any instance with a host id; operators only; a host id as one word", async (t) => {
    const s = await serve(t);
    const a = await s.adapter({
      ...DECLARATION,
      attach_command: ["claude", "attach", "{host_id}"],
    });
    await a.event("instances");
    ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s9",
        pid: 4242,
        host_env: { [ACCOUNT]: "/acct" },
        capabilities: { push: [], confirms: false },
      }),
    );
    const list = (hostId: string) =>
      a.conn.request("adapter.sessions", {
        listed: LISTED,
        sessions: [
          {
            session_id: "s9",
            pid: 4242,
            name: "default:pal",
            status: "idle",
            state: null,
            host_id: hostId,
            host_env: { [ACCOUNT]: "/acct" },
          },
        ],
      });
    ok(await list("ab12cd34"));
    const op = await s.open();
    const seen = async (conn: typeof op) =>
      (
        ok(await conn.request("status.get", { seat: "pal" })) as unknown as Record<
          string,
          unknown
        >[]
      )[0];
    const object = await seen(op);
    assert.deepEqual(object?.["attach"], {
      argv: ["claude", "attach", "ab12cd34"],
      env: { [ACCOUNT]: "/acct" },
    });
    assert.equal(object?.["open"], null, "open is for batolin's own only");
    // What this device reports to its other devices (5.10 status.report) is the operator's
    // object: attach with it, so attach_argv goes out (the status reporter takes its argv).
    const reported = await s.local.status?.reportedSeat("default", "pal");
    assert.deepEqual(reported?.attach?.argv, ["claude", "attach", "ab12cd34"]);
    ok(await (await s.open()).request("seat.register", { name: "orch" }));
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    assert.equal(Object.hasOwn((await seen(orch)) ?? {}, "attach"), false, "a seat sees none");
    ok(await list("--settings=/x"));
    assert.equal((await seen(op))?.["attach"], null, "not one word: none");
  });

  // Fails if the sessions an adapter lists do not identify callers: a hello from a listed
  // session's process is that session's seat.
  it("a hello from a listed, claimed session is its seat", async (t) => {
    const s = await serve(t, undefined, false, true);
    const a = await s.adapter();
    await a.event("instances");
    ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s9",
        pid: process.pid,
        host_env: { [ACCOUNT]: "" },
        capabilities: { push: [], confirms: false },
      }),
    );
    ok(
      await a.conn.request("adapter.sessions", {
        listed: LISTED,
        sessions: [
          { session_id: "s9", pid: process.pid, name: "default:pal", status: "idle", state: null },
        ],
      }),
    );
    const conn = await s.sb.raw();
    t.after(() => conn.close());
    const reply = await conn.hello({ pid: process.pid });
    assert.equal((reply["caller"] as Record<string, unknown>)["name"], "pal");
  });

  // Fails if a launch starting while the seat has another instance (given it meanwhile) leaves
  // what that instance was handed and did not finish as it is: the new instance's turns would
  // finish it.
  it("started over an instance given meanwhile: its deliveries unconfirmed", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    s.store.identities.newInstance(
      "default",
      "dev",
      "declared",
      { push: ["now"], take: [], confirms: false },
      { host: "claude-code", sessionId: "meanwhile", hostPid: 4999, hostStart: null },
    );
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    const id = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }))[
      "id"
    ] as string;
    raw(s.store)
      .prepare(
        `UPDATE deliveries SET stage = 'handed', mode_used = 'turn', awaits_ack = 0,
           turn_seen = 0, handed_at = ? WHERE message_id = ?`,
      )
      .run(new Date().toISOString(), id);
    ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities: { push: [], confirms: false },
      }),
    );
    assert.equal(s.store.messaging.delivery(id, "dev")?.stage, "unconfirmed");
  });

  // Fails if the adapter would be started again (its host's executable changed) while a launch it
  // was sent has no result, whose session nobody would claim, or while a per_batch host's
  // instance is at work, whose batch it runs; or never again because an instance is just there.
  it("adapterBusy: a launch out; a per_batch host's instance at work", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    assert.equal(s.local.adapterBusy("claude-code"), true);
    assert.equal(s.local.adapterBusy("dsh"), false);
    const caps = { push: ["turn"], confirms: false };
    const started = { launch: launch["launch"], session_id: "s1", pid: 4242, capabilities: caps };
    ok(await a.conn.request("adapter.started", started));
    assert.equal(s.local.adapterBusy("claude-code"), false, "its sessions run on without it");
    await s.adapter(DSH);
    s.store.identities.newInstance(
      "default",
      "rev",
      "session",
      { push: ["turn"], take: [], confirms: false },
      { host: "dsh", sessionId: "d1", hostPid: null, hostStart: null },
    );
    assert.equal(s.local.adapterBusy("dsh"), true, "not known to be idle");
    const isIdle = s.local.states?.isIdle.bind(s.local.states);
    assert.ok(s.local.states && isIdle);
    s.local.states.isIdle = () => true;
    assert.equal(s.local.adapterBusy("dsh"), false);
  });

  // Fails if adapter.failed's code (4.14 as of !265) does not reach the launcher (host_untrusted
  // fails the seat with it), or one of another syntax is not taken for an ordinary failure.
  it("adapter.failed: code host_untrusted fails the seat; another syntax is ordinary", async (t) => {
    for (const [code, failed] of [
      ["host_untrusted", "host_untrusted"],
      ["Host Untrusted", null],
    ] as const) {
      const s = await serve(t, { version: 1, seats: [DEV] });
      const a = await s.adapter();
      await a.event("instances");
      const launch = await a.event("launch");
      ok(await a.conn.request("adapter.failed", { launch: launch["launch"], reason: "no", code }));
      assert.equal(s.store.launcher.seat("default", "dev").failed?.code ?? null, failed, code);
    }
  });

  // Fails if a seat waiting for its session (4.8) is started again while the host still lists it,
  // or after one list without it (one bad listing starts nothing), or not after two; or one never
  // listed is taken for closed: with it every list would start another try.
  it("still_running: the session closed, seen in the lists: resumed at once", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const session = { session_id: "s1", pid: 4242, name: null, status: "idle", state: null };
    const list = async (...sessions: object[]) =>
      ok(await a.conn.request("adapter.sessions", { listed: LISTED, sessions }));
    const first = await a.event("launch");
    ok(
      await a.conn.request("adapter.started", {
        launch: first["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities: { push: ["turn"], confirms: false },
      }),
    );
    await list(session);
    await list();
    await list();
    const open = async () => {
      const resume = await a.event("launch");
      assert.equal(resume["resume"], "s1");
      const failed = { launch: resume["launch"], reason: "it runs", code: "still_running" };
      ok(await a.conn.request("adapter.failed", failed));
      assert.equal(s.local.launcher?.view("default", "dev")?.code, "waiting_for_session");
    };
    const tries = () => s.store.launcher.active().length;
    await open();
    for (let i = 0; i < 4; i++) await list();
    assert.equal(tries(), 0, "never listed: nothing told");
    await list(session);
    await list();
    await list(session);
    await list();
    assert.equal(tries(), 0, "one list without it");
    await list();
    await open();
  });

  // Fails if a session taken for a seat by its name is not sent a claimed notice saying which
  // seat it is (4.13 as of !270), or the notice wakes the session by itself, or it does not go
  // in with the first batch that wakes it (passive, carried by a waking batch, 4.6).
  it("claimed by name: a claimed notice, in with the first batch that wakes it", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    const claimed = ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "rev",
        session_id: "s-rev",
        pid: 4300,
        host_env: {},
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    const record = s.store.identities.seat("default", "rev");
    assert.ok(record?.instance);
    // Its hook takes at turn start: passive can be delivered to it.
    s.store.identities.updateCapabilities(record.instance.seq, { take: ["passive"] });
    const notice = s.store.messaging
      .deliveriesIn("default", ["queued"])
      .find((d) => d.seat === "rev" && d.subject === "$sys.notice.rev");
    assert.ok(notice, "a claimed notice queued for the seat");
    const body = String(s.store.getMessage(notice.messageId)?.body);
    assert.match(body, /this session is now seat rev on line default/);
    assert.match(body, /batolin guide/);
    // Idle: nothing is pushed for the notice alone.
    ok(
      await a.conn.request("seat.report", {
        seq: 1,
        line: "default",
        seat: "rev",
        instance: claimed["instance"],
        observed: { host_status: "idle", host_state: "idle" },
      }),
    );
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(a.conn.pendingFrames(), 0, "the notice does not wake the session by itself");
    // The first message to it wakes it: the notice goes in the same batch.
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    const id = ok(await orch.request("msg.publish", { subject: "seat.rev", body: "review this" }))[
      "id"
    ] as string;
    const batch = await a.conn.next((f) => f["event"] === "deliver");
    assert.deepEqual((batch["ids"] as string[]).sort(), [id, notice.messageId].sort());
    assert.match(String(batch["text"]), /this session is now seat rev on line default/);
    // The same batch for a person to read (4.14): beside the text, without its markers.
    const shown = batch["shown"] as { sender: string; session: string | null; text: string };
    assert.deepEqual([shown.sender, shown.session], ["orch, system", null]);
    assert.match(shown.text, /^From orch\n {2}review this\n\nFrom system\n {2}this session is now/);
    assert.doesNotMatch(shown.text, /<<<|batolin reply/);
  });

  // Fails if a started that is refused (its launch failed already) marks the seat's current
  // instance's deliveries unconfirmed on its way to not_allowed.
  it("a refused started touches nothing", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    ok(await a.conn.request("adapter.failed", { launch: launch["launch"], reason: "no" }));
    s.store.identities.newInstance(
      "default",
      "dev",
      "declared",
      { push: ["now"], take: [], confirms: false },
      { host: "claude-code", sessionId: "other", hostPid: 4999, hostStart: null },
    );
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    const id = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }))[
      "id"
    ] as string;
    raw(s.store)
      .prepare(
        `UPDATE deliveries SET stage = 'handed', mode_used = 'turn', awaits_ack = 0,
           turn_seen = 0, handed_at = ? WHERE message_id = ?`,
      )
      .run(new Date().toISOString(), id);
    assert.equal(
      code(
        await a.conn.request("adapter.started", {
          launch: launch["launch"],
          session_id: "s1",
          pid: 4242,
          capabilities: { push: [], confirms: false },
        }),
      ),
      "not_allowed",
    );
    assert.equal(s.store.messaging.delivery(id, "dev")?.stage, "handed");
  });

  // Fails if a launch can be reported by an adapter of another host kind.
  it("a launch is its host kind's adapter's to report", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    const other = await s.adapter({ ...DECLARATION, host: "other-host" });
    await other.event("instances");
    const report = {
      launch: launch["launch"],
      session_id: "x1",
      pid: 5050,
      capabilities: { push: [], confirms: false },
    };
    assert.equal(code(await other.conn.request("adapter.started", report)), "not_allowed");
    assert.equal(
      code(await other.conn.request("adapter.failed", { launch: launch["launch"], reason: "no" })),
      "not_allowed",
    );
    assert.equal(s.store.identities.launch(launch["launch"] as string)?.state, "pending");
  });

  // Fails if instances the adapter only knows in part are judged by its lists by both parts
  // (registered from a hint: no pid; rebound by pid before any list: no session id): they
  // would be ended though listed.
  it("an instance known by its session id only, or its pid only", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    const byId = s.store.identities.newInstance(
      "default",
      "mine",
      "session",
      { push: [], take: ["passive"], confirms: false },
      { host: "claude-code", sessionId: "zz", hostPid: null, hostStart: null },
    );
    const byPid = s.store.identities.newInstance(
      "default",
      "yours",
      "session",
      { push: [], take: ["passive"], confirms: false },
      {
        host: "claude-code",
        sessionId: null,
        hostPid: 7000,
        hostStart: Date.UTC(2026, 11, 2, 11, 3, 10),
      },
    );
    for (const i of [byId, byPid])
      s.store.identities.setHost(i.seq, { hostEnv: { [ACCOUNT]: "" } });
    const list = (sessions: Record<string, unknown>[]) =>
      a.conn.request("adapter.sessions", { listed: LISTED, sessions });
    const both = [
      { session_id: "zz", pid: 9999, name: null, status: "idle", state: null },
      { session_id: "y1", pid: 7000, name: null, status: "idle", state: null },
    ];
    ok(await list(both));
    ok(await list(both));
    assert.equal(s.store.identities.instance(byId.seq)?.ended, null);
    assert.equal(s.store.identities.instance(byPid.seq)?.ended, null);
    ok(await list([]));
    ok(await list([]));
    assert.notEqual(s.store.identities.instance(byId.seq)?.ended, null, "gone: exited");
    // Its account environment unknown (registered from a session that may be under another
    // account): no list judges it.
    const elsewhere = s.store.identities.newInstance(
      "default",
      "mine",
      "session",
      { push: [], take: ["passive"], confirms: false },
      { host: "claude-code", sessionId: "zz2", hostPid: null, hostStart: null },
    );
    ok(await list([]));
    ok(await list([]));
    assert.equal(s.store.identities.instance(elsewhere.seq)?.ended, null);
    // Known by neither: no list judges it.
    const neither = s.store.identities.newInstance(
      "default",
      "theirs",
      "session",
      { push: [], take: ["passive"], confirms: false },
      { host: "claude-code", sessionId: null, hostPid: null, hostStart: null },
    );
    s.store.identities.setHost(neither.seq, { hostEnv: { [ACCOUNT]: "" } });
    ok(await list([]));
    ok(await list([]));
    assert.equal(s.store.identities.instance(neither.seq)?.ended, null);
  });

  // Fails if an environment the scan set no longer has (its last instance gone) is taken for
  // one the adapter failed to list.
  it("a scan set that shrinks: no list failure", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    const pal = ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s9",
        pid: 4343,
        host_env: { [ACCOUNT]: "/other" },
        capabilities: { push: [], confirms: false },
      }),
    )["instance"] as string;
    const both = [{ [ACCOUNT]: "" }, { [ACCOUNT]: "/other" }];
    const s9 = [{ session_id: "s9", pid: 4343, name: "default:pal", status: "busy", state: null }];
    ok(await a.conn.request("adapter.sessions", { listed: both, sessions: s9 }));
    ok(await a.conn.request("adapter.sessions", { listed: both, sessions: s9 }));
    ok(await a.conn.request("adapter.exited", { line: "default", seat: "pal", instance: pal }));
    ok(await a.conn.request("adapter.sessions", { listed: [{ [ACCOUNT]: "" }], sessions: [] }));
    assert.ok(
      !s.store.events().some((e) => e.type === "degraded" && e.reason === "host_list_failed"),
    );
    const op = await s.open();
    const adapters = ok(await op.request("local.status"))["adapters"] as Record<string, unknown>[];
    assert.deepEqual(adapters[0]?.["unlisted"], []);
  });

  // Fails if a host batolin works with by the sessions it starts alone is said to fail at listing
  // them (#969): in local.status, by which doctor warns, or in the run log; if another host whose
  // accounts could none of them be read, whose list is as empty, no longer is; or if an instance
  // that is not listed is then taken for gone.
  it("hosts that list nothing on purpose; a host that could read nothing", async (t) => {
    for (const [host, told] of [
      ["codex", false],
      ["opencode", false],
      ["claude-code", true],
    ] as const) {
      const single = host === "opencode";
      const adapters = {
        [host]: single ? { enabled: true } : host === "codex" ? { env: { [ACCOUNT]: "/a" } } : {},
      };
      const s = await serve(t, { version: 1, adapters });
      const a = await s.adapter(
        testDeclaration(host, {
          account_env: single ? [] : [ACCOUNT],
          ...(host === "claude-code" ? {} : { instances: "per_batch" }),
          ...(single ? { accounts: "single", install_dirs: ["~/.opencode/bin"] } : {}),
          ...(host === "codex" ? { default_account: "explicit" } : {}),
        }),
      );
      await a.event("instances");
      for (let n = 0; n < 2; n++) {
        ok(await a.conn.request("adapter.sessions", { listed: [], sessions: [] }));
      }
      const op = await s.open();
      const [online] = ok(await op.request("local.status"))["adapters"] as {
        scan: unknown[];
        unlisted: unknown[];
      }[];
      assert.ok((online?.scan.length ?? 0) > 0, `${host}: it was asked for one`);
      assert.equal((online?.unlisted.length ?? 0) > 0, told, `${host}: unlisted`);
      const failed = s.store.events().filter((e) => e.reason === "host_list_failed");
      assert.equal(failed.length, told ? 1 : 0, `${host}: in the run log`);
    }
  });

  // Fails if an instance in an environment the list could not read is judged by it, or the
  // one left out is not in the run log (once, when it starts failing) and local.status.
  it("listed: only the environments read are judged", async (t) => {
    const s = await serve(t, {
      version: 1,
      seats: [DEV, { ...DEV, name: "qa", start: { ...DEV.start, env: { [ACCOUNT]: "/qa" } } }],
    });
    const a = await s.adapter();
    await a.event("instances");
    const started: Record<string, string> = {};
    for (const [i, sid] of [
      [0, "s-a"],
      [1, "s-b"],
    ] as const) {
      const l = await a.event("launch");
      started[l["seat"] as string] = ok(
        await a.conn.request("adapter.started", {
          launch: l["launch"],
          session_id: sid,
          pid: 6000 + i,
          capabilities: { push: [], confirms: false },
        }),
      )["instance"] as string;
    }
    const acct = { [ACCOUNT]: "/acct" };
    // /qa cannot be read: qa's session is in no list, but is not judged missing.
    for (let n = 0; n < 2; n++) {
      ok(
        await a.conn.request("adapter.sessions", {
          listed: [{ [ACCOUNT]: "" }, acct],
          sessions: [],
        }),
      );
    }
    assert.equal(s.store.identities.seat("default", "qa")?.instance?.ended, null);
    assert.notEqual(s.store.identities.seat("default", "dev")?.instance?.ended, null, "dev's read");
    const failed = s.store
      .events()
      .filter((e) => e.type === "degraded" && e.reason === "host_list_failed");
    assert.equal(failed.length, 1, "once, when it starts failing");
    const op = await s.open();
    const adapters = ok(await op.request("local.status"))["adapters"] as Record<string, unknown>[];
    assert.deepEqual(adapters[0]?.["unlisted"], [{ [ACCOUNT]: "/qa" }]);
    assert.equal(
      code(await a.conn.request("adapter.sessions", { sessions: [] })),
      "bad_request",
      "listed is required",
    );
    // A claim brings a new environment; the next list was read before the adapter heard of it:
    // not a failure to list it.
    ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s-new",
        pid: 6100,
        host_env: { [ACCOUNT]: "/new" },
        capabilities: { push: [], confirms: false },
      }),
    );
    ok(
      await a.conn.request("adapter.sessions", {
        listed: [{ [ACCOUNT]: "" }, acct, { [ACCOUNT]: "/qa" }],
        sessions: [{ session_id: "s-b", pid: 6001, name: null, status: "busy", state: null }],
      }),
    );
    assert.equal(
      s.store.events().filter((e) => e.type === "degraded" && e.reason === "host_list_failed")
        .length,
      1,
      "the scan set it was sent, not the one just grown",
    );
  });

  // Fails if closing the attach stream alone leaves the adapter's seats in their reported
  // state (the launcher takes the adapter for gone; the seats must agree).
  it("the attach stream closed: its seats unknown", async (t) => {
    const s = await startedDev(t);
    ok(
      await s.a.conn.request("seat.report", {
        seq: Date.now(),
        line: "default",
        seat: "dev",
        instance: s.instance,
        observed: { host_status: "busy" },
      }),
    );
    assert.equal(s.local.states?.view("default", "dev")?.state, "working");
    ok(await s.a.conn.request("stream.close", { stream: s.a.stream }));
    await until(() => s.local.states?.view("default", "dev")?.state === "unknown");
  });

  // Fails if a claim may take a seat while a launch of it is still out.
  it("claim while a launch is out: taken", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    await a.event("launch");
    assert.equal(
      code(
        await a.conn.request("adapter.claim", {
          line: "default",
          seat: "dev",
          session_id: "other",
          pid: 4300,
          host_env: { [ACCOUNT]: "/acct" },
          capabilities: { push: [], confirms: false },
        }),
      ),
      "taken",
    );
  });

  // Fails if the adapter going away keeps it online or leaves its launch without a result
  // pending.
  it("the adapter going away: offline, its launch failed", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    a.conn.close();
    await until(() => s.store.identities.launch(launch["launch"] as string)?.state !== "pending");
    assert.notEqual(s.store.identities.launch(launch["launch"] as string)?.state, "started");
    assert.equal(s.local.adapters?.online("claude-code"), false);
  });
});

const DEFAULT_CAPS: Capabilities = { push: [], take: [], confirms: false };

describe("seat.rebind by session id (4.2, 4.14)", () => {
  /** dev started through the adapter (s1), and a session s2 listed beside it. */
  async function twoSessions(t: TestContext, config: Record<string, unknown> = {}) {
    const s = await serve(t, { version: 1, seats: [DEV], ...config });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    const old = s.store.identities.seat("default", "dev")?.instance?.instance as string;
    const list = (s1: string | null) =>
      a.conn.request("adapter.sessions", {
        listed: LISTED,
        sessions: [
          ...(s1 === null
            ? []
            : [
                {
                  session_id: "s1",
                  pid: 4242,
                  name: "default:dev",
                  status: s1,
                  state: s1 === "idle" ? "idle" : null,
                },
              ]),
          {
            session_id: "s2",
            pid: 4343,
            name: "mine",
            status: "idle",
            state: null,
            host_env: { [ACCOUNT]: "/me" },
            host_id: "ab12cd34",
          },
        ],
      });
    ok(await list("busy"));
    const op = await s.open();
    const listIdleWorking = () =>
      a.conn.request("adapter.sessions", {
        listed: LISTED,
        sessions: [
          { session_id: "s1", pid: 4242, name: "default:dev", status: "idle", state: "working" },
          { session_id: "s2", pid: 4343, name: "mine", status: "idle", state: null },
        ],
      });
    // Idle by its status, no background state: idle only once it has stayed so a while (4.11).
    const listIdleNoState = () =>
      a.conn.request("adapter.sessions", {
        listed: LISTED,
        sessions: [
          { session_id: "s1", pid: 4242, name: "default:dev", status: "idle", state: null },
          { session_id: "s2", pid: 4343, name: "mine", status: "idle", state: null },
        ],
      });
    return { ...s, a, old, list, op, listIdleWorking, listIdleNoState };
  }

  // Fails if a rebind makes an instance for a name not registered on the cloud (4.14 as of
  // !234), or changes anything then (the old instance kept, its credential still good).
  it("a name not registered on the cloud: not_registered, nothing changed", async (t) => {
    const s = await twoSessions(t);
    s.store.identities.holderOf = () => null;
    assert.equal(
      code(await s.op.request("seat.rebind", { seat: "dev", session_id: "s2" })),
      "not_registered",
    );
    const now = s.store.identities.seat("default", "dev")?.instance;
    assert.equal(now?.instance, s.old);
    assert.equal(now?.ended, null);
  });

  // Fails if a session no adapter listed can be named, or one that is another seat's current
  // instance can be given to a second seat.
  it("listed only; another seat's: taken", async (t) => {
    const s = await twoSessions(t);
    assert.equal(
      code(await s.op.request("seat.rebind", { seat: "dev", session_id: "nowhere" })),
      "not_found",
    );
    ok(await s.op.request("seat.register", { name: "pal" }));
    assert.equal(
      code(await s.op.request("seat.rebind", { seat: "pal", session_id: "s1" })),
      "taken",
      "s1 is dev's",
    );
  });

  // Fails if a seat rebound to a listed session does not get it as an instance its adapter
  // serves (its account environment and host id from the list, push and confirms from the
  // adapter's defaults, no take, an assigned event), or if the instance batolin started before
  // stays the seat's, is not stopped once idle, or its exit is not batolin's stop.
  it("to a listed session; the instance batolin started stopped once idle", async (t) => {
    const s = await twoSessions(t);
    // Handed to the earlier instance and not finished: unconfirmed once the seat moves on.
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    const id = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }))[
      "id"
    ] as string;
    raw(s.store)
      .prepare(
        `UPDATE deliveries SET stage = 'handed', mode_used = 'turn', awaits_ack = 0,
           turn_seen = 0, handed_at = ? WHERE message_id = ?`,
      )
      .run(new Date().toISOString(), id);
    ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s2" }));
    assert.equal(s.store.messaging.delivery(id, "dev")?.stage, "unconfirmed");
    const now = s.store.identities.seat("default", "dev")?.instance;
    assert.equal(now?.sessionId, "s2");
    assert.equal(now?.host, "claude-code");
    assert.deepEqual(now?.hostEnv, { [ACCOUNT]: "/me" });
    assert.equal(now?.hostId, "ab12cd34");
    assert.deepEqual(now?.capabilities, { push: ["now", "turn"], take: [], confirms: false });
    const assigned = await s.a.event("assigned");
    assert.equal(assigned["instance"], now?.instance);
    assert.equal(assigned["session_id"], "s2");
    // Its account environment is scanned from now on.
    const scan = await s.a.event("scan");
    assert.ok((scan["scan"] as Record<string, string>[]).some((e) => e[ACCOUNT] === "/me"));
    // The earlier instance, still busy (or idle by its status with its state working): not
    // stopped yet.
    ok(await s.list("busy"));
    ok(await s.listIdleWorking());
    ok(await s.listIdleNoState());
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.a.conn.pendingFrames(), 0, "no stop while it is busy");
    ok(await s.list("idle"));
    const stop = await s.a.event("stop");
    assert.equal(stop["instance"], s.old);
    assert.equal(stop["session_id"], "s1");
    ok(await s.a.conn.request("adapter.exited", { line: "default", seat: "dev", instance: s.old }));
    const exited = s.store.events().filter((e) => e.type === "exited" && e.seat === "dev");
    assert.equal(exited.length, 1);
    assert.match(String(exited[0]?.reason), /detached from the seat, stopped by batolin/);
    // Not the seat's exit: its next start is no restart.
    assert.equal(s.store.launcher.seat("default", "dev").lastExit, null);
    assert.equal(s.store.identities.seat("default", "dev")?.instance?.instance, now?.instance);
  });

  // Fails if a detached instance, still running, does not count towards max_instances: the
  // limit would be passed until it is stopped.
  it("a detached instance counts towards max_instances", async (t) => {
    const qa = { ...DEV, name: "qa", run: "on_message" };
    const s = await twoSessions(t, {
      seats: [DEV, qa],
      launcher: { max_instances: 2 },
    });
    ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s2" }));
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    ok(await orch.request("msg.publish", { subject: "seat.qa", body: "wake up" }));
    await until(async () => {
      const o = (
        ok(await s.op.request("status.get", { seat: "qa" })) as unknown as Record<string, unknown>[]
      )[0];
      return (o?.["launcher"] as Record<string, unknown> | null)?.["code"] === "limit_instances";
    });
  });

  // Fails if the instance batolin started, detached by a rebind, is not taken for exited once
  // its session is gone from two lists in a row.
  it("the detached instance gone from the lists: exited", async (t) => {
    const s = await twoSessions(t);
    ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s2" }));
    ok(await s.list(null));
    assert.ok(!s.store.events().some((e) => e.type === "exited" && e.seat === "dev"), "one list");
    ok(await s.list(null));
    await until(() => s.store.events().some((e) => e.type === "exited" && e.seat === "dev"));
    assert.equal(s.store.launcher.seat("default", "dev").lastExit, null, "not the seat's exit");
  });

  // Fails if a seat that has another session than the one a person looked at is changed all the
  // same (0057); also when it changed hands while the request was being looked at.
  it("expect_instance: only while the seat is as it was looked at", async (t) => {
    const s = await twoSessions(t);
    const now = () => s.store.identities.seat("default", "dev")?.instance?.instance;
    const to = (session_id: string, expect_instance: unknown) =>
      s.op.request("seat.rebind", { seat: "dev", session_id, expect_instance });
    assert.equal(code(await to("s2", "1.999")), "instance_changed");
    assert.equal(code(await to("s2", null)), "instance_changed", "it has one");
    assert.equal(code(await to("s2", 7)), "bad_request");
    assert.equal(now(), s.old);
    // It gets another one after the first look, while the processes are read.
    const { identities } = s.store;
    const seat = identities.seat.bind(identities);
    let looks = 0;
    identities.seat = (line, name) => {
      const found = seat(line, name);
      if (++looks === 1) {
        queueMicrotask(() =>
          identities.newInstance("default", "dev", "session", DEFAULT_CAPS, {
            ...{ host: null, sessionId: null, hostPid: null, hostStart: null },
          }),
        );
      }
      return found;
    };
    assert.equal(code(await to("s2", s.old)), "instance_changed");
    identities.seat = seat;
    const taken = now();
    assert.notEqual(taken, s.old);
    ok(await to("s2", taken));
    assert.equal(s.store.identities.seat("default", "dev")?.instance?.sessionId, "s2");
  });

  // Fails if one that manages other seats, or is its line's hub, is changed with the page's limits,
  // or can no longer be without them; or if the way to do it is not said.
  it("limited: not the hub of the line", async (t) => {
    const s = await twoSessions(t);
    writeFileSync(
      join(s.sb.home, "lines/default/rules.json"),
      JSON.stringify({ version: 1, star: { hub: "dev" } }),
      { mode: 0o600 },
    );
    await until(async () => {
      const r = ok(await s.op.request("rules.show", {})) as { rules?: { star?: object } | null };
      return r.rules?.star !== undefined;
    });
    const ask = { seat: "dev", session_id: "s2", expect_instance: s.old };
    const r = await s.op.request("seat.rebind", { ...ask, limited: true });
    assert.equal(code(r), "not_allowed");
    assert.match(JSON.stringify(r), /batolin seat rebind dev <session> --line default/);
    ok(await s.op.request("seat.rebind", ask));
  });

  // Fails if one that manages other seats is changed with the page's limits (no rules file can
  // give management rights yet), or can no longer be without them.
  it("limited: not one that manages other seats", async (t) => {
    const s = await twoSessions(t);
    const { o } = s.local.callers as unknown as { o: { policy: object } };
    const manages = (_line: string, name: string) => name === "dev";
    Object.defineProperty(o.policy, "hasAdmin", { value: manages });
    const ask = { seat: "dev", session_id: "s2", expect_instance: s.old };
    const r = await s.op.request("seat.rebind", { ...ask, limited: true });
    assert.equal(code(r), "not_allowed");
    assert.equal(s.store.identities.seat("default", "dev")?.instance?.instance, s.old);
    ok(await s.op.request("seat.rebind", ask));
  });

  // Fails if the list is cut without saying how many more there are, those that can be given a
  // seat are what is cut, or it is not cut.
  it("session.list: 200 at most, those that can be given a seat first", async (t) => {
    const s = await twoSessions(t);
    const of = { status: "idle", state: null, host_env: { [ACCOUNT]: "/me" } };
    const many = Array.from({ length: SESSION_LIST_MAX + 4 }, (_, i) => ({
      ...{ ...of, session_id: `m${i}`, pid: 5000 + i, name: `m${i}` },
    }));
    const dev = { ...of, session_id: "s1", pid: 4242, name: "default:dev" };
    ok(await s.a.conn.request("adapter.sessions", { listed: LISTED, sessions: [dev, ...many] }));
    const r = ok(await s.op.request("session.list", {})) as { sessions: object[]; more: number };
    assert.deepEqual([r.sessions.length, r.more], [SESSION_LIST_MAX, 5]);
    assert.ok(r.sessions.every((x) => (x as { why_not: unknown }).why_not === null));
  });

  // Fails if a session that cannot be given a seat looks as if it could, or what tells them apart
  // (name, directory, busy, whose seat) is missing.
  it("session.list: the open ones, and why a seat cannot be given to one", async (t) => {
    const s = await twoSessions(t);
    const list = async () =>
      (ok(await s.op.request("session.list", {})) as { sessions: Record<string, unknown>[] })
        .sessions;
    const why = (of: Record<string, unknown>[]) => of.map((x) => [x["session_id"], x["why_not"]]);
    assert.deepEqual(why(await list()), [
      ["s2", null],
      ["s1", "is_seat"],
    ]);
    ok(
      await s.a.conn.request("adapter.sessions", {
        listed: LISTED,
        sessions: [
          { session_id: "s1", pid: 4242, name: "default:dev", status: "busy", state: null },
          {
            session_id: "s2",
            pid: 4343,
            name: "mine",
            status: "idle",
            state: "idle",
            cwd: "/srv/a",
          },
        ],
      }),
    );
    const [s2, s1] = await list();
    assert.deepEqual(s2, {
      host: "claude-code",
      session_id: "s2",
      session_name: "mine",
      account_label: null,
      cwd: "/srv/a",
      busy: false,
      seat: null,
      why_not: null,
    });
    assert.deepEqual([s1?.["seat"], s1?.["busy"]], [{ line: "default", seat: "dev" }, true]);
    ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s2" }));
    assert.deepEqual(why(await list()).sort(), [
      ["s1", "started_by_batolin"],
      ["s2", "is_seat"],
    ]);
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    assert.equal(code(await orch.request("session.list", {})), "not_allowed");
  });

  // Fails if a closed session is offered, or one open without a process of its own, or perhaps
  // open, is not; or if one of a host that is not enabled is offered.
  it("session.list: closed ones left out; a host not enabled", async (t) => {
    const s = await serve(t);
    // One login for the whole computer, and not taken in here.
    const a = await s.adapter(
      testDeclaration("antigravity", {
        account_env: [],
        accounts: "single",
        instances: "per_batch",
      }),
    );
    const of = { pid: null, state: null, host_env: {} };
    ok(
      await a.conn.request("adapter.sessions", {
        listed: [{}],
        sessions: [
          { ...of, session_id: "closed", name: "a", status: null },
          { ...of, session_id: "open", name: "b", status: "idle" },
          { ...of, session_id: "perhaps", name: "c", status: null, may_be_open: true },
        ],
      }),
    );
    const op = await s.open();
    const r = ok(await op.request("session.list", {})) as { sessions: Record<string, unknown>[] };
    assert.deepEqual(
      r.sessions.map((x) => [x["session_id"], x["why_not"]]),
      [
        ["open", "host_off"],
        ["perhaps", "host_off"],
      ],
    );
  });

  // Fails if rebinding a seat to the session it has already, or back to a session it was
  // detached from, leaves that session to be stopped once idle.
  it("back to its own session: not stopped", async (t) => {
    const s = await twoSessions(t);
    ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s1" }), "its own: nothing");
    assert.equal(s.store.identities.seat("default", "dev")?.instance?.instance, s.old);
    ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s2" }));
    ok(await s.list("busy"));
    ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s1" }), "back to s1");
    ok(await s.list("idle"));
    await new Promise((r) => setTimeout(r, 100));
    const frames: string[] = [];
    while (s.a.conn.pendingFrames() > 0) {
      frames.push(String((await s.a.conn.next())["event"]));
    }
    assert.ok(!frames.includes("stop"), JSON.stringify(frames));
    assert.equal(s.store.identities.seat("default", "dev")?.instance?.sessionId, "s1");
  });

  // Fails if a detached launch is still read as its seat's current instance: once the seat's
  // rebound session exits, the launcher must start the seat again.
  it("the seat's new session exits: the seat is started again", async (t) => {
    const s = await twoSessions(t);
    ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s2" }));
    const now = s.store.identities.seat("default", "dev")?.instance?.instance as string;
    ok(await s.a.conn.request("adapter.exited", { line: "default", seat: "dev", instance: now }));
    ok(await s.list("busy"));
    await s.a.conn.next((f) => f["event"] === "launch", 10_000);
  });

  // Fails if a detached session is taken for gone from lists that left its environment out.
  it("the detached instance's environment not listed: not gone", async (t) => {
    // Either of the two lists leaving an environment out keeps it from being judged gone.
    for (const order of [
      ["full", "partial"],
      ["partial", "full"],
    ] as const) {
      const s = await twoSessions(t);
      ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s2" }));
      const s2 = { session_id: "s2", pid: 4343, name: "mine", status: "idle", state: null };
      const send = (kind: "full" | "partial") =>
        s.a.conn.request("adapter.sessions", {
          listed: kind === "full" ? LISTED : [{ [ACCOUNT]: "" }, { [ACCOUNT]: "/me" }],
          sessions: [s2],
        });
      for (const kind of order) ok(await send(kind));
      await new Promise((r) => setTimeout(r, 100));
      assert.ok(
        !s.store.events().some((e) => e.type === "exited" && e.seat === "dev"),
        order.join(" then "),
      );
    }
  });

  // Fails if a detached session claimed for a seat is still stopped once idle.
  it("a detached session claimed again: not stopped", async (t) => {
    const s = await twoSessions(t);
    ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s2" }));
    await s.a.event("assigned");
    ok(
      await s.a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s1",
        pid: 4242,
        host_env: { [ACCOUNT]: "/acct" },
        capabilities: { push: [], confirms: false },
      }),
    );
    ok(await s.list("idle"));
    await new Promise((r) => setTimeout(r, 100));
    const frames: string[] = [];
    while (s.a.conn.pendingFrames() > 0) frames.push(String((await s.a.conn.next())["event"]));
    assert.ok(!frames.includes("stop"), JSON.stringify(frames));
  });

  // Fails if attaching again leaves out an instance detached from its seat that still runs
  // (the adapter would take it for a session to claim by its name).
  it("attach lists the detached instances too", async (t) => {
    const s = await twoSessions(t);
    ok(await s.op.request("seat.rebind", { seat: "dev", session_id: "s2" }));
    s.a.conn.close();
    await until(() => s.local.adapters?.online("claude-code") === false);
    const b = await s.adapter();
    const first = await b.event("instances");
    const names = (first["instances"] as Record<string, unknown>[]).map((i) => i["instance"]);
    assert.ok(names.includes(s.old), JSON.stringify(names));
  });
});

describe("adapter.claim: names and liveness (4.2, 4.14)", () => {
  /** An Adapters over a served store, with a policy and a config validity the test sets. */
  async function direct(t: TestContext, over: Partial<NamePolicy>, configInvalid = false) {
    const s = await serve(t);
    const adapters = new Adapters({
      store: s.store,
      declarations: new AdapterDeclarations(),
      states: null,
      config: () => null,
      policy: { ...DEFAULT_POLICY, ...over },
      configInvalid: () => configInvalid,
    });
    const handler = adapters.handlers().find(([op]) => op === "adapter.claim");
    assert.ok(handler);
    const claim = (seat: string) =>
      handler[1]({
        conn: {} as Conn,
        caller: { kind: "adapter", host: "claude-code" },
        request: {
          id: "c",
          op: "adapter.claim",
          frame: {
            line: "default",
            seat,
            session_id: `s-${seat}`,
            pid: 4400,
            host_env: {},
            capabilities: { push: [], confirms: false },
          },
        },
      } as unknown as RequestContext);
    return claim;
  }

  const refusal = (fn: () => unknown) => {
    try {
      fn();
      return "ok";
    } catch (e) {
      return (e as { code?: string }).code;
    }
  };

  // Fails if a name with management rights, or any name while config.json is invalid, is
  // claimed by the naming convention.
  it("management rights; an invalid configuration", async (t) => {
    const admin = await direct(t, { hasAdmin: (_l, n) => n === "boss" });
    assert.equal(
      refusal(() => admin("boss")),
      "not_allowed",
    );
    assert.equal(
      refusal(() => admin("worker")),
      "ok",
    );
    const invalid = await direct(t, {}, true);
    assert.equal(
      refusal(() => invalid("worker")),
      "not_allowed",
    );
  });

  // Fails if a launch of batolin's, left without a result, is not bound when its session is
  // claimed, for a seat with management rights or while config.json is invalid (the instance
  // is batolin's, on record: 4.2, 4.15).
  it("an orphaned launch is bound whatever the names or the configuration", async (t) => {
    const s = await serve(t);
    const adapters = new Adapters({
      store: s.store,
      declarations: new AdapterDeclarations(),
      states: null,
      config: () => null,
      policy: { ...DEFAULT_POLICY, hasAdmin: () => true },
      configInvalid: () => true,
    });
    adapters.setLauncher({
      started: (r) =>
        s.store.identities.bindStarted(r.launch, {
          host: r.host,
          sessionId: r.session_id,
          pid: r.pid,
          capabilities: (r.capabilities ?? { push: [], take: [], confirms: false }) as Capabilities,
        }),
      failed: () => {},
      exited: () => {},
      adapterGone: () => {},
      poke: () => {},
      detached: () => [],
      release: () => {},
    });
    const { launch } = s.store.identities.issueLaunchCredential("default", "boss", null);
    s.store.identities.failLaunch(launch, "adapter_gone");
    assert.equal(s.store.identities.orphanedLaunch("default", "boss"), launch);
    const handler = adapters.handlers().find(([op]) => op === "adapter.claim");
    assert.ok(handler);
    const r = handler[1]({
      conn: {} as Conn,
      caller: { kind: "adapter", host: "claude-code" },
      request: {
        id: "c",
        op: "adapter.claim",
        frame: {
          line: "default",
          seat: "boss",
          session_id: "s-boss",
          pid: 4500,
          host_env: {},
          capabilities: { push: [], confirms: false },
        },
      },
    } as unknown as RequestContext) as { instance: string };
    assert.equal(s.store.identities.launch(launch)?.state, "started");
    assert.equal(s.store.identities.seat("default", "boss")?.instance?.instance, r.instance);
  });

  // Fails if a seat whose adapter is offline (no list) can be taken over by a session: with
  // nothing to go by it is taken to be alive.
  it("no list: a claimed seat is taken", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s9",
        pid: 4343,
        host_env: { [ACCOUNT]: "" },
        capabilities: { push: [], confirms: false },
      }),
    );
    a.conn.close();
    await until(() => s.local.adapters?.online("claude-code") === false);
    const u = await s.open({ session_hint: { host: "claude-code", session_id: "u1" } });
    assert.equal(code(await u.request("seat.register", { name: "pal" })), "taken");
  });

  // Fails if an unclaimed session can register a seat an adapter claimed and still lists (its
  // instance has no process start on record), or one it no longer lists cannot be taken over
  // with what its earlier instance was handed left unconfirmed.
  it("a claimed seat its adapter lists is taken; one it does not list can be", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s9",
        pid: 4343,
        host_env: { [ACCOUNT]: "" },
        capabilities: { push: [], confirms: false },
      }),
    );
    const list = (sessions: Record<string, unknown>[]) =>
      a.conn.request("adapter.sessions", { listed: LISTED, sessions });
    ok(
      await list([
        { session_id: "s9", pid: 4343, name: "default:pal", status: "busy", state: null },
      ]),
    );
    const u = await s.open({ session_hint: { host: "claude-code", session_id: "u1" } });
    assert.equal(code(await u.request("seat.register", { name: "pal" })), "taken");
    // Handed to pal and not finished; then pal is no longer listed (once: not yet exited).
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    const id = ok(await orch.request("msg.publish", { subject: "seat.pal", body: "x" }))[
      "id"
    ] as string;
    raw(s.store)
      .prepare(
        `UPDATE deliveries SET stage = 'handed', mode_used = 'turn', awaits_ack = 0,
           turn_seen = 0, handed_at = ? WHERE message_id = ?`,
      )
      .run(new Date().toISOString(), id);
    ok(await list([]));
    ok(await u.request("seat.register", { name: "pal" }));
    assert.equal(s.store.messaging.delivery(id, "pal")?.stage, "unconfirmed");
  });
});

describe("adapter.claim (4.2, 4.14)", () => {
  // Fails if a claimed session does not become the seat's instance (its account environment,
  // push and confirms, no take, a claimed entry in the run log), the same session again is not
  // the same instance, a second session is not taken and noted as a same-name session, or a
  // name a session may not take is claimed.
  it("claims, the same session, taken and same_name, refusals", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    const claim = (over: Record<string, unknown> = {}) =>
      a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s9",
        pid: 4343,
        host_env: { [ACCOUNT]: "" },
        capabilities: { push: ["now", "turn"], confirms: false },
        ...over,
      });
    const first = ok(await claim());
    const instance = s.store.identities.seat("default", "pal")?.instance;
    assert.equal(first["instance"], instance?.instance);
    assert.deepEqual(instance?.capabilities, { push: ["now", "turn"], take: [], confirms: false });
    assert.deepEqual(instance?.hostEnv, { [ACCOUNT]: "" });
    assert.ok(s.store.events().some((e) => e.type === "claimed" && e.seat === "pal"));
    assert.equal(ok(await claim())["instance"], instance?.instance, "the same session");
    ok(
      await a.conn.request("adapter.sessions", {
        listed: LISTED,
        sessions: [
          { session_id: "s9", pid: 4343, name: "default:pal", status: "idle", state: null },
          { session_id: "s10", pid: 4344, name: "default:pal", status: "idle", state: null },
        ],
      }),
    );
    assert.equal(code(await claim({ session_id: "s10", pid: 4344 })), "taken");
    const op = await s.open();
    const object = (
      ok(await op.request("status.get", { seat: "pal" })) as unknown as Record<string, unknown>[]
    )[0];
    assert.deepEqual(object?.["same_name"], [
      { session_id: "s10", pid: 4344, name: "default:pal" },
    ]);
    assert.equal(object?.["open"], null, "claimed: not batolin's to open");
    assert.equal(code(await claim({ seat: "gh", session_id: "s11" })), "not_allowed");
    assert.equal(
      code(await claim({ seat: "x", session_id: "s12", capabilities: { take: ["passive"] } })),
      "not_allowed",
    );
    assert.equal(code(await claim({ seat: "Not Valid" })), "bad_request");
    assert.equal(code(await op.request("adapter.claim", {})), "not_allowed");
  });
});

describe("the push path (4.14 deliver)", () => {
  /** dev started through the adapter, with push now and turn; orch to send from. */
  async function pushable(
    t: TestContext,
    config: Record<string, unknown> = {},
    capabilities: Record<string, unknown> = { push: ["now", "turn"], confirms: false },
  ) {
    const s = await serve(t, { version: 1, seats: [DEV], ...config });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    const instance = ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities,
      }),
    )["instance"] as string;
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    const send = async (body: string, deliver?: string) =>
      ok(
        await orch.request("msg.publish", {
          subject: "seat.dev",
          body,
          ...(deliver === undefined ? {} : { deliver }),
        }),
      )["id"] as string;
    // The adapter's seq is when it observed the state (Unix ms): after anything done before.
    let seq = Date.now();
    const observed = () => {
      seq = Math.max(seq + 1, Date.now());
      return seq;
    };
    const report = (hostStatus: string, hostState: string | null = null) =>
      a.conn.request("seat.report", {
        seq: observed(),
        line: "default",
        seat: "dev",
        instance,
        observed: {
          host_status: hostStatus,
          ...(hostState === null ? {} : { host_state: hostState }),
        },
      });
    /**
     * The deliver events: waits for the `expected` ones however long they take (a large batch
     * under load can take well over a moment), then takes what else arrives within a moment.
     */
    const delivers = async (expected = 0) => {
      const out: Record<string, unknown>[] = [];
      for (let i = 0; i < expected; i++) {
        out.push(await a.conn.next((f) => f["event"] === "deliver", 20_000));
      }
      await new Promise((r) => setTimeout(r, 100));
      while (a.conn.pendingFrames() > 0) {
        const f = await a.conn.next();
        if (f["event"] === "deliver") out.push(f);
      }
      return out;
    };
    return { ...s, a, instance, orch, send, report, delivers };
  }

  const delivery = (s: { store: Store }, id: string) => s.store.messaging.delivery(id, "dev");

  // Fails if a message is pushed before the instance has first left starting, or a pushed one is
  // not handed over (mode, busy at the time, a run log entry) once its event is written.
  it("not while starting; handed once written, busy noted", async (t) => {
    const s = await pushable(t);
    const id = await s.send("first");
    assert.deepEqual(await s.delivers(), [], "starting: nothing pushed");
    assert.equal(delivery(s, id)?.stage, "queued");
    ok(await s.report("busy"));
    const [d] = await s.delivers(1);
    assert.deepEqual(d?.["ids"], [id]);
    assert.equal(d?.["mode"], "now");
    assert.equal(d?.["session_id"], "s1");
    assert.match(String(d?.["text"]), /first/);
    await until(() => delivery(s, id)?.stage === "handed");
    assert.equal(delivery(s, id)?.modeUsed, "now");
    const handed = raw(s.store)
      .prepare("SELECT handed_busy FROM deliveries WHERE message_id = ?")
      .get(id) as { handed_busy: number };
    assert.equal(handed.handed_busy, 1, "pushed into a running turn");
    assert.ok(s.store.events().some((e) => e.type === "handed" && e.message_id === id));
  });

  // Fails if now and turn share a batch, a passive one is pushed while the seat is busy, or the
  // passive ones do not go along with what wakes an idle seat.
  it("now and turn apart; passive only along, while idle", async (t) => {
    const s = await pushable(t);
    // With no taker (take empty, 4.6 item 4) a passive one is held: it does not go along.
    ok(await s.report("idle", "idle"));
    const held = await s.send("held", "passive");
    const waking = await s.send("waking", "now");
    const first = await s.delivers(1);
    assert.deepEqual(first[0]?.["ids"], [waking], "take empty: passive held");
    assert.equal(delivery(s, held)?.stage, "queued");
    // The hook reports it takes passive ones.
    const seq = s.store.identities.seat("default", "dev")?.instance?.seq as number;
    s.store.identities.updateCapabilities(seq, { take: ["passive"] });
    ok(await s.report("busy"));
    await s.delivers();
    const passive = await s.send("for the next turn", "passive");
    assert.deepEqual(await s.delivers(), [], "busy: passive waits");
    assert.equal(delivery(s, passive)?.stage, "queued");
    const busyNow = await s.send("in between", "now");
    const busyBatches = await s.delivers(1);
    assert.deepEqual(busyBatches[0]?.["ids"], [busyNow], "busy: passive does not go along");
    assert.equal(delivery(s, passive)?.stage, "queued");
    ok(await s.report("idle", "idle"));
    // That cycle had no hook turn: take expired (4.14); the hook reports it again.
    s.store.identities.updateCapabilities(seq, { take: ["passive"] });
    assert.deepEqual(await s.delivers(), [], "idle with only passive: nothing wakes it");
    const now = await s.send("now", "now");
    const batches = await s.delivers(1);
    assert.equal(batches.length, 1);
    assert.deepEqual(new Set(batches[0]?.["ids"] as string[]), new Set([now, held, passive]));
    await until(() => delivery(s, passive)?.stage === "handed");
    assert.equal(delivery(s, passive)?.modeUsed, "passive");
    // now and turn, queued together while nothing could be pushed: two batches.
    s.a.conn.close();
    await until(() => s.local.adapters?.online("claude-code") === false);
    const n = await s.send("n", "now");
    const tn = await s.send("t", "turn");
    assert.equal(delivery(s, n)?.stage, "queued", "no adapter: stays queued");
    // Another adapter: its push comes back (no state reported yet: unknown, a running turn).
    const b = await s.adapter();
    await b.event("instances");
    const modes: string[] = [];
    for (let i = 0; i < 2; i++) {
      const f = await b.conn.next((x) => x["event"] === "deliver");
      modes.push(String(f["mode"]));
      assert.equal((f["ids"] as string[]).length, 1);
    }
    assert.deepEqual(modes, ["now", "turn"]);
    await until(() => delivery(s, tn)?.stage === "handed");
    // Unknown is not busy (4.14 "结束"): the next idle does not finish them.
    const busy = raw(s.store)
      .prepare("SELECT handed_busy FROM deliveries WHERE message_id = ?")
      .get(n) as { handed_busy: number };
    assert.equal(busy.handed_busy, 0);
  });

  // Fails if a seat woken by a push stays taken for busy when the adapter reports it idle again
  // after the push (its turn ran between two scans): the next batch would be handed as busy,
  // without the passive ones, and its own turn would not finish it.
  it("idle again after the push: idle for the next", async (t) => {
    const s = await pushable(t);
    ok(await s.report("idle", "idle"));
    const seq = s.store.identities.seat("default", "dev")?.instance?.seq as number;
    s.store.identities.updateCapabilities(seq, { take: ["passive"] });
    await s.send("first", "now");
    assert.equal((await s.delivers(1)).length, 1);
    await new Promise((r) => setTimeout(r, 5));
    ok(await s.report("idle", "idle"));
    const passive = await s.send("along", "passive");
    const m2 = await s.send("second", "turn");
    const [d] = await s.delivers(1);
    assert.deepEqual(new Set(d?.["ids"] as string[]), new Set([m2, passive]));
    const row = () =>
      raw(s.store)
        .prepare("SELECT handed_busy, turn_started_at FROM deliveries WHERE message_id = ?")
        .get(m2) as { handed_busy: number; turn_started_at: string | null };
    await until(() => delivery(s, m2)?.stage === "handed");
    assert.equal(row().handed_busy, 0);
    ok(await s.report("busy"));
    await until(() => row().turn_started_at !== null);
  });

  // Fails if a report observed before the push (no report since) is taken to show the state
  // caught up with it: the next batch would be handed as to an idle seat.
  it("no report since the push: the next is in its turn", async (t) => {
    const s = await pushable(t);
    ok(await s.report("idle", "idle"));
    await s.send("first", "now");
    assert.equal((await s.delivers(1)).length, 1);
    const second = await s.send("second", "turn");
    assert.equal((await s.delivers(1)).length, 1);
    await until(() => delivery(s, second)?.stage === "handed");
    const row = raw(s.store)
      .prepare("SELECT handed_busy FROM deliveries WHERE message_id = ?")
      .get(second) as { handed_busy: number };
    assert.equal(row.handed_busy, 1);
  });

  /** dev, whose host confirms, with a message pushed to it and no ack yet. */
  async function awaitingAck(t: TestContext) {
    const s = await pushable(t, {}, { push: ["now", "turn"], confirms: true });
    ok(await s.report("idle", "idle"));
    const id = await s.send("x", "now");
    await s.delivers(1);
    await until(() => delivery(s, id)?.stage === "handed");
    assert.equal(delivery(s, id)?.awaitsAck, true);
    return { s, id };
  }

  // Fails if what is handed to a host that confirms, with no ack yet, is not unconfirmed when
  // the instance or its adapter goes (4.14 "未确认", whether the host confirms or not), on any
  // of these paths.
  it("awaiting an ack: unconfirmed when the adapter goes", async (t) => {
    const { s, id } = await awaitingAck(t);
    s.a.conn.close();
    await until(() => delivery(s, id)?.stage === "unconfirmed");
  });

  it("awaiting an ack: unconfirmed when the adapter reports it exited", async (t) => {
    const { s, id } = await awaitingAck(t);
    ok(
      await s.a.conn.request("adapter.exited", {
        line: "default",
        seat: "dev",
        instance: s.instance,
      }),
    );
    assert.equal(delivery(s, id)?.stage, "unconfirmed");
  });

  it("awaiting an ack: unconfirmed when two lists miss it", async (t) => {
    const { s, id } = await awaitingAck(t);
    for (let i = 0; i < 2; i++) {
      ok(await s.a.conn.request("adapter.sessions", { listed: LISTED, sessions: [] }));
    }
    assert.equal(delivery(s, id)?.stage, "unconfirmed");
  });

  it("awaiting an ack: unconfirmed when the seat gets another instance", async (t) => {
    const { s, id } = await awaitingAck(t);
    ok(
      await s.a.conn.request("adapter.sessions", {
        listed: LISTED,
        sessions: [
          {
            session_id: "s1",
            pid: 4242,
            name: null,
            status: "idle",
            state: null,
            host_env: { [ACCOUNT]: "/acct" },
          },
          {
            session_id: "s2",
            pid: 4343,
            name: null,
            status: "idle",
            state: null,
            host_env: { [ACCOUNT]: "/acct" },
          },
        ],
      }),
    );
    const op = await s.open();
    ok(await op.request("seat.rebind", { seat: "dev", session_id: "s2" }));
    assert.equal(delivery(s, id)?.stage, "unconfirmed");
  });

  // Fails if pushes are not counted against the sender's tier (4.10), a message past it is not
  // estimated passive with its limited_by, is pushed to wake the seat, or goes along with
  // another's wake without a limited run log entry naming it; or the state object's usage does
  // not show the wakes.
  it("a sender past its hourly wakes: passive, and logged per message", async (t) => {
    const s = await pushable(t);
    ok(await s.report("idle", "idle"));
    const seq = s.store.identities.seat("default", "dev")?.instance?.seq as number;
    // sender_seat_hour is 10 to begin with (4.10). Each push into a turn that then ends, so no
    // more than a few batches are ever pending on the instance (4.14).
    for (let i = 0; i < 10; i++) {
      ok(await s.report("busy"));
      await s.send(`n${i}`, "now");
      assert.equal((await s.delivers(1)).length, 1, `push ${i}`);
      ok(await s.report("idle", "idle"));
    }
    // Those turns had no hook in them: take expired (4.14); the hook reports it again.
    s.store.identities.updateCapabilities(seq, { take: ["passive"] });
    const r = ok(await s.orch.request("msg.publish", { subject: "seat.dev", body: "past" }));
    const past = r["id"] as string;
    assert.deepEqual(r["deliveries"], [
      { seat: "dev", mode: "passive", limited_by: "sender_seat_hour" },
    ]);
    assert.deepEqual(await s.delivers(), [], "it wakes nothing");
    assert.equal(delivery(s, past)?.stage, "queued");
    // Logged as soon as it is lowered, handed over or not (4.10).
    const limitedNow = () => s.store.events().filter((e) => e.type === "limited");
    assert.deepEqual(
      limitedNow().map((e) => e.message_id),
      [past],
    );
    const orchWakes = () =>
      s.store.usage.count({ kind: "sender", line: "default", seat: "dev", sender: "seat:orch" }, "")
        .n;
    assert.equal(orchWakes(), 10);
    // A passive one from orch was never going to wake the seat: nothing lowered, nothing logged.
    const quiet = await s.send("quiet", "passive");
    await s.delivers();
    assert.equal(delivery(s, quiet)?.stage, "queued");
    assert.deepEqual(
      limitedNow().map((e) => e.message_id),
      [past],
    );
    // Another sender wakes the seat (idle again, as its adapter observed after the pushes).
    ok(await s.report("idle", "idle"));
    const { credential } = s.store.identities.issueCredential("seat", "default", "pal");
    const pal = await s.open({ credential });
    const woke = ok(await pal.request("msg.publish", { subject: "seat.dev", body: "wake" }))[
      "id"
    ] as string;
    const [batch] = await s.delivers(1);
    assert.deepEqual(new Set(batch?.["ids"] as string[]), new Set([woke, past, quiet]));
    await until(() => delivery(s, past)?.stage === "handed");
    assert.equal(delivery(s, past)?.modeUsed, "passive");
    // Once, however many times it was looked at since.
    assert.deepEqual(
      limitedNow().map((e) => [e.message_id, e.limited_by, e.seat]),
      [[past, "sender_seat_hour", "dev"]],
    );
    // It went along with pal's wake, lowered: orch's own tier is not charged for it.
    assert.equal(orchWakes(), 10);
    // One more from orch, still past its tier: queued, and counted against the queue.
    await s.send("queued", "now");
    const op = await s.open();
    const status = (
      ok(await op.request("status.get", { seat: "dev" })) as unknown as {
        usage: { limit: string; left: number; resets_at: string | null }[];
      }[]
    )[0];
    const seatHour = status?.usage.find((u) => u.limit === "seat_hour");
    assert.equal(seatHour?.left, 30 - 12, "its start (always), ten pushes from orch, one from pal");
    assert.equal(status?.usage.find((u) => u.limit === "queue_messages")?.left, 999);
    assert.ok((status?.usage.find((u) => u.limit === "queue_bytes")?.left ?? 0) < 32 * 1024 * 1024);
    assert.notEqual(seatHour?.resets_at, null);
  });

  // Fails if a message queued before the instance is bound is pushed the moment it is (while
  // it is starting, 4.7), rather than once its adapter has reported it busy; then it would never
  // be seen into a turn, and a seat.wait after it would never end. For a fresh start and for the
  // resume after an exit alike.
  it("queued before started: pushed once reported, and its turn finishes", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    let seq = Date.now();
    const leg = async (sessionId: string, body: string) => {
      const launch = await a.event("launch");
      const id = ok(await orch.request("msg.publish", { subject: "seat.dev", body }))[
        "id"
      ] as string;
      const instance = ok(
        await a.conn.request("adapter.started", {
          launch: launch["launch"],
          session_id: sessionId,
          pid: 4242,
          capabilities: { push: ["now", "turn"], confirms: false },
        }),
      )["instance"] as string;
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(a.conn.pendingFrames(), 0, "nothing pushed while starting");
      assert.equal(s.store.messaging.delivery(id, "dev")?.stage, "queued");
      const report = (hostStatus: string, hostState: string | null = null) =>
        a.conn.request("seat.report", {
          seq: ++seq,
          line: "default",
          seat: "dev",
          instance,
          observed: {
            host_status: hostStatus,
            ...(hostState === null ? {} : { host_state: hostState }),
          },
        });
      ok(await report("busy"));
      const pushed = await a.conn.next((f) => f["event"] === "deliver");
      assert.deepEqual(pushed["ids"], [id]);
      await until(() => s.store.messaging.delivery(id, "dev")?.stage === "handed");
      ok(await report("idle", "idle"));
      await until(() => s.store.messaging.delivery(id, "dev")?.turnStartedAt !== null);
      return instance;
    };
    const first = await leg("s1", "fresh");
    ok(await a.conn.request("adapter.exited", { line: "default", seat: "dev", instance: first }));
    await leg("s1", "resumed");
  });

  // Fails if more than MAX_PENDING_BATCHES pushed batches are handed and not finished on one
  // instance at a time (the host's inbox queue drops what is past its limit, 4.14), or if the
  // held one does not go once a batch finishes: here, its turn seen.
  it("at most eight batches not finished; the next once one is", async (t) => {
    const s = await pushable(t);
    ok(await s.report("busy"));
    const ids: string[] = [];
    let eighth = 0;
    for (let i = 0; i < MAX_PENDING_BATCHES; i++) {
      if (i === MAX_PENDING_BATCHES - 1) eighth = Date.now();
      ids.push(await s.send(`n${i}`, "now"));
      assert.equal((await s.delivers(1)).length, 1, `batch ${i}`);
    }
    const afterEighth = Date.now();
    const held = await s.send("held", "now");
    assert.deepEqual(await s.delivers(), [], "eight not finished: no ninth");
    assert.equal(delivery(s, held)?.stage, "queued");
    // Said to who asks (4.14 `batches_full`), and by doctor; not of a seat below the limit.
    const objects = async () =>
      ok(await s.orch.request("status.get", {})) as unknown as Parameters<typeof seatChecks>[1];
    const full = (await objects()).find((o) => o.seat === "dev");
    assert.equal(full?.batches_full?.batches, MAX_PENDING_BATCHES);
    assert.equal(full?.batches_full?.launched, true);
    const since = Date.parse(full?.batches_full?.since ?? "");
    assert.ok(since >= eighth && since <= afterEighth, "since the eighth");
    const said = seatChecks("en", [full as NonNullable<typeof full>]).find(
      (f) => f.code === "batches_full",
    );
    assert.equal(said?.level, "warning");
    assert.match(
      said?.message ?? "",
      /^seat dev on line default was handed 8 batches .* new messages wait/,
    );
    // The turn ends: the eight are finished (pushed into a running turn, now; 4.14 "结束").
    ok(await s.report("idle", "idle"));
    const after = (await objects()).find((o) => o.seat === "dev");
    assert.equal(after?.batches_full, null);
    assert.ok(
      !seatChecks("en", [after as NonNullable<typeof after>]).some(
        (f) => f.code === "batches_full",
      ),
    );
    const [next] = await s.delivers(1);
    assert.deepEqual(next?.["ids"], [held]);
  });

  // Fails if what is pushed to another seat lets a full one take more (one count for all of them,
  // begun anew with each other seat's), and its host, past its limit, drops them without a word.
  it("the limit is each seat's own: another one's messages do not lift it", async (t) => {
    const s = await pushable(t);
    ok(await s.report("busy"));
    const pal = ok(
      await s.a.conn.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s2",
        pid: 4343,
        host_env: { [ACCOUNT]: "" },
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    )["instance"];
    ok(
      await s.a.conn.request("seat.report", {
        seq: Date.now(),
        line: "default",
        seat: "pal",
        instance: pal,
        observed: { host_status: "busy" },
      }),
    );
    for (let i = 0; i < MAX_PENDING_BATCHES; i++) {
      await s.send(`n${i}`, "now");
      assert.equal((await s.delivers(1)).length, 1, `batch ${i}`);
    }
    ok(await s.orch.request("msg.publish", { subject: "seat.pal", body: "hi", deliver: "now" }));
    assert.deepEqual(
      (await s.delivers(1)).map((d) => d["seat"]),
      ["pal"],
    );
    const held = await s.send("held", "now");
    assert.deepEqual(await s.delivers(), [], "dev is still full");
    assert.equal(delivery(s, held)?.stage, "queued");
    ok(await s.report("idle", "idle"));
    assert.deepEqual((await s.delivers(1))[0]?.["ids"], [held]);
    // One a person opened, full: told apart from one batolin started.
    const toPal = (i: number) =>
      s.orch.request("msg.publish", { subject: "seat.pal", body: `p${i}`, deliver: "now" });
    for (let i = 1; i < MAX_PENDING_BATCHES; i++) {
      ok(await toPal(i));
      assert.equal((await s.delivers(1)).length, 1);
    }
    assert.equal(s.local.delivery?.batchesFull("default", "pal")?.launched, false);
    // Nothing is kept of a seat unregistered.
    const { pushedTo } = s.local.delivery as unknown as { pushedTo: Map<string, unknown> };
    assert.deepEqual([...pushedTo.keys()].sort(), ["default\u0000dev", "default\u0000pal"]);
    s.store.identities.removeSeat("default", "pal");
    assert.deepEqual([...pushedTo.keys()], ["default\u0000dev"]);
  });

  // Fails if a batch acknowledged by a host that confirms does not free its place.
  it("a host that confirms: an ack frees a place", async (t) => {
    const s = await pushable(t, {}, { push: ["now", "turn"], confirms: true });
    ok(await s.report("busy"));
    const ids: string[] = [];
    for (let i = 0; i < MAX_PENDING_BATCHES; i++) {
      ids.push(await s.send(`n${i}`, "now"));
      assert.equal((await s.delivers(1)).length, 1, `batch ${i}`);
    }
    const held = await s.send("held", "now");
    assert.deepEqual(await s.delivers(), []);
    ok(
      await s.a.conn.request("inbox.ack", {
        ids: [ids[0]],
        stage: "confirmed",
        line: "default",
        seat: "dev",
        instance: s.instance,
      }),
    );
    const [next] = await s.delivers(1);
    assert.deepEqual(next?.["ids"], [held]);
  });

  // Fails if a batch of passive ones that did not fit along opens a batch of its own: pushed
  // with a mode that wakes or interrupts, it would not wait for the next turn.
  it("passive left over waits; it opens no batch", async (t) => {
    const s = await pushable(t, { delivery: { truncate_bytes: 300_000 } });
    const seq = s.store.identities.seat("default", "dev")?.instance?.seq as number;
    s.store.identities.updateCapabilities(seq, { take: ["passive"] });
    ok(await s.report("idle", "idle"));
    const big = "p".repeat(250_000);
    const passive: string[] = [];
    for (let i = 0; i < 5; i++) passive.push(await s.send(`${big}${i}`, "passive"));
    await s.send("wake up", "turn");
    const batches = await s.delivers(1);
    assert.equal(batches.length, 1, "one batch: the one that wakes");
    const left = passive.filter((id) => delivery(s, id)?.stage === "queued");
    assert.ok(left.length > 0, "some did not fit and wait");
  });

  // Fails if a later push followed by blocked is taken for the first push's (only the first
  // tells; a seat blocked later on asks a person something).
  it("blocked after a later push: push stays", async (t) => {
    const s = await pushable(t);
    ok(await s.report("idle", "idle"));
    await s.send("first");
    await s.delivers(1);
    ok(await s.report("busy"));
    ok(await s.report("idle", "idle"));
    await s.send("second");
    await s.delivers(1);
    ok(await s.report("waiting"));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(s.store.identities.seat("default", "dev")?.instance?.capabilities.push, [
      "now",
      "turn",
    ]);
  });

  // Fails if a push to a seat whose adapter is not attached does anything but answer false.
  it("no adapter attached: push answers false", async (t) => {
    const s = await pushable(t);
    s.a.conn.close();
    await until(() => s.local.adapters?.online("claude-code") === false);
    const adapters = s.local.adapters;
    assert.ok(adapters);
    assert.equal(await adapters.push("default", "dev", { ids: [], mode: "now", text: "" }), false);
  });

  // Fails if a seat that turns blocked right after its first push is not judged to skip
  // confirmation (push off), or one that does something else first is.
  it("blocked right after the first push: push off", async (t) => {
    const s = await pushable(t);
    ok(await s.report("idle", "idle"));
    await s.send("x");
    await s.delivers(1);
    ok(await s.report("waiting"));
    await until(
      () => s.store.identities.seat("default", "dev")?.instance?.capabilities.push.length === 0,
    );
    assert.ok(
      s.store.events().some((e) => e.type === "degraded" && e.reason === "skip_permission_blocked"),
    );
  });

  const pushOf = (s: { store: Store }) =>
    s.store.identities.seat("default", "dev")?.instance?.capabilities.push;

  /** The adapter goes away and another attaches. */
  async function reattach(s: Awaited<ReturnType<typeof pushable>>) {
    s.a.conn.close();
    await until(() => s.local.adapters?.online("claude-code") === false);
    assert.deepEqual(pushOf(s), [], "push falls away with the adapter");
    const b = await s.adapter();
    await b.event("instances");
    return b;
  }

  // Fails if push comes back as the adapter's declared defaults (now and turn) rather than what
  // it reported for this instance when it started.
  it("back with the adapter: what the instance reported, not the defaults", async (t) => {
    const s = await pushable(t, {}, { push: ["turn"], confirms: false });
    assert.deepEqual(pushOf(s), ["turn"]);
    await reattach(s);
    assert.deepEqual(pushOf(s), ["turn"]);
  });

  // Fails if what the adapter reported later (seat.report) is not what push comes back to.
  it("back with the adapter: what it reported last", async (t) => {
    const s = await pushable(t);
    let seq = Date.now() + 1000;
    ok(
      await s.a.conn.request("seat.report", {
        seq: ++seq,
        line: "default",
        seat: "dev",
        instance: s.instance,
        observed: { host_status: "busy" },
        capabilities: { push: ["turn"] },
      }),
    );
    assert.deepEqual(pushOf(s), ["turn"]);
    await reattach(s);
    assert.deepEqual(pushOf(s), ["turn"]);
  });

  // Fails if what up to 0.4.0 was judged of a seat whose batches each go to a process of their own
  // keeps its push off when its adapter comes back.
  it("judged to skip confirmation, of a per_batch host: push comes back", async (t) => {
    const s = await pushable(t);
    const seq = s.store.identities.seat("default", "dev")?.instance?.seq as number;
    s.store.identities.setSkipsConfirmation(seq, "skip_permission_declared");
    s.a.conn.close();
    await until(() => s.local.adapters?.online("claude-code") === false);
    const b = await s.adapter({ ...DECLARATION, instances: "per_batch" });
    await b.event("instances");
    assert.deepEqual(pushOf(s), ["now", "turn"]);
    assert.equal(s.store.identities.instance(seq)?.skipsConfirmation, null);
  });

  const given = (event: Record<string, unknown>) => {
    const [i] = event["instances"] as { launch?: Record<string, unknown> }[];
    const start = i?.launch?.["start"] as { env: Record<string, string> } | undefined;
    return {
      launch: i?.launch !== undefined,
      credential: start?.env["BATOLIN_CREDENTIAL"],
      ref: i?.launch?.["credential_ref"],
    };
  };
  const NO_MARK = { ...DECLARATION, instances: "per_batch" as const, session_env: [] };

  // Fails if the adapter of a host whose commands have no session marker is not given a credential
  // for each instance that goes on (4.11), or is given one more whenever it is told its instances
  // anew; or if the seat is not known by it; or if one of a host with a marker is given any.
  it("a credential issued again as the adapter comes, once; for a host without a marker", async (t) => {
    const s = await pushable(t);
    let last = s.a;
    /** The adapter come again: what it is given at once, and when told its instances anew. */
    const back = async (declaration: typeof DECLARATION) => {
      last.conn.close();
      await until(() => s.local.adapters?.online("claude-code") === false);
      last = await s.adapter(declaration);
      const first = given(await last.event("instances"));
      s.local.adapters?.instancesAnew("claude-code");
      return [first, given(await last.event("instances"))] as const;
    };
    const [first, anew] = await back(NO_MARK);
    assert.equal(first.launch, true);
    assert.equal(first.credential?.split(".")[1], first.ref);
    const holder = s.store.identities.verifyCredential(first.credential as string);
    assert.deepEqual([holder?.line, holder?.name], ["default", "dev"]);
    assert.deepEqual(anew, { launch: true, credential: undefined, ref: undefined });
    const [again] = await back(NO_MARK);
    assert.notEqual(again.credential, first.credential);
    assert.equal(s.store.identities.verifyCredential(first.credential as string), null, "unused");
    const marked = {
      ...NO_MARK,
      session_env: ["SOME_SESSION_ID"],
      session_only_env: ["SOME_SESSION_ID"],
    };
    const [none] = await back(marked);
    assert.deepEqual(none, { launch: true, credential: undefined, ref: undefined });
  });

  // Fails if a connection goes on as the seat with a credential that is good no more, once a batch
  // with the one issued since has ended (seat.report `credential_ref`); or if one that has that is
  // cut off with it.
  it("a credential that goes takes the connections made with it", async (t) => {
    const s = await pushable(t);
    s.a.conn.close();
    await until(() => s.local.adapters?.online("claude-code") === false);
    const first = s.store.identities.issueCredentialAgain("default", "dev");
    s.store.identities.credentialUsed("default", "dev", first.ref, false);
    const a = await s.adapter(NO_MARK);
    const { credential, ref } = given(await a.event("instances"));
    const [old, now] = [
      await s.open({ credential: first.credential }),
      await s.open({ credential: credential as string }),
    ];
    let seq = Date.now() + 1000;
    const report = async (observed: Record<string, unknown>) =>
      ok(
        await a.conn.request("seat.report", {
          ...{ seq: ++seq, line: "default", seat: "dev", instance: s.instance },
          ...{ observed, credential_ref: ref },
        }),
      );
    await report({ host_status: "busy" });
    ok(await old.request("status.get", { seat: "dev" }));
    const cut = old.next((f) => f["id"] === null);
    await report({ host_status: "idle", turn: "end" });
    assert.equal(((await cut)["error"] as Record<string, unknown>)["code"], "caller_changed");
    ok(await now.request("status.get", { seat: "dev" }));
  });

  // Fails if a seat whose start.env is not known as its adapter comes, config.json being broken after
  // batolin was started again (4.11), goes on without a credential once it is mended; or is given
  // one each time its adapter is told its instances from then on.
  it("config.json broken as the adapter comes: the credential with the launch, once", async (t) => {
    const seats = [{ ...DEV, start: { ...DEV.start, env: { NOTE: "made up" } } }];
    const s = await serve(t, { version: 1, seats });
    const first = await s.adapter(NO_MARK);
    await first.event("instances");
    const { launch } = await first.event("launch");
    const started = { launch, session_id: "s1", pid: null };
    const capabilities = { push: ["turn"], confirms: false };
    ok(await first.conn.request("adapter.started", { ...started, capabilities }));
    first.conn.close();
    s.local.stop();
    const file = join(s.sb.home, "config.json");
    const good = readFileSync(file, "utf8");
    writeFileSync(file, "{", { mode: 0o600 });
    const again = inProcessWithStore(t, s.sb, (store) => ({
      ...localParts(s.sb.paths, store, () => {}),
      snapshots: ALONE(),
    }));
    await again.start(identity(s.sb.home));
    const conn = await s.sb.raw();
    t.after(() => conn.close());
    const hello = { client: { kind: "adapter", version: "9.9" }, adapter: NO_MARK };
    assert.equal((await conn.helloReply(hello))["ok"], true);
    const { id } = await conn.request("adapter.attach");
    const told = async () =>
      given(await conn.next((f) => f["stream"] === id && f["event"] === "instances", 90_000));
    assert.deepEqual(await told(), { launch: false, credential: undefined, ref: undefined });
    writeFileSync(file, good, { mode: 0o600 });
    const mended = await told();
    const holder = (again.store as Store).identities.verifyCredential(mended.credential as string);
    assert.equal(holder?.name, "dev");
    again.adapters?.instancesAnew("claude-code");
    assert.deepEqual(await told(), { launch: true, credential: undefined, ref: undefined });
  });

  // Fails if a seat judged to skip confirmation is forgotten across a restart of the local
  // process: its adapter attaching again would turn push back on.
  it("judged to skip confirmation, then a restart: push stays off", async (t) => {
    const s = await pushable(t);
    ok(await s.report("idle", "idle"));
    await s.send("x");
    await s.delivers(1);
    ok(await s.report("waiting"));
    await until(() => pushOf(s)?.length === 0);
    s.a.conn.close();
    s.local.stop();
    const again = inProcessWithStore(t, s.sb, (store) => localParts(s.sb.paths, store, () => {}));
    await again.start(identity(s.sb.home));
    const store = again.store as Store;
    const conn = await s.sb.raw();
    t.after(() => conn.close());
    const reply = await conn.helloReply({
      client: { kind: "adapter", version: "9.9" },
      adapter: DECLARATION,
    });
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    const attached = await conn.request("adapter.attach");
    assert.equal(attached["ok"], true, JSON.stringify(attached));
    await conn.next((f) => f["stream"] === attached["id"] && f["event"] === "instances");
    assert.equal(again.adapters?.online("claude-code"), true);
    const push = () => store.identities.seat("default", "dev")?.instance?.capabilities.push;
    assert.deepEqual(push(), []);
    // Nor when the adapter reports push again.
    const instance = store.identities.seat("default", "dev")?.instance?.instance;
    ok(
      await conn.request("seat.report", {
        seq: Date.now() + 10_000,
        line: "default",
        seat: "dev",
        instance,
        observed: { host_status: "idle", host_state: "idle" },
        capabilities: { push: ["now", "turn"] },
      }),
    );
    assert.deepEqual(push(), []);
    assert.equal(again.states?.view("default", "dev")?.skipsConfirmation, true);
  });
});

describe("a session renamed after it was claimed (4.2, 4.14)", () => {
  const HOST_ENV = { [ACCOUNT]: "" };
  const session = (name: string | null, id = "s-r", pid = 4500) => ({
    session_id: id,
    pid,
    name,
    status: "idle",
    state: null,
    host_env: HOST_ENV,
  });
  type Adapter = Awaited<ReturnType<Awaited<ReturnType<typeof serve>>["adapter"]>>;
  const list = async (a: Adapter, ...sessions: ReturnType<typeof session>[]) =>
    ok(await a.conn.request("adapter.sessions", { listed: LISTED, sessions }));
  const claim = (a: Adapter, seat: string, id = "s-r", pid = 4500) =>
    a.conn.request("adapter.claim", {
      line: "default",
      seat,
      session_id: id,
      pid,
      host_env: HOST_ENV,
      capabilities: { push: ["now", "turn"], confirms: false },
    });
  const live = (s: Awaited<ReturnType<typeof serve>>, seat: string) => {
    const i = s.store.identities.seat("default", seat)?.instance ?? null;
    return i !== null && i.ended === null ? i : null;
  };
  const mismatch = async (s: Awaited<ReturnType<typeof serve>>, seat: string) => {
    const op = await s.open();
    const [o] = ok(await op.request("status.get", { seat })) as unknown as Record<
      string,
      unknown
    >[];
    op.close();
    return o?.["name_mismatch"];
  };

  // Fails if an operator's status.get or status.follow does not carry the session name the host
  // lists (also when it matches the seat) and the instance's account (its configuration
  // directory, as local.status's config_dir), or a seat's carries either (an account's path is
  // for operators, 4.2, 4.14).
  it("session_name and account: an operator's only", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    const dir = realpathSync(s.sb.home);
    ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "rev",
        session_id: "s-r",
        pid: 4500,
        host_env: { [ACCOUNT]: dir },
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    await list(a, { ...session("default:rev"), host_env: { [ACCOUNT]: dir } });
    const op = await s.open();
    const [o] = ok(await op.request("status.get", { seat: "rev" })) as unknown as Record<
      string,
      unknown
    >[];
    assert.equal(o?.["session_name"], "default:rev");
    assert.equal(o?.["account"], dir);
    ok(await op.request("status.follow", {}));
    const followed = (await op.next((f) => f["event"] === "state"))["status"] as Record<
      string,
      unknown
    >;
    assert.deepEqual([followed["session_name"], followed["account"]], ["default:rev", dir]);
    const { credential } = s.store.identities.issueCredential("seat", "default", "rev");
    const seat = await s.open({ credential });
    const [mine] = ok(await seat.request("status.get", { seat: "rev" })) as unknown as Record<
      string,
      unknown
    >[];
    assert.equal(mine?.["state"] !== undefined, true);
    assert.equal("session_name" in (mine ?? {}), false, "no session_name for a seat");
    assert.equal("account" in (mine ?? {}), false, "no account for a seat");
    ok(await seat.request("status.follow", {}));
    const seen = (await seat.next((f) => f["event"] === "state"))["status"] as Record<
      string,
      unknown
    >;
    assert.equal("session_name" in seen || "account" in seen, false, "nor in its follow");
    // Following named seats: the same, both ways.
    const op2 = await s.open();
    ok(await op2.request("status.follow", { seats: ["rev"] }));
    const named = (await op2.next((f) => f["event"] === "state"))["status"] as Record<
      string,
      unknown
    >;
    assert.deepEqual([named["session_name"], named["account"]], ["default:rev", dir]);
    const seat2 = await s.open({ credential });
    ok(await seat2.request("status.follow", { seats: ["rev"] }));
    const namedSeat = (await seat2.next((f) => f["event"] === "state"))["status"] as Record<
      string,
      unknown
    >;
    assert.equal("session_name" in namedSeat || "account" in namedSeat, false);
  });

  // Fails if a session that is one seat's instance can be claimed for another seat too (it
  // would be two seats at once), the refusal is not session_held, or the other seat gets an
  // instance; or the same seat again is not its instance (no error).
  it("one seat at a time: session_held", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    const first = ok(await claim(a, "rev"));
    assert.equal(ok(await claim(a, "rev"))["instance"], first["instance"], "the same seat again");
    assert.equal(code(await claim(a, "other")), "session_held");
    assert.equal(live(s, "other"), null);
    assert.ok(live(s, "rev"));
  });

  // Fails if a session claimed by its name and renamed to another seat's name it may take does
  // not follow: the old instance exits (its seat kept, its deliveries unconfirmed), the session
  // is claimed for the new seat recording the new name, the adapter gets `assigned` for it and
  // a new `instances` without the old one, and the new seat its claimed notice.
  it("renamed to another seat's name: it follows", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    const old = ok(await claim(a, "rev"))["instance"];
    await list(a, session("default:rev"));
    assert.ok(live(s, "rev"), "the same name: nothing changes");
    const assigned = a.event("assigned");
    const instances = a.event("instances");
    await list(a, session("default:qa"));
    assert.equal(live(s, "rev"), null, "the old instance exited");
    assert.ok(s.store.identities.seat("default", "rev"), "the old seat is kept");
    const now = live(s, "qa");
    assert.ok(now);
    assert.equal(now.sessionId, "s-r");
    assert.equal(now.claimedName, "default:qa");
    const a1 = await assigned;
    assert.deepEqual([a1["seat"], a1["instance"], a1["session_id"]], ["qa", now.instance, "s-r"]);
    const i1 = await instances;
    const seats = (i1["instances"] as { seat: string; instance: string }[]).map((i) => i.instance);
    assert.ok(seats.includes(now.instance) && !seats.includes(old as string), JSON.stringify(i1));
    assert.ok(
      s.store.messaging
        .deliveriesIn("default", ["queued"])
        .some((d) => d.seat === "qa" && d.subject === "$sys.notice.qa"),
      "a claimed notice for the new seat",
    );
    assert.equal(await mismatch(s, "qa"), null);
  });

  // Fails if a rename to a seat the session may not take now (it has a live instance) moves
  // anything, or is not shown as name_mismatch; if renaming back does not clear it; or once the
  // other seat's instance is gone, the next list does not follow.
  it("renamed to a seat it cannot take now: nothing moves, name_mismatch; later, it follows", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    ok(await claim(a, "rev"));
    const busy = ok(await claim(a, "busy", "s-b", 4600))["instance"] as string;
    await list(a, session("default:busy"), session("default:busy", "s-b", 4600));
    assert.ok(live(s, "rev"), "still rev");
    assert.equal(live(s, "busy")?.instance, busy);
    assert.equal(await mismatch(s, "rev"), "default:busy");
    await list(a, session("default:rev"), session("default:busy", "s-b", 4600));
    assert.equal(await mismatch(s, "rev"), null, "renamed back");
    await list(a, session("default:busy"), session("default:busy", "s-b", 4600));
    ok(await a.conn.request("adapter.exited", { line: "default", seat: "busy", instance: busy }));
    await list(a, session("default:busy"));
    assert.equal(live(s, "rev"), null);
    assert.equal(live(s, "busy")?.sessionId, "s-r", "followed once the seat was free");
  });

  /** The session s-r registers itself as `seat`, as `via` says. */
  const register = async (s: Awaited<ReturnType<typeof serve>>, seat: string, via?: string) => {
    const conn = await s.open({
      client: { kind: "hook", version: "0.0.0-test" },
      session_hint: { host: "claude-code", session_id: "s-r" },
    });
    return conn.request("seat.register", { name: seat, ...(via === undefined ? {} : { via }) });
  };
  const rebind = async (s: Awaited<ReturnType<typeof serve>>, seat: string, more: object = {}) => {
    const op = await s.open();
    const r = await op.request("seat.rebind", { seat, session_id: "s-r", ...more });
    op.close();
    return r;
  };
  /** The one live seat of the session s-r. */
  const seatNow = (s: Awaited<ReturnType<typeof serve>>) =>
    s.store.identities
      .liveInstancesOf("claude-code")
      .filter((x) => x.instance.sessionId === "s-r")
      .map((x) => x.seat)
      .join();

  // Fails if a session that was given its seat, by an operator or by joining it itself, is moved by
  // a name, or loses its seat by one (0057); if one named as its seat meanwhile counts as claimed
  // by that name from then on; or if what the state object says of it is not so.
  it("given its seat: no name moves it", async (t) => {
    const s = await serve(t, { version: 1, seats: [{ ...DEV, name: "decl", run: "manual" }] });
    const a = await s.adapter();
    await a.event("instances");
    await list(a, session("notes"));
    const op = await s.open();
    const follows = async (seat: string) => {
      const o = ok(await op.request("status.get", { seat })) as unknown as Record<
        string,
        unknown
      >[];
      return o[0]?.["follows_name"];
    };
    const stays = async (seat: string) => {
      const before = live(s, seat)?.instance;
      for (const name of ["default:two", "default:decl", "plain", `default:${seat}`, null, "x:y"]) {
        await list(a, session(name));
        assert.equal(live(s, seat)?.instance, before, String(name));
        assert.equal(seatNow(s), seat, String(name));
        assert.equal(await follows(seat), false);
      }
    };
    ok(await rebind(s, "one", { create: true }));
    await stays("one");
    // As 0.3 left one that joined and was named as its seat since: claimed by that name.
    const { seq } = s.store.identities.seat("default", "one")?.instance ?? {};
    s.store.identities.setClaimedName(seq as number, "default:one");
    s.store.identities.setBecame(seq as number, null);
    await stays("one");
    ok(await op.request("seat.unregister", { seat: "one" }));
    await list(a, session("notes"));
    ok(await register(s, "three", "command"));
    await stays("three");
  });

  // Fails if a session that 0.3 had follow its name to another seat, its record along with it, is
  // moved once more, or leaves that seat by a name that is no seat's (0057).
  it("followed once under 0.3: from now on it stays", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    await list(a, session("notes"));
    ok(await rebind(s, "two", { create: true }));
    const [record] = s.store.joins.ofHost("claude-code");
    assert.ok(record);
    s.store.joins.put({ ...record, name: "default:two" });
    const now = live(s, "two");
    s.store.identities.setBecame(now?.seq as number, null);
    s.store.identities.setClaimedName(now?.seq as number, "default:two");
    const op = await s.open();
    const [state] = ok(await op.request("status.get", { seat: "two" })) as unknown as object[];
    assert.equal((state as { follows_name?: unknown }).follows_name, false, "at once, as it is");
    for (const name of ["default:three", "plain", "default:two"]) {
      await list(a, session(name));
      assert.equal(live(s, "two")?.instance, now?.instance, name);
      assert.equal(seatNow(s), "two", name);
    }
  });

  // Fails if one claimed by its name that joins its seat as well still leaves with its name.
  it("claimed by its name, then joined: it stays", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    await list(a, session("default:one"));
    await until(() => seatNow(s) === "one" || claim(a, "one").then(() => seatNow(s) === "one"));
    const op = await s.open();
    const o = ok(await op.request("status.get", { seat: "one" })) as unknown as object[];
    assert.equal((o[0] as { follows_name?: unknown }).follows_name, true);
    ok(await rebind(s, "one"));
    await list(a, session("default:two"));
    assert.equal(seatNow(s), "one");
  });

  it("registered by a hook, or not said how: it does not follow", async (t) => {
    for (const via of ["env", undefined]) {
      const s = await serve(t, { version: 1 });
      const a = await s.adapter();
      await a.event("instances");
      await list(a, session("notes"));
      ok(await register(s, "one", via));
      await list(a, session("default:two"));
      assert.equal(seatNow(s), "one", String(via));
      assert.equal(await mismatch(s, "one"), "default:two");
    }
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await list(a, session("notes"));
    assert.equal(code(await register(s, "one", "else")), "bad_request");
  });

  // Fails if a seat never registered is made by a rebind that did not say so, or is not when it
  // did; or if one the rules do not allow, or a reserved one, is.
  it("rebind to a seat never registered: only with create", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    await list(a, session("x"));
    assert.equal(code(await rebind(s, "new")), "not_found");
    assert.equal(s.store.identities.seat("default", "new"), null);
    assert.equal(code(await rebind(s, "system", { create: true })), "bad_request");
    assert.equal(code(await rebind(s, "new", { create: "yes" })), "bad_request");
    ok(await rebind(s, "new", { create: true }));
    assert.equal(seatNow(s), "new");
  });

  // Fails if a rename to a name without a colon does not leave the seat (the instance exits and
  // the adapter's instances no longer have it), or a later list claims it back.
  it("renamed without a colon: it leaves the seat, unclaimed", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    const old = ok(await claim(a, "rev"))["instance"];
    const instances = a.event("instances");
    await list(a, session("orch"));
    assert.equal(live(s, "rev"), null);
    const i1 = await instances;
    assert.ok(!(i1["instances"] as { instance: string }[]).some((i) => i.instance === old));
    await list(a, session("orch"));
    assert.equal(live(s, "rev"), null, "not claimed back");
  });

  // Fails if a connection that is the old seat (a batolin wait in the session, say) does not get
  // caller_changed when its session follows a rename, or when it leaves its seat by a name
  // without a colon: it would go on speaking as the old seat.
  it("the old seat's connections get caller_changed", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    const me = process.pid;
    ok(await claim(a, "rev", "s-r", me));
    await list(a, session("default:rev", "s-r", me));
    const conn = await s.sb.raw();
    t.after(() => conn.close());
    const reply = await conn.hello({ pid: me });
    assert.equal((reply["caller"] as Record<string, unknown>)["name"], "rev");
    const changed = conn.next((f) => f["id"] === null && f["ok"] === false);
    await list(a, session("default:qa", "s-r", me));
    assert.equal(live(s, "qa")?.sessionId, "s-r", "followed");
    const frame = await changed;
    assert.equal((frame["error"] as Record<string, unknown>)["code"], "caller_changed");
    // A name without a colon: the same.
    const again = await s.sb.raw();
    t.after(() => again.close());
    assert.equal(
      ((await again.hello({ pid: me }))["caller"] as Record<string, unknown>)["name"],
      "qa",
    );
    const left = again.next((f) => f["id"] === null && f["ok"] === false);
    await list(a, session("orch", "s-r", me));
    assert.equal(((await left)["error"] as Record<string, unknown>)["code"], "caller_changed");
  });

  // Fails if a connection made while its session was unclaimed can register another seat after
  // the adapter claimed the session by its name (a hook connects, then registers; a scan between
  // the two): the session would be two seats' instance at once.
  it("seat.register from a session claimed meanwhile: session_held", async (t) => {
    const s = await serve(t, { version: 1 });
    const a = await s.adapter();
    await a.event("instances");
    await list(a, session(null, "s-u", 4700));
    const u = await s.open({ session_hint: { host: "claude-code", session_id: "s-u" } });
    ok(await claim(a, "rev", "s-u", 4700));
    assert.equal(code(await u.request("seat.register", { name: "other" })), "session_held");
    assert.equal(live(s, "other"), null);
    assert.deepEqual(
      s.store.identities
        .liveInstancesOf("claude-code")
        .filter((x) => x.instance.sessionId === "s-u")
        .map((x) => x.seat),
      ["rev"],
    );
  });

  // Fails if an instance batolin started follows its session's rename (its seat is the
  // configuration's), or its new name is not shown as name_mismatch.
  it("an instance batolin started: no following, only name_mismatch", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    const started = live(s, "dev");
    assert.ok(started);
    assert.equal(started.claimedName, null);
    await list(a, {
      session_id: "s1",
      pid: 4242,
      name: "default:qa",
      status: "idle",
      state: null,
      host_env: { [ACCOUNT]: "/acct" },
    });
    assert.equal(live(s, "dev")?.instance, started.instance, "not followed");
    assert.equal(live(s, "qa"), null);
    assert.equal(await mismatch(s, "dev"), "default:qa");
    // Not said to be given it: batolin join does not move this one (0057).
    const op = await s.open();
    const [now] = ok(await op.request("status.get", { seat: "dev" })) as unknown as object[];
    assert.equal((now as { follows_name?: unknown }).follows_name, null);
  });
});

describe("instances: per_batch (4.7, 4.14)", () => {
  /** A host whose instances are conversations run one batch per process (Antigravity's shape). */
  /** Antigravity enabled: a host with one login turned off ends its instances (4.13). */
  const ENABLED = { version: 1, adapters: { antigravity: { enabled: true } } };
  const PER_BATCH = testDeclaration("antigravity", {
    accounts: "single",
    instances: "per_batch",
    default_capabilities: { push: ["turn"], take: ["passive"], confirms: false },
    start_options: ["model"],
  });

  /** A per_batch adapter, and conversation c1 claimed as fe (while a batch runs: `pid`). */
  async function claimedFe(t: TestContext, pid: number | null = null) {
    const s = await serve(t, ENABLED);
    const a = await s.adapter(PER_BATCH);
    await a.event("instances");
    const claimed = ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "fe",
        session_id: "c1",
        pid,
        host_env: {},
        capabilities: { push: ["turn"], confirms: false },
      }),
    );
    const list = (sessions: { session_id: string; pid: number | null }[]) =>
      a.conn.request("adapter.sessions", {
        listed: [{}],
        sessions: sessions.map((x) => ({
          ...x,
          name: "default:fe",
          status: "CASCADE_RUN_STATUS_IDLE",
          state: null,
          host_env: {},
        })),
      });
    const fe = () => s.store.identities.seat("default", "fe")?.instance;
    return { ...s, a, instance: claimed["instance"], list, fe };
  }

  // Fails if Claude Code's instances stop being told apart by pid: the same session id under
  // another pid (resumed by someone else) in two full lists in a row must end the old instance,
  // as before per_batch existed.
  it("resident, unchanged: the same session under another pid ends the instance", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities: { push: ["now"], confirms: false },
      }),
    );
    assert.equal(s.store.identities.seat("default", "dev")?.instance?.hostPid, 4242);
    const relisted = () =>
      a.conn.request("adapter.sessions", {
        listed: LISTED,
        sessions: [
          {
            session_id: "s1",
            pid: 9191,
            name: "default:dev",
            status: "idle",
            state: null,
            host_env: { [ACCOUNT]: "/acct" },
          },
        ],
      });
    ok(await relisted());
    assert.equal(s.store.identities.seat("default", "dev")?.instance?.ended, null, "one list");
    ok(await relisted());
    assert.notEqual(s.store.identities.seat("default", "dev")?.instance?.ended, null);
  });

  // Fails if a resident host may leave out a session's process: null stays refused for it in
  // adapter.sessions, adapter.claim and adapter.started.
  it("resident: a null pid is refused", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    const sessions = await a.conn.request("adapter.sessions", {
      listed: LISTED,
      sessions: [{ session_id: "s1", pid: null, name: "default:dev", status: "idle", state: null }],
    });
    assert.equal(code(sessions), "bad_request");
    assert.match(
      String((sessions["error"] as Record<string, unknown>)["message"]),
      /sessions\[0\]\.pid must be a positive integer$/,
    );
    const claim = await a.conn.request("adapter.claim", {
      line: "default",
      seat: "pal",
      session_id: "s9",
      pid: null,
      host_env: { [ACCOUNT]: "" },
      capabilities: { push: ["now"], confirms: false },
    });
    assert.equal(code(claim), "bad_request");
    const started = await a.conn.request("adapter.started", {
      launch: launch["launch"],
      session_id: "s1",
      pid: null,
      capabilities: { push: ["now"], confirms: false },
    });
    assert.equal(code(started), "bad_request");
    assert.equal(s.store.identities.seat("default", "pal")?.instance ?? null, null);
  });

  // Fails if a conversation's instance ends, or gets another, when a batch's process comes and
  // goes: claimed while a batch ran, then listed with no pid, with another batch's pid, with
  // none again, it stays the one instance, with no process on record.
  it("a batch's process coming and going does not end the instance", async (t) => {
    const s = await claimedFe(t, 5000);
    assert.equal(s.fe()?.hostPid, null);
    for (const pid of [null, null, 5001, 5001, 5002, null, null]) {
      ok(await s.list([{ session_id: "c1", pid }]));
      assert.equal(s.fe()?.ended, null, `listed with pid ${pid}`);
      assert.equal(s.fe()?.instance, s.instance);
      assert.equal(s.fe()?.hostPid, null);
    }
    // The conversation listed under a batch's pid still names its seat to a caller in it.
    ok(await s.list([{ session_id: "c1", pid: 5003 }]));
    const adapters = s.local.adapters;
    assert.ok(adapters);
    assert.deepEqual(adapters.byPid(5003)?.claimed, {
      line: "default",
      seat: "fe",
      instance: s.instance,
    });
    ok(await s.list([{ session_id: "c1", pid: null }]));
    assert.equal(adapters.byPid(5003), null, "no process now: nothing to find by pid");
    assert.equal(adapters.bySessionId("antigravity", "c1")?.claimed?.seat, "fe");
  });

  // Fails if a conversation gone from the host's index no longer ends its instance: missing
  // from two full lists in a row, as for any host.
  it("gone from two lists in a row: exited", async (t) => {
    const s = await claimedFe(t);
    ok(await s.list([]));
    assert.equal(s.fe()?.ended, null, "one list");
    ok(await s.list([]));
    assert.notEqual(s.fe()?.ended, null);
  });

  // Fails if an instance of a per_batch host records a process however it is made (a seat
  // registered from inside a batch would then end when that batch's process exits, 4.7), or if
  // an instance of a resident host stops recording one.
  it("no host process is recorded for a per_batch host's instance", async (t) => {
    const s = await claimedFe(t);
    const caps = { push: [], take: [], confirms: false } as Capabilities;
    const made = s.store.identities.newInstance("default", "be", "session", caps, {
      host: "antigravity",
      sessionId: "c2",
      hostPid: 5010,
      hostStart: Date.UTC(2026, 11, 14, 22, 0, 0),
    });
    assert.equal(made.hostPid, null);
    assert.equal(made.hostStart, null);
    assert.equal(made.sessionId, "c2");
    const resident = s.store.identities.newInstance("default", "qa", "session", caps, {
      host: "claude-code",
      sessionId: "s3",
      hostPid: 5011,
      hostStart: Date.UTC(2026, 11, 14, 22, 0, 0),
    });
    assert.equal(resident.hostPid, 5011);
    assert.equal(resident.hostStart, Date.UTC(2026, 11, 14, 22, 0, 0));
    const handed = s.store.identities.handToAdapter(made.seq, {
      host: "antigravity",
      sessionId: "c2",
      hostPid: 5012,
      hostStart: Date.UTC(2026, 11, 14, 22, 1, 0),
      defaults: { push: [], confirms: false },
    });
    assert.equal(handed?.hostPid, null);
    assert.equal(handed?.hostStart, null);
  });

  // Fails if a per_batch seat can be rebound to a process its adapter does not list with a
  // conversation id: the instance would have neither a pid nor an id, never be told apart or seen
  // to end, and the process's hint-less callers would be taken for the operator (4.14: per_batch
  // is rebound by session id). Listed with an id, the rebind is the conversation's, no pid kept.
  it("rebind by pid: refused unless listed with its conversation id", async (t) => {
    const s = await serve(t, ENABLED);
    // The test process stands in for an agy process: its executable is node.
    const decl = {
      ...PER_BATCH,
      host_process: { exe: ["node"], exclude_args: [], resident_args: [] },
    };
    const a = await s.adapter(decl);
    await a.event("instances");
    ok(
      await a.conn.request("adapter.claim", {
        line: "default",
        seat: "fe",
        session_id: "c1",
        pid: null,
        host_env: {},
        capabilities: { push: ["turn"], confirms: false },
      }),
    );
    const op = await s.open();
    const refused = await op.request("seat.rebind", { seat: "fe", pid: process.pid });
    assert.equal(code(refused), "bad_request");
    assert.match(
      String((refused["error"] as Record<string, unknown>)["message"]),
      /rebind a antigravity seat by its session id/,
    );
    assert.equal(s.store.identities.seat("default", "fe")?.instance?.sessionId, "c1", "unchanged");
    ok(
      await a.conn.request("adapter.sessions", {
        listed: [{}],
        sessions: [
          { session_id: "c1", pid: null, name: "default:fe", status: null, state: null },
          { session_id: "c2", pid: process.pid, name: null, status: null, state: null },
        ],
      }),
    );
    ok(await op.request("seat.rebind", { seat: "fe", pid: process.pid }));
    const fe = s.store.identities.seat("default", "fe")?.instance;
    assert.equal(fe?.sessionId, "c2");
    assert.equal(fe?.hostPid, null);
  });

  // Fails if the store makes a per_batch host's instance known by nothing: no pid is ever kept for
  // one, so without a session id it could not be told apart (a backstop under every path).
  it("the store refuses a per_batch instance with no session id", async (t) => {
    const s = await claimedFe(t);
    const caps = { push: [], take: [], confirms: false } as Capabilities;
    assert.throws(
      () =>
        s.store.identities.newInstance("default", "be", "session", caps, {
          host: "antigravity",
          sessionId: null,
          hostPid: 5010,
          hostStart: Date.UTC(2026, 11, 14, 22, 0, 0),
        }),
      /an instance of antigravity needs its session id/,
    );
    assert.equal(s.store.identities.seat("default", "be")?.instance ?? null, null);
  });

  // Fails if an instance recorded with a pid while its host was declared resident is ended once
  // the host declares per_batch and lists the conversation with no pid, or another batch's pid.
  it("declared per_batch after a resident claim: the old instance is matched by id", async (t) => {
    const s = await serve(t, ENABLED);
    const first = await s.adapter(testDeclaration("antigravity"));
    await first.event("instances");
    ok(
      await first.conn.request("adapter.claim", {
        line: "default",
        seat: "fe",
        session_id: "c1",
        pid: 4242,
        host_env: {},
        capabilities: { push: [], confirms: false },
      }),
    );
    const instance = s.store.identities.seat("default", "fe")?.instance;
    assert.equal(instance?.hostPid, 4242);
    first.conn.close();
    await until(() => s.local.adapters?.online("antigravity") === false);
    const a = await s.adapter(PER_BATCH);
    await a.event("instances");
    for (const pid of [null, null, 5001, 5001]) {
      ok(
        await a.conn.request("adapter.sessions", {
          listed: [{}],
          sessions: [{ session_id: "c1", pid, name: "default:fe", status: null, state: null }],
        }),
      );
      assert.equal(s.store.identities.seat("default", "fe")?.instance?.ended, null, `pid ${pid}`);
    }
    assert.equal(s.store.identities.seat("default", "fe")?.instance?.instance, instance?.instance);
  });

  // Fails if local.status leaves out what a host declared about its accounts and instances
  // (account ls, doctor and the ui read them there, 4.14), or reports another value.
  it("local.status shows the declared accounts and instances", async (t) => {
    const s = await serve(t, ENABLED);
    const a = await s.adapter(PER_BATCH);
    await a.event("instances");
    const op = await s.open();
    const status = ok(await op.request("local.status"));
    const entry = (status["adapters"] as Record<string, unknown>[]).find(
      (x) => x["host"] === "antigravity",
    );
    assert.equal(entry?.["accounts"], "single");
    assert.equal(entry?.["instances"], "per_batch");
    // Not declared by this test's declaration: the value in effect (4.14).
    assert.equal(entry?.["session_start_hint"], true);
  });

  // Fails if turning a host with one login off (enabled no longer true in the adopted
  // config.json) leaves its instances claimed, so the seat stays taken (4.13); if the seat loses
  // its name or queue then; if a resident host's instance ends with it; or if an invalid
  // config.json, which is not adopted, ends anything.
  // Fails if, with claim: launched (4.15), a conversation a person titled <line>:<seat> is claimed
  // or seen (in the list a hook is matched against), or batolin's own instance is not: it must
  // still be listed, and stay alive while it is.
  it("claim: launched: batolin's own instance only, nothing claimed by its title", async (t) => {
    const s = await serve(t, {
      version: 1,
      adapters: { antigravity: { enabled: true, claim: "launched" } },
      seats: [
        {
          line: "default",
          name: "fe",
          kind: "antigravity",
          run: "always",
          start: { argv: ["agy"], cwd: "/srv/fe" },
        },
      ],
    });
    const a = await s.adapter(PER_BATCH);
    await a.event("instances");
    const launch = await a.event("launch");
    ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "c7",
        pid: null,
        capabilities: { push: ["turn"], confirms: false },
      }),
    );
    const claim = (seat: string, session: string) =>
      a.conn.request("adapter.claim", {
        line: "default",
        seat,
        session_id: session,
        pid: null,
        host_env: {},
        capabilities: { push: [], confirms: false },
      });
    assert.equal(code(await claim("qa", "c9")), "not_allowed");
    assert.equal(s.store.identities.seat("default", "qa")?.instance ?? null, null);
    for (let i = 0; i < 3; i++) {
      ok(
        await a.conn.request("adapter.sessions", {
          listed: [{}],
          sessions: [
            { session_id: "c7", pid: null, name: null, status: "idle", state: null },
            { session_id: "c9", pid: null, name: "default:qa", status: "idle", state: null },
          ],
        }),
      );
    }
    assert.equal(s.local.adapters?.bySessionId("antigravity", "c9") ?? null, null, "not seen");
    assert.equal(s.local.adapters?.bySessionId("antigravity", "c7")?.claimed?.seat, "fe");
    assert.equal(s.store.identities.seat("default", "fe")?.instance?.ended, null, "still alive");
  });

  it("turned off: its instances end; the seat stays; others and invalid files do nothing", async (t) => {
    const enabled = (on: boolean) => ({
      version: 1,
      adapters: { antigravity: on ? { enabled: true } : {} },
      launcher: { recheck_seconds: 1 },
    });
    const s = await serve(t, enabled(true));
    const ag = await s.adapter(PER_BATCH);
    await ag.event("instances");
    const cc = await s.adapter();
    await cc.event("instances");
    const claim = (a: typeof ag, seat: string, session: string, pid: number | null, env = {}) =>
      a.conn.request("adapter.claim", {
        line: "default",
        seat,
        session_id: session,
        pid,
        host_env: env,
        capabilities: { push: [], confirms: false },
      });
    ok(await claim(ag, "fe", "c1", null));
    ok(await claim(cc, "dev", "s1", 4242, { [ACCOUNT]: "" }));
    const fe = () => s.store.identities.seat("default", "fe");
    const write = (doc: unknown) =>
      writeFileSync(
        join(s.sb.home, "config.json"),
        typeof doc === "string" ? doc : JSON.stringify(doc),
        {
          mode: 0o600,
        },
      );
    write("{ not json");
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    assert.equal(fe()?.instance?.ended, null, "an invalid config.json ends nothing");
    // A message waiting for fe: it stays queued through the instance's end (4.13).
    const sender = await s.open();
    ok(await sender.request("seat.register", { name: "orch" }));
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    ok(await orch.request("msg.publish", { subject: "seat.fe", body: "waiting" }));
    const queued = s.store.messaging.counts("default", "fe").undelivered;
    assert.ok(queued >= 1);
    write(enabled(false));
    await until(() => fe()?.instance?.ended !== null, 10_000);
    assert.equal(s.store.messaging.counts("default", "fe").undelivered, queued, "the queue stays");
    assert.notEqual(fe(), null, "the seat keeps its name");
    assert.equal(s.store.identities.seat("default", "dev")?.instance?.ended, null, "claude-code");
    // Off: no conversation of it becomes a seat (4.13), by a claim, by registering itself, or
    // by an operator's rebind; and one of them is a session still, never an operator (4.2).
    assert.equal(code(await claim(ag, "fe", "c2", null)), "not_allowed");
    ok(
      await ag.conn.request("adapter.sessions", {
        listed: [{}],
        sessions: [{ session_id: "c2", pid: null, name: "default:fe", status: null, state: null }],
      }),
    );
    const inConversation = await s.sb.raw();
    t.after(() => inConversation.close());
    const hello = await inConversation.hello({
      session_hint: { host: "antigravity", session_id: "c3" },
    });
    assert.equal((hello["caller"] as Record<string, unknown>)["kind"], "unclaimed");
    assert.equal(
      code(await inConversation.request("seat.register", { name: "qa" })),
      "not_allowed",
    );
    assert.equal(s.store.identities.seat("default", "qa"), null);
    const op = await s.open();
    assert.equal(
      code(await op.request("seat.rebind", { seat: "fe", session_id: "c2" })),
      "not_allowed",
    );
    // On again: claimed as before.
    write(enabled(true));
    await until(async () => (await claim(ag, "fe", "c2", null))["ok"] === true, 10_000);
    assert.equal(fe()?.instance?.sessionId, "c2");
  });

  // Fails if instances end when no configuration was ever adopted (config.json invalid since the
  // local process started): nothing is turned off then, only nothing is known.
  it("no configuration adopted: nothing is turned off", async (t) => {
    const s = await serve(t, { version: 2 });
    const a = await s.adapter(PER_BATCH);
    await a.event("instances");
    const caps = { push: [], take: [], confirms: false } as Capabilities;
    const fe = s.store.identities.newInstance("default", "fe", "session", caps, {
      host: "antigravity",
      sessionId: "c1",
      hostPid: null,
      hostStart: null,
    });
    s.local.adapters?.endTurnedOff();
    assert.equal(s.store.identities.instance(fe.seq)?.ended, null);
  });

  // Fails if an instance batolin starts for a host whose hook cannot hint at a session's start
  // is not sent a claimed notice (4.6, 4.14 session_start_hint false), or is sent one again when
  // its adapter reports started once more; or if a host that can hint gets one.
  it("started, session_start_hint false: one claimed notice", async (t) => {
    for (const hint of [false, true]) {
      const s = await serve(t, {
        ...ENABLED,
        seats: [
          {
            line: "default",
            name: "fe",
            kind: "antigravity",
            run: "always",
            start: { argv: ["agy"], cwd: "/srv" },
          },
        ],
      });
      const a = await s.adapter({ ...PER_BATCH, session_start_hint: hint });
      await a.event("instances");
      const launch = await a.event("launch");
      const report = {
        launch: launch["launch"],
        session_id: "c7",
        pid: null,
        capabilities: { push: ["turn"], confirms: false },
      };
      ok(await a.conn.request("adapter.started", report));
      ok(await a.conn.request("adapter.started", report));
      assert.equal(
        s.store.messaging.counts("default", "fe").undelivered,
        hint ? 0 : 1,
        `hint ${hint}`,
      );
    }
  });

  // Fails if a session of a host whose hook cannot hint at its start registers itself without
  // being sent a claimed notice (4.6, 4.14), or a session of a host that can (Claude Code) is
  // sent one now (nothing changes for it).
  it("registered, session_start_hint false: a claimed notice; Claude Code: none", async (t) => {
    const s = await serve(t, ENABLED);
    const a = await s.adapter({ ...PER_BATCH, session_start_hint: false });
    await a.event("instances");
    for (const [host, seat, want] of [
      ["antigravity", "fe", 1],
      ["claude-code", "dev", 0],
    ] as const) {
      const conn = await s.sb.raw();
      t.after(() => conn.close());
      await conn.hello({ session_hint: { host, session_id: `sess-${seat}` } });
      ok(await conn.request("seat.register", { name: seat }));
      assert.equal(s.store.messaging.counts("default", seat).undelivered, want, host);
    }
  });

  // Fails if what a per_batch instance was launched with is not kept for its later batches, or is
  // kept with a secret in it: a value env_pass took from the environment, or the credential, in
  // the store (4.14); or if a restarted adapter is given the configuration as changed since
  // instead of what the instance was launched with.
  it("a restarted adapter gets the launch: as launched, nothing secret stored", async (t) => {
    const before = process.env["EXAMPLE_TOKEN"];
    process.env["EXAMPLE_TOKEN"] = "secret-value-1";
    t.after(() => {
      if (before === undefined) delete process.env["EXAMPLE_TOKEN"];
      else process.env["EXAMPLE_TOKEN"] = before;
    });
    const seatOf = (cwd: string) => ({
      line: "default",
      name: "fe",
      kind: "antigravity",
      run: "always",
      start: {
        argv: ["agy", "--x"],
        cwd,
        env: { PLAIN: "p" },
        env_pass: ["EXAMPLE_TOKEN"],
        options: { model: cwd === "/srv/launched" ? "m-1" : "m-2" },
      },
    });
    const config = (cwd: string) => ({ ...ENABLED, seats: [seatOf(cwd)] });
    // Its commands are known by a marker of the session's (4.2): no credential is issued again.
    const session = ["ANTIGRAVITY_CONVERSATION_ID"];
    const MARKED = { ...PER_BATCH, session_env: session, session_only_env: session };
    const s = await serve(t, config("/srv/launched"));
    const first = await s.adapter(MARKED);
    await first.event("instances");
    const launch = await first.event("launch");
    const env = (launch["start"] as { env: Record<string, string> }).env;
    assert.equal(env["EXAMPLE_TOKEN"], "secret-value-1", "the launch itself has it");
    assert.deepEqual(
      (launch["start"] as { options?: unknown }).options,
      { model: "m-1" },
      "start.options passed",
    );
    const credential = env["BATOLIN_CREDENTIAL"] as string;
    ok(
      await first.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "c7",
        pid: null,
        capabilities: { push: ["turn"], confirms: false },
      }),
    );
    // Nothing secret in the store.
    const stored = JSON.stringify(raw(s.store).prepare("SELECT * FROM launcher_launches").all());
    assert.ok(stored.includes("EXAMPLE_TOKEN"), "env_pass by name");
    assert.ok(!stored.includes("secret-value-1"), "never its value");
    assert.ok(!stored.includes(credential), "never the credential");
    // The configuration changes; the adapter restarts.
    writeFileSync(join(s.sb.home, "config.json"), JSON.stringify(config("/srv/changed")), {
      mode: 0o600,
    });
    process.env["EXAMPLE_TOKEN"] = "secret-value-2";
    first.conn.close();
    await until(() => s.local.adapters?.online("antigravity") === false);
    const again = await s.adapter(MARKED);
    const instances = (await again.event("instances"))["instances"] as Record<string, unknown>[];
    const fe = instances.find((i) => i["seat"] === "fe");
    const relaunch = fe?.["launch"] as {
      start: {
        argv: string[];
        cwd: string;
        env: Record<string, string>;
        options: Record<string, string>;
      };
    };
    assert.deepEqual(relaunch.start.argv, ["agy", "--x"]);
    assert.deepEqual(relaunch.start.options, { model: "m-1" }, "options as launched");
    assert.equal(relaunch.start.cwd, "/srv/launched", "as launched, not as changed");
    assert.equal(relaunch.start.env["PLAIN"], "p");
    assert.equal(relaunch.start.env["EXAMPLE_TOKEN"], "secret-value-2", "env_pass taken now");
    assert.equal(relaunch.start.env["BATOLIN_CREDENTIAL"], undefined, "no credential again");
    assert.equal(relaunch.start.env["BATOLIN_SEAT"], "fe");
  });

  // Fails if a resident host's instances carry a launch in the instances event (only per_batch
  // instances run batches from it).
  it("a resident host's instances carry no launch", async (t) => {
    const s = await serve(t, { version: 1, seats: [DEV] });
    const a = await s.adapter();
    await a.event("instances");
    const launch = await a.event("launch");
    ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities: { push: ["now"], confirms: false },
      }),
    );
    a.conn.close();
    await until(() => s.local.adapters?.online("claude-code") === false);
    const again = await s.adapter();
    const instances = (await again.event("instances"))["instances"] as Record<string, unknown>[];
    assert.equal(instances.length, 1);
    assert.equal(Object.hasOwn(instances[0] ?? {}, "launch"), false);
  });

  // Fails if a per_batch host's launch cannot report its conversation before a process is known
  // (pid null), or a reported pid is recorded against the instance.
  it("started with no pid, or with a batch's pid: the conversation, no process", async (t) => {
    const s = await serve(t, {
      ...ENABLED,
      seats: [
        {
          line: "default",
          name: "fe",
          kind: "antigravity",
          run: "always",
          start: { argv: ["agy"], cwd: "/srv" },
        },
      ],
    });
    const a = await s.adapter(PER_BATCH);
    await a.event("instances");
    const launch = await a.event("launch");
    const started = ok(
      await a.conn.request("adapter.started", {
        launch: launch["launch"],
        session_id: "c7",
        pid: 6001,
        capabilities: { push: ["turn"], confirms: false },
      }),
    );
    const fe = s.store.identities.seat("default", "fe")?.instance;
    assert.equal(fe?.instance, started["instance"]);
    assert.equal(fe?.sessionId, "c7");
    assert.equal(fe?.hostPid, null);
    assert.equal(fe?.hostStart, null);
  });
});

describe("adapter.quota (4.14, 0033)", () => {
  // Fails if an adapter's quota is not passed on under its host and environment, a caller that
  // is not an adapter may send one, host_env that is not an object of strings or a missing quota
  // is taken, or an environment that is no account taken in is anything but not_found.
  it("passed on by host and environment; refused otherwise", async (t) => {
    const s = await serve(t);
    const got: unknown[] = [];
    const adapters = new Adapters({
      store: s.store,
      declarations: new AdapterDeclarations(),
      states: null,
      config: () => null,
      policy: DEFAULT_POLICY,
      configInvalid: () => false,
      quota: (host, hostEnv, quota) => {
        got.push([host, hostEnv, quota]);
        return Object.keys(hostEnv).length === 0;
      },
    });
    const handler = adapters.handlers().find(([op]) => op === "adapter.quota")?.[1];
    assert.ok(handler);
    const send = (caller: Record<string, unknown>, frame: Record<string, unknown>) => {
      try {
        handler({
          conn: {} as Conn,
          caller,
          request: { id: "q", op: "adapter.quota", frame },
        } as unknown as RequestContext);
        return "ok";
      } catch (e) {
        return (e as { code?: string }).code;
      }
    };
    const agy = { kind: "adapter", host: "antigravity" };
    const quota = { state: "unknown", reason: "agy usage failed" };
    assert.equal(send(agy, { host_env: {}, quota }), "ok");
    assert.deepEqual(got, [["antigravity", {}, quota]]);
    assert.equal(
      send({ kind: "seat", line: "default", name: "a" }, { host_env: {}, quota }),
      "not_allowed",
    );
    assert.equal(send(agy, { host_env: [], quota }), "bad_request");
    assert.equal(send(agy, { host_env: { A: 1 }, quota }), "bad_request");
    assert.equal(send(agy, { host_env: {} }), "bad_request");
    assert.equal(send(agy, { host_env: { HOME: "/elsewhere" }, quota }), "not_found");
  });
});

describe("adapter.publish (4.14, decision 0039)", () => {
  // Fails if an adapter can send as a seat whose live instance it does not hold (another host's,
  // an ended or older instance, a seat with none), a refusal says which check failed, an
  // operator may call it, or what it sends is not the seat's own: from the seat with its
  // instance, origin session, the rules applied; or if reply_to without a subject does not go to
  // the original's sending seat, or a reply to a source's message is taken.
  it("only the held live instance; as the seat's own msg.publish; a reply by reply_to", async (t) => {
    const s = await serve(t);
    const a = await s.adapter();
    await a.event("instances");
    const claim = async (seat: string, session: string) =>
      (
        ok(
          await a.conn.request("adapter.claim", {
            line: "default",
            seat,
            session_id: session,
            pid: 4747,
            host_env: { [ACCOUNT]: "/acct" },
            capabilities: { push: ["now"], confirms: false },
          }),
        ) as { instance: string }
      ).instance;
    const orch = await claim("orch", "s-orch");
    const dev = await claim("dev", "s-dev");
    const sent = ok(
      await a.conn.request("adapter.publish", {
        line: "default",
        seat: "orch",
        instance: orch,
        subject: "seat.dev",
        body: "please look",
        notify: true,
      }),
    ) as { id: string; notify?: boolean };
    assert.equal(sent.notify, true, "told when dev has finished (4.14)");
    const stored = s.store.getMessage(sent.id);
    assert.deepEqual(stored?.from, { kind: "seat", name: "orch", instance: orch });
    assert.equal(stored?.origin, "session");
    // A reply by reply_to alone: to the original's sending seat.
    const reply = ok(
      await a.conn.request("adapter.publish", {
        line: "default",
        seat: "dev",
        instance: dev,
        reply_to: sent.id,
        body: "done",
        urgent: true,
      }),
    ) as { id: string };
    const r = s.store.getMessage(reply.id);
    assert.deepEqual([stored?.urgent, r?.urgent], [undefined, true]);
    assert.equal(r?.subject, "seat.orch");
    assert.equal(r?.reply_to, sent.id);
    // A message orch sent elsewhere, by its whole id: dev never saw it, so not_found (its sender
    // not told).
    await claim("ops", "s-ops");
    const toOps = ok(
      await a.conn.request("adapter.publish", {
        line: "default",
        seat: "orch",
        instance: orch,
        subject: "seat.ops",
        body: "for ops",
      }),
    ) as { id: string };
    const unseen = (
      await a.conn.request("adapter.publish", {
        line: "default",
        seat: "dev",
        instance: dev,
        reply_to: toOps.id,
        body: "x",
      })
    )["error"] as { code: string };
    assert.equal(unseen.code, "not_found");
    // Refusals, one and the same.
    const refused = async (conn: { request: typeof a.conn.request }, params: object) => {
      const e = (
        await conn.request("adapter.publish", { subject: "seat.dev", body: "x", ...params })
      )["error"] as { code: string; message: string };
      return `${e.code}: ${e.message}`;
    };
    const same = await refused(a.conn, { line: "default", seat: "orch", instance: "9.9" });
    assert.match(same, /^not_allowed: /);
    assert.equal(await refused(a.conn, { line: "default", seat: "nobody", instance: orch }), same);
    const other = await s.adapter(testDeclaration("antigravity", { accounts: "single" }));
    assert.equal(
      await refused(other.conn, { line: "default", seat: "orch", instance: orch }),
      same,
      "another host's adapter",
    );
    const op = await s.open();
    assert.equal(
      await refused(op, { line: "default", seat: "orch", instance: orch }),
      same,
      "an operator",
    );
    // The rules apply as to the seat's own publish: dev may not publish under t.secret.
    mkdirSync(join(s.sb.home, "lines", "default"), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(s.sb.home, "lines", "default", "rules.json"),
      JSON.stringify({
        version: 1,
        seats: [{ match: ["dev"], publish: { deny: ["t.secret.>"] } }],
      }),
      { mode: 0o600 },
    );
    const secret = () =>
      a.conn.request("adapter.publish", {
        line: "default",
        seat: "dev",
        instance: dev,
        subject: "t.secret.plan",
        body: "x",
      });
    await until(async () => (await secret())["ok"] === false);
    const byRules = (await secret())["error"] as { code: string; message: string };
    assert.equal(byRules.code, "not_allowed");
    assert.notEqual(
      `${byRules.code}: ${byRules.message}`,
      same,
      "the rules' refusal, not the hold's",
    );
    assert.ok(
      s.store.events().some((e) => e.type === "rejected" && e.subject === "t.secret.plan"),
      "recorded as the seat's rejected publish",
    );
    // The instance ended: refused.
    ok(await a.conn.request("adapter.exited", { line: "default", seat: "orch", instance: orch }));
    assert.equal(await refused(a.conn, { line: "default", seat: "orch", instance: orch }), same);
  });
});

describe("a session that joined a seat (4.2, 0045)", () => {
  const HOST_ENV = { [ACCOUNT]: "" };
  /** That account, as the records keep it. */
  const ACCOUNT_KEY = JSON.stringify([[ACCOUNT, ""]]);
  type Served = Awaited<ReturnType<typeof serve>>;
  const session = (id: string, name: string | null = "notes", pid = 4500) => ({
    ...{ session_id: id, pid, name, status: "idle", state: null, host_env: HOST_ENV },
  });
  /** A local process with its adapter, and what a test does with them. */
  async function rig(t: TestContext, config: Record<string, unknown> = { version: 1 }) {
    const s = await serve(t, config);
    const a = await s.adapter();
    await a.event("instances");
    const op = await s.open();
    const list = async (...sessions: ReturnType<typeof session>[]) =>
      ok(await a.conn.request("adapter.sessions", { listed: LISTED, sessions }));
    /** Two lists without what is not given: what is not there has exited. */
    const only = async (...sessions: ReturnType<typeof session>[]) => {
      await list(...sessions);
      await list(...sessions);
    };
    const give = (id: string, seat: string, more: object = {}) =>
      op.request("seat.rebind", { seat, session_id: id, create: true, ...more });
    const claim = (id: string, seat: string, pid = 4500) =>
      a.conn.request("adapter.claim", {
        ...{ line: "default", seat, session_id: id, pid, host_env: HOST_ENV },
        capabilities: { push: ["now", "turn"], confirms: false },
      });
    /** The session joined the seat, whoever has it now: as `batolin join` keeps it. */
    const joins = (id: string, seat = "dev", over: object = {}) =>
      s.store.joins.put({
        ...{ host: "claude-code", account: ACCOUNT_KEY, sessionId: id },
        ...{ line: "default", seat, by: "session", name: null, pid: null, pidStart: null },
        ...{ since: null, seen: Date.now(), supersededBy: null },
        ...over,
      });
    const seatIs = (seat: string) => held(s, seat);
    return { ...s, a, op, list, only, give, claim, joins, held: seatIs };
  }
  /** default:boss has management rights (4.9), which no rules file can give yet. */
  const boss = (s: Served) => {
    const { o } = s.local.adapters as unknown as { o: { policy: object } };
    Object.defineProperty(o.policy, "hasAdmin", { value: (_l: string, n: string) => n === "boss" });
    return s;
  };
  /** The session that is the seat now, or null. */
  const held = (s: Served, seat: string) => {
    const i = s.store.identities.seat("default", seat)?.instance ?? null;
    return i === null || i.ended !== null ? null : i.sessionId;
  };
  const joined = (s: Served) =>
    s.store.joins.ofHost("claude-code").map((r) => `${r.sessionId} ${r.line}:${r.seat}`);

  // Fails if a session given a seat is not that seat again once closed and opened again (another
  // process, any name), as a new instance its adapter serves and is told of, with the seat's queue;
  // is again while closed; or leaves the seat with a name that is no seat's.
  it("closed and opened again: the seat again", async (t) => {
    const s = await rig(t);
    await s.list(session("a"));
    ok(await s.give("a", "dev"));
    const first = s.store.identities.seat("default", "dev")?.instance?.instance;
    await s.only();
    assert.equal(s.held("dev"), null, "closed");
    await s.only();
    assert.equal(s.held("dev"), null);
    const claimed = () => s.store.events().filter((e) => e.type === "claimed").length;
    const before = claimed();
    await s.list(session("a", "other notes", 4600));
    assert.equal(s.held("dev"), "a");
    const now = s.store.identities.seat("default", "dev")?.instance;
    assert.notEqual(now?.instance, first);
    assert.equal(now?.hostPid, 4600);
    assert.deepEqual(now?.capabilities.push, DECLARATION.default_capabilities.push);
    assert.equal(claimed(), before + 1);
    const told = await s.a.conn.next(
      (f) => f["event"] === "assigned" && f["instance"] === now?.instance,
    );
    assert.deepEqual([told["seat"], told["session_id"]], ["dev", "a"]);
    await s.list(session("a", "yet another", 4600));
    assert.equal(s.held("dev"), "a");
  });

  // Fails if one waiting for a seat does not take it when its holder goes, first come, first; is
  // not among the same-name sessions meanwhile; if the holder, gone by its adapter's word, is taken
  // for open by a list read before; or if one that joined and one of the seat's name do not take
  // turns by when they came.
  it("waiting for the seat: first come, first", async (t) => {
    const s = await rig(t);
    const [a, b, c] = [session("a"), session("b", "b", 4501), session("c", "c", 4502)];
    await s.list(a, b, c);
    ok(await s.give("c", "dev"));
    for (const id of ["b", "a"]) {
      s.joins(id);
      await s.list(a, b, c);
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(s.held("dev"), "c");
    assert.deepEqual(
      s.local.adapters?.sameName("default", "dev").map((x) => x.session_id),
      ["b", "a"],
    );
    const gone = async (id: string) => {
      const instance = s.store.identities.seat("default", "dev")?.instance;
      assert.equal(instance?.sessionId, id);
      ok(
        await s.a.conn.request("adapter.exited", {
          ...{ line: "default", seat: "dev", instance: instance?.instance },
        }),
      );
    };
    await gone("c");
    assert.equal(s.held("dev"), "b", "at once, and not c, still in the last list");
    // One of the seat's name comes now: after a, which waits already.
    assert.equal(code(await s.claim("n", "dev", 4503)), "taken");
    await gone("b");
    assert.equal(s.held("dev"), "a");
    assert.equal(code(await s.claim("n", "dev", 4503)), "taken");
    // One that joined comes after it: the name has waited longer.
    await new Promise((r) => setTimeout(r, 5));
    const n = session("n", "default:dev", 4503);
    s.joins("late");
    const late = session("late", "late", 4504);
    await s.list(a, n, late);
    await gone("a");
    assert.equal(s.held("dev"), null, "left to the one of that name");
    ok(await s.claim("n", "dev", 4503));
    assert.equal(s.held("dev"), "n");
    await s.only(late);
    assert.equal(s.held("dev"), "late");
  });

  // Fails if, the seat free between two lists, one of its name takes it before one that joined it and
  // has waited longer.
  it("free between two lists: still the one that waited", async (t) => {
    const s = await rig(t);
    const all = [session("a"), session("h", "default:dev", 4505)];
    await s.list(...all);
    ok(await s.claim("h", "dev", 4505));
    s.joins("a");
    await s.list(...all);
    s.store.identities.endInstance(
      s.store.identities.seat("default", "dev")?.instance?.seq as number,
    );
    assert.equal(code(await s.claim("n", "dev", 4503)), "taken");
    assert.equal(s.held("dev"), "a");
  });

  // Fails if a seat stays empty for one that waited for it by its name and is named otherwise now, or
  // is claimed no more; if one that joined goes before one of the name that has waited longer, seen
  // with the seat free; or if another host's list makes those of the name start waiting anew.
  it("one of the seat's name: first while it waits, and only while it does", async (t) => {
    const s = await rig(t);
    const h = session("h", "h", 4505);
    const y = session("y", "default:dev", 4506);
    const z = session("z", "z", 4507);
    const wait = () => new Promise((r) => setTimeout(r, 5));
    const begin = async () => {
      s.joins("h", "dev", { since: 1 });
      await s.only(h, y);
      assert.equal(s.held("dev"), "h");
      assert.equal(code(await s.claim("y", "dev", 4506)), "taken");
      await wait();
    };
    const same = () => s.local.adapters?.sameName("default", "dev").map((x) => x.session_id);
    await begin();
    // Another host's list comes between.
    const other = await s.adapter({ ...DECLARATION, host: "antigravity" });
    ok(await other.conn.request("adapter.sessions", { listed: [{}], sessions: [] }));
    s.joins("z");
    await s.list(h, y, z);
    assert.deepEqual(same(), ["y", "z"]);
    s.store.joins.drop({ host: "claude-code", account: ACCOUNT_KEY, sessionId: "h" });
    s.store.identities.endInstance(
      s.store.identities.seat("default", "dev")?.instance?.seq as number,
    );
    await s.list(y, z);
    assert.equal(s.held("dev"), null, "left to y");
    // Named otherwise, though open: it waits no more.
    await s.list({ ...y, name: "plain" }, z);
    assert.deepEqual([s.held("dev"), same()], ["z", []]);
    // Named so still, and claimed no more: a few lists, then the seat is the next one's.
    s.store.joins.drop({ host: "claude-code", account: ACCOUNT_KEY, sessionId: "z" });
    await s.only(y);
    await begin();
    s.store.joins.drop({ host: "claude-code", account: ACCOUNT_KEY, sessionId: "h" });
    s.joins("z");
    await s.only(y, z);
    for (let i = 0; i < 4; i++) await s.list(y, z);
    assert.equal(s.held("dev"), "z");
  });

  // Fails if a session that is another seat since, registered with nothing but its marker, comes back
  // to what it joined before.
  it("another seat since: not back to the first", async (t) => {
    const s = await rig(t);
    await s.list(session("a"));
    ok(await s.give("a", "dev"));
    await s.only();
    const hook = await s.open({ session_hint: { host: "claude-code", session_id: "a" } });
    ok(await hook.request("seat.register", { name: "qa", via: "command" }));
    assert.deepEqual(joined(s), []);
    await s.list(session("a"));
    assert.deepEqual([s.held("dev"), s.held("qa")], [null, "a"]);
  });

  // Fails if a session an operator took the seat from has it again when the new one closes, by its
  // record or by its name; or never again by its name, once that has been another.
  it("its seat given to another: as one that left", async (t) => {
    const s = await rig(t);
    const [a, b] = [session("a", "default:dev"), session("b", "b", 4501)];
    await s.list(a, b);
    ok(await s.give("a", "dev"));
    ok(await s.give("b", "dev"));
    assert.deepEqual(joined(s), ["b default:dev"]);
    await s.only(a);
    assert.equal(code(await s.claim("a", "dev")), "session_held");
    assert.equal(s.held("dev"), null);
    await s.only(b, a);
    assert.equal(s.held("dev"), "b", "b's, opened again");
    await s.only({ ...a, name: "x" });
    await s.only(a);
    ok(await s.claim("a", "dev"));
    assert.equal(s.held("dev"), "a");
  });

  // Fails if a session batolin started is kept as one that joined: its launcher sees to it.
  it("one batolin started: no record", async (t) => {
    const s = await rig(t, { version: 1, seats: [DEV] });
    const launch = await s.a.event("launch");
    ok(
      await s.a.conn.request("adapter.started", {
        ...{ launch: launch["launch"], session_id: "own", pid: 4242 },
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    await s.list(session("own", "default:dev", 4242));
    assert.equal(s.local.adapters?.recordJoin("default", "dev", "operator", null), false);
    assert.deepEqual(joined(s), []);
  });

  // Fails if a session back in its seat cannot be the one its environment says for this run: on its
  // line or another; loses its seat to one it may not have; or is given anew the seat it has. Or if
  // its record goes with it.
  it("BATOLIN_SEAT, for this run, before the record", async (t) => {
    const s = await rig(t);
    const [a, b] = [session("a"), session("b", "b", 4501)];
    const back = async () => {
      await s.only(b);
      await s.list(a, b);
      assert.equal(s.held("dev"), "a");
    };
    const register = async (name: string, line?: string) => {
      const hook = await s.open({
        ...{ client: { kind: "hook", version: "0" }, ...(line === undefined ? {} : { line }) },
        session_hint: { host: "claude-code", session_id: "a" },
      });
      return hook.request("seat.register", { name, via: "env" });
    };
    await s.list(a, b);
    ok(await s.give("a", "dev"));
    ok(await s.give("b", "busy"));
    await back();
    const { instance } = s.store.identities.seat("default", "dev") ?? {};
    assert.deepEqual(ok(await register("dev")), { seat: "dev", instance: instance?.instance });
    assert.equal(code(await register("busy")), "taken");
    assert.equal(s.held("dev"), "a", "kept, as the other is not to be had");
    ok(await register("qa"));
    assert.deepEqual([s.held("dev"), s.held("qa")], [null, "a"]);
    const qa = s.store.identities.seat("default", "qa")?.instance;
    assert.deepEqual(qa?.capabilities.push, DECLARATION.default_capabilities.push, "its adapter's");
    await s.list(a, b);
    assert.deepEqual([s.held("dev"), s.held("qa")], [null, "a"]);
    await back();
    ok(await register("qa", "other"));
    assert.equal(s.store.identities.seat("other", "qa")?.instance?.sessionId, "a");
    assert.equal(s.held("dev"), null);
    await back();
  });

  // Fails if a dsh session that is only on disk (no status) is taken for open: back in a seat, or
  // waiting for one; also when its adapter does not say that the status tells.
  it("dsh: open by its status", async (t) => {
    const env = { DSH_HOME: "/work" };
    const s = await serve(t, { version: 1, adapters: { dsh: { scan: [env] } } });
    const a = await s.adapter(DSH);
    await a.event("instances");
    const list = async (status: string | null) =>
      ok(
        await a.conn.request("adapter.sessions", {
          listed: [env],
          sessions: [{ session_id: "d", pid: null, name: "n", status, state: null, host_env: env }],
        }),
      );
    s.store.joins.put({
      ...{ host: "dsh", account: '[["DSH_HOME","/work"]]', sessionId: "d", line: "default" },
      ...{ seat: "dev", by: "session", name: "n", pid: null, pidStart: null, since: null },
      ...{ seen: Date.now(), supersededBy: null },
    });
    await list(null);
    assert.equal(held(s, "dev"), null);
    await list("idle");
    assert.equal(held(s, "dev"), "d");
  });

  // Fails if the records of a line outlive the device's leaving it (5.0).
  it("the line left: nobody comes back", async (t) => {
    const s = await rig(t);
    s.joins("a");
    s.joins("b", "dev", { line: "ops" });
    s.store.cloudLines.setJoined(["ops"]);
    assert.equal(joined(s).length, 2);
    s.store.cloudLines.setJoined([]);
    assert.deepEqual(joined(s), ["a default:dev"]);
  });

  // Fails if a closed session comes back to a seat another has taken since; or its record goes by
  // a list that did not cover its account.
  it("another session took the seat: the closed one's record is void", async (t) => {
    const s = await rig(t);
    const b = session("b", "b", 4501);
    await s.list(session("a"), b);
    ok(await s.give("a", "dev"));
    await s.only(b);
    ok(await s.give("b", "dev"));
    ok(
      await s.a.conn.request("adapter.sessions", { listed: [{ [ACCOUNT]: "/me" }], sessions: [] }),
    );
    assert.deepEqual(joined(s).sort(), ["a default:dev", "b default:dev"]);
    await s.list(b);
    const mark = () =>
      s.store.joins.ofHost("claude-code").map((r) => [r.sessionId, r.supersededBy]);
    assert.deepEqual(mark().sort(), [
      ["a", "b"],
      ["b", null],
    ]);
    await s.only();
    await s.list(session("a"));
    assert.equal(s.held("dev"), null, "free again, and not its");
    assert.deepEqual(s.local.adapters?.joined.refused(), [
      {
        ...{ host: "claude-code", session_id: "a", name: "notes", line: "default", seat: "dev" },
        reason: "superseded",
      },
    ]);
    // Told to an operator, and to the session itself as it connects; to no other.
    const of = async (fields: Record<string, unknown>) => {
      const conn = await s.sb.raw();
      const hello = await conn.helloReply(fields);
      const { joins_refused } = ok(await conn.request("local.status", {}));
      conn.close();
      return [hello["superseded"], (joins_refused as unknown[] | undefined)?.length];
    };
    const as = (id: string) => ({ session_hint: { host: "claude-code", session_id: id } });
    assert.deepEqual(await of({}), [undefined, 1]);
    assert.deepEqual(await of(as("a")), [{ line: "default", seat: "dev" }, undefined]);
    assert.deepEqual(await of(as("x")), [undefined, undefined]);
    // Of the seat's name now, it may be it as any other; and is told no more.
    await s.list(session("a", "default:dev"));
    ok(await s.claim("a", "dev"));
    assert.equal(s.held("dev"), "a");
    assert.deepEqual(mark(), [["b", null]]);
    await s.list(session("a", "default:dev"));
    assert.deepEqual(s.local.adapters?.joined.refused(), []);
  });

  // Fails if a session whose seat went to another is told of it for ever: once opened and closed
  // again, it has been.
  it("superseded: told while open, then forgotten", async (t) => {
    const s = await rig(t);
    const b = session("b", "b", 4501);
    await s.list(session("a"), b);
    ok(await s.give("a", "dev"));
    await s.only(b);
    ok(await s.give("b", "dev"));
    for (let i = 0; i < 3; i++) await s.list(b);
    assert.deepEqual(joined(s).sort(), ["a default:dev", "b default:dev"], "not told yet");
    for (let i = 0; i < 3; i++) await s.list(session("a"), b);
    assert.equal(s.local.adapters?.joined.refused().length, 1);
    await s.list(b);
    assert.deepEqual(joined(s), ["b default:dev"]);
  });

  // Fails if a session that joined a seat goes to another by its name, renamed while it was closed
  // or while open (0057); or if its name comes before what it joined.
  it("names: none moves the record; the record before the name", async (t) => {
    const s = await rig(t);
    boss(s);
    await s.list(session("a"));
    ok(await s.give("a", "dev"));
    assert.equal(code(await s.claim("a", "qa")), "session_held");
    await s.only();
    assert.equal(
      code(await s.claim("a", "qa")),
      "session_held",
      "closed: by its record all the same",
    );
    await s.list(session("a", "default:qa"));
    assert.deepEqual([s.held("qa"), s.held("dev"), joined(s)], [null, "a", ["a default:dev"]]);
    await s.list(session("a", "default:rev"));
    assert.deepEqual([s.held("rev"), s.held("dev"), joined(s)], [null, "a", ["a default:dev"]]);
    await s.only();
    await s.list(session("a", "default:boss"));
    assert.deepEqual([s.held("boss"), s.held("dev")], [null, "a"]);
  });

  // Fails if a seat with management rights is had again by opening an old session (a session can,
  // in its own commands), or what keeps one from its seat is not said.
  it("a seat with management rights: only an operator gives it again", async (t) => {
    const s = await rig(t);
    boss(s);
    await s.list(session("a"));
    ok(await s.give("a", "boss"));
    assert.equal(s.held("boss"), "a");
    await s.only();
    await s.list(session("a"));
    assert.equal(s.held("boss"), null);
    const [refused] = s.local.adapters?.joined.refused() ?? [];
    assert.deepEqual([refused?.session_id, refused?.seat], ["a", "boss"]);
    assert.equal(refused?.reason, "admin");
    assert.deepEqual(joined(s), ["a default:boss"], "kept, for when it may again");
  });

  // Fails if a session comes back to a seat unregistered since; or a session of the seat's name
  // that joined nothing is kept as one that did.
  it("unregistered: nobody comes back; claimed by name: no record", async (t) => {
    const s = await rig(t);
    await s.list(session("a"));
    ok(await s.give("a", "dev"));
    ok(await s.claim("n", "named", 4501));
    assert.deepEqual(joined(s), ["a default:dev"]);
    await s.only();
    ok(await s.op.request("seat.unregister", { seat: "dev" }));
    assert.deepEqual(joined(s), []);
    await s.list(session("a"));
    assert.equal(s.store.identities.seat("default", "dev"), null);
  });
});
