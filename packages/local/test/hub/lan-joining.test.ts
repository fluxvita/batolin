import assert from "node:assert/strict";
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { confirmPage } from "../../src/cli/confirm-page.ts";
import { signConfirmation } from "../../src/confirm-key.ts";
import { ControlError } from "../../src/hub/control/errors.ts";
import { ControlPlane } from "../../src/hub/control/plane.ts";
import { PROPOSALS_CHANGED_MIN_MS } from "../../src/hub/device/server.ts";
import { thumbprint } from "../../src/hub/jws.ts";
import { initNetwork } from "../../src/hub/lan/accounts.ts";
import { currentConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import { hubStatus } from "../../src/hub/lan/control.ts";
import { joinCheckCode } from "../../src/hub/lan/join-check-code.ts";
import { Joining } from "../../src/hub/lan/joining.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { Proposals } from "../../src/hub/proposals/proposals.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { FakeDevice } from "./fake-device.ts";
import { type Channel, code, hashOf, NETWORK, result, rig } from "./lan-rig.ts";

// A device joining a LAN hub with a committed check code (5.11 "设备加入"): /lan/join/commit and
// /lan/join/reveal, the device code polled at the token endpoint, join.claim on a member's
// device and the device.approve proposal confirmed with that person's confirm key; the joining
// device's confirm key registered with it. Against a hub started in this process.

const DEVICE_CODE = "urn:ietf:params:oauth:grant-type:device_code";

type Rig = Awaited<ReturnType<typeof rig>>;

/** A device about to join: its key, its confirm key, n_d. */
/** `now`: the device's clock (a test that moves the hub's moves it too). */
async function joiner(now: () => number = Date.now) {
  const device = await FakeDevice.create(now);
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const j = publicKey.export({ format: "jwk" });
  const confirmJwk = { kty: "EC", crv: "P-256", x: j.x as string, y: j.y as string };
  const nD = randomBytes(32);
  return {
    device,
    confirmKey: privateKey,
    confirmJwk,
    confirmThumbprint: thumbprint(confirmJwk),
    nD,
    commit: createHash("sha256").update(nD).digest().toString("base64url"),
  };
}
type Joiner = Awaited<ReturnType<typeof joiner>>;

/** The same device and confirm key joining again: a fresh n_d. */
function again(j: Joiner): Joiner {
  const nD = randomBytes(32);
  return { ...j, nD, commit: createHash("sha256").update(nD).digest().toString("base64url") };
}

/** Pending joins written as the hub would, from `sources`, lasting a minute. */
function fill(r: Rig, sources: readonly string[]): void {
  const db = r.reopen();
  const now = Date.now();
  for (const source of sources) {
    db.prepare(
      `INSERT INTO lan_joins (join_id, device, confirm_jwk, confirm_key, device_name, source,
         commit_hash, n_h, created, expires) VALUES (?, ?, '{}', ?, 'x', ?, 'c', 'n', ?, ?)`,
    ).run(
      randomBytes(16).toString("base64url"),
      randomBytes(32).toString("base64url"),
      randomBytes(32).toString("base64url"),
      source,
      now,
      now + 60_000,
    );
  }
}

const commitForm = (j: Joiner, name = "laptop") => ({
  device_jwk: JSON.stringify(j.device.jwk),
  confirm_jwk: JSON.stringify(j.confirmJwk),
  device_name: name,
  commit: j.commit,
  rejoin: "false",
});

/** Commit and reveal: the reveal's reply, and n_h. */
async function commitAndReveal(r: Rig, j: Joiner, name?: string) {
  const c = await r.post(
    "/lan/join/commit",
    name === undefined ? commitForm(j) : commitForm(j, name),
    j.device,
  );
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const v = await r.post(
    "/lan/join/reveal",
    { join_id: c.json["join_id"] as string, n_d: j.nD.toString("base64url") },
    j.device,
  );
  assert.equal(v.status, 200, JSON.stringify(v.json));
  return { reveal: v.json, nH: c.json["n_h"] as string, commit: c.json };
}

const poll = (r: Rig, j: Joiner, deviceCode: string) =>
  r.post(
    "/oauth/token",
    { grant_type: DEVICE_CODE, client_id: "batolin", device_code: deviceCode },
    j.device,
  );

/** The admin claims `userCode` and confirms the device.approve proposal: its result. */
async function approve(r: Rig, ch: Channel, userCode: string) {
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
  return {
    id,
    shown,
    done: result(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature })),
  };
}

describe("a device joining a LAN hub (5.11)", () => {
  // Fails if the hub's check code is not 5.11's over what this join saw, the approval does not
  // carry the confirm key and the check code, the token is given before it or without the
  // account, network and certificate, or the confirm key is not registered with the device.
  it("committed, revealed, claimed, confirmed: joined with its confirm key", async (t) => {
    let ahead = 0;
    const r = await rig(t, { now: () => Date.now() + ahead });
    const ch = await r.connect(r.members.admin);
    const j = await joiner();
    const { reveal, nH, commit } = await commitAndReveal(r, j);
    assert.equal(commit["network_id"], NETWORK);
    const expected = joinCheckCode({
      device: j.device.id,
      confirmKey: j.confirmThumbprint,
      certificate: r.fingerprint,
      nD: j.nD.toString("base64url"),
      nH,
    });
    assert.equal(reveal["check_code"], expected);
    assert.equal(reveal["expires_in"], 300);
    const deviceCode = reveal["device_code"] as string;
    assert.equal((await poll(r, j, deviceCode)).json["error"], "authorization_pending");
    const { shown, done } = await approve(r, ch, reveal["user_code"] as string);
    const params = (shown["content"] as { params: Record<string, unknown> }).params;
    assert.equal(params["confirm_key"], j.confirmThumbprint);
    assert.equal(params["check_code"], expected);
    assert.equal(params["device"], j.device.id);
    assert.deepEqual(done, { state: "confirmed" });
    ahead = 6_000;
    const token = await poll(r, j, deviceCode);
    assert.equal(token.status, 200, JSON.stringify(token.json));
    assert.equal(token.json["device_id"], j.device.id);
    assert.equal(token.json["account"], "lan:joseph");
    assert.equal(token.json["network_id"], NETWORK);
    assert.equal(token.json["epoch"], 1);
    assert.equal(token.json["fingerprint"], r.fingerprint);
    const db = r.reopen();
    assert.equal(currentConfirmKey(db, j.device.id)?.thumbprint, j.confirmThumbprint);
    // The account's devices told (5.11 confirm_key.added), naming the device.
    const events = (
      db.prepare("SELECT event FROM user_notices ORDER BY id").all() as { event: string }[]
    ).map((n) => JSON.parse(n.event) as { event: string; device_name?: string });
    assert.ok(
      // by: the administrator's device it was approved on (5.11).
      events.some(
        (e) =>
          e.event === "confirm_key.added" &&
          e.device_name === "laptop" &&
          (e as { by?: unknown }).by === "box",
      ),
      JSON.stringify(events),
    );
  });

  // Fails if the hub registers a confirm key other than the one the join was made with (and the
  // person compared, in the check code), or approves the device without it.
  it("the confirm key changed after the claim: the approval fails, nothing registered", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const j = await joiner();
    const { reveal } = await commitAndReveal(r, j);
    const { proposal_id: id } = result(
      await ch.ask("join.claim", { user_code: reveal["user_code"] }),
    ) as { proposal_id: string };
    const other = await joiner();
    r.reopen()
      .prepare("UPDATE lan_joins SET confirm_jwk = ? WHERE device = ?")
      .run(JSON.stringify(other.confirmJwk), j.device.id);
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
    const done = result(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature }));
    assert.equal(done["state"], "failed");
    const db = r.reopen();
    assert.equal(db.prepare("SELECT 1 FROM devices WHERE id = ?").get(j.device.id), undefined);
    assert.equal(currentConfirmKey(db, j.device.id), null);
  });

  // Fails if a reveal by another key voids or completes the join, a wrong n_d does not void it,
  // or a voided join can be revealed again.
  it("the reveal: by the committing key, n_d as committed, else void", async (t) => {
    const r = await rig(t);
    const j = await joiner();
    const c = await r.post("/lan/join/commit", commitForm(j), j.device);
    const joinId = c.json["join_id"] as string;
    const stranger = await FakeDevice.create();
    const byStranger = await r.post(
      "/lan/join/reveal",
      { join_id: joinId, n_d: j.nD.toString("base64url") },
      stranger,
    );
    assert.equal(byStranger.json["error"], "invalid_dpop_proof");
    const wrong = await r.post(
      "/lan/join/reveal",
      { join_id: joinId, n_d: randomBytes(32).toString("base64url") },
      j.device,
    );
    assert.equal(wrong.json["error"], "invalid_grant");
    const after = await r.post(
      "/lan/join/reveal",
      { join_id: joinId, n_d: j.nD.toString("base64url") },
      j.device,
    );
    assert.equal(after.json["error"], "invalid_grant", "void");
    // A stranger's reveal left a join as it was.
    const k = await joiner();
    const c2 = await r.post("/lan/join/commit", commitForm(k), k.device);
    const form2 = { join_id: c2.json["join_id"] as string, n_d: k.nD.toString("base64url") };
    assert.equal(
      (await r.post("/lan/join/reveal", form2, stranger)).json["error"],
      "invalid_dpop_proof",
    );
    assert.equal((await r.post("/lan/join/reveal", form2, k.device)).status, 200);
  });

  // Fails if a user code is claimed twice, a claimed one is not counted as wrong, wrong ones are
  // not locked after 5, or a rejected approval still gives the device a token.
  it("join.claim: once, wrong codes locked after 5; a rejection denies the token", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const spare = await r.connect(r.members.spare);
    const j = await joiner();
    const { reveal } = await commitAndReveal(r, j);
    const userCode = reveal["user_code"] as string;
    const { proposal_id: id } = result(await ch.ask("join.claim", { user_code: userCode })) as {
      proposal_id: string;
    };
    assert.equal(code(await ch.ask("join.claim", { user_code: userCode })), "not_found", "claimed");
    for (let i = 0; i < 3; i++) {
      assert.equal(code(await ch.ask("join.claim", { user_code: "BCDF-GHJK" })), "not_found");
    }
    assert.equal(code(await ch.ask("join.claim", { user_code: "BCDF-GHJK" })), "not_found");
    assert.equal(code(await ch.ask("join.claim", { user_code: userCode })), "limit_reached");
    // Counted per account and device: the same account's other device is not locked.
    assert.equal(code(await spare.ask("join.claim", { user_code: "BCDF-GHJK" })), "not_found");
    const shown = result(await ch.ask("proposal.show", { proposal_id: id }));
    const { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    const signature = signConfirmation(
      r.members.admin.key as KeyObject,
      "reject",
      NETWORK,
      hashOf(shown["content"]),
      nonce,
    );
    assert.deepEqual(
      result(await ch.ask("proposal.reject", { proposal_id: id, nonce, signature })),
      { state: "rejected" },
    );
    const denied = await poll(r, j, reveal["device_code"] as string);
    assert.equal(denied.json["error"], "access_denied");
  });

  // Fails if join.claim by join.list's index does not make the same approval as by user code, an
  // index claimed already, never given or not a number is taken, a miss by index counts towards
  // the user code lock or is refused by it, or both or neither of user_code and index is taken.
  it("join.claim by index: once, not counted, not locked; one of the two", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const j = await joiner();
    const { reveal } = await commitAndReveal(r, j);
    const [one] = result(await ch.ask("join.list")) as unknown as [{ index: number }];
    for (const params of [{}, { user_code: reveal["user_code"], index: one.index }]) {
      assert.equal(code(await ch.ask("join.claim", params)), "bad_request", JSON.stringify(params));
    }
    for (const index of ["1", 1.5, -1]) {
      const got = code(await ch.ask("join.claim", { index }));
      assert.ok(got === "bad_request" || got === "not_found", `${String(index)}: ${got}`);
    }
    // Misses by index, more than the lock's 5: not counted.
    for (let i = 0; i < 6; i++) {
      assert.equal(code(await ch.ask("join.claim", { index: one.index + 1000 })), "not_found");
    }
    const { proposal_id: id } = result(await ch.ask("join.claim", { index: one.index })) as {
      proposal_id: string;
    };
    const shown = result(await ch.ask("proposal.show", { proposal_id: id }));
    const params = (shown["content"] as { kind: string; params: Record<string, unknown> }).params;
    assert.equal((shown["content"] as { kind: string }).kind, "device.approve");
    assert.equal(params["check_code"], reveal["check_code"]);
    assert.equal(code(await ch.ask("join.claim", { index: one.index })), "not_found", "claimed");
    // The user code lock still counts user codes, and an index is claimed while it is locked.
    for (let i = 0; i < 5; i++) {
      assert.equal(code(await ch.ask("join.claim", { user_code: "BCDF-GHJK" })), "not_found");
    }
    assert.equal(code(await ch.ask("join.claim", { user_code: "BCDF-GHJK" })), "limit_reached");
    const k = await joiner();
    await commitAndReveal(r, k, "desk");
    const waiting = result(await ch.ask("join.list")) as unknown as {
      index: number;
      device_name: string;
    }[];
    const desk = waiting.find((w) => w.device_name === "desk") as { index: number };
    assert.ok(
      typeof result(await ch.ask("join.claim", { index: desk.index }))["proposal_id"] === "string",
    );
  });

  // Fails if pending joins are not limited per source address.
  it("pending joins: 2 per source address", async (t) => {
    const r = await rig(t);
    for (let i = 0; i < 2; i++) {
      const j = await joiner();
      assert.equal((await r.post("/lan/join/commit", commitForm(j), j.device)).status, 200);
    }
    const third = await joiner();
    const refused = await r.post("/lan/join/commit", commitForm(third), third.device);
    assert.equal(refused.status, 429);
    assert.equal(refused.json["batolin_error"], "limit_reached");
  });

  // Fails if a device that asks again (its first command ended) waits beside its old request: listed
  // twice, its old one approvable, or taking the places of its address; or if the wait is not said.
  it("asked again by the same device: the newer one stands", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const j = await joiner();
    const first = await commitAndReveal(r, j, "desk");
    const claimed = result(await ch.ask("join.claim", { user_code: first.reveal["user_code"] }));
    for (let i = 0; i < 2; i++) await commitAndReveal(r, j, "desk");
    const waiting = result(await ch.ask("join.list")) as unknown as { device_name: string }[];
    assert.deepEqual(
      waiting.map((w) => w.device_name),
      ["desk"],
    );
    const old = result(await ch.ask("proposal.show", { proposal_id: claimed["proposal_id"] }));
    assert.deepEqual([old["state"], old["reason"]], ["cancelled", "join_superseded"]);
    const other = await joiner();
    await commitAndReveal(r, other, "lap");
    const third = await joiner();
    const refused = await r.post("/lan/join/commit", commitForm(third), third.device);
    assert.equal(refused.status, 429, "another device's do take places");
    assert.match(String(refused.json["error_description"]), /expires in \d+ (minutes|seconds)/);
    const left = result(await ch.ask("join.list")) as unknown as unknown[];
    assert.equal(left.length, 2, "nobody else's voided");
    // The address's two places are its own old one's and another's: it is not turned away.
    await commitAndReveal(r, j, "desk");
  });

  // Fails if a source's joins are counted by the exact address rather than as the rate counts
  // them (an IPv4-mapped address as the IPv4 one, an IPv6 one by its /64).
  it("pending joins: a source counted by its key", async (t) => {
    const r = await rig(t);
    fill(r, ["::ffff:127.0.0.1", "::FFFF:127.0.0.1"]);
    const j = await joiner();
    const refused = await r.post("/lan/join/commit", commitForm(j), j.device);
    assert.equal(refused.status, 429, JSON.stringify(refused.json));
  });

  // Fails if pending joins are not limited to 32 in all.
  it("pending joins: 32 in all", async (t) => {
    const r = await rig(t);
    fill(
      r,
      Array.from({ length: 31 }, (_, i) => `198.51.100.${i + 1}`),
    );
    const j = await joiner();
    assert.equal((await r.post("/lan/join/commit", commitForm(j), j.device)).status, 200);
    const k = await joiner();
    const refused = await r.post("/lan/join/commit", commitForm(k), k.device);
    assert.equal(refused.status, 429, JSON.stringify(refused.json));
    assert.equal(refused.json["batolin_error"], "limit_reached");
  });

  // Fails if a commit not revealed lasts past its 60 s.
  it("a commit not revealed: 60 s", async (t) => {
    let ahead = 0;
    const r = await rig(t, { now: () => Date.now() + ahead });
    const j = await joiner();
    const c = await r.post("/lan/join/commit", commitForm(j), j.device);
    ahead = 61_000;
    const late = await r.post(
      "/lan/join/reveal",
      { join_id: c.json["join_id"] as string, n_d: j.nD.toString("base64url") },
      j.device,
    );
    assert.equal(late.json["error"], "invalid_grant");
  });

  // Fails if a commit is taken with a confirm key registered before (another device's), or with
  // the device key as the confirm key (the device key could then sign confirmations).
  it("the confirm key: not registered before, not the device key", async (t) => {
    const r = await rig(t);
    const j = await joiner();
    const theirs = createPublicKey(r.members.admin.key as KeyObject).export({ format: "jwk" });
    const taken = await r.post(
      "/lan/join/commit",
      {
        ...commitForm(j),
        confirm_jwk: JSON.stringify({ kty: "EC", crv: "P-256", x: theirs.x, y: theirs.y }),
      },
      j.device,
    );
    assert.equal(taken.json["error"], "invalid_request");
    assert.match(String(taken.json["error_description"]), /registered already/);
    const same = await r.post(
      "/lan/join/commit",
      { ...commitForm(j), confirm_jwk: JSON.stringify(j.device.jwk) },
      j.device,
    );
    assert.equal(same.json["error"], "invalid_request");
    assert.match(String(same.json["error_description"]), /device key/);
  });

  // Fails if a device approved that never got its token cannot join again with the confirm key
  // it was approved with (5.10: approved again), or can with another one (only a reset changes
  // it).
  it("approved, no token: joins again with its confirm key, not with another", async (t) => {
    let ahead = 0;
    const r = await rig(t, { now: () => Date.now() + ahead });
    const admin = await r.connect(r.members.admin);
    const j = await joiner();
    const first = await commitAndReveal(r, j);
    assert.deepEqual((await approve(r, admin, first.reveal["user_code"] as string)).done, {
      state: "confirmed",
    });
    const other = await joiner();
    const swapped = { ...again(j), confirmJwk: other.confirmJwk };
    const refused = await r.post("/lan/join/commit", commitForm(swapped), j.device);
    assert.equal(refused.json["error"], "invalid_request");
    const second = await commitAndReveal(r, again(j));
    assert.deepEqual((await approve(r, admin, second.reveal["user_code"] as string)).done, {
      state: "confirmed",
    });
    ahead = 6_000;
    const token = await poll(r, j, second.reveal["device_code"] as string);
    assert.equal(token.status, 200, JSON.stringify(token.json));
    assert.equal(currentConfirmKey(r.reopen(), j.device.id)?.thumbprint, j.confirmThumbprint);
  });

  // Fails if a LAN hub takes a join key, has the public deployment's device authorization, or
  // takes a rejoin with no record marked for it (5.11).
  it("no join key, no device_authorization, no rejoin unmarked", async (t) => {
    const r = await rig(t);
    const j = await joiner();
    const key = await r.post(
      "/oauth/token",
      {
        grant_type: "urn:batolin:params:oauth:grant-type:join_key",
        join_key: "x".repeat(43),
        device_jwk: JSON.stringify(j.device.jwk),
        device_name: "laptop",
      },
      j.device,
    );
    assert.equal(key.json["error"], "unsupported_grant_type");
    const auth = await r.post(
      "/oauth/device_authorization",
      { client_id: "batolin", device_jwk: JSON.stringify(j.device.jwk), device_name: "laptop" },
      j.device,
    );
    assert.equal(auth.status, 404);
    const rejoin = await r.post("/lan/join/commit", { ...commitForm(j), rejoin: "true" }, j.device);
    assert.equal(rejoin.json["error"], "invalid_grant");
  });
});

describe("members and pending joins (5.11)", () => {
  // Fails if join.list leaves out a revealed join, lists one only committed, shows a user code,
  // or join.reject does not clear it (the new device's poll denied, the list empty after); or
  // hub status does not count the joins waiting as join.list lists them (5.11).
  it("join.list and join.reject", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.spare);
    const j = await joiner();
    const { reveal } = await commitAndReveal(r, j);
    const k = await joiner();
    assert.equal((await r.post("/lan/join/commit", commitForm(k, "desk"), k.device)).status, 200);
    const listed = result(await ch.ask("join.list")) as unknown as Record<string, unknown>[];
    assert.equal(listed.length, 1, "the committed one is not listed");
    assert.equal((await hubStatus(r.dir))?.pending_joins, 1, "hub status: one waiting");
    const [one] = listed as [Record<string, unknown>];
    assert.deepEqual(Object.keys(one).sort(), [
      "address",
      "created",
      "device_name",
      "index",
      "rejoin",
    ]);
    assert.equal(one["device_name"], "laptop");
    assert.equal(one["address"], "127.0.0.1");
    assert.equal(one["rejoin"], false);
    assert.ok(!JSON.stringify(listed).includes(String(reveal["user_code"]).replace("-", "")));
    assert.equal(
      code(await ch.ask("join.reject", { index: (one["index"] as number) + 1000 })),
      "not_found",
    );
    assert.deepEqual(result(await ch.ask("join.reject", { index: one["index"] })), {});
    assert.deepEqual(result(await ch.ask("join.list")), []);
    assert.equal((await hubStatus(r.dir))?.pending_joins, 0, "hub status: none after");
    assert.equal(code(await ch.ask("join.reject", { index: one["index"] })), "not_found", "gone");
    const denied = await poll(r, j, reveal["device_code"] as string);
    assert.equal(denied.json["error"], "access_denied");
  });

  // Fails if device.withdraw leaves the device or its confirm key in force, or its connection
  // open.
  it("device.withdraw: the device itself revoked, its confirm key with it", async (t) => {
    let ahead = 0;
    const r = await rig(t, { now: () => Date.now() + ahead });
    const admin = await r.connect(r.members.admin);
    const j = await joiner();
    const { reveal } = await commitAndReveal(r, j);
    assert.deepEqual((await approve(r, admin, reveal["user_code"] as string)).done, {
      state: "confirmed",
    });
    ahead = 6_000;
    assert.equal((await poll(r, j, reveal["device_code"] as string)).status, 200);
    const joined = await r.connect({ device: j.device, key: j.confirmKey });
    // Another device named: ignored, the caller's own withdrawn. Answered before it ends.
    assert.deepEqual(
      result(await joined.ask("device.withdraw", { device: r.members.spare.device.id })),
      {},
    );
    // Ended by the hub at once; not by this test giving up.
    const ended = await Promise.race([
      joined.closed.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5_000)),
    ]);
    assert.ok(ended, "the connection ended");
    assert.ok(
      joined.unasked.some((f) => JSON.stringify(f).includes('"revoked"')),
      JSON.stringify(joined.unasked),
    );
    const db = r.reopen();
    const row = db.prepare("SELECT revoked_at FROM devices WHERE id = ?").get(j.device.id) as {
      revoked_at: string | null;
    };
    assert.notEqual(row.revoked_at, null);
    assert.equal(currentConfirmKey(db, j.device.id), null);
    // Its confirm key's revocation told (5.11 confirm_key.revoked).
    assert.ok(
      (db.prepare("SELECT event FROM user_notices").all() as { event: string }[]).some((n) => {
        const e = JSON.parse(n.event) as { event: string; device_name?: string; by?: unknown };
        // Withdrawn by itself: confirmed on no device (by null, 5.11).
        return e.event === "confirm_key.revoked" && e.device_name === "laptop" && e.by === null;
      }),
    );
    const spare = db
      .prepare("SELECT revoked_at FROM devices WHERE id = ?")
      .get(r.members.spare.device.id) as { revoked_at: string | null };
    assert.equal(spare.revoked_at, null, "the device named is not revoked");
  });

  // Fails if the administrator's last device can withdraw (no one could approve a device or
  // confirm anything after), or a device that is not the last is refused.
  it("device.withdraw: not the administrator's last device", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const spare = await r.connect(r.members.spare);
    assert.deepEqual(result(await spare.ask("device.withdraw")), {});
    await spare.closed;
    const refused = await admin.ask("device.withdraw");
    assert.equal(code(refused), "not_allowed");
    assert.match(String((refused["error"] as { message: string }).message), /last device/);
    const row = r
      .reopen()
      .prepare("SELECT revoked_at FROM devices WHERE id = ?")
      .get(r.members.admin.device.id) as { revoked_at: string | null };
    assert.equal(row.revoked_at, null);
  });

  // Fails if an index is given again after its join is gone (a member would clear another join
  // than the one listed).
  it("join.list's index: never given again", async (t) => {
    let ahead = 0;
    const r = await rig(t, { now: () => Date.now() + ahead });
    const ch = await r.connect(r.members.spare);
    await commitAndReveal(r, await joiner());
    const [first] = result(await ch.ask("join.list")) as unknown as [{ index: number }];
    // Two hours on: the first expired, and its row taken away by the next commit.
    ahead = 2 * 3_600_000;
    await commitAndReveal(r, await joiner(() => Date.now() + ahead));
    const listed = result(await ch.ask("join.list")) as unknown as { index: number }[];
    assert.equal(listed.length, 1);
    assert.ok((listed[0]?.index ?? 0) > first.index, JSON.stringify([first, listed]));
    assert.equal(code(await ch.ask("join.reject", { index: first.index })), "not_found");
    assert.equal((result(await ch.ask("join.list")) as unknown as unknown[]).length, 1);
  });

  // Fails if clearing a claimed join leaves its approval pending (listed, confirmable), or the
  // device can still be registered through it.
  it("join.reject of a claimed join: its approval cancelled", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const j = await joiner();
    const { reveal } = await commitAndReveal(r, j);
    const { proposal_id: id } = result(
      await admin.ask("join.claim", { user_code: reveal["user_code"] }),
    ) as { proposal_id: string };
    const [one] = result(await admin.ask("join.list")) as unknown as [{ index: number }];
    assert.deepEqual(result(await admin.ask("join.reject", { index: one.index })), {});
    const shown = result(await admin.ask("proposal.show", { proposal_id: id }));
    assert.equal(shown["state"], "cancelled");
    assert.equal(shown["reason"], "join_rejected");
    assert.deepEqual(result(await admin.ask("proposal.list")), []);
    assert.equal(code(await admin.ask("proposal.challenge", { proposal_id: id })), "not_found");
    const db = r.reopen();
    assert.equal(db.prepare("SELECT 1 FROM devices WHERE id = ?").get(j.device.id), undefined);
    assert.equal(currentConfirmKey(db, j.device.id), null);
  });

  // Fails if a join approved but whose token is not taken yet can be cleared.
  it("join.reject: not a join approved already", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const j = await joiner();
    const { reveal } = await commitAndReveal(r, j);
    const [one] = result(await admin.ask("join.list")) as unknown as [{ index: number }];
    assert.deepEqual((await approve(r, admin, reveal["user_code"] as string)).done, {
      state: "confirmed",
    });
    assert.equal(code(await admin.ask("join.reject", { index: one.index })), "not_found");
  });
});

describe('whose computer it is, passed on by an approval (5.11 "放开")', () => {
  // Fails if the hub does not pass it on as it carries the approval out: a computer whose check code
  // was compared on a known one would be listed as unknown, or one approved on an unknown one not.
  for (const known of [true, false])
    it(`approved on a computer that is ${known ? "" : "not "}known`, async (t) => {
      const r = await rig(t);
      const ch = await r.connect(r.members.admin);
      const db = r.reopen();
      const rows = (device: string) =>
        db
          .prepare("SELECT owner FROM lan_known_devices WHERE device = ? ORDER BY owner")
          .all(device)
          .map((x) => (x as { owner: string }).owner);
      const put = db.prepare("INSERT INTO lan_known_devices (owner, device) VALUES (?, ?)");
      // hub start's is known to everyone from the start; here to one owner more, or to nobody.
      assert.deepEqual(rows(r.members.admin.device.id), [""]);
      if (known) put.run("an-owner", r.members.admin.device.id);
      else db.prepare("DELETE FROM lan_known_devices").run();
      const j = await joiner();
      // Of the key's earlier time here: not of this one.
      put.run("another-owner", j.device.id);
      const { reveal } = await commitAndReveal(r, j, "laptop");
      const { done } = await approve(r, ch, reveal["user_code"] as string);
      assert.deepEqual(done, { state: "confirmed" });
      assert.deepEqual(rows(j.device.id), known ? ["", "an-owner"] : []);
    });
});

describe("device.approve's params by deployment (5.10, 5.11)", () => {
  // Fails if a LAN hub takes an approval without the confirm key and the check code (it would
  // register a device with no confirm key), or a public deployment takes one with them.
  it("a LAN hub's carry confirm_key and check_code; a public deployment's do not", (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-approve-")));
    chmodSync(dir, 0o700);
    const stores = openLanStores(dir);
    t.after(() => {
      stores.relay.close();
      stores.control.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const db = stores.control;
    const { user } = initNetwork(db, {
      admin: "joseph",
      device: { id: "dev-1", name: "box", confirmKey: confirmJwk() },
    });
    const control = new ControlPlane({ db, log: () => {} });
    const base = {
      device_name: "laptop",
      device: Buffer.alloc(32, 1).toString("base64url"),
      authorized_at: 1_800_000_000,
      source: "192.0.2.7",
    };
    const lanParams = {
      ...base,
      confirm_key: Buffer.alloc(32, 2).toString("base64url"),
      check_code: "0WW6K-1XQ2A",
    };
    const make = (p: Proposals, params: Record<string, unknown>) =>
      p.create({ kind: "device.approve", params } as never, { user, device: null });
    const refused = (err: unknown) => err instanceof ControlError && err.code === "bad_request";
    const lan = new Proposals({ db, origin: "lan:x", control, approvingIn: () => {} });
    t.after(() => lan.close());
    for (const missing of ["confirm_key", "check_code"] as const) {
      const { [missing]: _gone, ...rest } = lanParams;
      assert.throws(() => make(lan, rest), refused, `LAN without ${missing}`);
    }
    assert.throws(() => make(lan, base), refused, "LAN without either");
    assert.throws(() => make(lan, { ...lanParams, check_code: "0ww6k-1xq2a" }), refused);
    assert.ok(make(lan, lanParams).proposal_id);
    const cloud = new Proposals({ db, origin: "https://cloud.example", control });
    t.after(() => cloud.close());
    assert.throws(() => make(cloud, lanParams), refused, "public with both");
    assert.throws(() => make(cloud, { ...base, check_code: "0WW6K-1XQ2A" }), refused);
    assert.ok(make(cloud, base).proposal_id);
  });
});

describe("device.approve's confirmation page (5.11)", () => {
  // Fails if the page made from a real hub's device.approve shows the joining device as one the
  // account proposed it from ("proposed by … on device …"): its name is its own say, and it is
  // no device of the account yet; or does not say to compare the check code.
  it("a new device that calls itself …, asking; never proposed by", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const j = await joiner();
    const { reveal } = await commitAndReveal(r, j);
    const { proposal_id: id } = result(
      await ch.ask("join.claim", { user_code: reveal["user_code"] }),
    ) as { proposal_id: string };
    const shown = result(await ch.ask("proposal.show", { proposal_id: id }));
    const page = confirmPage(shown["content"] as Record<string, unknown>, "en").join("\n");
    assert.match(
      page,
      /a new device asks to join lan:joseph; compare the check code.*\n {2}Once approved, it is a computer of yours: .*\n {2}the name it gives itself:\n {2}│ "[^"]+"/,
    );
    assert.doesNotMatch(page, /proposed by|on device/);
  });
});

describe("joins.changed and accounts.changed (5.11)", () => {
  const told = (ch: Channel, event: string) =>
    ch.unasked.filter((f) => f["event"] === event).length;

  // Fails if a join revealed or rejected is not told to every member device online (any member
  // may claim or clear one), or more within a second are not merged into one after it.
  it("joins.changed: to every member, on a reveal and a rejection, once a second each", async (t) => {
    const r = await rig(t);
    const { admin, other } = r.members;
    const a = await r.connect(admin);
    const o = await r.connect(other);
    const first = await joiner();
    await commitAndReveal(r, first);
    assert.ok(await a.event((f) => f["event"] === "joins.changed"), "admin told");
    assert.ok(await o.event((f) => f["event"] === "joins.changed"), "another account's member too");
    // A second reveal and a rejection within the second: one more, once it is up.
    await commitAndReveal(r, await joiner(), "phone");
    const listed = result(await a.ask("join.list")) as unknown as { index: number }[];
    result(await a.ask("join.reject", { index: listed[0]?.index }));
    assert.equal(told(a, "joins.changed"), 1, "within the second: not yet");
    await new Promise((resolve) => setTimeout(resolve, PROPOSALS_CHANGED_MIN_MS + 300));
    assert.equal(told(a, "joins.changed"), 2, "merged into one");
    assert.equal(told(o, "joins.changed"), 2);
    // A rejection alone is told too.
    const left = result(await a.ask("join.list")) as unknown as { index: number }[];
    result(await a.ask("join.reject", { index: left[0]?.index }));
    await new Promise((resolve) => setTimeout(resolve, PROPOSALS_CHANGED_MIN_MS + 300));
    assert.equal(told(a, "joins.changed"), 3, "the rejection");
  });

  // Fails if an account reported (new or changed) is not told to its user's other devices online,
  // is told to the device that reported it or to another user's, or one reported again unchanged
  // is told.
  it("accounts.changed: to the user's other devices, on a change only", async (t) => {
    const r = await rig(t);
    const { admin, spare, other } = r.members;
    const a = await r.connect(admin);
    const s = await r.connect(spare);
    const o = await r.connect(other);
    const report = {
      account_ref: "QWxpY2VBY2NvdW50UmVmMDE",
      host: "claude-code",
      account_label: "work",
      quota: { state: "unknown", reason: "not_read" },
    };
    result(await a.ask("account.report", report));
    assert.ok(await s.event((f) => f["event"] === "accounts.changed"), "the user's other device");
    await new Promise((resolve) => setTimeout(resolve, PROPOSALS_CHANGED_MIN_MS + 300));
    result(await a.ask("account.report", report));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(told(s, "accounts.changed"), 1, "the same again: not told");
    assert.equal(told(a, "accounts.changed"), 0, "not to the device that reported it");
    assert.equal(told(o, "accounts.changed"), 0, "not to another user's");
  });

  // Fails if the merging within a second is by device only (not by event and device): three
  // different events within the same second must all reach the device.
  it("merged per event and device: three events in one second all arrive", async (t) => {
    const r = await rig(t);
    const { admin, spare } = r.members;
    const a = await r.connect(admin);
    const s = await r.connect(spare);
    result(await r.submit(a, admin, "device.revoke", { device_name: "box" }));
    await commitAndReveal(r, await joiner());
    result(
      await a.ask("account.report", {
        account_ref: "QWxpY2VBY2NvdW50UmVmMDE",
        host: "claude-code",
        account_label: "work",
        quota: { state: "unknown", reason: "not_read" },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    for (const event of ["proposals.changed", "joins.changed", "accounts.changed"]) {
      assert.equal(told(s, event), 1, event);
    }
  });
});

// Fails if a join waiting for approval running out is not told when it expires (joins.changed:
// the timer for the earliest expiry), or a look that finds nothing changed tells anyway.
it("Joining: told at a join's expiry, by its timer", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-joins-expiry-")));
  chmodSync(dir, 0o700);
  const stores = openLanStores(dir);
  t.after(() => {
    stores.relay.close();
    stores.control.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = stores.control;
  let now = 1_000_000;
  const timers: { at: number; fn: () => void }[] = [];
  const joining = new Joining({
    db,
    registration: {} as never,
    proposals: {} as never,
    control: {} as never,
    fingerprint: "f",
    networkId: NETWORK,
    epoch: 1,
    now: () => now,
    timers: {
      setTimeout: (fn, ms) => {
        timers.push({ at: now + ms, fn });
        return timers.length - 1;
      },
      clearTimeout: (h) => {
        if (typeof h === "number" && timers[h] !== undefined) timers[h].fn = () => {};
      },
    },
  });
  let told = 0;
  joining.onChanged(() => told++);
  joining.recheck();
  assert.equal(told, 0, "nothing waiting: nothing to tell");
  // A revealed join, waiting, lasting a minute.
  db.prepare(
    `INSERT INTO lan_joins (join_id, device, confirm_jwk, confirm_key, device_name, source,
       commit_hash, n_h, created, expires, device_code_hash) VALUES
       ('j1', 'd1', '{}', 'k', 'laptop', '127.0.0.1', 'c', 'n', ?, ?, 'h1')`,
  ).run(now, now + 60_000);
  db.prepare(
    `INSERT INTO device_authorizations (device_code_hash, user_code, device, device_name, source,
       created, expires, interval_s) VALUES ('h1', 'UC1', 'd1', 'laptop', '127.0.0.1', ?, ?, 5)`,
  ).run(now, now + 60_000);
  joining.recheck();
  assert.equal(told, 1, "it appeared");
  const timer = timers.at(-1);
  assert.ok(timer !== undefined && timer.at >= now + 60_000, "its expiry waited for");
  now = timer.at;
  timer.fn();
  assert.equal(told, 2, "told at its expiry");
});
