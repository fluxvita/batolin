// A LAN hub with several people on it: julian, the administrator, who owns the line team, and
// whoever a test adds, their computers played by the test.

import { generateKeyPairSync, type KeyObject } from "node:crypto";
import type { TestContext } from "node:test";
import { addLanDevice, lanUser } from "../../src/hub/lan/accounts.ts";
import { addConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import { PAIR_CODE_GRANT } from "../../src/hub/lan/pair-grant.ts";
import { readSecretCode } from "../../src/hub/lan/secret-code.ts";
import { FakeDevice } from "./fake-device.ts";
import { result, rig } from "./lan-rig.ts";

export const WEEK_S = 7 * 24 * 3600;
export const RULES = '{"version": 1}';
export const OPEN = { match: ["api", { prefix: "qa-" }], wake: false };

export async function hub(t: TestContext, o: Parameters<typeof rig>[1] = {}) {
  const r = await rig(t, o);
  const db = r.reopen();
  type Who = { device: FakeDevice; key: KeyObject | null };
  type Channel = Awaited<ReturnType<typeof r.connect>>;
  const admin = { m: r.members.admin as Who, ch: await r.connect(r.members.admin) };
  type Side = { m: Who; ch: Channel };
  const ask = (by: Side, kind: string, params: object) =>
    r.submit(by.ch, by.m as never, kind, { ...params });
  const decide = async (by: Side, submitted: Record<string, unknown>) =>
    r.decide(by.ch, by.m as never, result(submitted)["proposal_id"] as string);
  const done = async (by: Side, kind: string, params: object) =>
    result(await decide(by, await ask(by, kind, params)));
  const content = async (by: Side, submitted: Record<string, unknown>) => {
    const id = result(submitted)["proposal_id"];
    const shown = result(await by.ch.ask("proposal.show", { proposal_id: id }));
    return (shown["content"] as Record<string, unknown>)["params"] as Record<string, unknown>;
  };
  await done(admin, "line.create", { name: "team", rules: RULES });
  /** A device of `user`'s recorded as if it had been there from before, connected. */
  const device = async (user: string, name: string): Promise<Side> => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
    const m = { device: await FakeDevice.create(), key: privateKey };
    addLanDevice(db, { id: m.device.id, user, name });
    addConfirmKey(db, { device: m.device.id, jwk: { kty, crv, x, y } as never });
    return { m, ch: await r.connect(m as never) };
  };
  const added = async (name: string) =>
    (await done(admin, "user.add", { name }))["pair_code"] as string;
  /** Whoever has the code comes in with it. */
  const pair = async (text: string, name: string) => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
    const own = await FakeDevice.create();
    const got = await r.post(
      "/oauth/token",
      {
        grant_type: PAIR_CODE_GRANT,
        pair_key: readSecretCode(text)?.secret ?? "",
        device_jwk: JSON.stringify(own.jwk),
        confirm_jwk: JSON.stringify({ kty, crv, x, y }),
        device_name: name,
      },
      own,
    );
    const m = { device: own, key: privateKey };
    return {
      ...{ status: got.status, json: got.json, m },
      side: async (): Promise<Side> => ({ m, ch: await r.connect(m as never) }),
    };
  };
  const invite = (over: object = {}) => ({
    ...{ line: "team", prefix: "alice-", bind: "lan:alice", expires_in: WEEK_S, open: OPEN },
    ...over,
  });
  const rules = (line = "team") =>
    JSON.parse(
      (db.prepare("SELECT text FROM line_rules WHERE line = ?").get(line) as { text: string }).text,
    ) as { version: number; open?: { from: object; to: object; deliver: string }[] };
  const told = (name: string, event: string) =>
    (
      db
        .prepare(
          "SELECT n.event FROM user_notices n JOIN lan_accounts a USING (user_id) WHERE a.name = ? ORDER BY n.seq",
        )
        .all(name) as { event: string }[]
    )
      .map((n) => JSON.parse(n.event) as Record<string, unknown>)
      .filter((n) => n["event"] === event);
  const opening = async (by: Side) =>
    result(await by.ch.ask("invite.list"))["opening"] as Record<string, unknown>[];
  const base = (line = "team") =>
    (
      db.prepare("SELECT rules_version FROM lines WHERE name = ?").get(line) as {
        rules_version: string;
      }
    ).rules_version;
  const user = (name: string) => lanUser(db, name) as string;
  return {
    ...{ r, db, admin, ask, decide, done, content, device, added, pair, invite, rules, told },
    ...{ opening, base, user },
  };
}
export type Hub = Awaited<ReturnType<typeof hub>>;
