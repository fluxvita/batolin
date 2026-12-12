import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { signConfirmation } from "../../src/confirm-key.ts";
import { ControlPlane } from "../../src/hub/control/plane.ts";
import { addLanDevice, addLanUser, initNetwork } from "../../src/hub/lan/accounts.ts";
import { fingerprintOf, pemOf } from "../../src/hub/lan/certificate.ts";
import {
  addConfirmKey,
  currentConfirmKey,
  revokeConfirmKeysOfDevice,
} from "../../src/hub/lan/confirm-keys.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { openLanStores, startLanHub } from "../../src/hub/lan/start.ts";
import { canonicalize } from "../../src/hub/proposals/jcs.ts";
import { FakeDevice } from "./fake-device.ts";

// Confirming proposals on a LAN hub's devices (5.11 "人在场"): proposal.list, show, challenge,
// confirm and reject on the control channel, checked in 5.11's order, against a hub started in
// this process and devices that connect to it as the local process would.

/** A network id: 16 bytes, 22 base64url characters (the preimage takes nothing else). */
const NETWORK = Buffer.alloc(16, 0x2a).toString("base64url");

const LOOPBACK_ONLY = {
  address: null,
  explicit: false,
  interface: null,
  network: null,
  gateway: null,
};

interface Member {
  device: FakeDevice;
  /** The confirm key's private half; null: none registered. */
  key: KeyObject | null;
}

/** A device's control channel: requests answered by id. */
class Channel {
  private readonly ws: WebSocket;
  private readonly waiting = new Map<string, (f: Record<string, unknown>) => void>();
  private n = 0;
  constructor(ws: WebSocket) {
    this.ws = ws;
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
      if (w === undefined) return;
      this.waiting.delete(typeof id === "string" ? id : "hello");
      w(f);
    });
  }
  hello(): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      this.waiting.set("hello", resolve);
      this.ws.send(
        JSON.stringify({ op: "hello", v: 1, device: { version: "0.2.0" }, queue: null }),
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
}

const result = (f: Record<string, unknown>) => {
  assert.equal(f["ok"], true, JSON.stringify(f));
  return f["result"] as Record<string, unknown>;
};
const code = (f: Record<string, unknown>) => (f["error"] as { code?: string } | undefined)?.code;

/**
 * A LAN hub with `julian`'s devices (`admin`, the hub's own, and `spare`) and `maria`'s `other`;
 * each with a confirm key unless told otherwise.
 */
async function rig(t: TestContext, o: { noKey?: readonly string[]; now?: () => number } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-confirming-")));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hub = initHub(dir, { networkId: NETWORK, port: 0, listen: LOOPBACK_ONLY });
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
    admin: "julian",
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
  stores.relay.close();
  db.close();
  const cloud = await startLanHub(dir, {
    log: () => {},
    ...(o.now === undefined ? {} : { now: o.now }),
  });
  t.after(() => cloud.close());
  const origin = `https://127.0.0.1:${cloud.port}`;
  const channels: Channel[] = [];
  t.after(() => {
    for (const c of channels) c.close();
  });
  /** A connection of `m`'s device, hello taken. */
  const connect = async (m: Member): Promise<Channel> => {
    const endpoint = `${origin}/oauth/token`;
    const tokenReply = await fetchPinned(cloud.port, hub.der, endpoint, {
      dpop: await m.device.proof({ htm: "POST", htu: endpoint }),
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: await m.device.assertion({ aud: `lan:${NETWORK}` }),
      }).toString(),
    });
    const token = JSON.parse(tokenReply)["access_token"] as string;
    const url = `wss://127.0.0.1:${cloud.port}/v1/device`;
    const ws = new WebSocket(url, {
      headers: {
        authorization: `DPoP ${token}`,
        dpop: await m.device.proof({ htu: url, accessToken: token }),
      },
      ca: [pemOf(hub.der)],
      checkServerIdentity: () => undefined,
    } as unknown as ConstructorParameters<typeof WebSocket>[2]);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const ch = new Channel(ws);
    channels.push(ch);
    assert.equal((await ch.hello())["ok"], true);
    return ch;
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
  return { members, connect, propose, reopen };
}

/** A POST to the hub with its certificate pinned; the body. */
async function fetchPinned(
  port: number,
  der: Buffer,
  url: string,
  o: { dpop: string; body: string },
): Promise<string> {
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
        res.on("end", () => resolve(body));
      },
    );
    req.on("error", reject);
    req.end(o.body);
  });
}

/** The SHA-256 of a proposal's content as a device computes it (JCS). */
const hashOf = (content: unknown) => createHash("sha256").update(canonicalize(content)).digest();

describe("confirming proposals on a LAN hub's devices (5.11)", () => {
  // Fails if a confirmation as 5.11 says (shown, the hash computed on the device, a challenge,
  // the signature over the preimage) is not carried out, or the proposal is not listed and
  // shown to the account that may confirm it.
  it("listed, shown, challenged, confirmed: carried out", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const listed = result(await ch.ask("proposal.list")) as unknown as {
      proposal_id: string;
      kind: string;
    }[];
    assert.deepEqual(
      listed.map((p) => [p.proposal_id, p.kind]),
      [[id, "device.revoke"]],
    );
    const shown = result(await ch.ask("proposal.show", { proposal_id: id }));
    assert.equal(shown["state"], "pending");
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
    const done = result(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature }));
    assert.deepEqual(done, { state: "confirmed" });
    const db = r.reopen();
    const spare = db
      .prepare("SELECT revoked_at FROM devices WHERE id = ?")
      .get(r.members.spare.device.id) as {
      revoked_at: string | null;
    };
    assert.notEqual(spare.revoked_at, null, "the spare device is revoked");
    assert.equal(currentConfirmKey(db, r.members.spare.device.id), null, "its confirm key with it");
  });

  // Fails if a rejection signed as a rejection is not taken, or a rejection's signature is
  // taken for a confirmation (the preimages differ by their domain).
  it("rejected with a rejection's signature; a rejection's not taken as a confirmation", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const content = result(await ch.ask("proposal.show", { proposal_id: id }))["content"];
    const key = r.members.admin.key as KeyObject;
    let { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    const asReject = signConfirmation(key, "reject", NETWORK, hashOf(content), nonce);
    assert.equal(
      code(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature: asReject })),
      "bad_credential",
    );
    ({ nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    });
    const rejected = signConfirmation(key, "reject", NETWORK, hashOf(content), nonce);
    assert.deepEqual(
      result(await ch.ask("proposal.reject", { proposal_id: id, nonce, signature: rejected })),
      {
        state: "rejected",
      },
    );
  });

  // Fails if a nonce counts that is not this connection's for this proposal, unexpired and
  // unused: used twice, replaced by a newer one, made up, or another connection's (the device
  // connecting again replaces its connection: the challenge goes with the old one).
  it("the nonce: this connection's, this proposal's, once, the latest", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const content = result(await ch.ask("proposal.show", { proposal_id: id }))["content"];
    const key = r.members.admin.key as KeyObject;
    const sign = (nonce: string) =>
      signConfirmation(key, "confirm", NETWORK, hashOf(content), nonce);
    const challenge = async (c: Channel) =>
      (result(await c.ask("proposal.challenge", { proposal_id: id })) as { nonce: string }).nonce;
    const confirm = (c: Channel, nonce: string, signature = sign(nonce)) =>
      c.ask("proposal.confirm", { proposal_id: id, nonce, signature });
    const first = await challenge(ch);
    const second = await challenge(ch);
    assert.equal(code(await confirm(ch, first)), "bad_request", "replaced by a newer one");
    const made = randomBytes(32).toString("base64url");
    assert.equal(code(await confirm(ch, made)), "bad_request", "made up");
    // Used once, whatever came of it: a wrong signature spends it too.
    assert.equal(code(await confirm(ch, second, sign(made))), "bad_credential");
    assert.equal(code(await confirm(ch, second)), "bad_request", "used");
    const third = await challenge(ch);
    const elsewhere = await r.connect(r.members.admin);
    assert.equal(code(await confirm(elsewhere, third)), "bad_request", "another connection's");
  });

  // Fails if a device of another account may see or decide the proposal, a device with no
  // confirm key may decide it, or a key not the device's own in force is taken.
  it("who: the account that may confirm, with its device's key in force", async (t) => {
    const r = await rig(t, { noKey: ["spare"] });
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const content = result(await ch.ask("proposal.show", { proposal_id: id }))["content"];
    const other = await r.connect(r.members.other);
    assert.equal(code(await other.ask("proposal.show", { proposal_id: id })), "not_found");
    assert.equal(code(await other.ask("proposal.challenge", { proposal_id: id })), "not_found");
    assert.deepEqual(result(await other.ask("proposal.list")), []);
    const { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    const byOther = signConfirmation(
      r.members.other.key as KeyObject,
      "confirm",
      NETWORK,
      hashOf(content),
      nonce,
    );
    assert.equal(
      code(await other.ask("proposal.confirm", { proposal_id: id, nonce, signature: byOther })),
      "not_allowed",
    );
    // The admin's connection, signed with another device's key: not its key in force.
    assert.equal(
      code(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature: byOther })),
      "bad_credential",
    );
    const spare = await r.connect(r.members.spare);
    const n2 = (
      result(await spare.ask("proposal.challenge", { proposal_id: id })) as { nonce: string }
    ).nonce;
    assert.equal(
      code(await spare.ask("proposal.confirm", { proposal_id: id, nonce: n2, signature: "AAAA" })),
      "not_allowed",
      "no key",
    );
  });

  // Fails if the hub takes a signature by a key that is not the connection's device's own in
  // force, even of a device of the same account.
  it("the connection's device's key only, not another device's of the same account", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const content = result(await ch.ask("proposal.show", { proposal_id: id }))["content"];
    const { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    const bySpare = signConfirmation(
      r.members.spare.key as KeyObject,
      "confirm",
      NETWORK,
      hashOf(content),
      nonce,
    );
    assert.equal(
      code(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature: bySpare })),
      "bad_credential",
    );
  });

  // Fails if a nonce is taken past its 5 minutes.
  it("a nonce past its 5 minutes: bad_request", async (t) => {
    let ahead = 0;
    const r = await rig(t, { now: () => Date.now() + ahead });
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const content = result(await ch.ask("proposal.show", { proposal_id: id }))["content"];
    const key = r.members.admin.key as KeyObject;
    const { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    ahead = 5 * 60_000 + 1000;
    const signature = signConfirmation(key, "confirm", NETWORK, hashOf(content), nonce);
    assert.equal(
      code(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature })),
      "bad_request",
    );
    // A new one now is good: what failed was the time alone.
    const fresh = (
      result(await ch.ask("proposal.challenge", { proposal_id: id })) as { nonce: string }
    ).nonce;
    const again = signConfirmation(key, "confirm", NETWORK, hashOf(content), fresh);
    assert.deepEqual(
      result(await ch.ask("proposal.confirm", { proposal_id: id, nonce: fresh, signature: again })),
      {
        state: "confirmed",
      },
    );
  });
});

describe("a device's revocation takes its confirm key in the same transaction (5.11)", () => {
  // Fails if the confirm key is revoked after the device's revocation is committed (a failure
  // between them leaves the key in force), or a failure in it does not undo the revocation.
  it("both or neither", (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-revoke-")));
    chmodSync(dir, 0o700);
    const stores = openLanStores(dir);
    t.after(() => {
      stores.relay.close();
      stores.control.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const db = stores.control;
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const j = publicKey.export({ format: "jwk" });
    initNetwork(db, {
      admin: "julian",
      device: { id: "dev-1", name: "box", confirmKey: { kty: "EC", crv: "P-256", x: j.x, y: j.y } },
    });
    const revoked = () =>
      (
        db.prepare("SELECT revoked_at FROM devices WHERE id = 'dev-1'").get() as {
          revoked_at: string | null;
        }
      ).revoked_at !== null;
    const failing = new ControlPlane({
      db,
      log: () => {},
      revokingIn: () => {
        throw new Error("the key could not be revoked");
      },
    });
    assert.throws(
      () => failing.inTransaction((ops) => ops.revokeDevice("dev-1")),
      /could not be revoked/,
    );
    assert.equal(revoked(), false, "the device's revocation undone");
    assert.notEqual(currentConfirmKey(db, "dev-1"), null);
    const plane = new ControlPlane({
      db,
      log: () => {},
      revokingIn: (d) => revokeConfirmKeysOfDevice(db, d),
    });
    plane.inTransaction((ops) => ops.revokeDevice("dev-1"));
    assert.equal(revoked(), true);
    assert.equal(currentConfirmKey(db, "dev-1"), null, "with its key");
  });
});

describe("kinds a LAN hub does not take (5.11)", () => {
  // Fails if a LAN hub takes a join key or an invitation proposal: confirmed, it would make a
  // secret nobody gets or nobody can redeem. The public deployment's are tested in proposals.
  it("join_key.issue, invite.create, invite.revoke, invite.accept: not_allowed at submission", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    for (const kind of ["join_key.issue", "invite.create", "invite.revoke", "invite.accept"]) {
      const iat = Math.floor(Date.now() / 1000);
      const proposal = await r.members.admin.device.submission({
        kind,
        params: {},
        aud: `lan:${NETWORK}`,
        iat,
        exp: iat + 60,
        jti: randomBytes(16).toString("base64url"),
      });
      const reply = await ch.ask("proposal.submit", { proposal });
      assert.equal(code(reply), "not_allowed", kind);
      assert.match((reply["error"] as { message: string }).message, /LAN hub/, kind);
    }
    assert.deepEqual(result(await ch.ask("proposal.list")), [], "none recorded");
  });
});
