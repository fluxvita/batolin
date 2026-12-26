import assert from "node:assert/strict";
import { createServer as httpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { cloudAddress } from "../../src/cloud/address.ts";
import { withdrawalSaid, withdrawDevice } from "../../src/cloud/lan-join.ts";
import { type DeviceKey, deviceKey } from "../../src/device-key.ts";
import { fingerprintOf, makeCertificate, pemOf } from "../../src/hub/lan/certificate.ts";
import { type MovedContent, signMoved } from "../../src/hub/lan/moved.ts";
import { completeUpgrade, type WebSocketConnection } from "../../src/websocket.ts";
import { Sandbox } from "../helpers.ts";
import { LOOPBACK_TOO, NETWORK } from "./lan-rig.ts";

// device.withdraw through a hub handing over (5.11): hub_moving tried again with 5.10's backoff,
// up to 30 minutes; a hub.moved checked against the certificate the join saw and followed, a
// token got from the new hub (the old one's tokens are not handed over) and the device withdrawn
// there; at most two followed; a refusal not tried again; a second interruption stops it.
// Against hubs made here: TLS with their own certificate, each taking only its own token, their
// device connection answering as a script says.

type Answer = "ok" | "moving" | "not_allowed" | "close";
type Cert = ReturnType<typeof makeCertificate>;

interface Hub {
  cert: Cert;
  origin: string;
  pin: { certificate: string; fingerprint: string };
  /** The tokens each device connection came with. */
  tokens: string[];
  withdrawals: number;
  renewals: number;
}

/**
 * A hub at 127.0.0.1 with `cert` (a new one if none), taking only `token`: hello answered, or
 * `moved` sent as a hub.moved in its place; each device.withdraw answered as `answers` says in
 * turn (the last one repeating). Its token endpoint renews with `token` for `key`.
 */
async function hub(
  t: TestContext,
  o: {
    token: string;
    key?: DeviceKey;
    answers?: Answer[];
    moved?: unknown;
    cert?: Cert;
    /** Its token endpoint refusing a renewal (invalid_grant). */
    refuseRenewal?: boolean;
  },
): Promise<Hub> {
  const cert = o.cert ?? makeCertificate("hub");
  const h = { tokens: [] as string[], withdrawals: 0, renewals: 0 };
  const server = httpsServer({ cert: pemOf(cert.der), key: cert.keyPem }, (_req, res) => {
    h.renewals++;
    res.setHeader("content-type", "application/json");
    if (o.refuseRenewal === true) {
      res.statusCode = 400;
      res.end(
        JSON.stringify({ error: "invalid_grant", error_description: "not this hub's device" }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        access_token: o.token,
        token_type: "DPoP",
        expires_in: 300,
        device_id: o.key?.thumbprint,
      }),
    );
  });
  const conns: WebSocketConnection[] = [];
  server.on("upgrade", (req, socket, head) => {
    const token = String(req.headers.authorization ?? "").replace(/^DPoP /, "");
    h.tokens.push(token);
    if (token !== o.token) {
      // Not this hub's token: refused, as a hub refuses one it did not issue.
      socket.end("HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n");
      return;
    }
    let conn: WebSocketConnection | null = null;
    conn = completeUpgrade(req, socket, {
      handlers: {
        message: (text) => {
          const f = JSON.parse(text) as Record<string, unknown>;
          if (f["op"] === "hello") {
            conn?.send(
              JSON.stringify(
                o.moved === undefined
                  ? { id: null, ok: true }
                  : { id: null, event: "hub.moved", moved: o.moved },
              ),
            );
          } else if (f["op"] === "device.withdraw") {
            h.withdrawals++;
            const answers = o.answers ?? ["ok"];
            const a = answers[Math.min(h.withdrawals - 1, answers.length - 1)] as Answer;
            if (a === "close") {
              conn?.close();
              return;
            }
            conn?.send(
              JSON.stringify(
                a === "ok"
                  ? { id: "w", ok: true, result: {} }
                  : {
                      id: "w",
                      ok: false,
                      error: {
                        code: a === "moving" ? "hub_moving" : a,
                        message: "this is the administrator's last device",
                      },
                    },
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
  return Object.assign(h, {
    cert,
    origin: `https://127.0.0.1:${port}`,
    pin: { certificate: cert.der.toString("base64url"), fingerprint: fingerprintOf(cert.der) },
  });
}

/** A hub.moved to `to` (at `epoch`), signed with `keyPem`. */
function movedTo(to: { origin: string; cert: Cert }, keyPem: string, epoch = 2) {
  const now = Math.floor(Date.now() / 1000);
  const content: MovedContent = {
    v: 1,
    network_id: NETWORK,
    epoch,
    address: to.origin,
    fingerprint: fingerprintOf(to.cert.der),
    certificate: to.cert.der.toString("base64url"),
    at: now,
    exp: now + 3600,
  };
  return signMoved(keyPem, content);
}

/** A clock moved on by each wait, the waits and what was said recorded. */
function clock() {
  // From now: a hub.moved's times are real ones.
  let at = Date.now();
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

const base = { networkId: NETWORK, epoch: 1, addressCheck: LOOPBACK_TOO };

describe("device.withdraw through a hand-over (5.11)", () => {
  // Fails if hub_moving is taken for a failure (given up at once), or not waited for with 5.10's
  // backoff (doubling from a second), or the person is not told what it waits for, until when,
  // and what stopping means.
  it("hub_moving: tried again with backoff until it is taken", async (t) => {
    const key = deviceKey(new Sandbox(t).home);
    const h = await hub(t, { token: "old", answers: ["moving", "moving", "ok"] });
    const c = clock();
    const w = await withdrawDevice(cloudAddress(h.origin), key, "old", h.pin, {
      language: "en",
      ...base,
      now: c.now,
      sleep: c.sleep,
      waiting: c.waiting,
    });
    assert.deepEqual(w, { kind: "withdrawn" });
    assert.equal(h.withdrawals, 3);
    assert.deepEqual(c.waits, [1_000, 2_000]);
    assert.equal(c.said.length, 2);
    assert.match(c.said[0] as string, /handing over.*until \d\d:\d\d at most; stopping now/);
  });

  // Fails if the hub ending the connection after its hello's answer is taken for done, or not
  // tried again.
  it("the connection ended after hello: not done, tried again", async (t) => {
    const key = deviceKey(new Sandbox(t).home);
    const h = await hub(t, { token: "old", answers: ["close", "ok"] });
    const c = clock();
    const w = await withdrawDevice(cloudAddress(h.origin), key, "old", h.pin, {
      language: "en",
      ...base,
      now: c.now,
      sleep: c.sleep,
    });
    assert.deepEqual(w, { kind: "withdrawn" });
    assert.equal(h.withdrawals, 2, "tried again");
    const gone = await hub(t, { token: "old", answers: ["close"] });
    const d = clock();
    const not = await withdrawDevice(cloudAddress(gone.origin), key, "old", gone.pin, {
      language: "en",
      ...base,
      now: d.now,
      sleep: d.sleep,
      deadlineMs: 5_000,
    });
    assert.deepEqual(not, { kind: "not_done", stopped: false });
  });

  // Fails if a checked hub.moved is followed with the old hub's token (the new hub does not have
  // it) rather than one the new hub renews, pinned to its certificate; or the device is not
  // withdrawn there.
  it("hub.moved: a token of the new hub's, then withdrawn there", async (t) => {
    const key = deviceKey(new Sandbox(t).home);
    const next = await hub(t, { token: "new", key, answers: ["ok"] });
    const oldCert = makeCertificate("old-hub");
    const old = await hub(t, { token: "old", cert: oldCert, moved: movedTo(next, oldCert.keyPem) });
    const c = clock();
    const w = await withdrawDevice(cloudAddress(old.origin), key, "old", old.pin, {
      language: "en",
      ...base,
      now: c.now,
      sleep: c.sleep,
      deadlineMs: 1_500,
    });
    assert.deepEqual(w, { kind: "withdrawn" });
    assert.equal(next.renewals, 1, "renewed on the new hub");
    assert.deepEqual(next.tokens, ["new"], "only its own token shown it");
    assert.equal(next.withdrawals, 1);
  });

  // Fails if a hub.moved not to be followed is: signed by another key, or not of a later epoch
  // (the same, or earlier); the new hub then never reached.
  it("a hub.moved not checked: not followed", async (t) => {
    const key = deviceKey(new Sandbox(t).home);
    const next = await hub(t, { token: "new", key, answers: ["ok"] });
    const oldCert = makeCertificate("old-hub");
    for (const [what, moved] of [
      ["another key", movedTo(next, makeCertificate("x").keyPem)],
      ["the same epoch", movedTo(next, oldCert.keyPem, 1)],
      ["an earlier epoch", movedTo(next, oldCert.keyPem, 0)],
    ] as const) {
      const old = await hub(t, { token: "old", cert: oldCert, moved });
      const w = await withdrawDevice(cloudAddress(old.origin), key, "old", old.pin, {
        language: "en",
        ...base,
        deadlineMs: 0,
      });
      assert.deepEqual(w, { kind: "not_done", stopped: false }, what);
    }
    assert.equal(next.renewals + next.tokens.length, 0, "the new hub never reached");
  });

  // Fails if hub.moved after hub.moved is followed past two (a trusted hub signing one after
  // another would hold the 30 minutes off).
  it("two hub.moved at most", async (t) => {
    const key = deviceKey(new Sandbox(t).home);
    const [c1, c2, c3] = [
      makeCertificate("first"),
      makeCertificate("second"),
      makeCertificate("third"),
    ];
    const last = await hub(t, { token: "t4", key, answers: ["ok"] });
    const third = await hub(t, { token: "t3", key, cert: c3, moved: movedTo(last, c3.keyPem, 4) });
    const second = await hub(t, {
      token: "t2",
      key,
      cert: c2,
      moved: movedTo(third, c2.keyPem, 3),
    });
    const first = await hub(t, { token: "t1", cert: c1, moved: movedTo(second, c1.keyPem, 2) });
    // A clock that moves only when it waits: the deadline is not what stops the third.
    const c = clock();
    const w = await withdrawDevice(cloudAddress(first.origin), key, "t1", first.pin, {
      language: "en",
      ...base,
      now: c.now,
      sleep: c.sleep,
      deadlineMs: 1_500,
    });
    assert.deepEqual(w, { kind: "not_done", stopped: false });
    assert.equal(third.withdrawals + third.tokens.length > 0, true, "the second followed");
    assert.equal(last.renewals + last.tokens.length, 0, "the third not followed");
  });

  // Fails if a refusal is tried again or said without its code and message; or hub_moving goes
  // on past the deadline, with waits past a minute; or a stop does not end the tries.
  it("refused: at once; moving for good: the deadline; stopped: at once", async (t) => {
    const key = deviceKey(new Sandbox(t).home);
    const r = await hub(t, { token: "old", answers: ["not_allowed"] });
    const c = clock();
    const refused = await withdrawDevice(cloudAddress(r.origin), key, "old", r.pin, {
      language: "en",
      ...base,
      now: c.now,
      sleep: c.sleep,
    });
    assert.deepEqual(refused, {
      kind: "refused",
      code: "not_allowed",
      message: "this is the administrator's last device",
    });
    assert.deepEqual(c.waits, []);
    const m = await hub(t, { token: "old", answers: ["moving"] });
    const d = clock();
    const given = await withdrawDevice(cloudAddress(m.origin), key, "old", m.pin, {
      language: "en",
      ...base,
      now: d.now,
      sleep: d.sleep,
      deadlineMs: 30 * 60_000,
    });
    assert.deepEqual(given, { kind: "not_done", stopped: false });
    assert.ok(Math.max(...d.waits) <= 60_000, "waits up to a minute");
    assert.ok(d.waits.reduce((a, b) => a + b, 0) <= 30 * 60_000, "within the deadline");
    assert.ok(d.waits.length > 10, "tried again all the while");
    const stop = new AbortController();
    const s = await hub(t, { token: "old", answers: ["moving"] });
    const stopped = await withdrawDevice(cloudAddress(s.origin), key, "old", s.pin, {
      language: "en",
      ...base,
      stop: stop.signal,
      sleep: async (_ms, signal) => {
        stop.abort();
        if (signal.aborted) throw new Error("stopped");
      },
    });
    assert.deepEqual(stopped, { kind: "not_done", stopped: true });
    assert.equal(s.withdrawals, 1, "not tried again");
  });
});

describe("what is said of a withdrawal (5.11)", () => {
  // Fails if a refusal is said without its code, a not_allowed one (the administrator's last
  // device) sends the person to revoke it from another device (refused alike), or one not done
  // (stopped, or the deadline) does not say the device is still valid and how to revoke it.
  it("done; refused with its code; not_allowed as it is; not done", () => {
    assert.match(
      withdrawalSaid("x", { kind: "withdrawn" }, "en"),
      /withdrew itself, nothing was written/,
    );
    const other = withdrawalSaid("x", { kind: "refused", code: "bad_request", message: "" }, "en");
    assert.match(
      other,
      /still valid on the hub \(the hub refused: bad_request\); .*batolin device revoke/,
    );
    const last = withdrawalSaid(
      "x",
      {
        kind: "refused",
        code: "not_allowed",
        message: "this is the administrator's last device",
      },
      "en",
    );
    assert.match(last, /the hub refused: not_allowed, this is the administrator's last device/);
    assert.doesNotMatch(last, /device revoke/);
    // The same in Chinese: still valid, and no advice that would be refused as well.
    const chinese = (w: Parameters<typeof withdrawalSaid>[1]) => withdrawalSaid("x", w, "zh");
    const none = chinese({ kind: "refused", code: "not_allowed", message: "last" });
    assert.match(none, /在中枢上仍然有效：.*（中枢拒绝：not_allowed，last）$/);
    assert.doesNotMatch(none, /吊销/);
    for (const w of [
      { kind: "refused", code: "bad_request", message: "" },
      { kind: "not_done", stopped: true },
      { kind: "not_done", stopped: false },
    ] as const) {
      assert.match(chinese(w), /在中枢上仍然有效：.*吊销它：batolin device revoke$/);
    }
    assert.match(chinese({ kind: "withdrawn" }), /已经自己退出，什么都没有写下/);
    for (const stopped of [true, false]) {
      const said = withdrawalSaid("x", { kind: "not_done", stopped }, "en");
      assert.match(said, /still valid on the hub .*batolin device revoke/);
      assert.match(said, stopped ? /\(stopped\)/ : /did not take it in time/);
    }
  });
});

describe("device.withdraw: a renewal refused, a stop between tries (5.11)", () => {
  // Fails if a new hub that refuses to renew the token (the device not its) is waited on for the
  // whole deadline instead of said as a refusal.
  it("the new hub refuses the renewal: refused, its code", async (t) => {
    const key = deviceKey(new Sandbox(t).home);
    const next = await hub(t, { token: "new", key, refuseRenewal: true });
    const oldCert = makeCertificate("old-hub");
    const old = await hub(t, { token: "old", cert: oldCert, moved: movedTo(next, oldCert.keyPem) });
    const c = clock();
    const w = await withdrawDevice(cloudAddress(old.origin), key, "old", old.pin, {
      language: "en",
      ...base,
      now: c.now,
      sleep: c.sleep,
    });
    assert.equal(w.kind, "refused");
    assert.equal(w.kind === "refused" && w.code, "invalid_grant");
    assert.deepEqual(c.waits, [], "not waited on");
  });

  // Fails if a stop that comes while it waits, the wait ending as it would, is not seen before
  // the next try.
  it("stopped while waiting, the wait ending: not tried again", async (t) => {
    const key = deviceKey(new Sandbox(t).home);
    const stop = new AbortController();
    const s = await hub(t, { token: "old", answers: ["moving"] });
    const c = clock();
    const w = await withdrawDevice(cloudAddress(s.origin), key, "old", s.pin, {
      language: "en",
      ...base,
      now: c.now,
      deadlineMs: 10_000,
      stop: stop.signal,
      sleep: async (ms) => {
        await c.sleep(ms);
        stop.abort();
      },
    });
    assert.deepEqual(w, { kind: "not_done", stopped: true });
    assert.equal(s.withdrawals, 1);
  });
});
