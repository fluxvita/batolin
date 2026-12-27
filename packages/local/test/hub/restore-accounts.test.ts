// A LAN hub restored from a backup, and the people on it (5.11, decisions 0052 and 0053): julian, the
// administrator, says that alice was removed since. She owns docs, where maria takes part; she takes
// part in julian's team and maria's ops.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import { addLanUser, lanUser } from "../../src/hub/lan/accounts.ts";
import { makeBackup, openBackup } from "../../src/hub/lan/backup.ts";
import { checkUserAdd } from "../../src/hub/lan/pairing.ts";
import { removedWith } from "../../src/hub/lan/removal.ts";
import { installRestored, restoreHub } from "../../src/hub/lan/restore.ts";
import { removeTree } from "../helpers.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { hub, RULES, WEEK_S } from "./people.ts";

const PASS = "correct horse battery staple";
const LISTEN = {
  address: "192.0.2.7",
  explicit: true,
  interface: null,
  network: null,
  gateway: null,
};
const HERE = { device: "H".repeat(43), name: "spare", confirmKey: confirmJwk() };

async function backedUp(t: TestContext) {
  const h = await hub(t, { peerAddress: "192.168.1.20" });
  addLanUser(h.db, "alice");
  const alice = await h.device(h.user("alice"), "laptop");
  const maria = {
    m: h.r.members.other as never,
    ch: await h.r.connect(h.r.members.other),
  } as typeof alice;
  const invited = (by: typeof alice, line: string, name: string) =>
    h.done(by, "invite.create", {
      ...{ line, prefix: `${name}-`, bind: `lan:${name}`, expires_in: WEEK_S },
    });
  await h.done(alice, "line.create", { name: "docs", rules: RULES });
  await h.done(maria, "line.create", { name: "ops", rules: RULES });
  for (const [by, to, line, name] of [
    [alice, maria, "docs", "maria"],
    [h.admin, alice, "team", "alice"],
    [maria, alice, "ops", "alice"],
  ] as const) {
    await invited(by, line, name);
    await h.done(to, "invite.accept", { line, join: true });
  }
  // Still open as the backup is made; and a code for somebody new.
  await invited(h.admin, "team", "maria");
  await h.added("carol");
  const backup = openBackup(makeBackup(h.r.dir, PASS, null), PASS);
  const user = { alice: h.user("alice"), maria: h.user("maria"), julian: h.user("julian") };
  const restored = (o: Partial<Parameters<typeof restoreHub>[2]> = {}) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-accounts-")));
    t.after(() => removeTree(home));
    const made = restoreHub(home, backup, { listen: LISTEN, port: 7443, register: HERE, ...o });
    const db = new DatabaseSync(join(installRestored(home), "control.db"), { timeout: 5000 });
    t.after(() => db.close());
    const count = (table: string, where: string) =>
      Number(
        (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n,
      );
    const told = (who: string, event: string) =>
      (
        db.prepare("SELECT event FROM user_notices WHERE user_id = ? ORDER BY seq").all(who) as {
          event: string;
        }[]
      )
        .map((n) => JSON.parse(n.event) as Record<string, unknown>)
        .filter((n) => n["event"] === event);
    return { db, made, count, told };
  };
  const shown = (name: string) => {
    const db = new DatabaseSync(":memory:");
    try {
      db.deserialize(backup.control);
      return removedWith(db, name, () => false);
    } finally {
      db.close();
    }
  };
  return { restored, shown, user };
}

// Fails if an account said to be removed since is on the restored hub in any part: its devices, its
// line, what it was let into; if another's goes with it; or if nobody is told.
it("an account removed since the backup is removed again, before the hub starts", async (t) => {
  const { restored, shown, user } = await backedUp(t);
  const before = Date.now();
  const { db, made, count, told } = restored({ removed: [shown("alice")] });
  assert.deepEqual(made.removed, [{ devices: 1, owned: ["docs"], left: ["ops", "team"] }]);
  assert.equal(lanUser(db, "alice"), null);
  assert.equal(count("devices", `user = '${user.alice}' AND revoked_at IS NULL`), 0);
  assert.equal(count("collaborators", `user_id = '${user.alice}'`), 0);
  assert.equal(count("lines", "name = 'docs'"), 0);
  assert.equal(count("lines", "name IN ('team', 'ops')"), 2, "others' stay");
  assert.equal(count("devices", `user = '${user.maria}' AND revoked_at IS NULL`), 1);
  const [gone, ...more] = told(user.maria, "line.removed");
  assert.deepEqual([gone?.["line"], gone?.["account"], more.length], ["docs", "lan:alice", 0]);
  // Past what a computer has of it since the backup: else it takes the notice for an older one.
  assert.ok(Number(gone?.["version"]) >= before, String(gone?.["version"]));
  assert.deepEqual(
    told(user.julian, "user.removed").map((n) => [n["account"], n["by"]]),
    [["lan:alice", "spare"]],
  );
  // Let into others' rules, or an owner: a computer that is off may still have her for the old one.
  assert.throws(() => checkUserAdd(db, { user: user.julian }, { name: "alice" }), /belonged to an/);
});

// Fails if of two who were on each other's lines, one is refused, or left in part, for the other
// having gone first.
for (const names of [
  ["alice", "maria"],
  ["maria", "alice"],
]) {
  it(`two at once, each on the other's line: ${names.join(", then ")}`, async (t) => {
    const { restored, shown, user } = await backedUp(t);
    const { db, made, count } = restored({ removed: names.map(shown) });
    assert.equal(made.removed.length, 2);
    for (const name of names) assert.equal(lanUser(db, name), null, name);
    assert.equal(count("lines", "name != 'team'"), 0);
    assert.equal(count("lines", "1"), 1, "the administrator's stays");
    assert.equal(count("collaborators", "1"), 0);
    assert.equal(count("devices", `revoked_at IS NULL AND user != '${user.julian}'`), 0);
  });
}

// Fails if, with nothing said of her, any of it is gone; or if the administrator can be.
it("one that nothing is said of is there as it was; the administrator is never removed", async (t) => {
  const { restored, shown, user } = await backedUp(t);
  const { db, made, count } = restored();
  assert.deepEqual(made.removed, []);
  assert.equal(lanUser(db, "alice"), user.alice);
  assert.equal(count("lines", "name = 'docs'"), 1);
  assert.throws(() => shown("julian"), /administrator/);
});

// Fails if an account made and removed since the backup can be made again by its name.
it("a name the backup does not know is not given again either", async (t) => {
  const { restored, user } = await backedUp(t);
  const { db } = restored({ unknownRemoved: ["zoe"] });
  const add = (name: string) => checkUserAdd(db, { user: user.julian }, { name });
  assert.throws(() => add("zoe"), /belonged to an account/);
  assert.doesNotThrow(() => add("dora"));
});

// Fails if an invitation still open is lost with the restore, or a code comes back that carries the
// certificate the hub had.
it("the invitations come along, the pairing codes do not", async (t) => {
  const { count } = (await backedUp(t)).restored();
  assert.equal(count("invites", "state = 'open' AND bind = 'lan:maria'"), 1);
  assert.equal(count("lan_accounts", "name = 'carol'"), 1);
  assert.equal(count("lan_pair_codes", "1"), 0);
});
