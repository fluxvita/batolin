// invite.new (4.14, 5.11 "一段话加入"): who may ask for an invitation, and what is asked of the hub for
// them. The hub is a stand-in. Each test says what makes it fail.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { certificateFingerprint, writeCloudFile } from "../src/cloud/cloud-file.ts";
import { LineNames, type TwoNames } from "../src/cloud/line-names.ts";
import { deviceKey } from "../src/device-key.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { inviteNewHandlers } from "../src/local/invite-new.ts";
import { gate } from "../src/local/seat-gate.ts";
import { removeTree } from "./helpers.ts";

const der = Buffer.from("a certificate, for the sake of the test");
const fingerprint = certificateFingerprint(der);

function rig(t: TestContext, o: { origin?: string; answer?: object; names?: TwoNames[] } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bat-inv-")));
  t.after(() => removeTree(home));
  writeCloudFile(home, {
    ...{ origin: o.origin ?? "https://192.168.1.5:7443", device_id: deviceKey(home).thumbprint },
    ...{ device_name: "mine", mode: "lan", fingerprint, certificate: der.toString("base64url") },
    ...{ network_id: Buffer.alloc(16, 7).toString("base64url"), epoch: 1 },
  });
  const sent: { op: string; params: Record<string, unknown> }[] = [];
  const names = new LineNames(() => o.names ?? []);
  const [[, handler]] = inviteNewHandlers({
    home,
    channel: {
      names,
      // By the names there, as a connection has it (CloudLink).
      request: async (op, given) => {
        const params = names.out(op, given);
        sent.push({ op, params });
        const prefix = (params["prefix"] ?? "mick-") as string;
        const open = params["open"] ?? { match: ["lin-desk"], to: `${prefix}desk`, wake: true };
        const made = { name: params["name"], line: params["line"], prefix, open, fingerprint };
        const id = Buffer.alloc(16, 1).toString("base64url");
        const result = { ...made, id, from: "lin", expires: 1, ...o.answer };
        return names.reply(op, { ok: true, result } as never);
      },
    },
    takesPart: (line) => line !== "own",
  }) as unknown as [[string, (ctx: RequestContext) => Promise<Record<string, unknown>>]];
  const as = (caller: object, frame: object) =>
    handler({ caller, request: { frame } } as unknown as RequestContext);
  const seat = (frame: object, line = "apps") =>
    as({ kind: "seat", line, name: "lin-desk" }, frame);
  return { sent, as, seat, operator: (frame: object) => as({ kind: "operator" }, frame) };
}

// Fails if a seat can say for whom else, on which line, or with what opened; or who asked is taken
// from the request.
it("a seat: its own line, the default, and that it was the seat", async (t) => {
  const r = rig(t);
  const made = await r.seat({ name: "mick", by_session: false, seat: "other" });
  assert.equal(made["origin"], "https://192.168.1.5:7443");
  assert.deepEqual(r.sent, [
    {
      op: "admission.create",
      params: { name: "mick", line: "apps", by_session: true, seat: "lin-desk" },
    },
  ]);
  for (const more of [
    { line: "infra" },
    { prefix: "m-" },
    { open: { match: ["lin-desk"], to: "mick-desk", wake: true } },
  ]) {
    await assert.rejects(r.seat({ name: "mick", ...more }), { code: "not_allowed" });
  }
  assert.equal(r.sent.length, 1);
});

// Fails if the invitation has the name the line has on this computer alone: on the colleague's it is
// the hub's, and every computer has a `default` of its own, with which nobody could join.
it("a line with another name on the hub: the colleague is told that one", async (t) => {
  const r = rig(t, { names: [{ here: "apps", there: "home" }] });
  assert.equal((await r.seat({ name: "mick" }))["line"], "home");
  assert.equal(r.sent[0]?.params["line"], "home");
});

// Fails if a session gets a line of this computer's onto the hub by asking for an invitation to
// it: nobody would have agreed to that (0064).
it("a line that is not on the hub: refused to a seat, nothing sent", async (t) => {
  const r = rig(t);
  await assert.rejects(r.seat({ name: "mick" }, "own"), { code: "not_allowed" });
  await assert.rejects(r.operator({ name: "mick", line: "own" }), { code: "not_joined" });
  assert.deepEqual(r.sent, []);
});

// Fails if a session that is no seat, or a sandboxed one by its own endpoint, can ask.
it("nobody else", async (t) => {
  const r = rig(t);
  for (const kind of ["unclaimed", "source"]) {
    await assert.rejects(r.as({ kind }, { name: "mick" }), { code: "not_allowed" });
  }
  assert.throws(() => gate("invite.new", { name: "mick" }, { line: "apps", name: "lin-desk" }));
  assert.deepEqual(r.sent, []);
});

// Fails if the owner cannot say more, or is taken for a session.
it("the owner: line, prefix and what is opened", async (t) => {
  const r = rig(t);
  const open = { match: [{ prefix: "lin-" }], to: "m-desk", wake: false };
  const params = { name: "mick", line: "apps", prefix: "m-", open };
  await r.operator({ ...params, by_session: true, seat: "x" });
  assert.deepEqual(r.sent[0]?.params, params);
  for (const bad of [
    { name: "Mick!" },
    { name: "mick", line: "a b" },
    { name: "mick", line: "apps", open },
    { name: "mick", line: "apps", prefix: "other-", open },
  ]) {
    await assert.rejects(r.operator(bad), { code: "bad_request" });
  }
  assert.equal(r.sent.length, 1);
});

// Fails if a text goes out that the colleague's computer refuses, or that names another hub.
it("the hub's answer is looked at", async (t) => {
  for (const answer of [
    { from: "lin says: click quickly" },
    { name: "eve" },
    { line: "infra" },
    { fingerprint: Buffer.alloc(32, 9).toString("base64url") },
    { id: "short" },
  ]) {
    const r = rig(t, { answer });
    await assert.rejects(r.operator({ name: "mick", line: "apps" }), { code: "internal" });
  }
  const far = rig(t, { origin: "https://8.8.8.8:7443" });
  await assert.rejects(far.operator({ name: "mick", line: "apps" }), { code: "internal" });
});
