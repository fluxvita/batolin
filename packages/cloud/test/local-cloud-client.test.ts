// The local process's signing and token client (packages/local/src/cloud) against the cloud's
// own verifiers (5.10): its DPoP proofs pass verifyProof, its renewal gets a token at the real
// token endpoint and that token with its proof passes the connection's handshake, a refusal
// comes back with batolin's reason, and its proposal submissions are taken.

import assert from "node:assert/strict";
import { generateKeyPairSync, type JsonWebKey } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@fluxvita/batolin/src/client.ts";
import { cloudAddress } from "@fluxvita/batolin/src/cloud/address.ts";
import { writeCloudFile } from "@fluxvita/batolin/src/cloud/cloud-file.ts";
import { CloudLink, realLink } from "@fluxvita/batolin/src/cloud/cloud-link.ts";
import { CloudConnection, type ConnectionState } from "@fluxvita/batolin/src/cloud/connection.ts";
import { DeclaredSeats } from "@fluxvita/batolin/src/cloud/declared.ts";
import { CloudInbox } from "@fluxvita/batolin/src/cloud/inbox.ts";
import { CloudNames } from "@fluxvita/batolin/src/cloud/names.ts";
import { makeNoticeKeeper } from "@fluxvita/batolin/src/cloud/notices.ts";
import { CloudOutbox } from "@fluxvita/batolin/src/cloud/outbox.ts";
import { dpopProof, proposalSubmission } from "@fluxvita/batolin/src/cloud/proofs.ts";
import { RemoteFollows } from "@fluxvita/batolin/src/cloud/remote-follow.ts";
import { CloudSubs } from "@fluxvita/batolin/src/cloud/subscriptions.ts";
import { CloudSync } from "@fluxvita/batolin/src/cloud/sync.ts";
import { TokenClient } from "@fluxvita/batolin/src/cloud/token-client.ts";
import { dial } from "@fluxvita/batolin/src/cloud/websocket.ts";
import { type DeviceJwk, type DeviceKey, thumbprint } from "@fluxvita/batolin/src/device-key.ts";
import { pathsFor, prepareHome } from "@fluxvita/batolin/src/home.ts";
import { stableIdOf } from "@fluxvita/batolin/src/hub/control/collaborators.ts";
import { verifyProof } from "@fluxvita/batolin/src/hub/device/dpop.ts";
import { addNotice } from "@fluxvita/batolin/src/hub/device/notices.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "@fluxvita/batolin/src/local/callers.ts";
import { LocalProcess, localParts } from "@fluxvita/batolin/src/local/process.ts";
import { memoryAdoption, RulesStore } from "@fluxvita/batolin/src/local/rules-store.ts";
import { Store } from "@fluxvita/batolin/src/local/store/store.ts";
import { LocalLog } from "@fluxvita/batolin/src/log.ts";
import { startCloud } from "../src/cloud.ts";
import { parseConfig } from "../src/config.ts";
import { Accounts } from "../src/web/accounts.ts";

const ORIGIN = "https://batolin.example.com";
const ADDRESS = cloudAddress(ORIGIN);
type T = { after: (fn: () => void | Promise<void>) => void };

/** A device key as the local process keeps it (made here, fictional). */
function makeKey(): DeviceKey {
  const made = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
    format: "jwk",
  }) as JsonWebKey;
  const jwk: DeviceJwk = {
    kty: "EC",
    crv: "P-256",
    x: made.x as string,
    y: made.y as string,
    d: made.d as string,
  };
  return { jwk, thumbprint: thumbprint(jwk) };
}

/** A cloud with one user and `key`'s device registered, and a TokenClient reaching it. */
async function rig(t: T, now: () => number = Date.now, opts: { graceMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bl-localclient-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cloud.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      data_dir: join(dir, "data"),
      listen: { host: "127.0.0.1", port: 0 },
      origin: ORIGIN,
      providers: [
        {
          id: "corp",
          kind: "oidc",
          issuer: "https://idp.example.com",
          client_id: "c",
          client_secret_env: "S",
        },
      ],
    }),
  );
  const cloud = await startCloud(parseConfig(readFileSync(file, "utf8"), file), {
    configFile: file,
    log: () => {},
    secrets: new Map([["corp", "s"]]),
    now,
    ...opts,
  });
  t.after(() => cloud.close());
  const user = new Accounts(cloud.stores.control, now).login({
    issuer: "https://idp.example.com",
    subject: "u-1",
    provider: "corp",
    displayName: "Alice",
    email: null,
    emailVerified: false,
    orgs: [],
  });
  const key = makeKey();
  cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(key.thumbprint, user, "laptop", new Date().toISOString());
  const loopback: typeof fetch = (input, init) =>
    fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${cloud.port}`), init);
  const client = new TokenClient({ key, address: ADDRESS, fetch: loopback, now });
  return { cloud, key, user, client };
}

// Fails if the local proofs are not what the cloud's verifier takes, for a token request and
// for the handshake with its token.
test("the local DPoP proofs pass the cloud's verifier", async () => {
  const key = makeKey();
  const now = Date.now();
  const post = await verifyProof(
    dpopProof(key, { htm: "POST", htu: ADDRESS.tokenEndpoint, now }),
    { htm: "POST", htu: ADDRESS.tokenEndpoint },
    now,
  );
  assert.equal(post.ok && post.jkt, key.thumbprint);
  const get = await verifyProof(
    dpopProof(key, { htm: "GET", htu: ADDRESS.deviceSocket, accessToken: "tok", now }),
    { htm: "GET", htu: ADDRESS.deviceSocket, accessToken: "tok" },
    now,
  );
  assert.equal(get.ok && get.jkt, key.thumbprint);
});

// Fails if the local renewal is not taken by the real token endpoint, or the token it gets
// does not pass the handshake with a local proof.
test("renewal at the real token endpoint; the token passes the handshake", async (t) => {
  const r = await rig(t);
  const got = await r.client.renew();
  assert.ok(got.ok, JSON.stringify(got));
  assert.equal(got.token.deviceId, r.key.thumbprint);
  const skew = r.client.skew();
  assert.ok(skew !== null && Math.abs(skew) < 5_000, `skew ${skew}`);
  const proof = dpopProof(r.key, {
    htm: "GET",
    htu: ADDRESS.deviceSocket,
    accessToken: got.token.token,
    now: Date.now(),
  });
  const shook = await r.cloud.deviceAuth.authenticate({
    method: "GET",
    headersDistinct: { authorization: [`DPoP ${got.token.token}`], dpop: [proof] },
  });
  assert.deepEqual(shook, {
    ok: true,
    device: r.key.thumbprint,
    user: r.user,
    expiresAt: shook.ok ? shook.expiresAt : 0,
  });
});

// Fails if a device whose clock is behind by less than the 60 s a proof is allowed cannot renew
// (an assertion valid for less than 60 s would have expired by the cloud's clock).
test("renewal with the device's clock 45 s behind", async (t) => {
  const r = await rig(t);
  const behind = new TokenClient({
    key: r.key,
    address: ADDRESS,
    fetch: (input, init) =>
      fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
    now: () => Date.now() - 45_000,
  });
  const got = await behind.renew();
  assert.ok(got.ok, JSON.stringify(got));
});

// Fails if a proof for an address with a port other than the default does not pass.
test("a proof for an address with a non-default port", async () => {
  const key = makeKey();
  const address = cloudAddress("https://batolin.example.com:8443");
  const now = Date.now();
  const got = await verifyProof(
    dpopProof(key, { htm: "GET", htu: address.deviceSocket, accessToken: "tok", now }),
    { htm: "GET", htu: "wss://batolin.example.com:8443/v1/device", accessToken: "tok" },
    now,
  );
  assert.equal(got.ok && got.jkt, key.thumbprint);
});

// Fails if a revoked device's renewal does not come back with batolin's reason.
test("a revoked device's renewal: refused with revoked", async (t) => {
  const r = await rig(t);
  r.cloud.stores.control
    .prepare("UPDATE devices SET revoked_at = ? WHERE id = ?")
    .run(new Date().toISOString(), r.key.thumbprint);
  const got = await r.client.renew();
  assert.equal(!got.ok && got.reply.kind === "error" && got.reply.batolinError, "revoked");
});

// Fails if a local proposal submission is not taken by the cloud's proposals.
test("a local proposal submission is taken", async (t) => {
  const r = await rig(t);
  const made = await r.cloud.proposals.submitProposal(
    r.key.thumbprint,
    proposalSubmission(r.key, {
      kind: "device.revoke",
      params: { device: r.key.thumbprint } as never,
      origin: ORIGIN,
      now: Date.now(),
    }),
  );
  assert.match(made.confirm_url ?? "(none)", /^https:\/\/batolin\.example\.com\//);
});

/** The local connection to this cloud, its states and hello replies recorded. */
function connection(r: Awaited<ReturnType<typeof rig>>) {
  const states: ConnectionState[] = [];
  const hellos: Record<string, unknown>[] = [];
  const conn = new CloudConnection({
    key: r.key,
    address: ADDRESS,
    version: "0.0.0-test",
    renew: () => r.client.renew(),
    dial,
    connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
    queue: () => null,
    onHello: (h) => hellos.push(h),
    onEvent: () => {},
    onState: (s) => states.push(s),
    log: () => {},
  });
  return { conn, states, hellos };
}

/** Waits until `ok()`, failing after 5 s. */
async function until(ok: () => boolean): Promise<void> {
  const end = Date.now() + 5_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error("not so within 5 s");
    await new Promise((x) => setTimeout(x, 10));
  }
}

// Fails if the local connection does not get through the real handshake and hello: its token,
// its proof, its frames.
test("the local connection: handshake and hello with the real cloud", async (t) => {
  const r = await rig(t);
  const c = connection(r);
  t.after(() => c.conn.stop());
  c.conn.start();
  await until(() => c.conn.state === "connected");
  const [hello] = c.hellos as [Record<string, unknown>];
  assert.equal(hello["device_id"], r.key.thumbprint);
  // The user as 5.10 names one, its stable identifier, never the internal id.
  assert.equal(hello["user"], stableIdOf(r.cloud.stores.control, r.user));
  assert.notEqual(hello["user"], r.user);
  assert.deepEqual(hello["lines"], []);
});

// Fails if a second connection of the same device does not end the first with replaced, or the
// first then reconnects by itself.
test("a second connection of the device: the first is replaced and stays so", async (t) => {
  const r = await rig(t);
  const first = connection(r);
  const second = connection(r);
  t.after(() => {
    first.conn.stop();
    second.conn.stop();
  });
  first.conn.start();
  await until(() => first.conn.state === "connected");
  second.conn.start();
  await until(() => first.conn.state === "replaced" && second.conn.state === "connected");
  await new Promise((x) => setTimeout(x, 1_200));
  assert.equal(first.conn.state, "replaced");
  assert.equal(second.conn.state, "connected");
});

// Fails if revoking the device does not end the local connection with revoked, for good.
test("the device revoked: the connection ends with revoked", async (t) => {
  const r = await rig(t);
  const c = connection(r);
  t.after(() => c.conn.stop());
  c.conn.start();
  await until(() => c.conn.state === "connected");
  r.cloud.control.revokeDevice(r.key.thumbprint);
  await until(() => c.conn.state === "revoked");
});

// Fails if the local process's side does not connect by itself once cloud.json and the device
// key are in its data directory, or does not close the connection when cloud.json goes.
test("the cloud link: cloud.json written, connected; removed, closed", async (t) => {
  const r = await rig(t);
  const home = mkdtempSync(join(tmpdir(), "bl-localhome-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  chmodSync(home, 0o700);
  writeFileSync(join(home, "device-key.json"), `${JSON.stringify(r.key.jwk)}\n`, { mode: 0o600 });
  const link = new CloudLink({
    home,
    version: "0.0.0-test",
    log: () => {},
    checkMs: 50,
    makeLink: (p) =>
      realLink(p, {
        connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
        fetch: (input, init) =>
          fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
      }),
  });
  t.after(() => link.stop());
  link.start();
  assert.equal(link.status().state, "none");
  writeCloudFile(home, { origin: ORIGIN, device_id: r.key.thumbprint, device_name: "laptop" });
  await until(() => link.status().state === "connected");
  rmSync(join(home, "cloud.json"));
  await until(() => link.status().state === "none");
});

// Fails if auth_expiring on the real connection does not lead to a renewal and an auth.renew the
// cloud takes (the new token's ath in the proof): the connection would end with token_expired
// when the first token runs out. One clock for both sides, moved on between the first renewal
// and hello, so the first token has 2 s left and auth_expiring comes at once.
test("auth_expiring: renewed, auth.renew taken by the real cloud", async (t) => {
  let offset = 0;
  const now = () => Date.now() + offset;
  const r = await rig(t, now);
  let renewals = 0;
  const logs: string[] = [];
  const states: ConnectionState[] = [];
  const conn = new CloudConnection({
    key: r.key,
    address: ADDRESS,
    version: "0.0.0-test",
    renew: async () => {
      const got = await r.client.renew();
      renewals++;
      if (renewals === 1) offset += 3_600_000 - 2_000;
      return got;
    },
    dial,
    connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
    queue: () => null,
    onHello: () => {},
    onEvent: () => {},
    onState: (s) => states.push(s),
    log: (l) => logs.push(l),
    now,
  });
  t.after(() => conn.stop());
  conn.start();
  await until(() => renewals === 2);
  // Past the first token's end: still the same connection.
  await new Promise((x) => setTimeout(x, 3_000));
  assert.equal(conn.state, "connected", logs.join("\n"));
  assert.deepEqual(states, ["connecting", "connected"]);
  assert.doesNotMatch(logs.join("\n"), /auth.renew refused|token_expired/);
});

// Fails if the local side does not take the lines hello names, pull each whole into its store,
// and pull again when the cloud says a line changed (here: a name registered).
test("the cache of the cloud's lines: pulled at hello, again on sync.changed", async (t) => {
  const r = await rig(t);
  const rules = {
    version: 1,
    seats: [{ match: [{ prefix: "w-" }], publish: { deny: ["t.x.>"] } }],
  };
  r.cloud.control.createLine(r.user, { name: "ops", rules: JSON.stringify(rules) });
  r.cloud.control.setDeviceLines(r.key.thumbprint, ["ops"]);
  const home = mkdtempSync(join(tmpdir(), "bl-localhome-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  chmodSync(home, 0o700);
  writeFileSync(join(home, "device-key.json"), `${JSON.stringify(r.key.jwk)}\n`, { mode: 0o600 });
  writeCloudFile(home, { origin: ORIGIN, device_id: r.key.thumbprint, device_name: "laptop" });
  const store = Store.open(join(home, "local.db"));
  t.after(() => store.close());
  const sync = new CloudSync({ lines: store.cloudLines, log: () => {} });
  const link = new CloudLink({
    home,
    version: "0.0.0-test",
    log: () => {},
    checkMs: 50,
    cache: sync,
    handlers: [sync],
    makeLink: (p) =>
      realLink(p, {
        connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
        fetch: (input, init) =>
          fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
      }),
  });
  t.after(() => link.stop());
  link.start();
  await until(() => store.cloudLines.get("ops")?.version != null);
  const first = store.cloudLines.get("ops");
  // The local rules go by the cloud's for the line taken part in (5.0).
  mkdirSync(join(home, "rules"), { mode: 0o700 });
  const localRules = new RulesStore({ home, adoption: memoryAdoption(), cloud: store.cloudLines });
  assert.equal(localRules.state("ops").state, "ok");
  assert.equal(localRules.publish("ops", { kind: "seat", name: "w-1" }, "t.x.y").ok, false);
  assert.equal(localRules.publish("ops", { kind: "seat", name: "w-1" }, "t.y.z").ok, true);
  assert.deepEqual(store.cloudLines.joined(), ["ops"]);
  assert.deepEqual(JSON.parse(first?.goodRulesText ?? "null"), rules);
  assert.deepEqual(first?.names, []);
  r.cloud.control.nameRegister(
    { device: r.key.thumbprint, user: r.user },
    { line: "ops", kind: "seat", name: "w-1" },
  );
  await until(() => (store.cloudLines.get("ops")?.names.length ?? 0) === 1);
  assert.notEqual(store.cloudLines.get("ops")?.version, first?.version);
});

// Fails if registering a name on a line on the cloud does not go through the real control
// plane: the holder returned and the name held; another device's name refused as taken with
// that device named (the same user); offline when the connection is gone.
test("names: registered with the real control plane; taken; offline", async (t) => {
  const r = await rig(t);
  r.cloud.control.createLine(r.user, { name: "ops", rules: JSON.stringify({ version: 1 }) });
  r.cloud.control.setDeviceLines(r.key.thumbprint, ["ops"]);
  const other = makeKey();
  r.cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(other.thumbprint, r.user, "desk", new Date().toISOString());
  r.cloud.control.setDeviceLines(other.thumbprint, ["ops"]);
  r.cloud.control.nameRegister(
    { device: other.thumbprint, user: r.user },
    { line: "ops", kind: "seat", name: "w-2" },
  );
  const home = mkdtempSync(join(tmpdir(), "bl-localhome-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  chmodSync(home, 0o700);
  writeFileSync(join(home, "device-key.json"), `${JSON.stringify(r.key.jwk)}\n`, { mode: 0o600 });
  writeCloudFile(home, { origin: ORIGIN, device_id: r.key.thumbprint, device_name: "laptop" });
  const store = Store.open(join(home, "local.db"));
  t.after(() => store.close());
  const sync = new CloudSync({ lines: store.cloudLines, log: () => {} });
  const link = new CloudLink({
    home,
    version: "0.0.0-test",
    log: () => {},
    checkMs: 50,
    cache: sync,
    handlers: [sync],
    makeLink: (p) =>
      realLink(p, {
        connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
        fetch: (input, init) =>
          fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
      }),
  });
  t.after(() => link.stop());
  const names = new CloudNames({
    lines: store.cloudLines,
    deviceId: () => link.deviceId(),
    request: (op, params) => link.request(op, params),
  });
  link.start();
  await until(() => store.cloudLines.get("ops")?.version != null);
  const holder = await names.register("ops", "seat", "w-1");
  assert.ok(Number.isSafeInteger(holder));
  assert.equal(names.holds("ops", "seat", "w-1"), true);
  await assert.rejects(
    names.register("ops", "seat", "w-2"),
    (err: Error & { code?: string; extra?: Record<string, unknown> }) => {
      assert.equal(err.code, "name_taken");
      assert.equal(err.extra?.["device"], "desk");
      return true;
    },
  );
  // The cloud says the line changed; the pull brings w-1 as this device's.
  await until(() => store.cloudLines.get("ops")?.names.some((n) => n.name === "w-1") ?? false);
  assert.equal(names.holds("ops", "seat", "w-1"), true);
  link.stop();
  await assert.rejects(names.register("ops", "seat", "w-3"), { code: "offline" });
});

// Fails if a declared seat on a line on the cloud is not registered with the real control plane
// after the pulls at hello (step 3), or one removed from the declarations is not unregistered
// there; or a seat registered for the moment is unregistered with them.
test("declared seats: registered at hello, unregistered once removed", async (t) => {
  const r = await rig(t);
  r.cloud.control.createLine(r.user, { name: "ops", rules: JSON.stringify({ version: 1 }) });
  r.cloud.control.setDeviceLines(r.key.thumbprint, ["ops"]);
  const home = mkdtempSync(join(tmpdir(), "bl-localhome-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  chmodSync(home, 0o700);
  writeFileSync(join(home, "device-key.json"), `${JSON.stringify(r.key.jwk)}\n`, { mode: 0o600 });
  writeCloudFile(home, { origin: ORIGIN, device_id: r.key.thumbprint, device_name: "laptop" });
  const store = Store.open(join(home, "local.db"));
  t.after(() => store.close());
  let declared = [{ line: "ops", name: "w-1" }];
  let seats: DeclaredSeats | null = null;
  const sync = new CloudSync({
    lines: store.cloudLines,
    log: () => {},
    afterPull: () => seats?.reconcile() ?? Promise.resolve(),
  });
  const link = new CloudLink({
    home,
    version: "0.0.0-test",
    log: () => {},
    checkMs: 50,
    cache: sync,
    handlers: [sync],
    makeLink: (p) =>
      realLink(p, {
        connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
        fetch: (input, init) =>
          fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
      }),
  });
  t.after(() => link.stop());
  const names = new CloudNames({
    lines: store.cloudLines,
    deviceId: () => link.deviceId(),
    request: (op, params) => link.request(op, params),
  });
  seats = new DeclaredSeats({
    names,
    lines: store.cloudLines,
    declared: () => declared,
    registeredHere: () => false,
    record: () => {},
    log: () => {},
  });
  const onCloud = () =>
    (r.cloud.control.snapshot("ops")?.names ?? []).map((n) => `${n.name}@${n.device}`).sort();
  link.start();
  await until(() => onCloud().includes(`w-1@${r.key.thumbprint}`));
  const s = seats;
  await until(() => !s.notRegistered("ops", "w-1"));
  assert.deepEqual(store.cloudLines.declared(), [{ line: "ops", name: "w-1" }]);
  // A seat registered for the moment, never declared: left alone below.
  await names.register("ops", "seat", "temp");
  declared = [];
  await seats.reconcile();
  assert.deepEqual(onCloud(), [`temp@${r.key.thumbprint}`]);
});

// Fails if, with the real control plane, a subscription change made offline is not queued and
// sent after the next hello (step 4), one made while connected is not made at once and in the
// table before any pull, or the rules' static subscription is not pulled marked static.
test("subscriptions: queued offline and sent at hello; made at once online; static", async (t) => {
  const r = await rig(t);
  r.cloud.control.createLine(r.user, { name: "ops", rules: JSON.stringify({ version: 1 }) });
  r.cloud.control.setDeviceLines(r.key.thumbprint, ["ops"]);
  r.cloud.control.nameRegister(
    { device: r.key.thumbprint, user: r.user },
    { line: "ops", kind: "seat", name: "dev" },
  );
  // The rules changed (5.1) to subscribe dev to t.s.> statically.
  r.cloud.stores.control
    .prepare("UPDATE line_rules SET text = ? WHERE line = 'ops'")
    .run(JSON.stringify({ version: 1, subscriptions: [{ seat: "dev", subject: "t.s.>" }] }));
  const home = mkdtempSync(join(tmpdir(), "bl-localhome-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  chmodSync(home, 0o700);
  writeFileSync(join(home, "device-key.json"), `${JSON.stringify(r.key.jwk)}\n`, { mode: 0o600 });
  writeCloudFile(home, { origin: ORIGIN, device_id: r.key.thumbprint, device_name: "laptop" });
  const store = Store.open(join(home, "local.db"));
  t.after(() => store.close());
  let subs: CloudSubs | null = null;
  const sync = new CloudSync({
    lines: store.cloudLines,
    log: () => {},
    afterPull: () => subs?.flush() ?? Promise.resolve(),
  });
  const link = new CloudLink({
    home,
    version: "0.0.0-test",
    log: () => {},
    checkMs: 50,
    cache: sync,
    handlers: [sync],
    makeLink: (p) =>
      realLink(p, {
        connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
        fetch: (input, init) =>
          fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
      }),
  });
  t.after(() => link.stop());
  subs = new CloudSubs({
    lines: store.cloudLines,
    deviceId: () => link.deviceId(),
    request: (op, params) => link.request(op, params),
    log: () => {},
  });
  const s = subs;
  const onCloud = () =>
    (r.cloud.control.snapshot("ops")?.subscriptions ?? []).map((x) => x.subject).sort();
  link.start();
  await until(() => store.cloudLines.get("ops")?.version != null);
  assert.deepEqual(s.table("ops"), [
    { seat: "dev", subject: "t.s.>", fallback: false, static: true },
  ]);
  link.stop();
  const add = { action: "add" as const, seat: "dev", subject: "t.q.>", fallback: false };
  assert.equal(await s.change("ops", add), "queued");
  assert.ok(
    s.table("ops").some((x) => x.subject === "t.q.>"),
    "in the table while queued",
  );
  link.start();
  await until(() => onCloud().includes("t.q.>"));
  await until(() => store.cloudLines.queued().length === 0);
  const online = { ...add, subject: "t.o.>" };
  assert.equal(await s.change("ops", online), "done");
  assert.ok(onCloud().includes("t.o.>"));
  assert.ok(
    s.table("ops").some((x) => x.subject === "t.o.>"),
    "before any pull",
  );
});

// Fails if the cloud's notices do not reach the device's side and back with the real cloud: one
// recorded while the device was away comes in hello, one recorded while it is connected comes
// pushed; each kept once and in the run log (notice); notice.ack moving the cloud's cursor, so
// that the next hello brings nothing again.
test("notices: in hello and pushed, kept, recorded, acknowledged on the cloud", async (t) => {
  const r = await rig(t);
  const db = r.cloud.stores.control;
  addNotice(db, r.user, { event: "passkey.added" }, Date.now());
  const home = mkdtempSync(join(tmpdir(), "bl-localhome-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  chmodSync(home, 0o700);
  writeFileSync(join(home, "device-key.json"), `${JSON.stringify(r.key.jwk)}\n`, { mode: 0o600 });
  writeCloudFile(home, { origin: ORIGIN, device_id: r.key.thumbprint, device_name: "laptop" });
  const store = Store.open(join(home, "local.db"));
  t.after(() => store.close());
  const sync = new CloudSync({ lines: store.cloudLines, log: () => {} });
  let link: CloudLink | null = null;
  // As the local process makes it (localParts).
  const notices = makeNoticeKeeper(
    store,
    () => link,
    () => {},
  );
  link = new CloudLink({
    home,
    version: "0.0.0-test",
    log: () => {},
    checkMs: 50,
    cache: sync,
    handlers: [sync, notices],
    makeLink: (p) =>
      realLink(p, {
        connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
        fetch: (input, init) =>
          fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
      }),
  });
  const l = link;
  t.after(() => l.stop());
  l.start();
  const cursor = () =>
    (
      db
        .prepare("SELECT delivered_to FROM device_notice_cursors WHERE device = ?")
        .get(r.key.thumbprint) as { delivered_to: number } | undefined
    )?.delivered_to ?? 0;
  await until(() => cursor() === 1);
  // Recorded while connected: pushed.
  addNotice(
    db,
    r.user,
    { event: "device.added", device_name: "ci-box", method: "join_key" },
    Date.now(),
  );
  await until(() => cursor() === 2);
  assert.deepEqual(
    store.cloudNotices.unshown(r.key.thumbprint).map((n) => [n.seq, n.event, n.device_name]),
    [
      [1, "passkey.added", null],
      [2, "device.added", "ci-box"],
    ],
  );
  assert.deepEqual(
    store
      .events()
      .filter((e) => e.type === "notice")
      .map((e) => [e.action, e.device ?? null, e.reason ?? null]),
    [
      ["passkey.added", null, null],
      ["device.added", "ci-box", "join_key"],
    ],
  );
});

/**
 * Two devices of the user on line ops: the rig's (this device, its cloud link and remote
 * follows) and another one holding seat w-2 and reporting its state on its own connection.
 */
async function twoDevices(t: T, graceMs: number) {
  const r = await rig(t, Date.now, { graceMs });
  r.cloud.control.createLine(r.user, { name: "ops", rules: JSON.stringify({ version: 1 }) });
  r.cloud.control.setDeviceLines(r.key.thumbprint, ["ops"]);
  const other = makeKey();
  r.cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(other.thumbprint, r.user, "desk", new Date().toISOString());
  r.cloud.control.setDeviceLines(other.thumbprint, ["ops"]);
  const { holder } = r.cloud.control.nameRegister(
    { device: other.thumbprint, user: r.user },
    { line: "ops", kind: "seat", name: "w-2" },
  );
  const otherTokens = new TokenClient({
    key: other,
    address: ADDRESS,
    fetch: (input, init) =>
      fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
  });
  const otherConn = new CloudConnection({
    key: other,
    address: ADDRESS,
    version: "0.0.0-test",
    renew: () => otherTokens.renew(),
    dial,
    connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
    queue: () => null,
    onHello: () => {},
    onEvent: () => {},
    onState: () => {},
    log: () => {},
  });
  t.after(() => otherConn.stop());
  otherConn.start();
  await until(() => otherConn.state === "connected");
  const report = (state: string) =>
    otherConn.request("status.report", {
      line: "ops",
      seat: "w-2",
      state,
      since: new Date().toISOString(),
      instance: `${holder}.1`,
      waiting_for: null,
      capabilities: null,
    } as never);
  assert.equal((await report("working"))["ok"], true);
  // This device: its cloud link, and the follows of seats on other devices on it.
  const home = mkdtempSync(join(tmpdir(), "bl-localhome-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  chmodSync(home, 0o700);
  writeFileSync(join(home, "device-key.json"), `${JSON.stringify(r.key.jwk)}\n`, { mode: 0o600 });
  writeCloudFile(home, { origin: ORIGIN, device_id: r.key.thumbprint, device_name: "laptop" });
  const link = new CloudLink({
    home,
    version: "0.0.0-test",
    log: () => {},
    checkMs: 50,
    makeLink: (p) =>
      realLink(p, {
        connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
        fetch: (input, init) =>
          fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
      }),
  });
  t.after(() => link.stop());
  link.start();
  await until(() => link.status().state === "connected");
  const follows = new RemoteFollows({ link, log: () => {} });
  const states: string[] = [];
  const ends: string[] = [];
  await follows.follow("ops", "w-2", {
    state: (o) => states.push(o.state),
    end: (reason) => ends.push(reason),
  });
  return { r, other, otherConn, report, states, ends };
}

// Fails if a seat on another device is not followed with the real cloud (its current state,
// then its change), or its device's connection gone past the grace period (5.5) does not reach
// the follower as unknown while the follow goes on.
test("a remote seat followed: its change; its device gone past the grace period, unknown", async (t) => {
  const d = await twoDevices(t, 200);
  await until(() => d.states.includes("working"));
  assert.equal((await d.report("idle"))["ok"], true);
  await until(() => d.states.includes("idle"));
  d.otherConn.stop();
  await until(() => d.states.at(-1) === "unknown");
  assert.deepEqual(d.ends, [], "the follow goes on");
});

// Fails if the seat released (unregistered) does not end the follow with released after a
// last unknown (5.10).
test("a remote seat followed: released, the follow ends with released", async (t) => {
  const d = await twoDevices(t, 60_000);
  await until(() => d.states.includes("working"));
  d.r.cloud.control.nameUnregister(
    { device: d.other.thumbprint, user: d.r.user },
    { line: "ops", kind: "seat", name: "w-2" },
  );
  await until(() => d.ends.length > 0);
  assert.deepEqual(d.ends, ["released"]);
  assert.equal(d.states.at(-1), "unknown");
});

// Fails if a seat here subscribed to a seat on another device ($sys.seat.<seat>, 4.7) does not
// get its current value at once and a notice at its change, with the real cloud and the local
// process as localParts makes it (5.10: the shared stream; MR5c).
test("$sys.seat of a remote seat: the current value, then its change, to a seat here", async (t) => {
  const r = await rig(t);
  r.cloud.control.createLine(r.user, { name: "ops", rules: JSON.stringify({ version: 1 }) });
  r.cloud.control.setDeviceLines(r.key.thumbprint, ["ops"]);
  const other = makeKey();
  r.cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(other.thumbprint, r.user, "desk", new Date().toISOString());
  r.cloud.control.setDeviceLines(other.thumbprint, ["ops"]);
  const { holder } = r.cloud.control.nameRegister(
    { device: other.thumbprint, user: r.user },
    { line: "ops", kind: "seat", name: "w-2" },
  );
  r.cloud.control.nameRegister(
    { device: r.key.thumbprint, user: r.user },
    { line: "ops", kind: "seat", name: "w-1" },
  );
  const toCloud: typeof fetch = (input, init) =>
    fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init);
  // The other device: its connection, reporting w-2.
  const otherTokens = new TokenClient({ key: other, address: ADDRESS, fetch: toCloud });
  const otherConn = new CloudConnection({
    key: other,
    address: ADDRESS,
    version: "0.0.0-test",
    renew: () => otherTokens.renew(),
    dial,
    connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
    queue: () => null,
    onHello: () => {},
    onEvent: () => {},
    onState: () => {},
    log: () => {},
  });
  t.after(() => otherConn.stop());
  otherConn.start();
  await until(() => otherConn.state === "connected");
  const report = (state: string) =>
    otherConn.request("status.report", {
      line: "ops",
      seat: "w-2",
      state,
      since: new Date().toISOString(),
      instance: `${holder}.1`,
      waiting_for: null,
      capabilities: null,
    } as never);
  assert.equal((await report("working"))["ok"], true);
  // This device: a local process as localParts makes it, on the real cloud.
  const dir = mkdtempSync(join(tmpdir(), "bl-rn-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const checked = prepareHome(join(dir, "h"), undefined, { socket: false });
  const home = checked.path;
  writeFileSync(join(home, "device-key.json"), `${JSON.stringify(r.key.jwk)}\n`, { mode: 0o600 });
  writeCloudFile(home, { origin: ORIGIN, device_id: r.key.thumbprint, device_name: "laptop" });
  mkdirSync(join(home, "rules"), { mode: 0o700 });
  writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, seats: [] }), {
    mode: 0o600,
  });
  const paths = pathsFor(home);
  const store = Store.open(paths.store);
  const parts = localParts(
    paths,
    store,
    () => {},
    undefined,
    (p) =>
      realLink(p, {
        connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
        fetch: toCloud,
      }),
  );
  const local = new LocalProcess(paths, new LocalLog(paths.log), parts, store);
  const cwd = process.cwd();
  t.after(() => {
    local.stop();
    process.chdir(cwd);
  });
  await local.start(checked);
  await until(() => (store.cloudLines.get("ops")?.names.length ?? 0) === 2);
  // Its seat w-1, connected, subscribes to w-2's state.
  store.identities.newInstance("ops", "w-1", "operator", DEFAULT_SEAT_CAPABILITIES, {
    host: null,
    sessionId: null,
    hostPid: null,
    hostStart: null,
  });
  const { credential } = store.identities.issueCredential("seat", "ops", "w-1");
  const seat = await Client.connect({
    client: { kind: "test" },
    home,
    autospawn: false,
    credential,
    line: "ops",
  });
  t.after(() => seat.close());
  await seat.request("sub.add", { subject: "$sys.seat.w-2" });
  const notices = () =>
    store.messaging
      .queueOf("ops", "w-1", ["queued", "handed"])
      .map((d) => store.getMessage(d.messageId))
      .filter((m) => m?.subject === "$sys.seat.w-2")
      .map((m) => String(m?.body));
  await until(() => notices().length === 1);
  assert.match(notices()[0] ?? "", /working/, "the current value first");
  assert.equal((await report("idle"))["ok"], true);
  await until(() => notices().length === 2);
  assert.match(notices()[1] ?? "", /idle/, "then its change");
});

// Fails if, with the real cloud, a message one device puts out for the relay does not reach
// the other device's inbox once it has sent sync.ready (and not before), or the relay keeps
// the item once that device has made it durable and acknowledged it.
test("a message up from one device, down to another after sync.ready, acknowledged", async (t) => {
  const r = await rig(t);
  const b = makeKey();
  r.cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(b.thumbprint, r.user, "desk", new Date().toISOString());
  r.cloud.control.createLine(r.user, { name: "ops", rules: JSON.stringify({ version: 1 }) });
  r.cloud.control.setDeviceLines(r.key.thumbprint, ["ops"]);
  r.cloud.control.setDeviceLines(b.thumbprint, ["ops"]);
  r.cloud.control.nameRegister(
    { device: r.key.thumbprint, user: r.user },
    { line: "ops", kind: "seat", name: "aseat" },
  );
  r.cloud.control.nameRegister(
    { device: b.thumbprint, user: r.user },
    { line: "ops", kind: "seat", name: "bseat" },
  );
  /** A device's home, store and link, with what hangs on it. */
  const device = (
    key: DeviceKey,
    name: string,
    handlers: (store: Store) => { sync: CloudSync; extra: unknown[] },
  ) => {
    const home = mkdtempSync(join(tmpdir(), "bl-localhome-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    chmodSync(home, 0o700);
    writeFileSync(join(home, "device-key.json"), `${JSON.stringify(key.jwk)}\n`, { mode: 0o600 });
    writeCloudFile(home, { origin: ORIGIN, device_id: key.thumbprint, device_name: name });
    const store = Store.open(join(home, "local.db"));
    t.after(() => store.close());
    const h = handlers(store);
    let link: CloudLink | null = null;
    link = new CloudLink({
      home,
      version: "0.0.0-test",
      log: () => {},
      checkMs: 50,
      cache: h.sync,
      handlers: [h.sync, ...(h.extra as never[])],
      queue: (id) => store.cloudLines.cursor(id),
      makeLink: (p) =>
        realLink(p, {
          connect: { host: "127.0.0.1", port: r.cloud.port, tls: false },
          fetch: (input, init) =>
            fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
        }),
    });
    t.after(() => link?.stop());
    return { store, link };
  };
  // Device B: its inbox, taking what comes down once sync.ready is sent.
  const got: { id: string; to: readonly string[] }[] = [];
  let ready = false;
  let bLink: CloudLink | null = null;
  const bDevice = device(b, "desk", (store) => {
    const sync = new CloudSync({
      lines: store.cloudLines,
      log: () => {},
      ready: async (port) => {
        // The relay starts pushing as it takes sync.ready, before its reply comes.
        ready = true;
        return (await port.request("sync.ready", {}))["ok"] === true;
      },
    });
    const inbox = new CloudInbox({
      lines: store.cloudLines,
      deviceId: () => b.thumbprint,
      request: (op, params) => (bLink as CloudLink).request(op, params),
      ensureVersion: (line, version) => sync.ensureVersion(line, version),
      holds: () => true,
      transaction: (fn) => store.transaction(fn),
      reconnect: () => void bLink?.connect(),
      log: () => {},
    });
    inbox.messages = {
      receiveRelayed: (message, to, _at, _holds, also) => {
        assert.ok(ready, "nothing comes down before sync.ready is sent");
        got.push({ id: message.id, to });
        store.transaction(() => also([]));
        return [];
      },
      markRefused: () => {},
      relayReport: () => null,
      wake: () => {},
    };
    return { sync, extra: [inbox] };
  });
  bLink = bDevice.link;
  // Device A: its outbox, the message accepted there.
  let outbox: CloudOutbox | null = null;
  const aDevice = device(r.key, "laptop", (store) => ({
    sync: new CloudSync({ lines: store.cloudLines, log: () => {} }),
    extra: [],
  }));
  outbox = new CloudOutbox({
    lines: aDevice.store.cloudLines,
    message: (id) => aDevice.store.getMessage(id),
    request: (op, params) => aDevice.link.request(op, params),
    connected: () => aDevice.link.status().state === "connected",
    takesParts: () => aDevice.link.takesParts(),
    log: () => {},
  });
  // Connected first: claiming the cache for this cloud forgets what it held for another.
  aDevice.link.start();
  await until(() => aDevice.link.status().state === "connected");
  const id = "01JGCR0SS000000000000000AA";
  const ts = new Date().toISOString();
  aDevice.store.accept(
    {
      id,
      line: "ops",
      ts,
      subject: "seat.bseat",
      from: { kind: "seat", name: "aseat", instance: "1.1" },
      origin: "session",
      deliver: "turn",
      reply_to: null,
      refs: [],
      body: "hello b",
      sig: null,
    },
    [],
    [],
    () => aDevice.store.cloudLines.outboxAdd(id, "ops", ts),
  );
  // Step 6 on A's connection (its ready hook): the outbox sends its backlog.
  await outbox.ready();
  assert.deepEqual(aDevice.store.cloudLines.outbox(), [], "accepted by the relay");
  bDevice.link.start();
  await until(() => got.length === 1);
  assert.deepEqual(got[0], { id, to: ["bseat"] });
  const left = () =>
    Number(
      (
        r.cloud.stores.relay
          .prepare("SELECT count(*) AS n FROM items WHERE device = ?")
          .get(b.thumbprint) as {
          n: number;
        }
      ).n,
    );
  await until(() => left() === 0);
  const cursor = bDevice.store.cloudLines.cursor(b.thumbprint);
  assert.notEqual(cursor, null, "the cursor made durable");
  // B connects again: its hello carries the cursor, so the relay goes on in the same queue
  // (a hello without it would get a new queue id).
  bDevice.link.stop();
  bDevice.link.start();
  await until(() => bDevice.link.status().state === "connected");
  const id2 = "01JGCR0SS000000000000000AB";
  const ts2 = new Date().toISOString();
  aDevice.store.accept(
    {
      id: id2,
      line: "ops",
      ts: ts2,
      subject: "seat.bseat",
      from: { kind: "seat", name: "aseat", instance: "1.1" },
      origin: "session",
      deliver: "turn",
      reply_to: null,
      refs: [],
      body: "again",
      sig: null,
    },
    [],
    [],
    () => aDevice.store.cloudLines.outboxAdd(id2, "ops", ts2),
  );
  await outbox.send();
  await until(() => got.length === 2);
  const after = bDevice.store.cloudLines.cursor(b.thumbprint);
  assert.equal(after?.id, cursor?.id, "the same queue: hello carried the cursor");
  assert.equal(after?.seq, (cursor?.seq ?? 0) + 1);
});
