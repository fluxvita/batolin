// A Mac that keeps batolin off the local network (4.14 `last_failure`; #1183): what points to it,
// and where it is said. Nothing here connects to another computer.

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { it } from "node:test";
import { type LanCloud, lanCloudChecks } from "../src/cli/doctor-lan.ts";
import { cloudAddress } from "../src/cloud/address.ts";
import { CloudConnection } from "../src/cloud/connection.ts";
import { mayBeKeptOff, systemCode } from "../src/cloud/local-network.ts";
import { TokenClient } from "../src/cloud/token-client.ts";
import { type DeviceKey, thumbprint } from "../src/device-key.ts";
import { until } from "./helpers.ts";
import { ok, world } from "./world.ts";

const MAC = { platform: "darwin", release: "25.6.0" };
const HUB = "https://192.168.1.20:7443";
const AT = "2026-12-29T10:20:00.000Z";
const T = Date.parse(AT);

// Fails if a hub that is off, which is found out after a while, is taken for it; if a system or an
// address that needs no permission is; or if where it does hold is passed over.
it("refused at once, by that error, on a Mac that has the permission, at a local address", () => {
  const yes = { code: "EHOSTUNREACH", afterMs: 4, origin: HUB };
  assert.equal(mayBeKeptOff(yes, MAC), true);
  assert.equal(mayBeKeptOff({ ...yes, origin: "https://10.0.0.5:7443" }, MAC), true);
  assert.equal(mayBeKeptOff(yes, { ...MAC, release: "24.0.0" }), true, "macOS 15");
  for (const not of [
    { ...yes, afterMs: 1000 },
    { ...yes, code: "ECONNREFUSED" },
    { ...yes, code: null },
    { ...yes, origin: "https://127.0.0.1:7443" },
    { ...yes, origin: "https://100.70.1.2:7443" },
    { ...yes, origin: "https://hub.example.com" },
    { ...yes, origin: null },
    { ...yes, origin: "no address" },
  ])
    assert.equal(mayBeKeptOff(not, MAC), false, JSON.stringify(not));
  assert.equal(mayBeKeptOff(yes, { ...MAC, release: "23.6.0" }), false, "macOS 14");
  assert.equal(mayBeKeptOff(yes, { platform: "linux", release: "25.6.0" }), false);
});

// Fails if the system's name is lost under what fetch wraps it in; or if a text, or a hub's own
// word, gets in as one.
it("the system's name for an error, found under others", async () => {
  const cause = Object.assign(new Error("connect EHOSTUNREACH"), { code: "EHOSTUNREACH" });
  const wrapped = new TypeError("fetch failed", { cause });
  assert.equal(systemCode(wrapped), "EHOSTUNREACH");
  assert.equal(systemCode(Object.assign(new Error("x"), { code: "a word\nof two" })), null);
  assert.equal(systemCode(new Error("connect EHOSTUNREACH")), null, "not from the text");
  assert.equal(systemCode(Object.assign(new Error("x"), { code: "ERR_INVALID_URL" })), null);

  // By the token client, and on into what the connection tells (local.status `last_failure`).
  let clock = T;
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" }) as DeviceKey["jwk"];
  const key: DeviceKey = { jwk, thumbprint: thumbprint(jwk) };
  const address = cloudAddress(HUB);
  const client = new TokenClient({
    ...{ key, address, now: () => clock },
    fetch: async () => {
      clock += 7;
      throw wrapped;
    },
  });
  let up = false;
  const timers = { setTimeout: () => null, clearTimeout: () => {} };
  const connection = new CloudConnection({
    ...{ key, address, version: "0", now: () => clock, timers, log: () => {} },
    renew: () => client.renew(),
    dial: async () => ({ ok: false, kind: "failed", reason: "x" }),
    queue: () => null,
    ...{ onHello: () => {}, onEvent: () => {}, onState: () => (up = true) },
  });
  assert.equal(connection.lastFailure(), null, "before any try");
  connection.start();
  await until(() => connection.lastFailure() !== null);
  assert.ok(up);
  assert.deepEqual(connection.lastFailure(), {
    ...{ code: "EHOSTUNREACH", after_ms: 7, at: new Date(T + 7).toISOString() },
  });
  connection.stop();
});

// Fails if doctor sends one to the hub's computer where this one is in the way; if it says so where
// nothing points to that; or if it is said for certain.
it("doctor: this Mac, not the hub's computer, and only then", () => {
  const cloud: LanCloud = {
    ...{ state: "offline", mode: "lan", origin: HUB, last_connected_at: AT },
    last_failure: { code: "EHOSTUNREACH", after_ms: 4, at: AT },
  };
  const now = Date.parse(AT) + 60_000;
  const said = (c: LanCloud, on = MAC) =>
    lanCloudChecks("en", c, now, on).map((f) => [f.code, f.message] as const);
  const [[code, message] = ["", ""], ...more] = said(cloud);
  assert.deepEqual([code, more], ["local_network", []]);
  assert.match(message, /^the hub at 192\.168\.1\.20:7443 cannot be reached\. This Mac may be /);
  assert.match(message, /Local Network.*batolin local stop.*own Terminal/);
  assert.doesNotMatch(message, /asleep/);
  assert.equal(said({ ...cloud, state: "connecting" })[0]?.[0], "local_network", "trying again");
  assert.match(lanCloudChecks("zh", cloud, now, MAC)[0]?.message ?? "", /可能是这台 Mac 没有让/);
  for (const other of [
    { ...cloud, last_failure: null },
    { ...cloud, last_failure: { code: "EHOSTUNREACH", after_ms: 3000, at: AT } },
    { ...cloud, last_failure: { code: "ECONNREFUSED", after_ms: 4, at: AT } },
  ])
    assert.equal(said(other)[0]?.[0], "hub_offline", JSON.stringify(other.last_failure));
  assert.equal(said(cloud, { platform: "linux", release: "6.8" })[0]?.[0], "hub_offline");
  assert.deepEqual(said({ ...cloud, state: "connected", last_failure: null }), []);
});

// Fails if a session is told of this computer's network, or its person is not.
it("local.status: for this computer's person alone", async (t) => {
  const last_failure = { code: "EHOSTUNREACH", after_ms: 4, at: AT };
  const w = await world(t);
  const person = await w.open();
  const session = await w.open({ session_hint: { host: "claude-code", session_id: "s" } });
  // As if on a hub that is not reached; both are connected already.
  const status = () => ({ state: "offline", mode: "lan", origin: HUB, last_failure });
  const { cloud } = w.local;
  t.after(() => Object.assign(w.local, { cloud }));
  Object.assign(w.local, {
    cloud: new Proxy({}, { get: (_, k) => (k === "status" ? status : () => null) }),
  });
  const seen = async (conn: typeof person) =>
    (ok(await conn.request("local.status"))["cloud"] as { last_failure: unknown }).last_failure;
  assert.deepEqual(await seen(person), last_failure);
  assert.equal(await seen(session), null);
});
