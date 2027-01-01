import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { currentConfirmKey, revokeConfirmKeysOfDevice } from "../../src/hub/lan/confirm-keys.ts";
import { refuseKept } from "../../src/hub/lan/removal.ts";
import { NotComparable, tighten } from "../../src/hub/lan/tighten.ts";
import { result } from "./lan-rig.ts";
import { hub, RULES } from "./people.ts";

// Going back to a hub's storage from before an upgrade opens nothing that was closed since (4.13,
// decision 0066): the copy is of a hub in this process, on which the changes are made as people do.

/** joseph's line team; alice on it, with seats opened to her and a seat of her own. */
async function lived(t: TestContext) {
  // Not on the hub's own computer, as it sees them.
  const h = await hub(t, { peerAddress: "192.168.1.20" });
  const code = await h.added("alice");
  await h.done(h.admin, "invite.create", h.invite());
  const alice = await (await h.pair(code, "laptop")).side();
  await h.done(alice, "invite.accept", { line: "team", join: true });
  await h.done(h.admin, "invite.open", { line: "team", user: "lan:alice" });
  result(await alice.ch.ask("name.register", { line: "team", kind: "seat", name: "alice-dev" }));
  /** The storage as it is at this moment. */
  const copied = () => {
    const image = Buffer.from(h.db.serialize());
    image[18] = 1;
    image[19] = 1;
    const copy = new DatabaseSync(":memory:");
    copy.deserialize(image);
    t.after(() => copy.close());
    return copy;
  };
  return { ...h, alice, copied };
}
const count = (db: DatabaseSync, sql: string) => (db.prepare(sql).get() as { n: number }).n;
const rulesIn = (db: DatabaseSync, line = "team") =>
  JSON.parse(
    (db.prepare("SELECT text FROM line_rules WHERE line = ?").get(line) as { text: string }).text,
  ) as { open?: unknown[]; names?: string[] };

const NOTHING = {
  ...{ revoke: [], removedUsers: [], lines: [], collaborators: [], closed: [], keys: [] },
  rules: [],
  since: { accounts: [], devices: [] },
};

describe("a hub's storage of before, fit to be restored (4.13, 0066)", () => {
  // Fails if something is taken away where nothing changed: people would have to be let in anew.
  it("nothing closed since: nothing taken away", async (t) => {
    const h = await lived(t);
    const copy = h.copied();
    const before = copy.serialize();
    assert.deepEqual(tighten(h.db, copy), NOTHING);
    assert.equal(rulesIn(copy).open?.length, 2);
    assert.equal(count(copy, "SELECT count(*) AS n FROM collaborators"), 1);
    assert.deepEqual(copy.serialize().length, before.length);
  });

  // Fails if somebody taken off a line is on it again, with their seats and what was open to them.
  it("somebody off a line stays off it, with what was open to them", async (t) => {
    const h = await lived(t);
    const copy = h.copied();
    await h.done(h.admin, "collaborator.remove", { line: "team", user: "lan:alice" });
    const done = tighten(h.db, copy);
    assert.deepEqual(done.collaborators, [{ line: "team", account: "alice" }]);
    assert.deepEqual(done.closed, ["team"]);
    assert.deepEqual(rulesIn(copy).open, []);
    const hers = h.alice.m.device.id;
    for (const table of ["names", "device_lines"]) {
      const sql = `SELECT count(*) AS n FROM ${table} WHERE device = '${hers}'`;
      assert.equal(count(copy, sql), 0, table);
    }
    assert.equal(count(copy, "SELECT count(*) AS n FROM collaborators"), 0);
    assert.deepEqual(done.removedUsers, [], "the account is there still");
  });

  // Fails if what is open no more, or is written otherwise now, is open again; or if what is there
  // just as it was goes with it.
  it("an opening taken back, or changed: closed; one as it was: kept", async (t) => {
    const h = await lived(t);
    const copy = h.copied();
    const { open, ...rest } = h.rules();
    const [first, second] = open as { deliver: string }[];
    const push = async (now: object[]) => {
      const rules = JSON.stringify({ ...rest, open: now });
      await h.done(h.admin, "line.rules", { line: "team", base: h.base(), rules });
    };
    await push([{ ...first, deliver: "turn" }, second as object]);
    assert.deepEqual(tighten(h.db, copy).closed, ["team"]);
    assert.deepEqual(rulesIn(copy).open, [second]);
    await push([]);
    assert.deepEqual(tighten(h.db, copy).closed, ["team"]);
    assert.deepEqual(rulesIn(copy).open, []);
    assert.deepEqual(tighten(h.db, copy).closed, [], "once is enough");
  });

  // Fails if a grant taken back is given again; or a limit added since goes with nobody told. The
  // limit itself comes back as it was: without an opening nothing passes between people.
  it("a grant taken back: gone; another limit since: told, not taken over", async (t) => {
    const h = await lived(t);
    const rules = h.rules();
    const push = async (more: object) => {
      const text = JSON.stringify({ ...rules, ...more });
      await h.done(h.admin, "line.rules", { line: "team", base: h.base(), rules: text });
    };
    const copy = h.copied();
    const grant = { from: "lan:alice", allow: ["seat.*"] };
    const was = { ...rulesIn(copy), grants: [grant] };
    copy.prepare("UPDATE line_rules SET text = ? WHERE line = 'team'").run(JSON.stringify(was));
    const one = tighten(h.db, copy);
    assert.deepEqual([one.closed, one.rules], [["team"], []]);
    assert.deepEqual((rulesIn(copy) as { grants?: unknown }).grants, []);
    await push({ names: ["dev"] });
    const two = tighten(h.db, copy);
    assert.deepEqual([two.closed, two.rules], [[], ["team"]]);
    assert.notDeepEqual(rulesIn(copy).names, ["dev"]);
  });

  // Fails if a computer its owner no longer vouches for counts as known again.
  it("a computer not known any more: not known", async (t) => {
    const h = await lived(t);
    const known = "SELECT count(*) AS n FROM lan_known_devices";
    if (count(h.db, known) === 0) {
      h.db
        .prepare("INSERT INTO lan_known_devices (owner, device, at) VALUES (?, ?, ?)")
        .run(h.user("joseph"), h.alice.m.device.id, 1);
    }
    const copy = h.copied();
    h.db.exec("DELETE FROM lan_known_devices");
    tighten(h.db, copy);
    assert.equal(count(copy, known), 0);
  });

  // Fails if a line of the same name that somebody else made since gives them, or whoever had it
  // before, anything of the one before.
  it("removed, and made again by somebody else: neither has it", async (t) => {
    const h = await lived(t);
    await h.done(h.admin, "line.create", { name: "docs", rules: RULES });
    const copy = h.copied();
    await h.done(h.admin, "line.remove", { line: "docs" });
    await new Promise((r) => setTimeout(r, 5));
    await h.done(h.alice, "line.create", { name: "docs", rules: RULES });
    assert.deepEqual(tighten(h.db, copy).lines, ["docs"]);
    for (const table of ["line_rules", "device_lines", "collaborators"]) {
      assert.equal(count(copy, `SELECT count(*) AS n FROM ${table} WHERE line = 'docs'`), 0, table);
    }
    assert.equal(count(copy, "SELECT count(*) AS n FROM lines WHERE name = 'docs'"), 0);
  });

  // Fails if a revoked computer, or an account that was removed, is not named for the command that
  // keeps it out before the hub is started: it would come in as it is.
  it("revoked, or removed with the account: named for the restore", async (t) => {
    const h = await lived(t);
    const spare = await h.device(h.user("joseph"), "old");
    const copy = h.copied();
    await h.done(h.admin, "device.revoke", { device: spare.m.device.id });
    const one = tighten(h.db, copy);
    assert.deepEqual(one.revoke, [{ id: spare.m.device.id, name: "old" }]);
    assert.deepEqual(one.keys, [], "of a revoked computer no more is said");
    await h.done(h.admin, "user.remove", { name: "alice" });
    const two = tighten(h.db, copy);
    assert.deepEqual(two.removedUsers, ["alice"]);
    assert.ok(!two.revoke.some((d) => d.id === h.alice.m.device.id), "by the account, not twice");
  });

  // Fails if a confirm key that was reset, because somebody else had it, can confirm again.
  it("a confirm key reset since: the old one is not taken", async (t) => {
    const h = await lived(t);
    const copy = h.copied();
    const hers = h.alice.m.device.id;
    assert.notEqual(currentConfirmKey(copy, hers), null);
    revokeConfirmKeysOfDevice(h.db, hers);
    assert.deepEqual(tighten(h.db, copy).keys, ["alice"]);
    assert.equal(currentConfirmKey(copy, hers), null);
  });

  // Fails if a line that was removed comes back with whoever was on it, or one made again under the
  // name takes over what the one before had.
  it("a line removed since, or made again: not there", async (t) => {
    const h = await lived(t);
    await h.done(h.admin, "line.create", { name: "docs", rules: RULES });
    const copy = h.copied();
    for (const line of ["team", "docs"]) await h.done(h.admin, "line.remove", { line });
    await new Promise((r) => setTimeout(r, 5));
    await h.done(h.admin, "line.create", { name: "docs", rules: RULES });
    const done = tighten(h.db, copy);
    assert.deepEqual(done.lines, ["docs", "team"]);
    assert.equal(count(copy, "SELECT count(*) AS n FROM lines"), 0);
    assert.equal(count(copy, "SELECT count(*) AS n FROM removed_lines WHERE line = 'team'"), 1);
  });

  // Fails if an invitation taken back can be accepted again, or a computer taken off a line is on it.
  it("an invitation taken back, a computer off a line: as they are now", async (t) => {
    const h = await lived(t);
    await h.added("bob");
    const bobs = h.invite({ prefix: "bob-", bind: "lan:bob" });
    await h.done(h.admin, "invite.create", bobs);
    const copy = h.copied();
    await h.done(h.admin, "invite.revoke", { line: "team", user: "lan:bob" });
    const hers = h.alice.m.device.id;
    await h.done(h.alice, "device.lines", { device: hers, lines: [], base: ["team"] });
    tighten(h.db, copy);
    assert.equal(count(copy, "SELECT count(*) AS n FROM invites WHERE state = 'open'"), 0);
    assert.equal(count(copy, "SELECT count(*) AS n FROM lan_invite_opens"), 0);
    const on = `SELECT count(*) AS n FROM device_lines WHERE device = '${hers}'`;
    assert.equal(count(copy, on), 0);
    assert.equal(count(copy, "SELECT count(*) AS n FROM collaborators"), 1, "she is on it still");
  });

  // Fails if who came in since is not told of: they have to be let in again.
  it("who came in since is named", async (t) => {
    const h = await lived(t);
    const copy = h.copied();
    await h.added("cora");
    await h.device(h.user("joseph"), "new");
    assert.deepEqual(tighten(h.db, copy).since, { accounts: ["cora"], devices: ["new"] });
    assert.equal(count(copy, "SELECT count(*) AS n FROM lan_accounts WHERE name = 'cora'"), 0);
  });

  // Fails if somebody who came in since, and is named in a rule by now, cannot be let in again by
  // their name; or if the name of one who came and was removed can be given to somebody else.
  it("names: of who is there now free again, of who was removed kept", async (t) => {
    const h = await lived(t);
    const copy = h.copied();
    for (const name of ["bob", "cora"]) {
      const code = await h.added(name);
      const bind = `lan:${name}`;
      await h.done(h.admin, "invite.create", h.invite({ prefix: `${name}-`, bind }));
      const side = await (await h.pair(code, `${name}s`)).side();
      await h.done(side, "invite.accept", { line: "team", join: true });
      await h.done(h.admin, "invite.open", { line: "team", user: bind });
    }
    await h.done(h.admin, "user.remove", { name: "cora" });
    tighten(h.db, copy);
    assert.doesNotThrow(() => refuseKept(copy, "bob"));
    assert.throws(() => refuseKept(copy, "cora"), /belonged to an account/);
  });

  // Fails if two that are not of one hub are taken to be, or a failure leaves it half done.
  it("not comparable, or not whole: refused, and the copy is as it was", async (t) => {
    const h = await lived(t);
    const copy = h.copied();
    h.db.exec("UPDATE meta SET value = 'somebody' WHERE key = 'lan_admin'");
    assert.throws(() => tighten(h.db, copy), NotComparable);
    h.db.prepare("UPDATE meta SET value = ? WHERE key = 'lan_admin'").run(h.user("joseph"));
    await h.done(h.admin, "collaborator.remove", { line: "team", user: "lan:alice" });
    copy.exec(
      "PRAGMA foreign_keys = OFF; DELETE FROM users WHERE id NOT IN (SELECT user FROM devices)",
    );
    copy.exec(`INSERT INTO line_rules (line, text, adopted) VALUES ('nowhere', '{}', 'x')`);
    assert.throws(() => tighten(h.db, copy), /does not hold together/);
    assert.equal(count(copy, "SELECT count(*) AS n FROM collaborators"), 1);
  });
});
