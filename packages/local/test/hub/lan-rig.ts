import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { WebSocket } from "ws";
import { signConfirmation } from "../../src/confirm-key.ts";
import { addLanDevice, addLanUser, initNetwork } from "../../src/hub/lan/accounts.ts";
import { fingerprintOf, pemOf } from "../../src/hub/lan/certificate.ts";
import { addConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import { recordDeviceSchema } from "../../src/hub/lan/device-schemas.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { hubSchema } from "../../src/hub/lan/hub-schema.ts";
import { type AddressCheck, movedAddressProblem } from "../../src/hub/lan/moved.ts";
import { openLanStores, startLanHub } from "../../src/hub/lan/start.ts";
import { canonicalize } from "../../src/hub/proposals/jcs.ts";
import { FakeDevice } from "./fake-device.ts";

// A LAN hub started in this process for tests, with accounts and devices that connect to it as
// the local process would: over TLS, its certificate pinned, a token renewed by the device key.

/** A network id: 16 bytes, 22 base64url characters (the preimage takes nothing else). */
export const NETWORK = Buffer.alloc(16, 0x2a).toString("base64url");

const LOOPBACK_ONLY = {
  address: null,
  explicit: false,
  interface: null,
  network: null,
  gateway: null,
};

/**
 * The address check of hub.moved and hub.transfer (movedAddressProblem) that also takes
 * loopback (127.0.0.0/8, ::1): for hubs on one machine, given in-process only.
 */
export const LOOPBACK_TOO: AddressCheck = (address) => {
  const problem = movedAddressProblem(address);
  if (problem === null) return null;
  const loop = /^https:\/\/(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(:\d+)?$/.test(String(address));
  return loop && /not one other devices reach/.test(problem) ? null : problem;
};

export interface Member {
  device: FakeDevice;
  /** The confirm key's private half; null: none registered. */
  key: KeyObject | null;
}

/** A device's control channel: requests answered by id. */
export class Channel {
  private readonly ws: WebSocket;
  private readonly waiting = new Map<string, (f: Record<string, unknown>) => void>();
  private n = 0;
  /** Frames not answering a request (events, the end frame), in order. */
  readonly unasked: Record<string, unknown>[] = [];
  /** Settled when the connection has closed. */
  readonly closed: Promise<void>;
  constructor(ws: WebSocket) {
    this.ws = ws;
    this.closed = new Promise((resolve) => ws.once("close", () => resolve()));
    // A connection that ends answers whatever waits with an error frame, never leaves it hanging.
    ws.on("close", () => {
      for (const [id, w] of this.waiting)
        w({ id, ok: false, error: { code: "connection_closed" } });
      this.waiting.clear();
    });
    ws.on("message", (data) => {
      const f = JSON.parse(String(data)) as Record<string, unknown>;
      const id = f["id"];
      const w = typeof id === "string" ? this.waiting.get(id) : this.waiting.get("hello");
      if (w === undefined) {
        this.unasked.push(f);
        return;
      }
      this.waiting.delete(typeof id === "string" ? id : "hello");
      w(f);
    });
  }
  /** `more`: what else the device says of itself (`rules_versions`). */
  hello(more: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      this.waiting.set("hello", resolve);
      this.ws.send(
        // As this batolin's device says it: its hub storage version too (0040).
        JSON.stringify({
          op: "hello",
          v: 1,
          device: { version: "0.2.0", hub_schema: hubSchema(), ...more },
          queue: null,
        }),
      );
    });
  }
  ask(op: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = `r${++this.n}`;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.ws.send(JSON.stringify({ id, op, ...params }));
    });
  }
  close(): void {
    this.ws.terminate();
  }
  /** Waits until an event `pred` takes has come (or `ms` passed): it, or null. */
  async event(
    pred: (f: Record<string, unknown>) => boolean,
    ms = 5000,
  ): Promise<Record<string, unknown> | null> {
    const end = Date.now() + ms;
    for (;;) {
      const f = this.unasked.find(pred);
      if (f !== undefined || Date.now() >= end) return f ?? null;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

export const result = (f: Record<string, unknown>) => {
  assert.equal(f["ok"], true, JSON.stringify(f));
  return f["result"] as Record<string, unknown>;
};
export const code = (f: Record<string, unknown>) =>
  (f["error"] as { code?: string } | undefined)?.code;

/**
 * A LAN hub with `joseph`'s devices (`admin`, the hub's own, and `spare`) and `maria`'s `other`;
 * each with a confirm key unless told otherwise.
 */
export async function rig(
  t: TestContext,
  o: {
    noKey?: readonly string[];
    now?: () => number;
    sweepMs?: number;
    onRetired?: () => void;
    onRekeyed?: () => void;
    /** The connections' peer address as the hub takes it (DeviceServerOptions.peerAddress). */
    peerAddress?: string;
    /** A LAN address to listen on besides 127.0.0.1 (127.0.0.2 on Linux, in tests). */
    lanAddress?: string;
    addressCheck?: AddressCheck;
  } = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-confirming-")));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hub = initHub(dir, {
    networkId: NETWORK,
    port: 0,
    listen:
      o.lanAddress === undefined
        ? LOOPBACK_ONLY
        : { ...LOOPBACK_ONLY, address: o.lanAddress, explicit: true },
  });
  const members: Record<"admin" | "spare" | "other", Member> = {
    admin: { device: await FakeDevice.create(), key: null },
    spare: { device: await FakeDevice.create(), key: null },
    other: { device: await FakeDevice.create(), key: null },
  };
  const stores = openLanStores(dir);
  const db = stores.control;
  const newKey = () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const j = publicKey.export({ format: "jwk" });
    return { privateKey, jwk: { kty: "EC", crv: "P-256", x: j.x, y: j.y } };
  };
  // The admin's device: registered with its key by the first start, as hub start does.
  const adminKey = newKey();
  members.admin.key = adminKey.privateKey;
  const { user } = initNetwork(db, {
    admin: "joseph",
    device: { id: members.admin.device.id, name: "box", confirmKey: adminKey.jwk },
  });
  addLanDevice(db, { id: members.spare.device.id, user, name: "spare" });
  const maria = addLanUser(db, "maria");
  addLanDevice(db, { id: members.other.device.id, user: maria, name: "other" });
  for (const [name, m] of Object.entries(members)) {
    if (name === "admin" || o.noKey?.includes(name)) continue;
    const k = newKey();
    addConfirmKey(db, { device: m.device.id, jwk: k.jwk });
    m.key = k.privateKey;
  }
  // Each as a device of this batolin, as its hello says (0040): a hand-over to it is checked so.
  for (const m of Object.values(members)) {
    recordDeviceSchema(db, m.device.id, "0.2.0", hubSchema(), 0);
  }
  stores.relay.close();
  db.close();
  const cloud = await startLanHub(dir, {
    log: () => {},
    ...(o.addressCheck === undefined ? {} : { addressCheck: o.addressCheck }),
    ...(o.now === undefined ? {} : { now: o.now }),
    ...(o.sweepMs === undefined ? {} : { sweepMs: o.sweepMs }),
    ...(o.onRetired === undefined ? {} : { onRetired: o.onRetired }),
    ...(o.onRekeyed === undefined ? {} : { onRekeyed: o.onRekeyed }),
    ...(o.peerAddress === undefined ? {} : { peerAddress: () => o.peerAddress as string }),
  });
  t.after(() => cloud.close());
  const origin = `https://127.0.0.1:${cloud.port}`;
  const channels: Channel[] = [];
  t.after(() => {
    for (const c of channels) c.close();
  });
  /** An access token of `m`'s device, by renewal. */
  const tokenOf = async (m: Member): Promise<string> => {
    const endpoint = `${origin}/oauth/token`;
    const tokenReply = await fetchPinned(cloud.port, hub.der, endpoint, {
      dpop: await m.device.proof({ htm: "POST", htu: endpoint }),
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: await m.device.assertion({ aud: `lan:${NETWORK}` }),
      }).toString(),
    });
    return JSON.parse(tokenReply)["access_token"] as string;
  };
  /** A connection of `m`'s device, its hello not sent yet. */
  const connectRaw = async (m: Member, from?: { localAddress: string }): Promise<Channel> => {
    const token = await tokenOf(m);
    const url = `wss://127.0.0.1:${cloud.port}/v1/device`;
    const ws = new WebSocket(url, {
      headers: {
        authorization: `DPoP ${token}`,
        dpop: await m.device.proof({ htu: url, accessToken: token }),
      },
      ca: [pemOf(hub.der)],
      checkServerIdentity: () => undefined,
      ...(from === undefined ? {} : { localAddress: from.localAddress }),
    } as unknown as ConstructorParameters<typeof WebSocket>[2]);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const ch = new Channel(ws);
    channels.push(ch);
    return ch;
  };
  /** A connection of `m`'s device, hello taken. */
  const connect = async (m: Member, from?: { localAddress: string }): Promise<Channel> => {
    const ch = await connectRaw(m, from);
    assert.equal((await ch.hello())["ok"], true);
    return ch;
  };
  /** `m`'s device submits a proposal of `kind` on `ch`: the reply frame. */
  const submit = async (
    ch: Channel,
    m: Member,
    kind: string,
    params: Record<string, unknown>,
    /** Beside the proposal, in the request. */
    more: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> => {
    const iat = Math.floor(Date.now() / 1000);
    const proposal = await m.device.submission({
      kind,
      params,
      aud: `lan:${NETWORK}`,
      iat,
      exp: iat + 15 * 60,
      jti: randomBytes(16).toString("base64url"),
    });
    return ch.ask("proposal.submit", { proposal, ...more });
  };
  /** `m` confirms (or rejects) proposal `id` on `ch` as 5.11 says: the reply frame. */
  const decide = async (
    ch: Channel,
    m: Member,
    id: string,
    kind: "confirm" | "reject" = "confirm",
  ): Promise<Record<string, unknown>> => {
    const shown = await ch.ask("proposal.show", { proposal_id: id });
    if (shown["ok"] !== true) return shown;
    const challenged = await ch.ask("proposal.challenge", { proposal_id: id });
    if (challenged["ok"] !== true) return challenged;
    const { nonce } = result(challenged) as { nonce: string };
    const signature = signConfirmation(
      m.key as KeyObject,
      kind,
      NETWORK,
      hashOf(result(shown)["content"]),
      nonce,
    );
    return ch.ask(`proposal.${kind}`, { proposal_id: id, nonce, signature });
  };
  /** The admin's proposal to revoke the spare device: its id. */
  const propose = async (ch: Channel): Promise<string> => {
    const iat = Math.floor(Date.now() / 1000);
    const proposal = await members.admin.device.submission({
      kind: "device.revoke",
      params: { device: members.spare.device.id },
      aud: `lan:${NETWORK}`,
      iat,
      // The proposal lives as long as this allows (at most 15 minutes): longer than a nonce.
      exp: iat + 15 * 60,
      jti: randomBytes(16).toString("base64url"),
    });
    return result(await ch.ask("proposal.submit", { proposal }))["proposal_id"] as string;
  };
  const reopen = () => {
    const s = openLanStores(dir);
    t.after(() => {
      s.relay.close();
      s.control.close();
    });
    return s.control;
  };
  /** A form POST to `path` with a DPoP proof by `device` (or a proof given): status and JSON. */
  const post = async (
    path: string,
    form: Record<string, string>,
    by: FakeDevice | { dpop: string },
  ): Promise<{ status: number; json: Record<string, unknown> }> => {
    const url = `${origin}${path}`;
    const dpop = "dpop" in by ? by.dpop : await by.proof({ htm: "POST", htu: url });
    const r = await postPinned(cloud.port, hub.der, url, {
      dpop,
      body: new URLSearchParams(form).toString(),
    });
    return { status: r.status, json: JSON.parse(r.body) as Record<string, unknown> };
  };
  return {
    members,
    connect,
    connectRaw,
    tokenOf,
    submit,
    decide,
    cloud,
    dir,
    hub,
    propose,
    reopen,
    post,
    origin,
    fingerprint: hub.file.certificate.fingerprint,
  };
}

/** A POST to the hub with its certificate pinned; the body. */
export async function fetchPinned(
  port: number,
  der: Buffer,
  url: string,
  o: { dpop: string; body: string },
): Promise<string> {
  return (await postPinned(port, der, url, o)).body;
}

/** A POST to the hub with its certificate pinned: the status and the body. */
export async function postPinned(
  port: number,
  der: Buffer,
  url: string,
  o: { dpop: string; body: string },
): Promise<{ status: number; body: string }> {
  const { request } = await import("node:https");
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", dpop: o.dpop },
        ca: [pemOf(der)],
        checkServerIdentity: (_h: string, c: { raw: Buffer }) =>
          fingerprintOf(c.raw) === fingerprintOf(der) ? undefined : new Error("not pinned"),
        agent: false,
        port,
      },
      (res) => {
        let body = "";
        res.on("data", (d) => {
          body += d;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(o.body);
  });
}

/** The SHA-256 of a proposal's content as a device computes it (JCS). */
export const hashOf = (content: unknown) =>
  createHash("sha256").update(canonicalize(content)).digest();
