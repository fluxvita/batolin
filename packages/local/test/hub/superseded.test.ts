import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { hubSupersededHooks } from "../../src/cli/commands/hub-superseded.ts";
import { hubMachineChecks } from "../../src/cli/doctor-lan.ts";
import { main } from "../../src/cli/main.ts";
import { noticesText } from "../../src/cli/notices.ts";
import { parseNotice } from "../../src/cloud/notices.ts";
import { pinnedTls } from "../../src/cloud/pinned.ts";
import { dial } from "../../src/cloud/websocket.ts";
import { HOME_ENV } from "../../src/home.ts";
import { hubPutAside } from "../../src/hub/lan/backup.ts";
import { makeCertificate } from "../../src/hub/lan/certificate.ts";
import { disableHub, hubDir, hubStatus, initializeHub } from "../../src/hub/lan/control.ts";
import { type Hub, readHub } from "../../src/hub/lan/hub-data.ts";
import { certificateCode } from "../../src/hub/lan/join-check-code.ts";
import { readKeptMoved } from "../../src/hub/lan/kept-moved.ts";
import type { Found, MdnsTransport } from "../../src/hub/lan/mdns/service.ts";
import { type ObservedHub, observeHub, requestOver } from "../../src/hub/lan/observe.ts";
import { installRestored, restoreHub } from "../../src/hub/lan/restore.ts";
import {
  type LanHub,
  type LanHubOptions,
  LanHubWaits,
  startLanHub,
} from "../../src/hub/lan/start.ts";
import { answerNotMine, othersSeen } from "../../src/hub/lan/superseded.ts";
import { startWaitingHub } from "../../src/hub/lan/waiting.ts";
import { Store } from "../../src/local/store/store.ts";
import { readAll, Sandbox, until, writeFileSync } from "../helpers.ts";
import { TEST_COMMANDS } from "../test-commands.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { HERE, LAN, lanInterfaces, lanOnLoopback } from "./lan-on-loopback.ts";
import { freePort } from "./ports.ts";

// A hub that sees another of its network, made with its own key (5.11, decision 0052 section 6).
// The person's yes, which moves this computer's device over: ../e2e/hub-restored.test.ts.

const REAL = { ...hubSupersededHooks };
const NO_UDP: MdnsTransport = async () => ({
  multicast: () => {},
  unicast: () => {},
  close: async () => {},
});

async function place(t: TestContext) {
  const box = new Sandbox(t);
  mkdirSync(box.home, { recursive: true, mode: 0o700 });
  const listen = { ...LAN, explicit: false, interface: LAN.iface, gateway: null };
  const { iface: _, ...where } = listen;
  initializeHub(box.home, {
    port: await freePort("127.0.0.1", "::1"),
    listen: where,
    admin: "julian",
    device: { id: "A".repeat(43), name: "box", confirmKey: confirmJwk() },
  });
  const dir = hubDir(box.home);
  const hub = readHub(dir) as Hub;
  const listening = lanOnLoopback(t);
  /** What mDNS finds, and what answers there. */
  const net = new Map<string, { found: Found; der: Buffer; moved: unknown }>();
  let looks = 0;
  const others: NonNullable<LanHubOptions["others"]> = {
    discover: async () => {
      looks++;
      return [...net.values()].map((n) => n.found);
    },
    observe: async (origin): Promise<ObservedHub> => {
      const at = net.get(origin);
      if (at === undefined) throw new Error("nobody there");
      return { certificate: at.der, moved: async () => at.moved, close: () => {} };
    },
  };
  const at = (address: string, der: Buffer, fingerprint: string, moved: unknown) =>
    net.set(`https://${address}:7443`, {
      ...{ der, moved },
      found: {
        ...{ address, port: 7443, networkId: hub.file.network_id },
        fingerprint10: fingerprint.slice(0, 10),
      },
    });
  /** A hub made from box's as it is now, at `address`. */
  const restored = (address: string, now = new Date()) => {
    const sb = new Sandbox(t);
    mkdirSync(sb.home, { recursive: true, mode: 0o700 });
    restoreHub(sb.home, hubPutAside(dir), { listen: { ...where, address }, port: 7443, now });
    const made = installRestored(sb.home);
    const its = readHub(made) as Hub;
    const { fingerprint } = its.file.certificate;
    const moved = readKeptMoved(made);
    at(address, its.der, fingerprint, moved);
    return { fingerprint, moved, code: certificateCode(fingerprint) };
  };
  const start = async (o: LanHubOptions = {}): Promise<LanHub> => {
    const h = await startLanHub(dir, {
      ...{ log: () => {}, mdns: NO_UDP, interfaces: lanInterfaces },
      ...o,
      others: { ...others, ...o.others },
    });
    t.after(() => h.close());
    return h;
  };
  t.after(() => Object.assign(hubSupersededHooks, REAL));
  Object.assign(hubSupersededHooks, others);
  const run = async (args: string[], env: NodeJS.ProcessEnv = {}) => {
    const [stdout, stderr] = [new PassThrough(), new PassThrough()];
    const code = await main(
      ["hub", "superseded", ...args],
      {
        env: { [HOME_ENV]: box.home, PATH: "/usr/bin:/bin", ...env },
        ...{ stdin: Readable.from([]), stdout, stderr },
      },
      TEST_COMMANDS,
    );
    return { code, out: readAll(stdout), err: readAll(stderr) };
  };
  const seen = () => othersSeen(dir, hub).map((o) => [o.code, o.not_mine]);
  return {
    home: box.home,
    dir,
    hub,
    net,
    at,
    restored,
    start,
    run,
    seen,
    listening,
    looks: () => looks,
  };
}

const WAITS = /batolin hub superseded asks whether it is yours/;

describe("another hub of the network, made with this one's key", () => {
  // Fails if it listens before it looks, starts beside the other, or forgets it once it is silent.
  it("met at the start: nothing is listened on until a person answers", async (t) => {
    const p = await place(t);
    const other = p.restored("192.168.1.30");
    await assert.rejects(p.start(), WAITS);
    assert.deepEqual(p.seen(), [[other.code, false]]);
    p.net.clear();
    await assert.rejects(p.start(), WAITS);
    assert.deepEqual(p.listening, []);
    // Not theirs: kept, and it starts, though the other is there again.
    p.restored("192.168.1.31");
    disableHub(p.dir);
    const r = await p.run(["--not-me"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /hub is stopped, and batolin hub start starts it[\s\S]*hub rekey/);
    p.net.delete("https://192.168.1.31:7443");
    await p.start();
    assert.deepEqual(p.seen(), [[other.code, true]]);
  });

  // Fails if a hub that waits is gone for its devices, takes or changes anything, or does not go on
  // once it is answered; or if one answered looks again first, its devices missing it meanwhile.
  it("while it waits: there with its certificate, takes nothing, goes on once answered", async (t) => {
    const p = await place(t);
    p.restored("192.168.1.30");
    await assert.rejects(p.start(), LanHubWaits);
    const state = () =>
      ["control.db", "relay.db", "hub.json"].map((f) => readFileSync(join(p.dir, f), "base64"));
    const before = state();
    let answered = 0;
    const w = await startWaitingHub(p.dir, {
      ...{ log: () => {}, mdns: NO_UDP, interfaces: lanInterfaces },
      onAnswered: () => answered++,
    });
    t.after(() => w.close());
    assert.deepEqual(p.listening, ["127.0.0.1", LAN.address]);
    const s = await hubStatus(p.dir);
    assert.deepEqual([s?.running, s?.waiting, s?.online_devices], [true, true, 0]);
    const at = `https://[${HERE}]:${p.hub.file.port}`;
    const seen = await observeHub(at);
    t.after(() => seen.close());
    assert.deepEqual(seen.certificate, p.hub.der);
    assert.equal(await seen.moved(), null);
    const pin = () =>
      pinnedTls({
        certificate: p.hub.der.toString("base64url"),
        fingerprint: p.hub.file.certificate.fingerprint,
      });
    const asked = (path: string, init: RequestInit) => requestOver(`${at}${path}`, init, pin);
    for (const path of ["/oauth/token", "/lan/join", "/v1/device", "/v1/hub/status"]) {
      const r = await asked(path, { method: "POST", body: "x=1" });
      const { error, batolin_error } = (await r.json()) as Record<string, unknown>;
      assert.deepEqual([r.status, error, batolin_error], [503, "hub_waiting", "hub_waiting"], path);
    }
    const dialled = await dial({
      ...{ url: `wss://[${HERE}]:${p.hub.file.port}/v1/device`, headers: {}, tls: pin() },
      ...{ handlers: { message: () => {}, close: () => {}, ping: () => {} }, log: () => {} },
    });
    assert.ok(!dialled.ok && dialled.kind === "refused" && dialled.status === 503);
    assert.deepEqual(state(), before);
    // Its record damaged, or gone, is no answer: put back, to be answered.
    const record = join(p.dir, "superseded.json");
    for (const spoil of [() => writeFileSync(record, "{"), () => rmSync(record)]) {
      spoil();
      await until(() => p.seen().length === 1);
      assert.deepEqual(p.seen()[0]?.[1], false);
    }
    await new Promise((r) => setTimeout(r, 1_200));
    assert.equal(answered, 0);
    answerNotMine(
      p.dir,
      p.hub,
      othersSeen(p.dir, p.hub).map((o) => o.fingerprint),
    );
    await until(() => answered > 0);
    await w.close();
    const looks = p.looks();
    await p.start({ answered: true });
    assert.equal(p.looks(), looks);
  });

  // Fails if whoever has the key keeps the hub restored by its person from being seen, with others
  // already answered for.
  it("those answered for take no place among the eight kept", async (t) => {
    const p = await place(t);
    const print = () => othersSeen(p.dir, p.hub).map((o) => o.fingerprint);
    for (let i = 0; i < 8; i++) p.restored(`192.168.1.${30 + i}`);
    await assert.rejects(p.start(), WAITS);
    assert.equal(print().length, 8);
    answerNotMine(p.dir, p.hub, print());
    const mine = p.restored("192.168.1.50");
    await assert.rejects(p.start(), WAITS);
    assert.ok(print().includes(mine.fingerprint));
  });

  it("restored long ago counts too: its hub.moved has expired", async (t) => {
    const p = await place(t);
    p.restored("192.168.1.30", new Date(Date.now() - 90 * 24 * 3600_000));
    await assert.rejects(p.start(), WAITS);
  });

  // Fails if whoever is on the network, without the key, can keep a hub from starting.
  it("one without the key is nobody: it starts", async (t) => {
    const p = await place(t);
    const real = p.restored("192.168.1.30");
    p.net.clear();
    const fake = makeCertificate("other-hub");
    p.at("192.168.1.40", fake.der, "F".repeat(43), null);
    p.at("192.168.1.41", fake.der, "G".repeat(43), real.moved);
    const m = real.moved as { content: string };
    p.at("192.168.1.42", fake.der, "H".repeat(43), { ...m, signature: "A".repeat(86) });
    await p.start();
    assert.ok(p.looks() > 0);
    assert.deepEqual(p.seen(), []);
  });

  it("one handed over has a successor by right: not looked for", async (t) => {
    const p = await place(t);
    p.restored("192.168.1.30");
    const db = new DatabaseSync(join(p.dir, "control.db"));
    const cols = db.prepare("PRAGMA table_info(lan_handovers)").all() as {
      name: string;
      type: string;
      notnull: number;
    }[];
    const need = cols.filter((c) => c.notnull === 1 || c.name === "state");
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare(
      `INSERT INTO lan_handovers (${need.map((c) => c.name)}) VALUES (${need.map(() => "?")})`,
    ).run(...need.map((c) => (c.name === "state" ? "moving" : c.type === "INTEGER" ? 1 : "x")));
    db.close();
    await p.start().catch(() => {});
    assert.equal(p.looks(), 0);
  });

  // Fails if a hub that runs stops or freezes for it, tells nobody, or tells at every look.
  it("met while it runs: it goes on, and the administrator is told once", async (t) => {
    const p = await place(t);
    const h = await p.start({ others: { everyMs: 20 } });
    const other = p.restored("192.168.1.30");
    const notices = () =>
      h.notices.pollNotices(0).notices.filter((n) => n.notice.event === "hub.superseded");
    await until(() => notices().length > 0);
    const at = p.looks();
    await until(() => p.looks() > at + 3);
    assert.equal(notices().length, 1);
    assert.equal(h.origins().length, 2, "it listens as before");
    const kept = parseNotice(notices()[0]?.notice ?? {});
    assert.ok(typeof kept !== "string", String(kept));
    assert.deepEqual(
      [kept.other?.code, kept.other?.address],
      [other.code, "https://192.168.1.30:7443"],
    );
    // Kept by a device, it counts for this certificate of the hub's alone (doctor's word on it).
    const store = Store.open(join(p.home, "notices.db"));
    t.after(() => store.close());
    store.cloudNotices.keep("laptop", kept);
    const of = p.hub.file.certificate.fingerprint;
    assert.equal(store.cloudNotices.supersededAt("laptop", of), kept.at);
    assert.equal(store.cloudNotices.supersededAt("laptop", "N".repeat(43)), null);
    const said = noticesText(
      [{ ...kept.other, action: kept.event, at: kept.at, device: null, reason: kept.method }],
      "the hub",
    );
    assert.ok(said.includes(`certificate ${other.code}, at https://192.168.1.30:7443`), said);
    await h.close();
    await assert.rejects(p.start(), WAITS);
  });

  it("what was seen is of one certificate: with a new one nothing waits", async (t) => {
    const p = await place(t);
    p.restored("192.168.1.30");
    await assert.rejects(p.start(), WAITS);
    const next = makeCertificate("other-hub");
    const file = { ...p.hub.file, certificate: { fingerprint: next.fingerprint } };
    assert.deepEqual(othersSeen(p.dir, { der: next.der, file }), []);
  });
});

describe("batolin hub superseded", () => {
  it("is the operator's; off a terminal the answer is given, by the very code", async (t) => {
    const p = await place(t);
    const none = await p.run([]);
    assert.equal(none.code, 0, none.err);
    assert.match(none.out, /no other hub made with this one's key has been seen/);
    const other = p.restored("192.168.1.30");
    const before = readdirSync(p.home).sort();
    const session = await p.run(["--not-me"], { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s" });
    assert.notEqual(session.code, 0);
    assert.match(session.err, /is for an operator/);
    const off = await p.run([]);
    assert.notEqual(off.code, 0);
    assert.ok(off.err.includes(`certificate ${other.code}, at https://192.168.1.30:7443`), off.err);
    assert.match(off.err, /give --restored <certificate code>, or --not-me/);
    const wrong = await p.run(["--restored", "00000-00000-00000-00000"]);
    assert.match(wrong.err, /none of them has that code/);
    assert.notEqual((await p.run(["--restored", other.code, "--not-me"])).code, 0);
    // In a terminal, a no and then not sure: nothing either.
    Object.assign(hubSupersededHooks, { interactive: () => true, yes: async () => false });
    const unsure = await p.run([]);
    assert.equal(unsure.code, 0, unsure.err);
    assert.match(unsure.err, /nothing changed/);
    assert.deepEqual(p.seen(), [[other.code, false]]);
    assert.deepEqual(readdirSync(p.home).sort(), before);
  });

  it("doctor goes on saying that somebody has a backup, until there is a new certificate", async (t) => {
    const p = await place(t);
    p.restored("192.168.1.30");
    const found = async () =>
      (await hubMachineChecks("en", p.home, [])).filter((f) =>
        ["hub_superseded", "hub_not_running"].includes(f.code),
      );
    await assert.rejects(p.start(), WAITS);
    const [waits, ...more] = await found();
    // Its process is to be there while it waits: here it is not.
    assert.deepEqual(
      more.map((f) => f.code),
      ["hub_superseded"],
    );
    assert.equal(waits?.code, "hub_not_running");
    assert.match(more[0]?.message ?? "", /takes nothing until you answer/);
    disableHub(p.dir);
    await p.run(["--not-me"]);
    const [said] = await found();
    assert.match(said?.message ?? "", /you said it is not yours[\s\S]*batolin hub rekey/);
  });
});
