import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { aboutCopies, copyFailed, NoRoomError, recordCopy } from "../../src/before-upgrade.ts";
import { copyKept, copyKeptOnce, noCopyMade } from "../../src/cli/kept-copy.ts";
import type { DeviceConnection } from "../../src/hub/device/server.ts";
import { lanUser } from "../../src/hub/lan/account-rows.ts";
import { LAN_CHAIN } from "../../src/hub/lan/accounts.ts";
import { keepHubBefore, stepsTaken } from "../../src/hub/lan/before-upgrade.ts";
import { readHub } from "../../src/hub/lan/hub-data.ts";
import { KeptCopy } from "../../src/hub/lan/kept-copy.ts";
import { startLanHub } from "../../src/hub/lan/start.ts";
import { OLDER_DATA, released, withoutTag } from "../e2e/release.ts";
import { removeTree } from "../helpers.ts";
import { NETWORK } from "./lan-rig.ts";
import { LAN_THEN, older } from "./older-hub.ts";

// The hub as it was before an upgrade changes the form of its storage (4.13, decision 0066).

const people = (dir: string) => {
  const db = new DatabaseSync(join(dir, "control.db"), { readOnly: true });
  try {
    return db
      .prepare("SELECT name FROM lan_accounts")
      .all()
      .map((r) => (r as { name: string }).name);
  } finally {
    db.close();
  }
};

describe("the hub kept as it was before an upgrade (4.13, 0066)", () => {
  // Fails if a hub that starts changes its storage with nothing kept, or keeps it as it is then; if
  // the copy lacks what a restore reads, or others may read it: there is the hub's key in it.
  it("kept as the hub starts, before the first step, for its owner only", async (t) => {
    const h = older(t);
    const hub = await startLanHub(h.dir, { log: () => {}, keepIn: h.home });
    t.after(() => hub.close());
    assert.deepEqual(stepsTaken(h.dir)?.lan, LAN_CHAIN.steps.length);
    const { copy } = h;
    assert.ok(existsSync(copy), "kept");
    assert.deepEqual(readdirSync(copy).sort(), ["cert.pem", "control.db", "hub.json", "key.pem"]);
    const db = new DatabaseSync(join(copy, "control.db"), { readOnly: true });
    const { value } = db.prepare("SELECT value FROM meta WHERE key = 'lan_schema'").get() as {
      value: string;
    };
    db.close();
    assert.equal(value, String(LAN_THEN));
    assert.deepEqual(people(copy), ["joseph"]);
    assert.equal(readHub(copy)?.keyPem, readHub(h.dir)?.keyPem);
    for (const f of readdirSync(copy)) assert.equal(statSync(join(copy, f)).mode & 0o077, 0, f);
    assert.equal(statSync(copy).mode & 0o077, 0);
    assert.equal(aboutCopies(h.home).hub?.from, OLDER_DATA.slice(1));
  });

  // Fails if one is kept where nothing changes: it would take the place of the one worth having.
  it("nothing to change, or no hub yet: nothing kept", async (t) => {
    const now = older(t, LAN_CHAIN.steps.length);
    assert.equal(await now.keep(), false);
    const none = older(t);
    assert.equal(
      await keepHubBefore(join(none.home, "elsewhere"), { home: none.home, to: "x" }),
      false,
    );
    for (const h of [now, none]) assert.equal(existsSync(join(h.home, "before-upgrade")), false);
  });

  // Fails if the upgrade goes on without the copy, or the storage is touched all the same.
  it("no room: the hub does not start, and nothing is changed", async (t) => {
    const h = older(t);
    await assert.rejects(h.keep({ free: () => 10 }), NoRoomError);
    assert.equal(existsSync(h.copy), false);
    assert.equal(stepsTaken(h.dir)?.lan, LAN_THEN);
    writeFileSync(join(h.home, "before-upgrade", "hub"), "in its place");
    chmodSync(join(h.dir, "key.pem"), 0o600);
    const before = readdirSync(h.dir).sort();
    writeFileSync(join(h.dir, "cert.pem"), "not a certificate");
    await assert.rejects(startLanHub(h.dir, { log: () => {}, keepIn: h.home }));
    assert.equal(stepsTaken(h.dir)?.lan, LAN_THEN);
    assert.deepEqual(
      readdirSync(h.dir)
        .sort()
        .filter((f) => before.includes(f)),
      before,
    );
  });

  // Fails if --no-copy keeps one all the same, or leaves one from an upgrade before that: going back
  // to it would skip a version.
  it("without: none kept, and none left from before", async (t) => {
    const h = older(t);
    await h.keep();
    const hub = await startLanHub(h.dir, { log: () => {}, keepIn: h.home, noCopy: true });
    await hub.close();
    assert.equal(stepsTaken(h.dir)?.lan, LAN_CHAIN.steps.length);
    assert.equal(existsSync(join(h.home, "before-upgrade")), false);
  });

  // Fails if its person is told at every start, or not at all; or anybody but the administrator
  // is told that there is one.
  it("told once, and to nobody else", async (t) => {
    const h = older(t);
    assert.equal(copyKeptOnce(h.home, "en"), null);
    await h.keep({ now: () => Date.UTC(2026, 11, 30, 12) });
    assert.match(
      String(copyKeptOnce(h.home, "en")),
      new RegExp(`kept until 2027-01-13 .*go back to ${OLDER_DATA.slice(1)}:`),
    );
    assert.equal(copyKeptOnce(h.home, "en"), null);
    assert.match(String(copyKept(h.home, "zh")), /^升级前的数据留了一份/);
    const db = new DatabaseSync(join(h.dir, "control.db"));
    t.after(() => db.close());
    const kept = new KeptCopy({ db, home: h.home, log: () => {} });
    const by = (user: string | null) => kept.handle({ user } as unknown as DeviceConnection);
    assert.equal(by(lanUser(db, "joseph")).copy?.from, OLDER_DATA.slice(1));
    assert.throws(() => by("somebody"), /only the administrator/);
    // Fails too if a member who removes their own line takes the way back from the administrator, or
    // the messages put aside stay.
    const aside = join(h.home, "after-upgrade");
    mkdirSync(join(aside, "hub"), { recursive: true, mode: 0o700 });
    const at = "2026-12-30T12:00:00.000Z";
    recordCopy(h.home, "hub", { from: "0.7.0", to: "0.6.1", at }, "after-upgrade");
    kept.lineRemoved("somebody");
    assert.equal(existsSync(aside), false);
    assert.equal(by(lanUser(db, "joseph")).copy?.from, OLDER_DATA.slice(1));
    assert.ok(existsSync(join(h.copy, "control.db")));
    kept.lineRemoved(lanUser(db, "joseph") as string);
    assert.equal(by(lanUser(db, "joseph")).copy, null);
    assert.equal(existsSync(join(h.home, "before-upgrade")), false);
  });

  // Fails if a copy with another number of steps of the LAN's own than was looked at counts.
  it("not of the steps it had: no copy", async (t) => {
    const h = older(t);
    const free = () => {
      const db = new DatabaseSync(join(h.dir, "control.db"));
      db.exec("UPDATE meta SET value = '9' WHERE key = 'lan_schema'");
      db.close();
      return Number.MAX_SAFE_INTEGER;
    };
    await assert.rejects(h.keep({ free }), /another number of steps/);
    assert.equal(existsSync(h.copy), false);
  });

  // Fails if a hub that did not start for want of a copy is said to be stopped for another cause.
  it("no copy could be made: how much is missing, or why", async (t) => {
    const h = older(t);
    const said = async (o: object) => {
      const { message } = await h.keep(o).then(
        () => assert.fail("kept"),
        (e: Error) => e,
      );
      assert.ok(copyFailed(message), message);
      return noCopyMade(message, "en");
    };
    assert.match(await said({ free: () => -5_000_000 }), /[5-9] MB more is needed .*--no-copy/);
    writeFileSync(join(h.dir, "cert.pem"), "not a certificate");
    assert.match(await said({}), /that did not work \(nothing was changed: .*--no-copy/);
    assert.equal(copyFailed("another reason"), false);
  });

  // Fails if one kept again leaves two, what one cut short left stays, or the other part's goes.
  it("kept again: one alone, and the other part's as it was", async (t) => {
    const h = older(t);
    await h.keep({ now: () => 1_800_000_000_000 });
    const into = join(h.home, "before-upgrade");
    const about = join(into, "about.json");
    const local = { from: "0.6.1", to: "0.8.0", at: "2027-01-01T00:00:00.000Z" };
    writeFileSync(about, JSON.stringify({ ...aboutCopies(h.home), local }), { mode: 0o600 });
    for (const left of ["hub.1.new", "hub.2.old"]) mkdirSync(join(into, left));
    assert.equal(await h.keep({ now: () => 1_800_000_060_000 }), true);
    assert.deepEqual(readdirSync(into).sort(), ["about.json", "hub"]);
    const now = aboutCopies(h.home);
    assert.equal(now.hub?.at, new Date(1_800_000_060_000).toISOString());
    assert.deepEqual(now.local, local);
  });

  // Fails if the version before cannot read what is kept for it: what the copy is there for.
  it(`${OLDER_DATA} reads the copy as a hub put aside`, {
    skip: withoutTag(OLDER_DATA),
  }, async (t) => {
    const h = older(t);
    await h.keep();
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-then-")));
    t.after(() => removeTree(root));
    const src = released(root, OLDER_DATA);
    await import(`${src}hub/lan/start.ts`);
    const { hubPutAside } = await import(`${src}hub/lan/backup.ts`);
    const read = hubPutAside(h.copy) as { hub: { network_id: string }; schema: { lan: number } };
    assert.deepEqual([read.hub.network_id, read.schema.lan], [NETWORK, LAN_THEN]);
  });
});
