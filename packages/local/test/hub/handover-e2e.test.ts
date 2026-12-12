// #131's acceptance (5.11 "移交中枢"): a LAN hub handed over to another computer, and the devices
// keep sending and receiving. Two hubs: the old one started in this process (the rig's), the new
// one started by the target's local process as `hub accept` starts it (its real process). Three
// devices: julian's two (`box`, the administrator's, and `spare`) as their real cloud links
// (TLS, the certificate pinned, hub.moved followed), and maria's `other`, the target, a complete
// local process that takes the hub over through the local request hub.accept. The line and its
// seats are put into the old hub's store before (as the rig puts accounts and devices).
//
// One machine stands in for three: the new hub's LAN address is a loopback one other than
// 127.0.0.1 (::1, or 127.0.0.2 where there is no ::1), which only the address check given here
// in-process (LOOPBACK_TOO) takes; everything else is as it runs.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  certificateFingerprint,
  readCloudFile,
  writeCloudFile,
} from "../../src/cloud/cloud-file.ts";
import { CloudLink } from "../../src/cloud/cloud-link.ts";
import { signConfirmation } from "../../src/confirm-key.ts";
import { DEVICE_KEY_FILE } from "../../src/device-key.ts";
import { HUB_LOG, hubDir, hubStatus, stopHub } from "../../src/hub/lan/control.ts";
import { processAlive } from "../../src/local/lock.ts";
import { localParts } from "../../src/local/process.ts";
import { ProcessSnapshots } from "../../src/local/proctree.ts";
import { ulid } from "../../src/ulid.ts";
import { identity, inProcessWithStore, Sandbox } from "../helpers.ts";
import { hashOf, LOOPBACK_TOO, type Member, NETWORK, rig } from "./lan-rig.ts";

const VERSION = "0.0.0-test";

async function until(f: () => boolean, ms = 20_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return f();
}

/** Whether `address`:`port` can be listened on here now. */
async function bindable(address: string, port: number): Promise<boolean> {
  const s = createServer();
  const ok = await new Promise<boolean>((res) => {
    s.once("error", () => res(false));
    s.listen(port, address, () => res(true));
  });
  if (ok) await new Promise((res) => s.close(res));
  return ok;
}

/** A LAN address and a port for the new hub, both free here (the hub also takes 127.0.0.1). */
async function newHubPlace(): Promise<{ address: string; port: number }> {
  for (let i = 0; i < 20; i++) {
    const s = createServer();
    await new Promise<void>((res) => s.listen(0, "127.0.0.1", () => res()));
    const port = (s.address() as { port: number }).port;
    await new Promise((res) => s.close(res));
    for (const address of ["::1", "127.0.0.2"]) {
      if (await bindable(address, port)) return { address, port };
    }
  }
  throw new Error("no loopback address other than 127.0.0.1 to stand in for a LAN address");
}

/** A reply frame's result; throws with the frame when it is not ok. */
function ok(frame: Record<string, unknown>): Record<string, unknown> {
  assert.equal(frame["ok"], true, JSON.stringify(frame));
  return frame["result"] as Record<string, unknown>;
}

type Ask = (op: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** `m` confirms proposal `id` with its confirm key (5.11), over `ask` (results): the result. */
async function confirm(ask: Ask, m: Member, id: string): Promise<Record<string, unknown>> {
  const shown = await ask("proposal.show", { proposal_id: id });
  const { nonce } = (await ask("proposal.challenge", { proposal_id: id })) as { nonce: string };
  const signature = signConfirmation(
    m.key as NonNullable<Member["key"]>,
    "confirm",
    NETWORK,
    hashOf(shown["content"]),
    nonce,
  );
  return ask("proposal.confirm", { proposal_id: id, nonce, signature });
}

describe("a LAN hub handed over, the devices still sending and receiving (#131)", () => {
  // Fails if any of these breaks: the hand-over confirmed by both accounts and taken over through
  // hub.accept; the new hub started by it at epoch 2; julian's devices following the old hub's
  // hub.moved to the new hub's address, maria's (the target) to 127.0.0.1; all three connected
  // to the new hub; messages sent both ways before and after; and a message delivered but not
  // acked before the freeze delivered again by the new hub at its place in the queue (its
  // sequence number), once.
  it("handed over to maria's device; julian's two keep sending and receiving", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const { admin, spare, other } = r.members;
    const db = r.reopen();
    const julian = (
      db.prepare("SELECT user FROM devices WHERE id = ?").get(admin.device.id) as { user: string }
    ).user;
    // The line and a seat on each of julian's devices: box's `dev`, spare's `ops`.
    const cp = r.cloud.controlPlane;
    cp.createLine(julian, { name: "team", rules: '{"version": 1}' });
    cp.setDeviceLines(admin.device.id, ["team"]);
    cp.setDeviceLines(spare.device.id, ["team"]);
    cp.nameRegister(
      { device: admin.device.id, user: julian },
      { line: "team", kind: "seat", name: "dev" },
    );
    cp.nameRegister(
      { device: spare.device.id, user: julian },
      { line: "team", kind: "seat", name: "ops" },
    );

    /** A data directory with `m`'s device key and a cloud.json pinning the old hub. */
    const homeOf = (m: Member, name: string): Sandbox => {
      const sb = new Sandbox(t);
      const { kty, crv, x, y, d } = m.device.privateJwk as Record<string, string>;
      writeFileSync(join(sb.home, DEVICE_KEY_FILE), `${JSON.stringify({ kty, crv, x, y, d })}\n`, {
        mode: 0o600,
      });
      writeCloudFile(sb.home, {
        origin: r.origin,
        device_id: m.device.id,
        device_name: name,
        mode: "lan",
        certificate: r.hub.der.toString("base64url"),
        fingerprint: certificateFingerprint(r.hub.der),
        network_id: NETWORK,
        epoch: 1,
      });
      return sb;
    };
    const logs: string[] = [];
    /** One of julian's devices: its real cloud link; what the relay delivered to it. */
    const device = (m: Member, name: string) => {
      const sb = homeOf(m, name);
      const delivered: Record<string, unknown>[] = [];
      const link = new CloudLink({
        home: sb.home,
        version: VERSION,
        log: (l) => logs.push(`${name}: ${l}`),
        movedAddress: LOOPBACK_TOO,
        handlers: [
          {
            // The queue pushed from sync.ready on (5.10), on every connection.
            hello: async (_reply, port) => {
              await port.request("sync.ready");
            },
            event: (f) => {
              if (f["event"] !== "msg.deliver") return false;
              delivered.push(f);
              return true;
            },
          },
        ],
      });
      link.start();
      t.after(() => link.stop());
      const ask: Ask = async (op, params) => ok(await link.request(op, params));
      const file = () => {
        const f = readCloudFile(sb.home);
        return f.kind === "present" ? f.file : null;
      };
      return { link, delivered, ask, file, connected: () => link.status().state === "connected" };
    };
    const box = device(admin, "box");
    const sp = device(spare, "spare");
    assert.ok(await until(() => box.connected() && sp.connected()), logs.join("\n"));

    /** `from` sends to the other seat; delivered to `to` and acked there: the delivery. */
    const send = async (
      from: ReturnType<typeof device>,
      seat: { from: string; to: string },
      body: string,
    ) =>
      from.ask("msg.send", {
        envelope: {
          id: ulid(),
          line: "team",
          ts: new Date().toISOString(),
          subject: `seat.${seat.to}`,
          from: { kind: "seat", name: seat.from, instance: "1.1" },
          origin: "session",
          deliver: "now",
          reply_to: null,
          refs: [],
          body,
          sig: null,
        },
      });
    const bodyOf = (f: Record<string, unknown>) => (f["envelope"] as { body: string }).body;
    const received = async (to: ReturnType<typeof device>, body: string, ack = true) => {
      assert.ok(await until(() => to.delivered.some((f) => bodyOf(f) === body)), body);
      const f = to.delivered.find((d) => bodyOf(d) === body) as Record<string, unknown>;
      if (ack) await to.ask("msg.ack", { queue: f["queue"] });
      return f;
    };
    assert.deepEqual(await send(box, { from: "dev", to: "ops" }, "before, to ops"), {
      accepted: true,
    });
    await received(sp, "before, to ops");
    await send(sp, { from: "ops", to: "dev" }, "before, to dev");
    await received(box, "before, to dev");
    // Delivered to spare, never acked: the new hub must bring it again, at its place, once.
    await send(box, { from: "dev", to: "ops" }, "unacked");
    const unacked = await received(sp, "unacked", false);

    // maria's device, the target: a complete local process.
    const tsb = homeOf(other, "other");
    const local = inProcessWithStore(t, tsb, (store) => ({
      ...localParts(tsb.paths, store, () => {}, undefined, undefined, LOOPBACK_TOO),
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
    }));
    await local.start(identity(tsb.home));
    assert.ok(await until(() => local.cloud?.status().state === "connected"));
    // An operator's connection (a hello with no pid: nothing points at a host session, 4.2).
    const conn = await tsb.raw();
    t.after(() => conn.close());
    await conn.hello();
    const viaLocal: Ask = async (operation, params) =>
      ok(await conn.request("cloud.control", { operation, params }));

    // The hand-over: julian (the administrator) proposes and confirms, maria confirms.
    const iat = Math.floor(Date.now() / 1000);
    const proposal = await admin.device.submission({
      kind: "hub.handover",
      params: { device: other.device.id },
      aud: `lan:${NETWORK}`,
      iat,
      exp: iat + 15 * 60,
      jti: randomBytes(16).toString("base64url"),
    });
    const id = (await box.ask("proposal.submit", { proposal }))["proposal_id"] as string;
    assert.deepEqual(await confirm(box.ask, admin, id), { state: "pending" });
    assert.deepEqual(await confirm(viaLocal, other, id), { state: "confirmed" });

    // hub accept's request, on maria's local process.
    const place = await newHubPlace();
    // Written as RawConn.request writes it, its answer waited for longer (the transfer, the start).
    conn.write(
      `${JSON.stringify({
        id: "accept",
        op: "hub.accept",
        proposal_id: id,
        listen: {
          address: place.address,
          explicit: true,
          interface: null,
          network: null,
          gateway: null,
        },
        port: place.port,
      })}\n`,
    );
    const accepted = ok(await conn.next((f) => f["id"] === "accept" && "ok" in f, 60_000)) as {
      address: string;
      fingerprint: string;
      epoch: number;
      pid: number;
    };
    const newDir = hubDir(tsb.home);
    t.after(async () => {
      if (processAlive(accepted.pid)) await stopHub(newDir);
      if (processAlive(accepted.pid)) process.kill(accepted.pid, "SIGKILL");
    });
    const lan = place.address.includes(":") ? `[${place.address}]` : place.address;
    assert.deepEqual([accepted.address, accepted.epoch], [`https://${lan}:${place.port}`, 2]);

    // Every device on the new hub: julian's at its address, maria's at 127.0.0.1.
    const onNew = (f: ReturnType<typeof box.file>, origin: string) =>
      f?.epoch === 2 && f.origin === origin && f.fingerprint === accepted.fingerprint;
    const target = () => {
      const f = readCloudFile(tsb.home);
      return f.kind === "present" ? f.file : null;
    };
    assert.ok(
      await until(
        () =>
          onNew(box.file(), accepted.address) &&
          onNew(sp.file(), accepted.address) &&
          onNew(target(), `https://127.0.0.1:${place.port}`) &&
          box.connected() &&
          sp.connected() &&
          local.cloud?.status().state === "connected",
        30_000,
      ),
      `${logs.join("\n")}\nthe new hub's log:\n${(() => {
        try {
          return readFileSync(join(newDir, HUB_LOG), "utf8");
        } catch {
          return "(none)";
        }
      })()}`,
    );
    assert.equal((await hubStatus(newDir))?.online_devices, 3);

    // The unacked message: again from the new hub, at the same place in the queue, once.
    assert.ok(await until(() => sp.delivered.filter((f) => bodyOf(f) === "unacked").length >= 2));
    await new Promise((res) => setTimeout(res, 300));
    const again = sp.delivered.filter((f) => bodyOf(f) === "unacked");
    assert.equal(again.length, 2, "delivered once before the hand-over, once after");
    // Its place: the same sequence number. The queue's id is the new relay's (5.10: made anew
    // at every start of a relay; the device then aligns from the start, nothing acked is lost).
    const after = again[1] as Record<string, unknown>;
    const seqOf = (f: Record<string, unknown>) => (f["queue"] as { seq: number }).seq;
    assert.equal(seqOf(after), seqOf(unacked));
    assert.deepEqual(
      (after["envelope"] as { id: string }).id,
      (unacked["envelope"] as { id: string }).id,
    );
    await sp.ask("msg.ack", { queue: after["queue"] });

    // And on: both ways, on the new hub.
    await send(box, { from: "dev", to: "ops" }, "after, to ops");
    await received(sp, "after, to ops");
    await send(sp, { from: "ops", to: "dev" }, "after, to dev");
    await received(box, "after, to dev");
    assert.equal(sp.delivered.filter((f) => bodyOf(f) === "after, to ops").length, 1);
    assert.equal(box.delivered.filter((f) => bodyOf(f) === "after, to dev").length, 1);
  });
});
