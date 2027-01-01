import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { CloudNames } from "../src/cloud/names.ts";
import { deviceKey } from "../src/device-key.ts";
import { REFUSAL_MS } from "../src/local/adapters.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { byLine } from "./by-line.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  STAND_IN_PID,
  testDeclaration,
  until,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

assertNotRoot();

// 4.2, 5.0 (#82): on a line on the cloud, a session claimed by its name, or renamed to another
// seat's, registers the name with the control plane first, then is claimed; offline or refused,
// nothing changes. The control plane stands in behind CloudNames' requests.

const ACCOUNT = "CLAUDE_CONFIG_DIR";
const DECLARATION = testDeclaration("claude-code", {
  account_env: [ACCOUNT],
  default_capabilities: { push: ["now", "turn"], take: ["passive"], confirms: false },
  open_command: ["claude", "--resume", "{session_id}"],
});
const HOST_ENV = { [ACCOUNT]: "/acct" };

type Answer = "ok" | "offline" | "name_taken" | "not_allowed";

/**
 * A local process joined to a cloud and taking part in team there; name.register answered as
 * `answer` says (after `delay` ms), each asked recorded. An adapter attached.
 */
async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  const device = deviceKey(sb.home).thumbprint;
  writeCloudFile(sb.home, {
    origin: "https://batolin.example.com",
    device_id: device,
    device_name: "box",
  });
  const asked: string[] = [];
  const released: string[] = [];
  const control = { answer: "ok" as Answer, delay: 0, holder: 1 };
  let store!: Store;
  const local = inProcessWithStore(t, sb, (s) => {
    store = s;
    const names = new CloudNames({
      lines: s.cloudLines,
      deviceId: () => device,
      request: async (op, params) => {
        if (op === "name.unregister") released.push(`${params["line"]}:${params["name"]}`);
        if (op !== "name.register") return { id: "1", ok: true, result: {} };
        asked.push(`${params["line"]}:${params["name"]}`);
        if (control.delay > 0) await new Promise((r) => setTimeout(r, control.delay));
        if (control.answer === "offline") throw new ProtocolError("offline", "not connected");
        if (control.answer !== "ok") {
          return { id: "1", ok: false, error: { code: control.answer, message: control.answer } };
        }
        return { id: "1", ok: true, result: { holder: control.holder++ } };
      },
    });
    return {
      ...localParts(sb.paths, s, () => {}),
      cloudNames: byLine(names, s.cloudLines, () => device),
    };
  });
  await local.start(identity(sb.home));
  // After the start, which takes a cloud.json it has not seen for a new cloud (its cache anew).
  store.cloudLines.setJoined(["team"]);
  const pulled = (version: number) =>
    store.cloudLines.put({
      line: "team",
      version,
      retention_days: 14,
      rulesText: '{"version": 1}',
      rulesProblem: null,
      names: [],
      subscriptions: [],
    });
  // Its rules pulled (5.0: until then everything on it is refused).
  pulled(1);
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Record<string, unknown> = {}) => {
    const conn = await sb.raw();
    conns.push(conn);
    assert.equal((await conn.helloReply(fields))["ok"], true);
    return conn;
  };
  const a = await open({ client: { kind: "adapter", version: "9.9" }, adapter: DECLARATION });
  const attached = await a.request("adapter.attach");
  assert.equal(attached["ok"], true, JSON.stringify(attached));
  const stream = attached["id"];
  await a.next((f) => f["stream"] === stream && f["event"] === "instances");
  /** The sessions the adapter lists (4.14 adapter.sessions), each by its name. */
  const list = (sessions: { id: string; pid: number; name: string }[]) =>
    a.request("adapter.sessions", {
      listed: [HOST_ENV],
      sessions: sessions.map((s) => ({
        session_id: s.id,
        pid: s.pid,
        name: s.name,
        status: "idle",
        state: null,
        host_env: HOST_ENV,
      })),
    });
  const claim = (seat: string, id: string, pid: number) =>
    a.request("adapter.claim", {
      line: "team",
      seat,
      session_id: id,
      pid,
      host_env: HOST_ENV,
      capabilities: { push: ["now"], confirms: false },
    });
  const live = (seat: string) => {
    const i = store.identities.seat("team", seat)?.instance ?? null;
    return i !== null && i.ended === null ? i : null;
  };
  return { sb, store, open, list, claim, live, asked, released, control, pulled };
}

describe("claimed by its name on a line on the cloud (4.2, 5.0)", () => {
  // Fails if a name not registered is claimed without registering it first, or not claimed
  // once the control plane registered it.
  it("registered first, then claimed", async (t) => {
    const s = await serve(t);
    await s.list([{ id: "s1", pid: STAND_IN_PID, name: "team:dev" }]);
    const r = ok(await s.claim("dev", "s1", STAND_IN_PID));
    assert.match(String(r["instance"]), /^1\./, "the control plane's holder");
    assert.deepEqual(s.asked, ["team:dev"]);
    assert.ok(s.live("dev"));
    // Held now: claimed again without asking.
    assert.equal(ok(await s.claim("dev", "s1", STAND_IN_PID))["instance"], r["instance"]);
    assert.deepEqual(s.asked, ["team:dev"]);
  });

  // Fails if offline anything is claimed, or the request reaches the cloud's answer as anything
  // but offline.
  it("offline: offline, nothing claimed", async (t) => {
    const s = await serve(t);
    s.control.answer = "offline";
    assert.equal(code(await s.claim("dev", "s1", STAND_IN_PID)), "offline");
    assert.equal(s.store.identities.seat("team", "dev"), null);
  });

  // Fails if a session that chose its name itself is not told to choose another when the control
  // plane has that one, but what is said to who meant that very seat.
  it("a name of its own choice, taken on another computer: another one", async (t) => {
    const s = await serve(t);
    s.store.setCurrentLine("team");
    await s.list([{ id: "s1", pid: STAND_IN_PID, name: "todo" }]);
    const session_hint = { host: "claude-code", session_id: "s1" };
    const conn = await s.open({ session_hint });
    s.control.answer = "name_taken";
    const r = await conn.request("session.join", { name: "dev" });
    assert.equal(code(r), "taken");
    const { message } = r["error"] as { message: string };
    assert.equal(message, "there is a seat team:dev already: choose another name");
    assert.deepEqual(s.asked, ["team:dev"]);
  });

  // Fails if a refused name is claimed, asked of the control plane again within REFUSAL_MS
  // (the adapter claims at every scan), or not asked again once the line changed or the time
  // passed.
  it("refused: answered again without asking, until the line changes or time passes", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
    const s = await serve(t);
    s.control.answer = "name_taken";
    assert.equal(code(await s.claim("dev", "s1", STAND_IN_PID)), "name_taken");
    assert.equal(code(await s.claim("dev", "s1", STAND_IN_PID)), "name_taken");
    assert.deepEqual(s.asked, ["team:dev"], "asked once");
    assert.equal(s.store.identities.seat("team", "dev"), null);
    t.mock.timers.tick(REFUSAL_MS + 1);
    assert.equal(code(await s.claim("dev", "s1", STAND_IN_PID)), "name_taken");
    assert.equal(s.asked.length, 2, "asked again once the time passed");
    // The line changed (a pull landing): asked again at once, and claimed now.
    s.control.answer = "ok";
    s.pulled(2);
    assert.ok(ok(await s.claim("dev", "s1", STAND_IN_PID))["instance"]);
    assert.equal(s.asked.length, 3);
  });

  // Fails if seat.register and a claim registering the same name at once both get the seat:
  // the name's lock makes the second wait, and it is judged after the first (taken).
  it("with seat.register at once: one gets the seat, the other taken", async (t) => {
    const s = await serve(t);
    s.control.delay = 50;
    await s.list([{ id: "s1", pid: STAND_IN_PID, name: "team:dev" }]);
    const op = await s.open({ client: { kind: "cli" }, line: "team" });
    const [claimed, registered] = await Promise.all([
      s.claim("dev", "s1", STAND_IN_PID),
      op.request("seat.register", { name: "dev" }),
    ]);
    const outcomes = [claimed, registered].map((f) =>
      f["ok"] === true ? "ok" : (f["error"] as { code: string }).code,
    );
    assert.deepEqual(outcomes.sort(), ["ok", "taken"], JSON.stringify([claimed, registered]));
    // Registered once: the second waited for the name's lock and found it held.
    assert.equal(s.asked.length, 1);
  });

  // Fails if one session gets two seats when its claims for both are in flight at once (the
  // review's probe: the cloud answering in 50 ms, requests on one connection handled at once),
  // or two claims of the same session for the same seat do not end on one instance.
  it("one session's claims at once: one seat; the same seat twice: one instance", async (t) => {
    const s = await serve(t);
    s.control.delay = 50;
    await s.list([{ id: "s1", pid: STAND_IN_PID, name: "team:dev" }]);
    const [dev, rev] = await Promise.all([
      s.claim("dev", "s1", STAND_IN_PID),
      s.claim("rev", "s1", STAND_IN_PID),
    ]);
    const outcomes = [dev, rev].map((f) =>
      f["ok"] === true ? "ok" : (f["error"] as { code: string }).code,
    );
    assert.deepEqual(outcomes.sort(), ["ok", "session_held"], JSON.stringify([dev, rev]));
    assert.equal([s.live("dev"), s.live("rev")].filter((x) => x !== null).length, 1, "one seat");
    const t2 = await serve(t);
    t2.control.delay = 50;
    await t2.list([{ id: "s1", pid: STAND_IN_PID, name: "team:dev" }]);
    const [a, b] = await Promise.all([
      t2.claim("dev", "s1", STAND_IN_PID),
      t2.claim("dev", "s1", STAND_IN_PID),
    ]);
    assert.equal(ok(a)["instance"], ok(b)["instance"], "one instance");
  });

  // Fails if a name the rules let no session take (here a reserved one) is asked of the
  // control plane before it is refused here.
  it("a name no session may take: refused here, nothing asked", async (t) => {
    const s = await serve(t);
    assert.equal(code(await s.claim("system", "s1", STAND_IN_PID)), "not_allowed");
    assert.deepEqual(s.asked, []);
  });
});

describe("a rename followed on a line on the cloud (4.2, 5.0)", () => {
  // Fails if a rename to a name not registered is followed before the control plane registered
  // it, or not followed once it did: the old instance exits, the session is the new seat's.
  it("the new name registered first, then followed", async (t) => {
    const s = await serve(t);
    await s.list([{ id: "s1", pid: STAND_IN_PID, name: "team:dev" }]);
    ok(await s.claim("dev", "s1", STAND_IN_PID));
    s.control.delay = 30;
    await s.list([{ id: "s1", pid: STAND_IN_PID, name: "team:rev" }]);
    assert.ok(s.live("dev"), "not followed before the name is registered");
    // Followed once registered (until throws otherwise).
    await until(() => s.live("rev") !== null);
    assert.equal(s.live("dev"), null, "the old instance exited");
    assert.deepEqual(s.asked, ["team:dev", "team:rev"]);
  });

  // Fails if a rename the control plane refuses, or one made offline, moves the session: it
  // stays the old seat's, the state object's name_mismatch showing the new name.
  it("refused or offline: stays as it was, name_mismatch", async (t) => {
    for (const answer of ["name_taken", "offline"] as const) {
      const s = await serve(t);
      await s.list([{ id: "s1", pid: STAND_IN_PID, name: "team:dev" }]);
      ok(await s.claim("dev", "s1", STAND_IN_PID));
      s.control.answer = answer;
      await s.list([{ id: "s1", pid: STAND_IN_PID, name: "team:rev" }]);
      await until(() => s.asked.length === 2);
      await new Promise((r) => setTimeout(r, 50));
      assert.ok(s.live("dev"), `${answer}: still dev's`);
      assert.equal(s.store.identities.seat("team", "rev"), null, answer);
      const op = await s.open({ client: { kind: "cli" }, line: "team" });
      const states = ok(await op.request("status.get", {})) as unknown as {
        seat: string;
        name_mismatch: string | null;
      }[];
      assert.equal(states.find((x) => x.seat === "dev")?.name_mismatch, "team:rev", answer);
    }
  });
});

describe("seat rebind to a new seat on a line on the hub (4.14 create, 5.0)", () => {
  const S1 = { id: "s1", pid: STAND_IN_PID };
  /** An operator's rebind of s1 to the new seat fresh, the hub slow to answer. */
  async function slow(t: TestContext) {
    const s = await serve(t);
    await s.list([{ ...S1, name: "notes" }]);
    const op = await s.open({ line: "team" });
    s.control.delay = 600;
    const done = op.request("seat.rebind", { seat: "fresh", session_id: "s1", create: true });
    await until(() => s.asked.includes("team:fresh"), 5_000).catch(() => {});
    assert.deepEqual(s.asked, ["team:fresh"], "the hub asked first");
    s.control.delay = 0;
    return { ...s, done };
  }

  // Fails if the seat is made before the hub has its name, or not made after; or if, renamed to
  // another seat's name since, the session leaves the seat it was given, or that name is registered.
  it("its name registered first; renamed, it stays", async (t) => {
    const s = await slow(t);
    assert.equal(s.store.identities.seat("team", "fresh"), null, "not before the answer");
    ok(await s.done);
    assert.equal(s.live("fresh")?.sessionId, "s1");
    await s.list([{ ...S1, name: "team:qa" }]);
    await until(() => s.live("qa") !== null, 1_000).catch(() => {});
    assert.equal(s.live("fresh")?.sessionId, "s1");
    assert.equal(s.live("qa"), null);
    assert.deepEqual(s.asked, ["team:fresh"]);
    assert.deepEqual(s.released, []);
  });

  // Fails if a session its adapter claims for another seat while the hub answers is given the new
  // one too (two seats at once, 4.2), or the name registered for nothing is kept.
  it("claimed for another seat meanwhile: taken, the name given back", async (t) => {
    const s = await slow(t);
    await s.list([{ ...S1, name: "team:dev" }]);
    ok(await s.claim("dev", "s1", STAND_IN_PID));
    assert.equal(code(await s.done), "taken");
    assert.equal(s.live("dev")?.sessionId, "s1");
    assert.equal(s.store.identities.seat("team", "fresh"), null);
    assert.deepEqual(s.released, ["team:fresh"]);
  });

  // Fails if a session gone while the hub answers gets the seat.
  it("the session gone meanwhile: not_found, the name given back", async (t) => {
    const s = await slow(t);
    await s.list([]);
    assert.equal(code(await s.done), "not_found");
    assert.equal(s.store.identities.seat("team", "fresh"), null);
    assert.deepEqual(s.released, ["team:fresh"]);
  });
});
