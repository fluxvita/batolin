import assert from "node:assert/strict";
import { createHash, type KeyObject } from "node:crypto";
import { createServer as httpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { cloudAddress } from "../../src/cloud/address.ts";
import { readCloudFile, writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { joinLan, type LanJoinError, withdrawDevice } from "../../src/cloud/lan-join.ts";
import { createConfirmKey, signConfirmation } from "../../src/confirm-key.ts";
import { deviceKey } from "../../src/device-key.ts";
import { thumbprint } from "../../src/hub/jws.ts";
import { fingerprintOf, makeCertificate, pemOf } from "../../src/hub/lan/certificate.ts";
import { currentConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import { joinCheckCode } from "../../src/hub/lan/join-check-code.ts";
import { Sandbox } from "../helpers.ts";
import { type Channel, hashOf, NETWORK, result, rig } from "./lan-rig.ts";

// The device's side of joining a LAN hub (5.11 "设备加入"; cloud/lan-join.ts): against a LAN hub
// started in this process, a member approving on its own device; and against a fake hub, for
// what a real one never does (another check code, a token reply naming another certificate or
// network).

const PASS = "correct horse battery staple";

/**
 * A clock the hub and the device share, moved on by each wait instead of waiting: the device
 * polls at the interval the hub asks (a poll too soon is slow_down, and the next one too), without
 * the test taking that long.
 */
function clock() {
  let ahead = 0;
  return {
    now: () => Date.now() + ahead,
    sleep: (ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error("aborted"));
          return;
        }
        ahead += ms;
        setTimeout(resolve, 10);
      }),
  };
}

/** The admin claims `userCode` and confirms the approval with their confirm key. */
async function approve(r: Awaited<ReturnType<typeof rig>>, ch: Channel, userCode: string) {
  const { proposal_id: id } = result(await ch.ask("join.claim", { user_code: userCode })) as {
    proposal_id: string;
  };
  const shown = result(await ch.ask("proposal.show", { proposal_id: id }));
  const { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
    nonce: string;
  };
  const signature = signConfirmation(
    r.members.admin.key as KeyObject,
    "confirm",
    NETWORK,
    hashOf(shown["content"]),
    nonce,
  );
  return result(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature }));
}

/** A device's home with a confirm key, and joinLan's options against `origin`. */
function device(t: TestContext, origin: string, c: ReturnType<typeof clock> = clock()) {
  const sb = new Sandbox(t);
  const confirmJwk = createConfirmKey(sb.home, PASS);
  return {
    sb,
    confirmJwk,
    options: (o: Partial<Parameters<typeof joinLan>[0]> = {}) => ({
      home: sb.home,
      origin,
      name: "laptop",
      confirmJwk,
      account: null,
      language: "en" as const,
      recognize: async () => true,
      signal: new AbortController().signal,
      onPending: () => {},
      sleep: c.sleep,
      now: c.now,
      // A withdrawal tried once: these fake hubs refuse it at once (its retries have their own).
      withdrawDeadlineMs: 0,
      ...o,
    }),
  };
}

describe("joining a LAN hub, the device's side (5.11)", () => {
  // Fails if the device does not get through commit, reveal, its own check code and the
  // approval, or cloud.json is not written with the certificate this join saw, the network and
  // the epoch; or its confirm key is not the one registered.
  it("approved and recognized: cloud.json written, pinned to what it saw", async (t) => {
    const c = clock();
    const r = await rig(t, { now: c.now });
    const admin = await r.connect(r.members.admin);
    const d = device(t, r.origin, c);
    let code: string | null = null;
    const joined = await joinLan(
      d.options({
        onPending: (p) => {
          code = p.check_code;
          assert.equal(p.verification_uri, null);
          void approve(r, admin, p.user_code);
        },
      }),
    );
    assert.equal(joined.already, false);
    assert.match(String(code), /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    const state = readCloudFile(d.sb.home);
    assert.ok(state.kind === "present");
    assert.equal(state.file.mode, "lan");
    assert.equal(state.file.fingerprint, r.fingerprint);
    assert.equal(state.file.network_id, NETWORK);
    assert.equal(state.file.epoch, 1);
    const db = r.reopen();
    assert.equal(currentConfirmKey(db, state.file.device_id)?.thumbprint, thumbprint(d.confirmJwk));
    // Run again: joined already, nothing asked.
    assert.equal((await joinLan(d.options())).already, true);
  });

  // Fails if a device approved into an account it does not take (--account another; the person
  // saying no; the question interrupted) writes cloud.json or stays valid on the hub.
  for (const [what, o] of [
    ["--account another", { account: "lan:maria" }],
    // Exactly the same text: not by case, not with spaces.
    ["--account in another case", { account: "lan:Julian" }],
    ["--account with spaces", { account: " lan:julian " }],
    ["not recognized", { recognize: async () => false }],
    [
      "interrupted while asked",
      {
        recognize: async () => {
          throw new Error("interrupted");
        },
      },
    ],
  ] as const) {
    it(`${what}: withdrawn, nothing written`, async (t) => {
      const c = clock();
      const r = await rig(t, { now: c.now });
      const admin = await r.connect(r.members.admin);
      const d = device(t, r.origin, c);
      let id = "";
      const failed = await joinLan(
        d.options({
          ...o,
          onPending: (p) => void approve(r, admin, p.user_code),
        }),
      ).catch((e: LanJoinError) => e);
      assert.ok(failed instanceof Error, "refused");
      const e = failed as LanJoinError;
      assert.equal(e.registered, true);
      assert.equal(e.withdrawn, true, e.message);
      assert.equal(readCloudFile(d.sb.home).kind, "absent");
      const db = r.reopen();
      const row = db.prepare("SELECT id, revoked_at FROM devices WHERE name = 'laptop'").get() as {
        id: string;
        revoked_at: string | null;
      };
      id = row.id;
      assert.notEqual(row.revoked_at, null, "revoked on the hub");
      assert.equal(currentConfirmKey(db, id), null);
    });
  }
});

/**
 * A fake hub on 127.0.0.1: commit and reveal as a hub answers them (the check code computed as
 * 5.11 says, unless `checkCode` overrides it), and a token reply `token` shapes.
 */
async function fakeHub(
  t: TestContext,
  o: {
    checkCode?: string;
    token?: (real: Record<string, unknown>) => Record<string, unknown>;
    /** Changes the reveal's reply (its interval, its life, its user code). */
    reveal?: (real: Record<string, unknown>) => Record<string, unknown>;
    /** Every poll answered with this OAuth error (authorization_pending, slow_down). */
    pollError?: string;
  },
) {
  const cert = makeCertificate("fake-hub");
  const fingerprint = fingerprintOf(cert.der);
  const nH = Buffer.alloc(32, 7).toString("base64url");
  let joining: { device: string; confirm: string } | null = null;
  const seen: string[] = [];
  const forms: Record<string, URLSearchParams> = {};
  const server = httpsServer({ cert: pemOf(cert.der), key: cert.keyPem }, (req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      const form = new URLSearchParams(body);
      seen.push(req.url ?? "");
      forms[req.url ?? ""] = form;
      res.setHeader("content-type", "application/json");
      if (req.url === "/lan/join/commit") {
        const jwk = JSON.parse(form.get("device_jwk") ?? "{}");
        joining = {
          device: thumbprint(jwk),
          confirm: thumbprint(JSON.parse(form.get("confirm_jwk") ?? "{}")),
        };
        res.end(JSON.stringify({ join_id: "j", n_h: nH, network_id: NETWORK, expires_in: 60 }));
      } else if (req.url === "/lan/join/reveal") {
        const j = joining as { device: string; confirm: string };
        const code =
          o.checkCode ??
          joinCheckCode({
            device: j.device,
            confirmKey: j.confirm,
            certificate: fingerprint,
            nD: form.get("n_d") ?? "",
            nH,
          });
        const real = {
          device_code: "dc",
          user_code: "BCDF-GHJK",
          check_code: code,
          interval: 1,
          expires_in: 300,
        };
        res.end(JSON.stringify(o.reveal ? o.reveal(real) : real));
      } else if (req.url === "/oauth/token" && o.pollError !== undefined) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: o.pollError }));
      } else if (req.url === "/oauth/token") {
        const real = {
          access_token: "t",
          token_type: "DPoP",
          expires_in: 3600,
          device_id: (joining as { device: string }).device,
          account: "lan:julian",
          network_id: NETWORK,
          epoch: 1,
          fingerprint,
        };
        res.end(JSON.stringify(o.token ? o.token(real) : real));
      } else {
        res.statusCode = 404;
        res.end("{}");
      }
    });
  });
  // No device connection here: a withdrawal cannot be answered. Each attempt is counted.
  let upgrades = 0;
  server.on("upgrade", (_req, socket) => {
    upgrades++;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    origin: `https://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    forms,
    fingerprint,
    der: cert.der,
    upgrades: () => upgrades,
  };
}

describe("joining a LAN hub that is not what it says (5.11)", () => {
  // Fails if the device goes on when the hub's check code is not the one it computed (a hub in
  // the middle), or writes anything then.
  it("another check code: given up, nothing written, no polling", async (t) => {
    const hub = await fakeHub(t, { checkCode: "00000-00000" });
    const d = device(t, hub.origin);
    let pending = false;
    await assert.rejects(
      joinLan(d.options({ onPending: () => (pending = true) })),
      (e: LanJoinError) => e.code === "bad_credential" && e.registered === false,
    );
    assert.equal(pending, false, "no user code shown");
    assert.ok(!hub.seen.includes("/oauth/token"));
    assert.equal(readCloudFile(d.sb.home).kind, "absent");
  });

  // Fails if a token reply naming another certificate, or another network, is taken (cloud.json
  // written), or the device does not try to withdraw; a withdrawal that fails is said.
  for (const [what, token] of [
    [
      "another certificate",
      (r: Record<string, unknown>) => ({ ...r, fingerprint: "x".repeat(43) }),
    ],
    ["another network", (r: Record<string, unknown>) => ({ ...r, network_id: "A".repeat(22) })],
  ] as const) {
    it(`a token reply naming ${what}: not written, said to be still valid`, async (t) => {
      const hub = await fakeHub(t, { token });
      const d = device(t, hub.origin);
      const e = (await joinLan(d.options()).catch((x: LanJoinError) => x)) as LanJoinError;
      assert.ok(e instanceof Error);
      assert.equal(e.registered, true);
      assert.equal(e.withdrawn, false);
      assert.match(e.message, /still valid on the hub/);
      assert.equal(readCloudFile(d.sb.home).kind, "absent");
    });
  }
});

describe("a rejoin approved, then a token reply not right (5.11 移交中枢)", () => {
  // Fails if a rejoin, once approved, withdraws the device when the token reply names another
  // certificate or network: that device was its account's before and is valid on the hub, and
  // withdrawing would revoke it. It must give up with cloud.json as it was and no withdrawal
  // even tried (no connection to the hub's device endpoint).
  for (const [what, token] of [
    [
      "another certificate",
      (r: Record<string, unknown>) => ({ ...r, fingerprint: "x".repeat(43) }),
    ],
    ["another network", (r: Record<string, unknown>) => ({ ...r, network_id: "A".repeat(22) })],
  ] as const) {
    it(`naming ${what}: not withdrawn, cloud.json as it was`, async (t) => {
      const hub = await fakeHub(t, { token });
      const d = device(t, hub.origin);
      const old = makeCertificate("the-hub-before");
      const had = {
        origin: "https://192.0.2.7:7443",
        device_id: deviceKey(d.sb.home).thumbprint,
        device_name: "laptop",
        mode: "lan" as const,
        certificate: old.der.toString("base64url"),
        fingerprint: fingerprintOf(old.der),
        network_id: NETWORK,
        epoch: 4,
      };
      writeCloudFile(d.sb.home, had);
      const e = (await joinLan(d.options({ rejoin: { dir: d.sb.home, file: had } })).catch(
        (x: LanJoinError) => x,
      )) as LanJoinError | undefined;
      assert.ok(e instanceof Error, "refused");
      assert.match(e.message, /cloud.json is as it was/);
      assert.equal(hub.upgrades(), 0, "no withdrawal tried");
      assert.equal(hub.forms["/lan/join/commit"]?.get("rejoin"), "true");
      const after = readCloudFile(d.sb.home);
      assert.deepEqual(after.kind === "present" ? after.file : null, had);
    });
  }

  // Fails if the counter above cannot see a withdrawal: a plain join given the same reply
  // tries one.
  it("a plain join given the same reply: a withdrawal tried", async (t) => {
    const hub = await fakeHub(t, {
      token: (r) => ({ ...r, fingerprint: "x".repeat(43) }),
    });
    const d = device(t, hub.origin);
    await joinLan(d.options()).catch(() => {});
    assert.ok(hub.upgrades() > 0);
  });
});

describe("what a hub not trusted yet may ask of a joining device (5.11)", () => {
  // Fails if the commit carries n_d (the hub would see it before giving n_h).
  it("the commit carries the hash only, the reveal n_d", async (t) => {
    const hub = await fakeHub(t, { checkCode: "00000-00000" });
    const d = device(t, hub.origin);
    await joinLan(d.options()).catch(() => {});
    const commit = hub.forms["/lan/join/commit"] as URLSearchParams;
    assert.deepEqual([...commit.keys()].sort(), [
      "commit",
      "confirm_jwk",
      "device_jwk",
      "device_name",
      "rejoin",
    ]);
    const reveal = hub.forms["/lan/join/reveal"] as URLSearchParams;
    const nD = Buffer.from(reveal.get("n_d") ?? "", "base64url");
    assert.equal(
      createHash("sha256").update(nD).digest("base64url"),
      commit.get("commit"),
      "the commit is SHA-256(n_d)",
    );
  });

  // Fails if a hub's interval, slow_down or device code life is taken past its bounds (a device
  // made to wait forever, or to poll in a loop).
  it("interval and slow_down at most 60 s, a device code at most 15 minutes", async (t) => {
    for (const [what, o] of [
      [
        "a huge interval",
        {
          reveal: (r: Record<string, unknown>) => ({ ...r, interval: 1e15, expires_in: 1e9 }),
          pollError: "authorization_pending",
        },
      ],
      [
        "slow_down without end",
        {
          reveal: (r: Record<string, unknown>) => ({ ...r, expires_in: 1e9 }),
          pollError: "slow_down",
        },
      ],
    ] as const) {
      const hub = await fakeHub(t, o);
      const c = clock();
      const waits: number[] = [];
      // Bounded, a device code lasts at most 15 minutes of 60 s polls: 16 waits. Past 30, the
      // test stops it (so an unbounded one fails here, not at the test's timeout).
      const stop = new AbortController();
      const d = device(t, hub.origin, {
        now: c.now,
        sleep: (ms, signal) => {
          waits.push(ms);
          if (waits.length > 30) stop.abort();
          return c.sleep(ms, signal);
        },
      });
      const e = await joinLan(d.options({ signal: stop.signal })).catch((x: LanJoinError) => x);
      assert.ok(waits.length <= 30, `${what}: still polling after ${waits.length} waits`);
      assert.equal((e as LanJoinError).code, "expired_token", what);
      assert.ok(
        waits.length > 0 && waits.every((w) => w >= 1000 && w <= 60_000),
        `${what}: ${waits}`,
      );
      const total = waits.reduce((a, b) => a + b, 0);
      assert.ok(total <= 900_000 + 60_000, `${what}: waited ${total} ms in all`);
    }
  });

  // Fails if a user code not of 5.10's form is shown to the person.
  it("a user code not of the form: given up before it is shown", async (t) => {
    const hub = await fakeHub(t, {
      reveal: (r) => ({ ...r, user_code: "\u001b[2Jbatolin device approve EVIL" }),
    });
    const d = device(t, hub.origin);
    let shown = false;
    await assert.rejects(joinLan(d.options({ onPending: () => (shown = true) })));
    assert.equal(shown, false);
  });

  // Fails if the withdrawal's connection is not held to the certificate the join saw.
  it("withdrawing: another certificate gets nothing", async (t) => {
    const other = makeCertificate("other-hub");
    let bytes = 0;
    const server = httpsServer({ cert: pemOf(other.der), key: other.keyPem }, () => {});
    server.on("secureConnection", (sock) => sock.on("data", (b: Buffer) => (bytes += b.length)));
    // Refused at once, so a withdrawal that got this far fails quickly (and is counted).
    server.on("upgrade", (_req, sock) =>
      sock.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n"),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const seenCert = makeCertificate("seen-hub");
    const sb = new Sandbox(t);
    const w = await withdrawDevice(
      cloudAddress(`https://127.0.0.1:${(server.address() as AddressInfo).port}`),
      deviceKey(sb.home),
      "a-token",
      { certificate: seenCert.der.toString("base64url"), fingerprint: fingerprintOf(seenCert.der) },
      // Not tried again: refused by its first try's failing at once.
      { language: "en", networkId: "A".repeat(22), epoch: 1, deadlineMs: 0 },
    );
    assert.deepEqual(w, { kind: "not_done", stopped: false });
    assert.equal(bytes, 0, "no token, no proof reached it");
  });
});
