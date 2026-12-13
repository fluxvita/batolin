import assert from "node:assert/strict";
import { createServer as httpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { cloudAddress } from "../../src/cloud/address.ts";
import { withdrawDevice } from "../../src/cloud/lan-join.ts";
import { deviceKey } from "../../src/device-key.ts";
import { fingerprintOf, makeCertificate, pemOf } from "../../src/hub/lan/certificate.ts";
import { signMoved } from "../../src/hub/lan/moved.ts";
import { completeUpgrade, type WebSocketConnection } from "../../src/websocket.ts";
import { Sandbox } from "../helpers.ts";
import { LOOPBACK_TOO, NETWORK } from "./lan-rig.ts";

// device.withdraw through a hub handing over (5.11): hub_moving tried again with 5.10's backoff,
// up to 30 minutes; a hub.moved checked against the certificate the join saw and followed, the
// device withdrawing itself on the new hub; a refusal not tried again. Against hubs made here:
// TLS with their own certificate, their device connection answering as a script says.

type Answer = "ok" | "moving" | "not_allowed";

/**
 * A hub at 127.0.0.1: hello answered; each device.withdraw answered as `answers` says in turn
 * (the last one repeating).
 */
async function hub(t: TestContext, o: { answers?: Answer[] } = {}) {
  const cert = makeCertificate("hub");
  const withdrawals: number[] = [];
  const server = httpsServer({ cert: pemOf(cert.der), key: cert.keyPem }, () => {});
  const conns: WebSocketConnection[] = [];
  server.on("upgrade", (req, socket, head) => {
    let conn: WebSocketConnection | null = null;
    conn = completeUpgrade(req, socket, {
      handlers: {
        message: (text) => {
          const f = JSON.parse(text) as Record<string, unknown>;
          if (f["op"] === "hello") {
            conn?.send(JSON.stringify({ id: null, ok: true }));
          } else if (f["op"] === "device.withdraw") {
            withdrawals.push(Date.now());
            const answers = o.answers ?? ["ok"];
            const a = answers[Math.min(withdrawals.length - 1, answers.length - 1)] as Answer;
            conn?.send(
              JSON.stringify(
                a === "ok"
                  ? { id: "w", ok: true, result: {} }
                  : { id: "w", ok: false, error: { code: a === "moving" ? "hub_moving" : a } },
              ),
            );
          }
        },
        ping: () => {},
        close: () => {},
      },
    });
    if (conn !== null) {
      conns.push(conn);
      conn.start(head);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  t.after(() => {
    for (const c of conns) c.close();
    server.closeAllConnections();
    server.close();
  });
  const port = (server.address() as AddressInfo).port;
  return {
    cert,
    origin: `https://127.0.0.1:${port}`,
    pin: { certificate: cert.der.toString("base64url"), fingerprint: fingerprintOf(cert.der) },
    withdrawals,
  };
}

/** A clock moved on by each wait, the waits and what was said recorded. */
function clock() {
  let at = 1_800_000_000_000;
  const waits: number[] = [];
  const said: string[] = [];
  return {
    now: () => at,
    sleep: async (ms: number) => {
      waits.push(ms);
      at += ms;
    },
    waiting: (why: string) => said.push(why),
    waits,
    said,
  };
}

describe("device.withdraw through a hand-over (5.11)", () => {
  // Fails if hub_moving is taken for a failure (given up at once), or not waited for with 5.10's
  // backoff (doubling from a second), or the person is not told what it waits for.
  it("hub_moving: tried again with backoff until it is taken", async (t) => {
    const h = await hub(t, { answers: ["moving", "moving", "ok"] });
    const c = clock();
    const ok = await withdrawDevice(
      cloudAddress(h.origin),
      deviceKey(new Sandbox(t).home),
      "tok",
      h.pin,
      {
        networkId: NETWORK,
        epoch: 1,
        now: c.now,
        sleep: c.sleep,
        waiting: c.waiting,
      },
    );
    assert.equal(ok, true);
    assert.equal(h.withdrawals.length, 3);
    assert.deepEqual(c.waits, [1_000, 2_000]);
    assert.equal(c.said.length, 2);
    assert.match(c.said[0] as string, /handing over/);
  });

  // Fails if a hub.moved signed by the certificate the join saw is not followed, the device not
  // withdrawing itself on the new hub (held to the new certificate); or one signed by another key
  // is followed (the new hub never asked).
  it("hub.moved: checked, followed, withdrawn on the new hub; another's: not", async (t) => {
    const next = await hub(t, { answers: ["ok"] });
    const signedBy = (keyPem: string) =>
      signMoved(keyPem, {
        v: 1,
        network_id: NETWORK,
        epoch: 2,
        address: next.origin,
        fingerprint: fingerprintOf(next.cert.der),
        certificate: next.cert.der.toString("base64url"),
        at: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
    // The certificate the join saw: its key signs the hub.moved.
    const oldCert = makeCertificate("old-hub");
    const before = await hubWithMoved(t, oldCert, signedBy(oldCert.keyPem));
    const ok = await withdrawDevice(
      cloudAddress(before.origin),
      deviceKey(new Sandbox(t).home),
      "tok",
      before.pin,
      { networkId: NETWORK, epoch: 1, addressCheck: LOOPBACK_TOO, deadlineMs: 0 },
    );
    assert.equal(ok, true, "withdrawn on the new hub");
    assert.equal(next.withdrawals.length, 1);
    // Signed by another key than the certificate's: not followed.
    const forged = await hubWithMoved(t, oldCert, signedBy(makeCertificate("x").keyPem));
    const no = await withdrawDevice(
      cloudAddress(forged.origin),
      deviceKey(new Sandbox(t).home),
      "tok",
      forged.pin,
      { networkId: NETWORK, epoch: 1, addressCheck: LOOPBACK_TOO, deadlineMs: 0 },
    );
    assert.equal(no, false);
    assert.equal(next.withdrawals.length, 1, "the new hub not asked again");
  });

  // Fails if a refusal (not_allowed) is tried again, or hub_moving goes on past the deadline or
  // with waits past a minute.
  it("refused: at once; moving for good: given up at the deadline", async (t) => {
    const r = await hub(t, { answers: ["not_allowed"] });
    const c = clock();
    const refused = await withdrawDevice(
      cloudAddress(r.origin),
      deviceKey(new Sandbox(t).home),
      "tok",
      r.pin,
      {
        networkId: NETWORK,
        epoch: 1,
        now: c.now,
        sleep: c.sleep,
      },
    );
    assert.equal(refused, false);
    assert.deepEqual(c.waits, []);
    const m = await hub(t, { answers: ["moving"] });
    const d = clock();
    const given = await withdrawDevice(
      cloudAddress(m.origin),
      deviceKey(new Sandbox(t).home),
      "tok",
      m.pin,
      {
        networkId: NETWORK,
        epoch: 1,
        now: d.now,
        sleep: d.sleep,
        deadlineMs: 30 * 60_000,
      },
    );
    assert.equal(given, false);
    assert.ok(Math.max(...d.waits) <= 60_000, "waits up to a minute");
    assert.ok(d.waits.reduce((a, b) => a + b, 0) <= 30 * 60_000, "within the deadline");
    assert.ok(d.waits.length > 10, "tried again all the while");
  });
});

/** A hub with `cert` that sends `moved` as a hub.moved before answering the hello. */
async function hubWithMoved(
  t: TestContext,
  cert: ReturnType<typeof makeCertificate>,
  moved: unknown,
) {
  const server = httpsServer({ cert: pemOf(cert.der), key: cert.keyPem }, () => {});
  const conns: WebSocketConnection[] = [];
  server.on("upgrade", (req, socket, head) => {
    let conn: WebSocketConnection | null = null;
    conn = completeUpgrade(req, socket, {
      handlers: {
        message: (text) => {
          const f = JSON.parse(text) as Record<string, unknown>;
          if (f["op"] === "hello") {
            conn?.send(JSON.stringify({ id: null, event: "hub.moved", moved }));
          }
        },
        ping: () => {},
        close: () => {},
      },
    });
    if (conn !== null) {
      conns.push(conn);
      conn.start(head);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  t.after(() => {
    for (const c of conns) c.close();
    server.closeAllConnections();
    server.close();
  });
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `https://127.0.0.1:${port}`,
    pin: { certificate: cert.der.toString("base64url"), fingerprint: fingerprintOf(cert.der) },
  };
}
