import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { localParts } from "../../src/local/process.ts";
import type { Store } from "../../src/local/store/store.ts";
import {
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "../helpers.ts";
import { NODE_OPTIONS } from "./devices.ts";
import { released, withoutTag } from "./release.ts";
import { E2E_SRC_ENV } from "./root.ts";

// The seats of a released batolin, taken over by this one (4.2, 0045): that release's own local
// process, run from its tag, makes them through the protocol, a stand-in adapter and hook beside
// it; it stops, and this version's goes on in its data directory. Released versions write what
// they write: nothing here is made up of it.

const HOST = "claude-code";
const ACCOUNT = { CLAUDE_CONFIG_DIR: "" };
const DECLARATION = testDeclaration(HOST, { account_env: ["CLAUDE_CONFIG_DIR"] });
const LISTED = [ACCOUNT];
/** The sessions' processes, made up: past what a computer gives (2^22), so none is a real one. */
const PID = 5_000_000;
/** How each came to its seat, and its name. */
const SESSIONS = [
  ["named", "default:named"],
  ["registered", "notes"],
  ["hooked", "by its environment"],
  ["rebound", "other notes"],
] as const;

type Reply = Record<string, unknown>;
const ok = (r: Reply): Reply => {
  assert.equal(r["ok"], true, JSON.stringify(r));
  return r["result"] as Reply;
};
const session = (seat: string, name: string, i: number) => ({
  ...{ session_id: `s-${seat}`, pid: PID + i, name, status: "idle", state: null },
  host_env: ACCOUNT,
});
const ALL = SESSIONS.map(([seat, name], i) => session(seat, name, i));

async function adapter(sb: Sandbox) {
  const conn = await sb.raw();
  ok(
    await conn
      .helloReply({
        client: { kind: "adapter", version: "9.9" },
        adapter: DECLARATION,
      })
      .then((r) => ({ ...r, result: {} })),
  );
  const attached = await conn.request("adapter.attach");
  assert.equal(attached["ok"], true);
  const stream = attached["id"];
  const event = (name: string) =>
    conn.next((f) => f["stream"] === stream && f["event"] === name, 10_000);
  return { conn, event };
}
const lists = async (conn: RawConn, sessions: typeof ALL) =>
  ok(await conn.request("adapter.sessions", { listed: LISTED, sessions }));

/** The release's local process in the sandbox, until stopped. */
async function old(t: TestContext, sb: Sandbox, src: string) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("local/main.ts", src))], {
    // The process tree begins at the test in that release's modules too (loopback.ts): it may
    // itself run inside a host's session.
    env: {
      ...sb.env(),
      [E2E_SRC_ENV]: src,
      NODE_OPTIONS: `${process.env["NODE_OPTIONS"] ?? ""} ${NODE_OPTIONS}`.trim(),
    },
    stdio: "ignore",
  });
  const ended = new Promise((r) => child.once("exit", r));
  t.after(() => child.kill("SIGKILL"));
  await until(async () => {
    try {
      (await sb.raw()).close();
      return true;
    } catch {
      return false;
    }
  }, 20_000);
  return async () => {
    child.kill("SIGTERM");
    await ended;
  };
}

/** The seats each release remembers a session by (0045): from 0.2.2 on, those an operator gave. */
const REMEMBERED: Readonly<Record<string, readonly string[]>> = {
  "v0.3.0": ["rebound"],
  "v0.2.4": ["rebound"],
  "v0.2.3": ["rebound"],
  "v0.2.2": ["rebound"],
  "v0.2.1": [],
};

for (const [tag, remembered] of Object.entries(REMEMBERED)) {
  // Fails if a seat of the release is lost to the upgrade, or its session another instance than
  // it was: claimed by its name, registered by the command or by the hook, given by an operator;
  // if a message that waited is not there; if one the release does not remember, gone, is taken for
  // one that joined, or one it does remember is not that seat again when opened again; or if a
  // session claimed by its name no longer follows it.
  it(`the seats made under ${tag} go on under this version`, {
    skip: withoutTag(tag),
    timeout: 60_000,
  }, async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-up-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { recursive: true, mode: 0o700 });
    writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
      mode: 0o600,
    });
    const stop = await old(t, sb, released(root, tag));
    const was = await adapter(sb);
    await was.event("instances");
    await lists(was.conn, ALL);
    ok(
      await was.conn.request("adapter.claim", {
        ...{ line: "default", seat: "named", session_id: "s-named", pid: PID, host_env: ACCOUNT },
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    for (const [seat, via] of [
      ["registered", "command"],
      ["hooked", "env"],
    ]) {
      const hook = await sb.raw();
      await hook.helloReply({
        client: { kind: "hook", version: "0" },
        session_hint: { host: HOST, session_id: `s-${seat}` },
      });
      ok(await hook.request("seat.register", { name: seat, via }));
      hook.close();
    }
    const op = await sb.raw();
    const hello = await op.helloReply({});
    assert.equal((hello["caller"] as Reply)["kind"], "operator");
    // That release gives only a seat that is there.
    ok(await op.request("seat.register", { name: "rebound" }));
    ok(await op.request("seat.rebind", { seat: "rebound", session_id: "s-rebound" }));
    await lists(was.conn, ALL);
    const { credential } = ok(await op.request("seat.register", { name: "sender" }));
    const sender = await sb.raw();
    await sender.helloReply({ credential });
    ok(
      await sender.request("msg.publish", {
        subject: "seat.named",
        body: "waited",
        deliver: "hold",
      }),
    );
    sender.close();
    const seatsOf = async (conn: RawConn) => {
      const r = ok(await conn.request("status.get", {})) as unknown as Reply[];
      return r
        .filter((o) => o["seat"] !== "sender")
        .map((o) => [o["seat"], o["instance"], o["session_id"]])
        .sort();
    };
    const before = await seatsOf(op);
    assert.deepEqual(
      before.map((x) => [x[0], x[2]]),
      SESSIONS.map(([seat]) => [seat, `s-${seat}`]).sort(),
    );
    for (const c of [op, was.conn]) c.close();
    await stop();

    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const store = local.store as Store;
    const now = await adapter(sb);
    const served = (await now.event("instances"))["instances"] as Reply[];
    assert.deepEqual(served.map((i) => i["seat"]).sort(), SESSIONS.map(([seat]) => seat).sort());
    for (let i = 0; i < 3; i++) await lists(now.conn, ALL);
    const person = await sb.raw();
    await person.helloReply({});
    assert.deepEqual(await seatsOf(person), before, "each the same instance of the same session");
    // Beside the notice that it is this seat.
    const queued = store.messaging.queueOf("default", "named", ["queued"]);
    const bodies = queued.map((d) => store.getMessage(d.messageId)?.body);
    assert.equal(bodies.filter((b) => b === "waited").length, 1, JSON.stringify(bodies));
    assert.deepEqual(
      store.joins.ofHost(HOST).map((j) => j.seat),
      remembered,
      "as the release remembers them",
    );
    // All closed and opened again: those remembered are seats at once, one of a seat's name once
    // it is claimed, the others no more.
    for (let i = 0; i < 2; i++) await lists(now.conn, []);
    await lists(now.conn, ALL);
    assert.deepEqual(
      store.identities.liveInstancesOf(HOST).map((x) => [x.seat, x.instance.sessionId]),
      remembered.map((seat) => [seat, `s-${seat}`]),
    );
    ok(
      await now.conn.request("adapter.claim", {
        ...{ line: "default", seat: "named", session_id: "s-named", pid: PID, host_env: ACCOUNT },
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    await lists(now.conn, [
      session("named", "default:moved", 0),
      ...ALL.filter((s) => remembered.some((seat) => s.session_id === `s-${seat}`)),
    ]);
    assert.deepEqual(
      store.identities
        .liveInstancesOf(HOST)
        .map((x) => x.seat)
        .sort(),
      ["moved", ...remembered].sort(),
    );
    for (const c of [person, now.conn]) c.close();
  });
}
