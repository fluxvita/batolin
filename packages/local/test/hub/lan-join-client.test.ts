import assert from "node:assert/strict";
import type { KeyObject } from "node:crypto";
import { createServer as httpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { readCloudFile } from "../../src/cloud/cloud-file.ts";
import { joinLan, type LanJoinError } from "../../src/cloud/lan-join.ts";
import { createConfirmKey, signConfirmation } from "../../src/confirm-key.ts";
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
      recognize: async () => true,
      signal: new AbortController().signal,
      onPending: () => {},
      sleep: c.sleep,
      now: c.now,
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
  o: { checkCode?: string; token?: (real: Record<string, unknown>) => Record<string, unknown> },
) {
  const cert = makeCertificate("fake-hub");
  const fingerprint = fingerprintOf(cert.der);
  const nH = Buffer.alloc(32, 7).toString("base64url");
  let joining: { device: string; confirm: string } | null = null;
  const seen: string[] = [];
  const server = httpsServer({ cert: pemOf(cert.der), key: cert.keyPem }, (req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      const form = new URLSearchParams(body);
      seen.push(req.url ?? "");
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
        res.end(
          JSON.stringify({
            device_code: "dc",
            user_code: "BCDF-GHJK",
            check_code: code,
            interval: 1,
            expires_in: 300,
          }),
        );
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
  // No device connection here: a withdrawal cannot be answered.
  server.on("upgrade", (_req, socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `https://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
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
