// A hub coming back to this machine whose hand-over does not come about (5.11 "移回来", step 2):
// the hub handed over from here is where it was again, whole, and started, so that it goes on
// telling devices where the network went. The hub that hands over is the rig's, in this process,
// its connection stood in for; no other hub is run (start and stop are stand-ins).

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { certificateFingerprint, writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { prepareHome } from "../../src/home.ts";
import { readAcceptRecord, writeAcceptRecord } from "../../src/hub/lan/accept-record.ts";
import { enableHub, hubDir } from "../../src/hub/lan/control.ts";
import { handedOverHub, isSetAside, setAside } from "../../src/hub/lan/hand-back.ts";
import { initHub, readHub } from "../../src/hub/lan/hub-data.ts";
import { MOVED_S } from "../../src/hub/lan/moved.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import {
  type AcceptOptions,
  abandonHandover,
  acceptCheck,
  acceptHandover,
  type HubPort,
  keepSettled,
} from "../../src/local/hub-accept.ts";
import { LOOPBACK_TOO } from "./lan-rig.ts";
import { freePort } from "./ports.ts";

const NET = "KioqKioqKioqKioqKioqKg";
const ID = "A".repeat(22);
const LISTEN = {
  address: "127.0.0.1",
  explicit: true,
  interface: null,
  network: null,
  gateway: null,
};

/** A machine whose hub was handed over (to a hub at epoch 2), its own device a member there. */
async function handedOver(t: TestContext, network = NET) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "bl-back-")));
  chmodSync(top, 0o700);
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const home = prepareHome(join(top, "home"), undefined, { socket: false }).path;
  const other = join(top, "other");
  mkdirSync(other, { mode: 0o700 });
  const current = initHub(other, { networkId: NET, port: 7443, listen: LISTEN });
  writeCloudFile(home, {
    origin: "https://192.0.2.9:7443",
    device_id: "D".repeat(43),
    device_name: "box",
    mode: "lan",
    certificate: current.der.toString("base64url"),
    fingerprint: certificateFingerprint(current.der),
    network_id: NET,
    epoch: 2,
  });
  const dir = prepareHome(hubDir(home), undefined, { socket: false }).path;
  const port = await freePort("127.0.0.1");
  const old = initHub(dir, { networkId: network, port, listen: LISTEN });
  enableHub(dir);
  const at = Math.floor(Date.now() / 1000);
  const content = Buffer.from(JSON.stringify({ epoch: 2, at })).toString("base64url");
  const { control, relay } = openLanStores(dir);
  control
    .prepare(
      `INSERT INTO lan_handovers (proposal_id, target_device, target_user, state, staged_at,
         started_at, moved_content, moved_signature, exp)
       VALUES ('p', 'd', 'u', 'moved', 1, 1, ?, 's', ?)`,
    )
    .run(content, at + MOVED_S);
  relay.close();
  control.close();
  const started: string[] = [];
  /** How the old hub was at its start again: its own files, handed over. */
  const spawn = async () => {
    started.push(readHub(dir)?.file.certificate.fingerprint ?? "none");
    return { ok: true as const, pid: 4242 };
  };
  const asBefore = (what: string) => {
    assert.equal(isSetAside(home), false, what);
    assert.equal(readHub(dir)?.file.certificate.fingerprint, old.file.certificate.fingerprint);
    assert.equal(handedOverHub(dir)?.epoch, 2, what);
    assert.equal(readAcceptRecord(dir), null, what);
    assert.deepEqual(started, [old.file.certificate.fingerprint], `${what}: started again`);
  };
  const aside = (h: string) => setAside(h, async () => ({ state: "not_running" }));
  const o = (hub: HubPort): AcceptOptions => ({
    home,
    hub,
    spawn,
    setAside: aside,
    addressCheck: LOOPBACK_TOO,
  });
  return { home, dir, port, old, started, asBefore, aside, spawn, o };
}

const offline = () => Promise.reject(new ProtocolError("offline", "the connection went"));
const gone: HubPort = { request: offline, openStream: offline };

describe("a hub coming back whose hand-over does not come about (5.11)", () => {
  // Fails if this machine's own handed-over hub keeps the network from coming back; or if one of
  // another network does not, by its name.
  it("taken as one to come back; another network's: refused, which one said", async (t) => {
    const m = await handedOver(t);
    assert.equal(acceptCheck(m.home, ID), null);
    const other = "MTExMTExMTExMTExMTExMQ";
    const n = await handedOver(t, other);
    assert.throws(
      () => acceptCheck(n.home, ID),
      (e: unknown) =>
        e instanceof ProtocolError &&
        e.code === "not_allowed" &&
        e.message.includes(other) &&
        e.message.includes("batolin hub remove"),
    );
  });

  // Fails if, the transfer broken, the old hub is not whole in its place and started.
  it("the transfer breaks: the old hub back, started", async (t) => {
    const m = await handedOver(t);
    await assert.rejects(acceptHandover(m.o(gone), ID, LISTEN, m.port), /the connection went/);
    m.asBefore("broken");
  });

  // Fails if a port something else has, found once the old hub is out of the way, leaves it there.
  it("the port taken by something else: the old hub back, started", async (t) => {
    const m = await handedOver(t);
    const other = createServer();
    await new Promise<void>((r) => other.listen(m.port, "127.0.0.1", r));
    t.after(() => other.close());
    await assert.rejects(
      acceptHandover(m.o(gone), ID, LISTEN, m.port),
      (e: unknown) => e instanceof ProtocolError && /cannot be listened on/.test(e.message),
    );
    m.asBefore("taken");
  });

  // Fails if the look at a hub set aside, now and then, puts it back under a hand-over that runs.
  it("looked at while a hub.accept runs: left to it", async (t) => {
    const m = await handedOver(t);
    const backs: string[] = [];
    let end = () => {};
    t.after(() => end());
    const slow = async (h: string) => {
      await m.aside(h);
      end = keepSettled(h, { log: () => {}, back: () => backs.push("back"), everyMs: 2 });
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(isSetAside(h), true, "still aside");
      end();
    };
    await assert.rejects(
      acceptHandover({ ...m.o(gone), setAside: slow }, ID, LISTEN, m.port),
      /the connection went/,
    );
    assert.deepEqual(backs, []);
    m.asBefore("after it");
  });

  // Fails if the hand-over is begun though the old hub did not stop.
  it("the old hub does not stop: nothing done", async (t) => {
    const m = await handedOver(t);
    const stuck = () => Promise.reject(new Error("the hub handed over from here did not stop"));
    await assert.rejects(
      acceptHandover({ ...m.o(gone), setAside: stuck }, ID, LISTEN, m.port),
      /did not stop: nothing was handed over/,
    );
    assert.equal(handedOverHub(m.dir)?.epoch, 2);
    assert.deepEqual([existsSync(join(m.dir, "handover.json")), m.started], [false, []]);
  });

  // Fails if a hand-over given up, or one the current hub says failed, does not bring it back; or
  // if one still open does.
  it("given up: back; while the current hub waits: not yet", async (t) => {
    const m = await handedOver(t);
    await m.aside(m.home);
    prepareHome(m.dir, undefined, { socket: false });
    const hub = initHub(m.dir, { networkId: NET, port: m.port, listen: LISTEN });
    writeAcceptRecord(m.dir, {
      v: 1,
      proposal_id: ID,
      stage: "committing",
      address: `https://127.0.0.1:${m.port}`,
      fingerprint: hub.file.certificate.fingerprint,
      port: m.port,
      old_certificate: hub.der.toString("base64url"),
      old_epoch: 2,
    });
    const says = (state: string, reason: string | null): HubPort => ({
      openStream: offline,
      request: async () => ({
        ok: true,
        result: { proposal_id: ID, kind: "hub.handover", state, reason },
      }),
    });
    const give = (hub: HubPort) =>
      abandonHandover({ home: m.home, hub, spawn: m.spawn }, undefined, false);
    await assert.rejects(give(says("confirmed", null)), /still waiting for this commit/);
    assert.equal(isSetAside(m.home), true);
    assert.deepEqual(m.started, []);
    assert.equal((await give(says("failed", "transfer_failed"))).stage, "committing");
    m.asBefore("given up");
  });
});
