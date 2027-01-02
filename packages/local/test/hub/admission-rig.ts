// A LAN hub whose administrator, joseph, has a line and a seat for talking with others, and
// computers that ask to join with an invitation (5.11 "一段话加入", decision 0063).

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import type { TestContext } from "node:test";
import { FakeDevice } from "./fake-device.ts";
import { result } from "./lan-rig.ts";
import { type Hub, hub as people } from "./people.ts";

export const DEVICE_CODE = "urn:ietf:params:oauth:grant-type:device_code";
export const DESK = { match: ["main-desk"], to: "bob-desk", wake: true };

export type Row = Record<string, unknown>;

/** joseph's line team, with a seat of theirs for talking with others. */
export async function hub(t: TestContext) {
  let ahead = 0;
  const now = () => Date.now() + ahead;
  const h = await people(t, { now });
  const ch = h.admin.ch;
  result(await ch.ask("name.register", { line: "team", kind: "seat", name: "main-desk" }));
  const create = (over: object = {}) =>
    ch.ask("admission.create", { name: "bob", line: "team", ...over });
  const list = async () => result(await ch.ask("admission.list")) as unknown as Row[];
  const joins = async (by = ch) => result(await by.ask("join.list")) as unknown as Row[];
  /** A computer asks with the invitation: committed, not revealed yet. */
  const commit = async (invite: string, over: Record<string, string> = {}, own?: FakeDevice) => {
    const device = own ?? (await FakeDevice.create(now));
    const nD = randomBytes(32);
    const form = {
      ...{ device_jwk: JSON.stringify(device.jwk), device_name: "laptop", invite },
      commit: createHash("sha256").update(nD).digest().toString("base64url"),
      ...over,
    };
    const got = await h.r.post("/lan/join/commit", form, device);
    return { device, nD: nD.toString("base64url"), ...got };
  };
  const reveal = (c: Awaited<ReturnType<typeof commit>>) =>
    h.r.post("/lan/join/reveal", { join_id: c.json["join_id"] as string, n_d: c.nD }, c.device);
  /** Asked: committed and revealed. `from`: as if it had come from there. */
  const asked = async (invite: string, from: string, own?: FakeDevice) => {
    const c = await commit(invite, {}, own);
    assert.equal(c.status, 200, JSON.stringify(c.json));
    const v = await reveal(c);
    assert.equal(v.status, 200, JSON.stringify(v.json));
    h.db
      .prepare("UPDATE lan_joins SET source = ? WHERE join_id = ?")
      .run(...[from, c.json["join_id"] as string]);
    return { ...c, revealed: v.json, deviceCode: v.json["device_code"] as string };
  };
  const poll = async (a: { device: FakeDevice; deviceCode: string }) => {
    const form = { grant_type: DEVICE_CODE, client_id: "batolin", device_code: a.deviceCode };
    const { json } = await h.r.post("/oauth/token", form, a.device);
    return { error: json["error"], why: json["batolin_error"] };
  };
  const later = (ms: number) => {
    ahead += ms;
  };
  return { ...h, ch, create, list, joins, commit, reveal, asked, poll, later, now };
}
export type H = Awaited<ReturnType<typeof hub>>;

export const idOf = async (h: H, over: object = {}) => result(await h.create(over))["id"] as string;
/** `n` joins waiting with `invite`, written as the hub would, each from an address of its own. */
export function fill(h: Hub, invite: string, n: number): void {
  for (let i = 0; i < n; i++) {
    h.db
      .prepare(
        `INSERT INTO lan_joins (join_id, device, confirm_jwk, confirm_key, device_name, source,
           commit_hash, n_h, created, expires, admission)
         VALUES (?, ?, '', '', 'x', ?, 'c', 'n', ?, ?, ?)`,
      )
      .run(
        ...[randomBytes(16).toString("base64url"), randomBytes(32).toString("base64url")],
        ...[`198.51.100.${i}`, Date.now(), Date.now() + 60_000, invite],
      );
  }
}

/** joseph's hub with `n` computers asking with the invitation for bob. */
export async function waiting(t: TestContext, n = 1) {
  const h = await hub(t);
  const id = await idOf(h);
  const all = [];
  for (let i = 0; i < n; i++) all.push(await h.asked(id, `192.0.2.${i + 1}`));
  const indexes = (await h.joins()).map((j) => j["index"] as number);
  const claim = (over: object = {}, index = indexes[0]) =>
    h.ch.ask("join.claim", { index, ...over });
  const show = async (claimed: Row) => {
    const { proposal_id } = result(claimed);
    const shown = result(await h.ch.ask("proposal.show", { proposal_id }));
    return (shown["content"] as { params: Row }).params;
  };
  const confirm = async (claimed: Row) => result(await h.decide(h.admin, claimed));
  const token = async (a: { device: FakeDevice; deviceCode: string }) => {
    h.later(31_000);
    const form = { grant_type: DEVICE_CODE, client_id: "batolin", device_code: a.deviceCode };
    return (await h.r.post("/oauth/token", form, a.device)).json;
  };
  const count = (sql: string) => (h.db.prepare(sql).get() as { n: number }).n;
  /** All that letting somebody in makes. */
  const made = () => ({
    accounts: count("SELECT count(*) AS n FROM lan_accounts WHERE name NOT IN ('joseph', 'maria')"),
    devices: count("SELECT count(*) AS n FROM devices") - 3,
    collaborators: count("SELECT count(*) AS n FROM collaborators"),
    invites: count("SELECT count(*) AS n FROM invites"),
    open: h.rules().open?.length ?? 0,
    admitted: count("SELECT count(*) AS n FROM lan_admitted"),
  });
  return {
    ...h,
    id,
    all,
    a: all[0] as (typeof all)[0],
    claim,
    show,
    confirm,
    token,
    made,
    indexes,
  };
}
