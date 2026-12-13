import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stableIdOf } from "@fluxvita/batolin/src/hub/control/collaborators.ts";
import { addNotice } from "@fluxvita/batolin/src/hub/device/notices.ts";
import { FakeDevice } from "@fluxvita/batolin/test/hub/fake-device.ts";
import { WebSocket } from "ws";
import { startCloud } from "../src/cloud.ts";
import { parseConfig } from "../src/config.ts";
import { Accounts } from "../src/web/accounts.ts";

// The device connection layer in the cloud process (5.10): a device's handshake checked by the
// cloud's own authentication, then its control channel served by the cloud's control plane.

const ORIGIN = "https://batolin.example.com";
const CONNECT = "wss://batolin.example.com/v1/device";
const TOKEN = `${ORIGIN}/oauth/token`;
const BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";

async function rig(t: { after: (fn: () => void | Promise<void>) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "bl-devcloud-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cloud.json");
  const write = (admission?: unknown) =>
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
        ...(admission === undefined ? {} : { admission }),
      }),
    );
  write();
  let offset = 0;
  const logs: string[] = [];
  const cloud = await startCloud(parseConfig(readFileSync(file, "utf8"), file), {
    configFile: file,
    log: (line) => logs.push(line),
    secrets: new Map([["corp", "s"]]),
    now: () => Date.now() + offset,
    sweepMs: 50,
  });
  t.after(() => cloud.close());
  const user = new Accounts(cloud.stores.control).login({
    issuer: "https://idp.example.com",
    subject: "u-1",
    provider: "corp",
    displayName: "Alice",
    email: null,
    emailVerified: false,
    orgs: [],
  });
  const device = await FakeDevice.create();
  cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(device.id, user, "laptop", new Date().toISOString());
  /** A token the way a device gets one: renewal with an assertion and a proof. */
  const newToken = async () => {
    const res = await fetch(`http://127.0.0.1:${cloud.port}/oauth/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        dpop: await device.proof({ htm: "POST", htu: TOKEN }),
      },
      body: new URLSearchParams({
        grant_type: BEARER,
        assertion: await device.assertion({ aud: TOKEN }),
      }),
    });
    return ((await res.json()) as { access_token: string }).access_token;
  };
  const token = await newToken();
  return {
    cloud,
    device,
    user,
    token,
    newToken,
    write,
    logs,
    /** Moves the cloud's clock (not the device's). */
    advance: (ms: number) => {
      offset += ms;
    },
  };
}

// Fails if the cloud's connection layer does not check a handshake by its authentication (one
// without credentials upgraded, or refused otherwise than 401 with DPoP algs), or a device with
// a valid token is not served: hello, then the control channel.
test("in the cloud: refused without a token; with one, hello and the control channel", async (t) => {
  const r = await rig(t);
  const url = `ws://127.0.0.1:${r.cloud.port}/v1/device`;
  const refused = await new Promise<{ status: number; auth: string | undefined }>((resolve) => {
    const ws = new WebSocket(url);
    ws.on("error", () => {});
    ws.on("unexpected-response", (_req, res) =>
      resolve({ status: res.statusCode ?? 0, auth: res.headers["www-authenticate"] }),
    );
  });
  assert.equal(refused.status, 401);
  assert.match(refused.auth ?? "", /^DPoP .*algs="ES256"/);
  const ws = new WebSocket(url, {
    headers: {
      authorization: `DPoP ${r.token}`,
      dpop: await r.device.proof({ htu: CONNECT, accessToken: r.token }),
    },
  });
  const got: Record<string, unknown>[] = [];
  ws.on("message", (data) => got.push(JSON.parse(String(data)) as Record<string, unknown>));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  t.after(() => ws.close());
  const until = async (n: number) => {
    for (let i = 0; i < 200 && got.length < n; i++) await new Promise((s) => setTimeout(s, 5));
  };
  ws.send(JSON.stringify({ op: "hello", v: 1, device: { version: "0.1.0" }, queue: null }));
  await until(1);
  assert.equal(got[0]?.["ok"], true, JSON.stringify(got[0]));
  assert.equal(got[0]?.["device_id"], r.device.id);
  // The user as 5.10 names one, its stable identifier, never the internal id.
  assert.equal(got[0]?.["user"], stableIdOf(r.cloud.stores.control, r.user));
  assert.notEqual(got[0]?.["user"], r.user);
  ws.send(JSON.stringify({ id: "1", op: "sync.pull" }));
  await until(2);
  assert.deepEqual(got[1], { id: "1", ok: true, result: { snapshots: [] } });
  ws.send(JSON.stringify({ id: "2", op: "proposal.get", proposal_id: "nope" }));
  await until(3);
  assert.equal((got[2]?.["error"] as { code?: string } | undefined)?.code, "not_found");
});

type Rig = Awaited<ReturnType<typeof rig>>;
type Frame = Record<string, unknown>;
const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The device connected with its token, past hello: requests and what came. */
async function connect(r: Rig) {
  const ws = new WebSocket(`ws://127.0.0.1:${r.cloud.port}/v1/device`, {
    headers: {
      authorization: `DPoP ${r.token}`,
      dpop: await r.device.proof({ htu: CONNECT, accessToken: r.token }),
    },
  });
  const got: Frame[] = [];
  const closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
  ws.on("message", (data) => got.push(JSON.parse(String(data)) as Frame));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  const until = async (pred: () => boolean) => {
    for (let i = 0; i < 400 && !pred(); i++) await tick(5);
  };
  ws.send(JSON.stringify({ op: "hello", v: 1, device: { version: "0.1.0" }, queue: null }));
  await until(() => got.length > 0);
  const helloReply = got.shift() as Frame;
  let n = 0;
  return {
    ws,
    helloReply,
    got,
    closed,
    until,
    async ask(op: string, params: Frame = {}): Promise<Frame> {
      const id = `r${++n}`;
      ws.send(JSON.stringify({ id, op, ...params }));
      await until(() => got.some((f) => f["id"] === id));
      return got.find((f) => f["id"] === id) as Frame;
    },
    events: (name: string) => got.filter((f) => f["event"] === name),
  };
}

// Fails if, in the cloud, a control change is not pushed to the device, its messages do not go
// through the relay (sent, pushed after sync.ready, acked), or the relay's sweep does not run
// (an item past its retention is not dropped and its sender told).
test("in the cloud: events, the relay, its sweep", async (t) => {
  const r = await rig(t);
  r.cloud.control.createLine(r.user, { name: "team", rules: '{"version": 1}' });
  r.cloud.control.setDeviceLines(r.device.id, ["team"]);
  const d = await connect(r);
  t.after(() => d.ws.close());
  await d.ask("name.register", { line: "team", kind: "seat", name: "dev" });
  await d.ask("name.register", { line: "team", kind: "seat", name: "ops" });
  await d.until(() => d.events("sync.changed").length > 1);
  assert.equal(d.events("sync.changed")[0]?.["line"], "team", "a control change pushed");
  const envelope = (id: string) => ({
    id,
    line: "team",
    ts: new Date().toISOString(),
    subject: "seat.ops",
    from: { kind: "seat", name: "dev", instance: "1.1" },
    origin: "session",
    deliver: "now",
    reply_to: null,
    refs: [],
    body: "hi",
    sig: null,
  });
  const sent = await d.ask("msg.send", { envelope: envelope("01JDZ3AAAAAAAAAAAAAAAAAAAA") });
  assert.deepEqual(sent["result"], { accepted: true });
  await d.ask("sync.ready");
  await d.until(() => d.events("msg.deliver").length > 0);
  const queue = d.events("msg.deliver")[0]?.["queue"];
  assert.deepEqual((await d.ask("msg.ack", { queue }))["result"], {});
  const items = () => r.cloud.stores.relay.prepare("SELECT kind FROM items").all().length;
  assert.equal(items(), 0, "acked: gone");
  // Another, not acked: past the line's retention, the sweep drops it and tells its sender.
  d.ws.close();
  await d.closed;
  const again = await connect(r);
  t.after(() => again.ws.close());
  await again.ask("msg.send", { envelope: envelope("01JDZ3BBBBBBBBBBBBBBBBBBBB") });
  // Another sweep failing does not keep the relay's from running.
  r.cloud.proposals.sweep = () => {
    throw new Error("proposals' sweep failed");
  };
  r.advance(15 * 24 * 3600 * 1000);
  await again.ask("sync.ready");
  await again.until(() => again.events("msg.expired").length > 0);
  assert.deepEqual(again.events("msg.expired")[0]?.["seats"], ["ops"]);
  assert.ok(
    r.logs.some((l) => l.includes("proposals' sweep failed")),
    "the failure logged",
  );
});

// Fails if, in the cloud, auth.renew with a new token and proof is not taken, or a user taken
// off the admission list keeps the device's connection.
test("in the cloud: auth.renew; off the admission list, ended", async (t) => {
  const r = await rig(t);
  const d = await connect(r);
  const fresh = await r.newToken();
  const renewed = await d.ask("auth.renew", {
    access_token: fresh,
    dpop: await r.device.proof({ htu: CONNECT, accessToken: fresh }),
    device: "someone-else",
  });
  assert.deepEqual(renewed, { id: "r1", ok: true, result: {} });
  r.write([{ provider: "corp", account: "nobody" }]);
  assert.equal(await d.closed, 1008);
  assert.equal((d.got.at(-1)?.["error"] as { code?: string } | undefined)?.code, "not_admitted");
});

// Fails if a connection replaced by a newer one of the same device goes unrecorded (5.10: each
// replacement is recorded).
test("in the cloud: a replacement is logged", async (t) => {
  const r = await rig(t);
  const older = await connect(r);
  const newer = await connect(r);
  t.after(() => newer.ws.close());
  assert.equal(await older.closed, 1008);
  assert.ok(
    r.logs.some((l) => l.includes(r.device.id) && l.includes("replaced")),
    r.logs.join("\n"),
  );
});

// Fails if, in the cloud, the notices for a user's devices are not given at hello (with their
// seq), not pushed while the device is online, given again after notice.ack, or pushed to
// another user's device; or a malformed notice.ack is taken.
test("in the cloud: notices at hello, pushed, acknowledged", async (t) => {
  const r = await rig(t);
  const db = r.cloud.stores.control;
  addNotice(db, r.user, { event: "passkey.added" }, Date.now());
  const first = await connect(r);
  const notices = first.helloReply["notices"] as { seq: number; event: string }[];
  assert.deepEqual(
    notices.map((n) => [n.seq, n.event]),
    [[1, "passkey.added"]],
    "given at hello, with its seq",
  );
  first.ws.close();
  await first.closed;
  const d = await connect(r);
  t.after(() => d.ws.close());
  // Pushed while online; another user's is not.
  const other = new Accounts(db).login({
    issuer: "https://idp.example.com",
    subject: "u-2",
    provider: "corp",
    displayName: "Bob",
    email: null,
    emailVerified: false,
    orgs: [],
  });
  addNotice(db, other, { event: "passkey.reset" }, Date.now());
  addNotice(db, r.user, { event: "passkey.removed" }, Date.now());
  await d.until(() => d.events("passkey.removed").length > 0);
  assert.equal(d.events("passkey.removed")[0]?.["seq"], 2);
  assert.deepEqual(d.events("passkey.reset"), [], "another user's: not pushed");
  assert.equal(
    ((await d.ask("notice.ack", { seq: "x" }))["error"] as { code?: string } | undefined)?.code,
    "bad_request",
  );
  assert.deepEqual((await d.ask("notice.ack", { seq: 2 }))["result"], {});
  d.ws.close();
  await d.closed;
  const after = await connect(r);
  t.after(() => after.ws.close());
  assert.deepEqual(r.cloud.notices.noticesFor(r.device.id), [], "acknowledged: not given again");
});

// Fails if device.list is not there on a public deployment too (5.10: both deployments), lists
// another account's device, or does not list this device as self, with its check code and a
// last_seen from its connection.
test("in the cloud: device.list", async (t) => {
  const r = await rig(t);
  // Another account's device: never listed.
  const bob = new Accounts(r.cloud.stores.control).login({
    issuer: "https://idp.example.com",
    subject: "u-2",
    provider: "corp",
    displayName: "Bob",
    email: null,
    emailVerified: false,
    orgs: [],
  });
  const theirs = await FakeDevice.create();
  r.cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(theirs.id, bob, "bobs", new Date().toISOString());
  const d = await connect(r);
  t.after(() => d.ws.close());
  const listed = (await d.ask("device.list"))["result"] as {
    device: string;
    self: boolean;
    check_code: string;
    last_seen: number | null;
    revoked: boolean;
  }[];
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.device, r.device.id);
  assert.equal(listed[0]?.self, true);
  assert.equal(listed[0]?.revoked, false);
  assert.match(String(listed[0]?.check_code), /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  assert.equal(typeof listed[0]?.last_seen, "number");
});
