import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { requestFrame } from "../src/client.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { LineNames } from "../src/cloud/line-names.ts";
import { DEVICE_KEY_FILE, type DeviceKey, deviceKey } from "../src/device-key.ts";
import { prepareHome } from "../src/home.ts";
import {
  type ProposalChannel,
  type ProposalOptions,
  proposalHandlers,
} from "../src/local/cloud-proposals.ts";
import type { RequestContext, RequestHandler } from "../src/local/connections.ts";
import type { CachedLine } from "../src/local/store/cloud-lines.ts";
import { assertNotRoot, LAN_PIN, Sandbox } from "./helpers.ts";

assertNotRoot();

// cloud.propose and cloud.proposal (4.14, 5.10): the local process signs a device's proposal and
// submits it on its control channel (stood in for here), and forwards proposal.get.

const ORIGIN = "https://cloud.example.test";
const ID = "AbCdEfGhIjKlMnOpQrStUv";
const OPERATOR: Caller = { kind: "operator", line: "default" };
const SEAT = { kind: "seat", line: "default", name: "dev" } as unknown as Caller;
const NOW = 1_800_000_000_000;

interface Rig {
  home: string;
  key: DeviceKey;
  sent: { op: string; params: Record<string, unknown> }[];
  replies: unknown[];
  call: (op: string, frame: Record<string, unknown>, caller?: Caller) => Promise<unknown>;
  /** The control connection's number the channel reports (cloud.control). */
  connection: { id: number | null };
}

/** A joined device (cloud.json for its key) and a channel that answers from `replies`. */
function rig(
  t: TestContext,
  {
    join: joinIt = true,
    lines,
    connected,
    mode,
  }: {
    join?: boolean;
    lines?: ProposalOptions["lines"];
    connected?: () => boolean;
    mode?: "cloud" | "lan";
  } = {},
  approved?: ProposalOptions["approved"],
  more: Partial<ProposalOptions> = {},
): Rig {
  const home = prepareHome(join(new Sandbox(t).home, "home"), undefined, { socket: false }).path;
  const key = deviceKey(home);
  if (joinIt)
    writeCloudFile(home, {
      origin: ORIGIN,
      device_id: key.thumbprint,
      device_name: "box",
      ...(mode === "lan" ? LAN_PIN : mode === undefined ? {} : { mode }),
    });
  const connection: Rig["connection"] = { id: 1 };
  const sent: Rig["sent"] = [];
  const replies: unknown[] = [];
  const channel: ProposalChannel = {
    names: new LineNames(() => []),
    // A reply is the result of a frame that succeeds, unless it is a frame ({frame}) or thrown.
    request: async (op, params) => {
      sent.push({ op, params });
      const r = replies.shift();
      if (r instanceof Error) throw r;
      if (r !== null && typeof r === "object" && "frame" in r) {
        return (r as { frame: Record<string, unknown> }).frame;
      }
      return { id: "c1", ok: true, result: r };
    },
    connectionId: () => connection.id,
  };
  const handlers = new Map<string, RequestHandler>(
    proposalHandlers({
      home,
      channel,
      now: () => NOW,
      ...(lines === undefined ? {} : { lines }),
      ...(connected === undefined ? {} : { connected }),
      ...(approved === undefined ? {} : { approved }),
      ...more,
    }),
  );
  const call = async (op: string, frame: Record<string, unknown>, caller = OPERATOR) =>
    (handlers.get(op) as RequestHandler)({
      caller,
      // Framed as the client frames it.
      request: { id: "1", op, frame: requestFrame(op, "1", frame) },
    } as unknown as RequestContext);
  return { home, key, sent, replies, call, connection };
}

function refusedWith(code: string, message?: RegExp) {
  return (err: unknown) =>
    err instanceof ProtocolError && err.code === code && (message?.test(err.message) ?? true);
}

/** A JWS's header and payload, after checking its ES256 signature with `jwk`. */
function opened(jws: string, jwk: Record<string, unknown>) {
  const [h, p, s] = jws.split(".") as [string, string, string];
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const ok = verify(
    "sha256",
    Buffer.from(`${h}.${p}`),
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(s, "base64url"),
  );
  assert.ok(ok, "the signature is the device key's");
  const json = (x: string) => JSON.parse(Buffer.from(x, "base64url").toString("utf8"));
  return { header: json(h), payload: json(p) };
}

describe("cloud.control: line.leave (0063)", () => {
  // Fails if a session can have its user leave a line, all their computers with it: the command
  // refuses it too, but a session need not go by the command.
  it("a session: refused here, the hub not asked", async (t) => {
    const r = rig(t, { mode: "lan" });
    r.replies.push({});
    const frame = { operation: "line.leave", params: { line: "ops" } };
    await assert.rejects(r.call("cloud.control", frame, SEAT), refusedWith("not_allowed"));
    assert.deepEqual(r.sent, []);
    await r.call("cloud.control", frame);
    assert.deepEqual(r.sent, [{ op: "line.leave", params: { line: "ops" } }]);
  });
});

describe("cloud.propose", () => {
  // Fails if the submission is not signed with the device key as 5.10 says (typ, the public
  // key in the header, ES256), its payload is not {kind, params, aud, iat, exp, jti} with aud
  // the cloud's origin and at most 15 minutes, or the cloud's reply is not passed back.
  it("signs with the device key and submits on the control channel", async (t) => {
    const r = rig(t);
    r.replies.push({ proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` });
    const params = { device: r.key.thumbprint };
    const result = await r.call("cloud.propose", { kind: "device.revoke", params });
    assert.deepEqual(result, { proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` });
    assert.equal(r.sent.length, 1);
    assert.equal(r.sent[0]?.op, "proposal.submit");
    const { x, y } = r.key.jwk;
    const { header, payload } = opened(r.sent[0]?.params["proposal"] as string, {
      kty: "EC",
      crv: "P-256",
      x,
      y,
    });
    assert.deepEqual(header, {
      alg: "ES256",
      typ: "batolin-proposal+jwt",
      jwk: { kty: "EC", crv: "P-256", x, y },
    });
    assert.deepEqual(
      { ...payload, jti: typeof payload.jti },
      {
        kind: "device.revoke",
        params,
        aud: ORIGIN,
        iat: NOW / 1000,
        exp: NOW / 1000 + 900,
        jti: "string",
      },
    );
  });

  // Fails if anyone but an operator may submit, a kind a device may not submit (or no kind, or
  // params that are not an object) gets as far as the cloud, or one it may does not.
  it("operators only; the kinds a device may submit; params an object", async (t) => {
    const r = rig(t);
    const seat: Caller = { kind: "seat", line: "default", name: "dev", instance: "1.1" };
    await assert.rejects(
      r.call("cloud.propose", { kind: "device.revoke", params: {} }, seat),
      refusedWith("not_allowed", /operators/),
    );
    for (const kind of ["device.approve", "passkey.add", "passkey.remove", "line.delete"]) {
      await assert.rejects(
        r.call("cloud.propose", { kind, params: {} }),
        refusedWith("not_allowed"),
      );
    }
    await assert.rejects(r.call("cloud.propose", { params: {} }), refusedWith("bad_request"));
    for (const params of [null, [], "x", undefined]) {
      await assert.rejects(
        r.call("cloud.propose", { kind: "line.create", params }),
        refusedWith("bad_request", /params/),
      );
    }
    assert.equal(r.sent.length, 0, "nothing reached the cloud");
    for (const kind of ["device.revoke", "join_key.issue", "line.create", "device.lines"]) {
      r.replies.push({ proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` });
      await r.call("cloud.propose", { kind, params: {} });
    }
    assert.equal(r.sent.length, 4);
  });

  // Fails if a device that has not joined, or whose cloud.json names another key, or whose key
  // file is refused, signs and submits anything instead of not_found.
  it("not joined, another key, a refused key: not_found, nothing sent", async (t) => {
    const none = rig(t, { join: false });
    await assert.rejects(
      none.call("cloud.propose", { kind: "device.revoke", params: {} }),
      refusedWith("not_found", /has not joined/),
    );
    const other = rig(t, { join: false });
    writeCloudFile(other.home, { origin: ORIGIN, device_id: "A".repeat(43), device_name: "box" });
    await assert.rejects(
      other.call("cloud.propose", { kind: "device.revoke", params: {} }),
      refusedWith("not_found", /doctor/),
    );
    const refused = rig(t);
    chmodSync(join(refused.home, DEVICE_KEY_FILE), 0o644);
    await assert.rejects(
      refused.call("cloud.propose", { kind: "device.revoke", params: {} }),
      refusedWith("not_found", /doctor/),
    );
    assert.equal(none.sent.length + other.sent.length + refused.sent.length, 0);
  });

  // Fails if the cloud's refusal does not come back as the local protocol's error (a code 4.14
  // lacks as internal with the cloud's code), an offline after the request went out does not
  // say the proposal may be there already (submitting again would make a second), or a reply
  // whose confirmation address is not on this cloud (or whose id is not one) is passed on for the
  // person to open.
  it("the cloud's refusals; offline, sent or not; a reply not on this cloud refused", async (t) => {
    const r = rig(t);
    const propose = () => r.call("cloud.propose", { kind: "device.revoke", params: {} });
    const refusal = (code: string) => ({
      frame: { id: "c1", ok: false, error: { code, message: `${code} here` } },
    });
    r.replies.push(refusal("limit_reached"));
    await assert.rejects(propose(), refusedWith("limit_reached", /limit_reached here/));
    r.replies.push(refusal("not_joined"));
    await assert.rejects(
      propose(),
      // A code of 4.14 since 0035: passed on as it is.
      (e: unknown) => e instanceof ProtocolError && e.code === "not_joined",
    );
    r.replies.push(new ProtocolError("offline", "no reply in time", { sent: true }));
    await assert.rejects(
      propose(),
      (e: unknown) =>
        e instanceof ProtocolError &&
        e.code === "offline" &&
        e.extra["sent"] === true &&
        /may have been submitted already/.test(e.message),
    );
    r.replies.push(new ProtocolError("offline", "cannot be reached now", { sent: false }));
    await assert.rejects(
      propose(),
      (e: unknown) =>
        e instanceof ProtocolError &&
        e.code === "offline" &&
        e.extra["sent"] === false &&
        !/may have been submitted/.test(e.message),
    );
    const bug = new Error("a bug");
    r.replies.push(bug);
    await assert.rejects(propose(), (e) => e === bug, "anything else as it is");
    for (const reply of [
      { proposal_id: ID, confirm_url: `https://evil.example.test/confirm/${ID}` },
      { proposal_id: ID, confirm_url: `${ORIGIN}.evil.example.test/confirm/${ID}` },
      { proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}\n\u001b[31m` },
      { proposal_id: ID, confirm_url: `${ORIGIN}/confirm/ ${ID}` },
      { proposal_id: "short", confirm_url: `${ORIGIN}/confirm/short` },
      { proposal_id: ID },
      null,
    ]) {
      r.replies.push(reply);
      await assert.rejects(
        r.call("cloud.propose", { kind: "device.revoke", params: {} }),
        refusedWith("internal"),
        JSON.stringify(reply),
      );
    }
  });
});

describe("cloud.proposal", () => {
  // Fails if proposal.get is not forwarded with the id, its state and reason are not passed
  // back as they are, or a malformed id, an unknown state or a non-joined device gets through.
  it("forwards proposal.get", async (t) => {
    const r = rig(t);
    r.replies.push({ state: "pending" }, { state: "failed", reason: "not_allowed" });
    assert.deepEqual(await r.call("cloud.proposal", { proposal_id: ID }), { state: "pending" });
    assert.deepEqual(await r.call("cloud.proposal", { proposal_id: ID }), {
      state: "failed",
      reason: "not_allowed",
    });
    assert.deepEqual(r.sent, [
      { op: "proposal.get", params: { proposal_id: ID } },
      { op: "proposal.get", params: { proposal_id: ID } },
    ]);
    // proposal.get only reads: offline, even after it went out, is plain offline.
    r.replies.push(new ProtocolError("offline", "no reply in time", { sent: true }));
    await assert.rejects(
      r.call("cloud.proposal", { proposal_id: ID }),
      (e: unknown) =>
        e instanceof ProtocolError && e.code === "offline" && !/may have been/.test(e.message),
    );
    r.replies.push({ frame: { id: "c1", ok: false, error: { code: "not_found", message: "no" } } });
    await assert.rejects(r.call("cloud.proposal", { proposal_id: ID }), refusedWith("not_found"));
    for (const reply of [{ state: "done" }, { state: "failed", reason: 3 }, null]) {
      r.replies.push(reply);
      await assert.rejects(r.call("cloud.proposal", { proposal_id: ID }), refusedWith("internal"));
    }
    for (const id of [undefined, "short", `${ID}x`, "AbCdEfGhIjKlMnOpQrSt/v"]) {
      await assert.rejects(
        r.call("cloud.proposal", { proposal_id: id }),
        refusedWith("bad_request"),
      );
    }
    const seat: Caller = { kind: "seat", line: "default", name: "dev", instance: "1.1" };
    await assert.rejects(
      r.call("cloud.proposal", { proposal_id: ID }, seat),
      refusedWith("not_allowed"),
    );
    const none = rig(t, { join: false });
    await assert.rejects(
      none.call("cloud.proposal", { proposal_id: ID }),
      refusedWith("not_found"),
    );
  });
});

describe("without a cloud link", () => {
  // Fails if a local process without a cloud link lacks the two requests (unknown_op) instead
  // of answering not_found (4.14).
  it("not_found for both", async (t) => {
    const home = prepareHome(join(new Sandbox(t).home, "home"), undefined, { socket: false }).path;
    const key = deviceKey(home);
    writeCloudFile(home, { origin: ORIGIN, device_id: key.thumbprint, device_name: "box" });
    const handlers = new Map(proposalHandlers({ home, channel: null }));
    for (const [op, frame] of [
      ["cloud.propose", { kind: "device.revoke", params: {} }],
      ["cloud.proposal", { proposal_id: ID }],
    ] as const) {
      const h = handlers.get(op);
      assert.ok(h, op);
      await assert.rejects(
        Promise.resolve(
          h({
            caller: OPERATOR,
            // Framed as the client frames it.
            request: { id: "1", op, frame: requestFrame(op, "1", frame) },
          } as unknown as RequestContext),
        ),
        refusedWith("not_found"),
        op,
      );
    }
  });
});

describe("cloud.propose and line.rules", () => {
  // Fails if cloud.propose takes a line.rules proposal: rules change only through rules.push,
  // the draft checked with its base (4.14), or it refuses with another code than bad_request.
  it("refused: rules.push submits it", async (t) => {
    const r = rig(t);
    await assert.rejects(
      r.call("cloud.propose", {
        kind: "line.rules",
        params: { line: "ops", base: "x", rules: "{}" },
      }),
      refusedWith("bad_request", /rules push/),
    );
    assert.equal(r.sent.length, 0);
  });
});

describe("collaborator.list", () => {
  const alice = "corp:alice";
  const bob = "corp:bob";
  /** A cache with line `ops` pulled (or not), as `view` and `collaborators` say. */
  function cache(o: Partial<CachedLine> | null, self: string | null = alice) {
    return {
      get: (line: string) =>
        line !== "ops" || o === null
          ? null
          : ({
              pulledAt: 1,
              view: "owner",
              owner: alice,
              collaborators: [],
              ...o,
            } as CachedLine),
      selfUser: () => self,
    };
  }

  // Fails if the list is not the cache's (all of them on the owner's device), with the owner,
  // this device's user and whether it may be out of date; or the line is not the caller's when
  // not given.
  it("the cache's, with owner, self and stale", async (t) => {
    const collaborators = [{ user: bob, name: "Bob", prefix: "b-" }];
    const r = rig(t, { lines: cache({ collaborators }), connected: () => false });
    assert.deepEqual(await r.call("collaborator.list", { line: "ops" }), {
      line: "ops",
      view: "owner",
      owner: alice,
      self: alice,
      collaborators,
      stale: true,
    });
    const onOps: Caller = { kind: "operator", line: "ops" };
    const fresh = rig(t, { lines: cache({ collaborators }), connected: () => true });
    const r2 = (await fresh.call("collaborator.list", {}, onOps)) as {
      line: string;
      stale: boolean;
    };
    assert.deepEqual([r2.line, r2.stale], ["ops", false]);
    assert.equal(r.sent.length + fresh.sent.length, 0, "the cloud is not asked");
  });

  // Fails if a line not on the cloud is not not_found, one not pulled yet not offline, a device
  // not joined not not_found, or a session may read the list.
  it("not_found, offline, not_allowed", async (t) => {
    const r = rig(t, { lines: cache(null) });
    await assert.rejects(
      r.call("collaborator.list", { line: "ops" }),
      refusedWith("not_found", /has no collaborators/),
    );
    const unpulled = rig(t, { lines: cache({ pulledAt: null }) });
    await assert.rejects(
      unpulled.call("collaborator.list", { line: "ops" }),
      refusedWith("offline"),
    );
    const alone = rig(t, { join: false, lines: cache({}) });
    await assert.rejects(
      alone.call("collaborator.list", { line: "ops" }),
      refusedWith("not_found"),
    );
    const seat: Caller = { kind: "seat", line: "ops", name: "w", instance: "1.1" };
    await assert.rejects(
      r.call("collaborator.list", { line: "ops" }, seat),
      refusedWith("not_allowed"),
    );
    await assert.rejects(r.call("collaborator.list", { line: "Ops!" }), refusedWith("bad_request"));
  });

  // Fails if, once a removal of oneself has been carried out (the device out of the line, the
  // line gone from the cache), cloud.proposal no longer answers: line leave waits on it (4.13).
  it("cloud.proposal answers with the line gone", async (t) => {
    const r = rig(t, { lines: cache(null) });
    r.replies.push({ state: "confirmed" });
    assert.deepEqual(await r.call("cloud.proposal", { proposal_id: ID }), { state: "confirmed" });
    assert.deepEqual(r.sent[0], { op: "proposal.get", params: { proposal_id: ID } });
  });

  // Fails if a device may not submit invite.create or collaborator.remove (5.10's table).
  it("invite.create and collaborator.remove submitted", async (t) => {
    for (const [kind, params] of [
      ["invite.create", { line: "ops", prefix: "b-", bind: null, expires_in: 3600 }],
      ["collaborator.remove", { line: "ops", user: bob }],
    ] as const) {
      const r = rig(t);
      r.replies.push({ proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` });
      assert.deepEqual(await r.call("cloud.propose", { kind, params }), {
        proposal_id: ID,
        confirm_url: `${ORIGIN}/confirm/${ID}`,
      });
      assert.equal(r.sent[0]?.op, "proposal.submit", kind);
    }
  });
});

describe("cloud.control (4.14, 5.11)", () => {
  const SEAT: Caller = { kind: "seat", line: "default", name: "dev", instance: "1.1" };

  // Fails if anything but the fixed list is forwarded, a caller other than an operator may use
  // it, a device on the public cloud or not joined has it forwarded, or params that are not an
  // object are.
  it("the list only, operators only, a LAN hub only", async (t) => {
    const r = rig(t, { mode: "lan" });
    for (const op of ["proposal.submit", "device.withdraw", "hub.transfer", "msg.send", 7]) {
      await assert.rejects(
        r.call("cloud.control", { operation: op }),
        refusedWith("not_allowed"),
        String(op),
      );
    }
    await assert.rejects(
      r.call("cloud.control", { operation: "join.list" }, SEAT),
      refusedWith("not_allowed"),
    );
    await assert.rejects(
      r.call("cloud.control", { operation: "join.list", params: [1] }),
      refusedWith("bad_request"),
    );
    const pub = rig(t);
    await assert.rejects(
      pub.call("cloud.control", { operation: "join.list" }),
      refusedWith("not_allowed", /LAN hub/),
    );
    const none = rig(t, { join: false });
    await assert.rejects(
      none.call("cloud.control", { operation: "join.list" }),
      refusedWith("not_found"),
    );
    assert.deepEqual([...r.sent, ...pub.sent, ...none.sent], [], "nothing forwarded");
  });

  // Fails if a session may see or cancel invitations (0063), or one is asked for this way, where
  // nothing says that a session asks.
  it("invitations: listed and cancelled by operators, never asked for here", async (t) => {
    const r = rig(t, { mode: "lan" });
    for (const operation of ["admission.list", "admission.cancel"]) {
      await assert.rejects(
        r.call("cloud.control", { operation }, SEAT),
        refusedWith("not_allowed"),
      );
      await r.call("cloud.control", { operation });
    }
    for (const by of [SEAT, undefined]) {
      await assert.rejects(
        r.call("cloud.control", { operation: "admission.create" }, by),
        refusedWith("not_allowed"),
      );
    }
    assert.deepEqual(
      r.sent.map((s) => s.op),
      ["admission.list", "admission.cancel"],
    );
  });

  // Fails if the op or its params are not forwarded as given, or the hub's reply (a list, an
  // object, a refusal) does not come back as it is.
  it("forwarded as given; the hub's reply as it is", async (t) => {
    const r = rig(t, { mode: "lan" });
    const listed = [
      { index: 1, device_name: "laptop", address: "192.0.2.7", created: 1, rejoin: false },
    ];
    r.replies.push(listed, { proposal_id: ID });
    assert.deepEqual(await r.call("cloud.control", { operation: "join.list" }), listed);
    assert.deepEqual(
      await r.call("cloud.control", {
        operation: "join.claim",
        params: { user_code: "ABCD-EFGH" },
      }),
      { proposal_id: ID },
    );
    assert.deepEqual(r.sent, [
      { op: "join.list", params: {} },
      { op: "join.claim", params: { user_code: "ABCD-EFGH" } },
    ]);
    r.replies.push({
      frame: { id: "c1", ok: false, error: { code: "bad_credential", message: "no" } },
    });
    await assert.rejects(
      r.call("cloud.control", {
        operation: "proposal.confirm",
        params: { proposal_id: ID, nonce: "n", signature: "s" },
      }),
      refusedWith("bad_credential"),
    );
  });

  // Fails if an approval confirmed here is not recorded with the device and key it was shown with;
  // or if anything else is: a rejection, one the hub did not carry out, one never shown here,
  // another kind, or a device that joins again (nothing of it is announced).
  it("an approval confirmed here: recorded, and nothing else", async (t) => {
    const done: unknown[] = [];
    const r = rig(t, { mode: "lan" }, (...a) => done.push(a));
    const params = { device: "L".repeat(43), confirm_key: "K".repeat(43) };
    const run = async (content: object | null, op: string, state: string) => {
      if (content !== null) {
        r.replies.push({ proposal_id: ID, content });
        await r.call("cloud.control", { operation: "proposal.show", params: { proposal_id: ID } });
      }
      r.replies.push({ state });
      await r.call("cloud.control", { operation: op, params: { proposal_id: ID } });
      return done.splice(0);
    };
    const approve = { kind: "device.approve", params };
    assert.deepEqual(await run(null, "proposal.confirm", "confirmed"), [], "never shown");
    const { device, confirm_key: confirmKey } = params;
    const [[id, what] = []] = (await run(approve, "proposal.confirm", "confirmed")) as [
      [string, Record<string, unknown>]?,
    ];
    assert.deepEqual([id, what?.["device"], what?.["confirmKey"]], [ID, device, confirmKey]);
    assert.deepEqual(await run(approve, "proposal.reject", "rejected"), []);
    // Whatever a hub answers to a rejection.
    assert.deepEqual(await run(approve, "proposal.reject", "confirmed"), []);
    assert.deepEqual(await run(approve, "proposal.confirm", "failed"), []);
    const again = { ...approve, params: { ...params, rejoin: true } };
    assert.deepEqual(await run(again, "proposal.confirm", "confirmed"), []);
    const revoke = { kind: "device.revoke", params };
    assert.deepEqual(await run(revoke, "proposal.confirm", "confirmed"), []);
  });

  // Fails if a refusal's word or count is lost on the way to the command, which then says the hub's
  // English to whoever reads Chinese; or if anything else of it, or one that is not as it should be,
  // is let through.
  it("a refusal: its in_use, why and lines, each as it should be, and nothing else", async (t) => {
    const r = rig(t, { mode: "lan" });
    const refusal = async (more: Record<string, unknown>) => {
      r.replies.push({
        frame: { ok: false, error: { code: "not_allowed", message: "no", ...more } },
      });
      try {
        await r.call("cloud.propose", { kind: "user.add", params: { name: "bob" } });
      } catch (err) {
        if (err instanceof ProtocolError) return [err.code, err.message, err.extra];
        throw err;
      }
      return "not refused";
    };
    const good = { in_use: 0, why: "add_let_through", lines: ["ops", "team"] };
    assert.deepEqual(await refusal({ ...good, other: "x" }), ["not_allowed", "no", good]);
    for (const bad of [
      { in_use: -1 },
      { in_use: 1.5 },
      { in_use: "2" },
      { why: "No Such" },
      { why: "\u001b[2J" },
      { why: "a".repeat(41) },
      { why: 7 },
      { lines: "ops" },
      { lines: ["ops", "not a name\u001b"] },
    ])
      assert.deepEqual(await refusal(bad), ["not_allowed", "no", {}], JSON.stringify(bad));
  });

  // Fails if what is counted as waiting for this device is not told of a decision made through here,
  // or is told of one the hub refused, or of a proposal only shown.
  it("a decision made through here: told, with the state the hub gives", async (t) => {
    const told: unknown[] = [];
    const r = rig(t, { mode: "lan" }, undefined, { decided: (p, state) => told.push([p, state]) });
    const id = "A".repeat(22);
    const run = (operation: string, reply: unknown) => {
      r.replies.push(reply);
      return r.call("cloud.control", { operation, params: { proposal_id: id } });
    };
    await run("proposal.show", { content: {} });
    await run("proposal.challenge", { nonce: "n" });
    await assert.rejects(run("proposal.confirm", { frame: { ok: false, error: { code: "x" } } }));
    assert.deepEqual(told, []);
    await run("proposal.confirm", { state: "confirmed" });
    await run("proposal.reject", { state: "rejected" });
    assert.deepEqual(told, [
      [id, "confirmed"],
      [id, "rejected"],
    ]);
  });

  // Fails if a confirm or reject after a reconnection (the challenge's nonce bound to the old
  // connection) is forwarded instead of refused, or one on the same connection is refused.
  it("the challenge's connection: an answer after a reconnection refused", async (t) => {
    const r = rig(t, { mode: "lan" });
    const answer = (op: string) =>
      r.call("cloud.control", {
        operation: op,
        params: { proposal_id: ID, nonce: "n", signature: "s" },
      });
    // Not shown here before: asked what it is, as an invitation accepted is looked at again.
    r.replies.push({ nonce: "n", expires_in: 300 }, {}, { state: "confirmed" });
    await r.call("cloud.control", { operation: "proposal.challenge", params: { proposal_id: ID } });
    assert.deepEqual(await answer("proposal.confirm"), { state: "confirmed" });
    for (const op of ["proposal.confirm", "proposal.reject"]) {
      r.replies.push({ nonce: "n", expires_in: 300 });
      await r.call("cloud.control", {
        operation: "proposal.challenge",
        params: { proposal_id: ID },
      });
      r.connection.id = (r.connection.id ?? 0) + 1;
      const before = r.sent.length;
      await assert.rejects(answer(op), refusedWith("bad_request", /proposal\.challenge/), op);
      assert.equal(r.sent.length, before, `${op} not forwarded`);
    }
    // A new challenge on the new connection: answered.
    r.replies.push({ nonce: "m", expires_in: 300 }, { state: "rejected" });
    await r.call("cloud.control", { operation: "proposal.challenge", params: { proposal_id: ID } });
    assert.deepEqual(await answer("proposal.reject"), { state: "rejected" });
  });
});

describe("an invitation accepted with this device (5.11 invite.accept)", () => {
  const shown = (line: string, device: string | null) => ({
    content: {
      kind: "invite.accept",
      params: { line, joining: device === null ? null : { device, name: "box" } },
    },
  });

  // Fails if a device with a line of that name is sent to join it, by whichever way: what is on its
  // own line would go (5.0).
  it("with a line of that name here: not asked for, only without this device", async (t) => {
    const r = rig(t, { mode: "lan" }, undefined, { lineHere: (l) => l === "team" });
    const accept = (line: string, join: boolean) =>
      r.call("cloud.propose", { kind: "invite.accept", params: { line, join } });
    await assert.rejects(accept("team", true), (e: ProtocolError) => {
      assert.deepEqual([e.code, e.extra["line_here"]], ["bad_request", true]);
      return true;
    });
    assert.equal(r.sent.length, 0);
    for (const [line, join] of [
      ["team", false],
      ["other", true],
    ] as const) {
      r.replies.push({ proposal_id: ID, confirm_url: null });
      await accept(line, join);
    }
    assert.equal(r.sent.length, 2);
  });

  // Fails if it is looked at only when it was shown here just before; a page or a program may
  // confirm without that.
  for (const before of [true, false])
    it(`a line made since: not confirmed, shown here before or not (${before})`, async (t) => {
      let here = false;
      const r = rig(t, { mode: "lan" }, undefined, { lineHere: () => here });
      const control = (operation: string) =>
        r.call("cloud.control", { operation, params: { proposal_id: ID } });
      const device = r.key.thumbprint;
      if (before) {
        r.replies.push(shown("team", device));
        await control("proposal.show");
      }
      here = true;
      if (!before) r.replies.push(shown("team", device));
      await assert.rejects(
        control("proposal.confirm"),
        refusedWith("bad_request", /its own since/),
      );
      assert.ok(!r.sent.some((s) => s.op === "proposal.confirm"));
      // Turning it down, or taking part without this device, is not in its way.
      r.replies.push({ state: "rejected" });
      await control("proposal.reject");
      r.replies.push(shown("team", null));
      await control("proposal.show");
      r.replies.push({ state: "confirmed" });
      assert.deepEqual(await control("proposal.confirm"), { state: "confirmed" });
    });
});

describe("cloud.propose on a LAN hub: confirm_by (5.11)", () => {
  // Fails if the hub's confirm_by is not passed on, or one that is not an account name and a
  // device name a terminal shows as they are (or null) is passed on instead of null.
  it("passed on when it is one; null otherwise", async (t) => {
    const r = rig(t, { mode: "lan" });
    const params = { device: r.key.thumbprint };
    const good = [
      { account: "lan:maria", device_name: null },
      { account: "lan:maria", device_name: "other" },
    ];
    for (const by of good) {
      r.replies.push({ proposal_id: ID, confirm_url: null, confirm_by: by });
      const got = await r.call("cloud.propose", { kind: "device.revoke", params });
      assert.deepEqual(got, { proposal_id: ID, confirm_url: null, confirm_by: by });
    }
    for (const by of [
      undefined,
      "lan:maria",
      { account: "maria", device_name: null },
      { account: "lan:Maria", device_name: null },
      { account: "lan:maria", device_name: "box\u001b[31m" },
      { account: "lan:maria", device_name: "box‮" },
      { account: "lan:maria", device_name: "" },
      { account: "lan:maria", device_name: "d".repeat(65) },
      { account: "lan:maria" },
    ]) {
      r.replies.push({ proposal_id: ID, confirm_url: null, confirm_by: by });
      const got = await r.call("cloud.propose", { kind: "device.revoke", params });
      assert.deepEqual(
        got,
        { proposal_id: ID, confirm_url: null, confirm_by: null },
        JSON.stringify(by),
      );
    }
  });
});

describe("cloud.devices (4.14, 5.10 device.list)", () => {
  // Fails if device.list is not forwarded and its list given back as it is, a non-operator gets
  // it, a device not joined is anything but not_found (nothing sent), or a reply not a list is
  // taken.
  it("forwarded; operators only; not joined: not_found; not a list: internal", async (t) => {
    const r = rig(t);
    const list = [
      {
        device: r.key.thumbprint,
        name: "box",
        check_code: "ABCDE-FGHJK",
        self: true,
        last_seen: 1,
        revoked: false,
      },
    ];
    r.replies.push(list);
    assert.deepEqual(await r.call("cloud.devices", {}), list);
    assert.deepEqual(r.sent.at(-1), { op: "device.list", params: {} });
    await assert.rejects(r.call("cloud.devices", {}, SEAT), refusedWith("not_allowed"));
    r.replies.push({ not: "a list" });
    await assert.rejects(r.call("cloud.devices", {}), refusedWith("internal"));
    const n = rig(t, { join: false });
    await assert.rejects(n.call("cloud.devices", {}), refusedWith("not_found"));
    assert.equal(n.sent.length, 0);
  });
});

// Fails if a line is shared with other words than the person was shown, or the share is not kept to
// send them; or if words are taken along with anything but a line shared (0058).
it("cloud.propose: described, the words shown", async (t) => {
  const kept: string[][] = [];
  const r = rig(t, {}, undefined, {
    describedAt: (line) => (line === "team" ? "then" : null),
    shared: (proposal, line) => kept.push([proposal, line]),
  });
  const id = "P".repeat(22);
  const share = (described: unknown, name = "team", kind = "line.create") => {
    r.replies.splice(0, 9, { proposal_id: id, confirm_url: `${ORIGIN}/confirm/${id}` });
    return r.call("cloud.propose", { kind, params: { name, rules: "{}" }, described });
  };
  await assert.rejects(share("before"), refusedWith("bad_request", /changed since it was shown/));
  await assert.rejects(share("then", "other"), refusedWith("bad_request", /changed since/));
  await assert.rejects(share("then", "team", "line.remove"), refusedWith("bad_request"));
  await assert.rejects(share(7), refusedWith("bad_request"));
  assert.deepEqual([r.sent, kept], [[], []]);
  await share("then");
  assert.deepEqual(kept, [[id, "team"]]);
  await share(undefined);
  assert.equal(kept.length, 1);
});
