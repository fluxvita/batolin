import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { aboutCopies, dropOldCopies, recordCopy } from "../../src/before-upgrade.ts";
import { asideLeftOnce } from "../../src/cli/kept-copy.ts";
import { certificateFingerprint, writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { addLanDevice, addLanUser, lanUser } from "../../src/hub/lan/accounts.ts";
import { stepsTaken } from "../../src/hub/lan/before-upgrade.ts";
import { pemOf } from "../../src/hub/lan/certificate.ts";
import {
  clearOver,
  GoingBackError,
  goingBack,
  NoWayBack,
  prepareGoBack,
  putBack,
  putBackHooks,
  refuseGoingBack,
  undoGoBack,
} from "../../src/hub/lan/go-back.ts";
import { initHub, readHub, writeHubFile } from "../../src/hub/lan/hub-data.ts";
import { startLanHub } from "../../src/hub/lan/start.ts";
import { RELAY_MIGRATIONS } from "../../src/hub/storage.ts";
import { openDatabase } from "../../src/sqlite.ts";
import { OLDER_DATA, released, withoutTag } from "../e2e/release.ts";
import { removeTree } from "../helpers.ts";
import { LAN_THEN, older } from "./older-hub.ts";

// Going back to the hub of before an upgrade (4.13, decision 0066): what is done to the files. The
// command, with the version before that restores it, is run in test/e2e.

const SPARE = "S".repeat(43);

/** A hub upgraded, on which `since` was done; stopped. */
async function upgraded(t: TestContext, since: (db: DatabaseSync) => void = () => {}) {
  const h = older(t);
  const on = (f: (db: DatabaseSync) => void) => {
    const db = new DatabaseSync(join(h.dir, "control.db"));
    try {
      f(db);
    } finally {
      db.close();
    }
  };
  on((db) => {
    const user = lanUser(db, "joseph") as string;
    addLanDevice(db, { id: SPARE, user, name: "spare" });
    addLanUser(db, "alice");
  });
  const hub = await startLanHub(h.dir, { log: () => {}, keepIn: h.home });
  await hub.close();
  on(since);
  const kept = () =>
    readdirSync(h.copy).map((f) => [f, readFileSync(join(h.copy, f)).toString("base64")]);
  return { ...h, kept, aside: join(h.home, "after-upgrade", "hub") };
}
const revoked = (db: DatabaseSync) =>
  void db.prepare("UPDATE devices SET revoked_at = ? WHERE id = ?").run("2027-01-01", SPARE);
const why = (reason: string) => (e: unknown) => e instanceof NoWayBack && e.why === reason;

describe("going back to the hub of before an upgrade (4.13, 0066)", () => {
  // Fails if asking what it comes to changes anything, or the options that keep out whoever was put
  // out since are not all there.
  it("said first: nothing changed, and who is to stay out named", async (t) => {
    const h = await upgraded(t, (db) => {
      revoked(db);
      const alice = lanUser(db, "alice") as string;
      for (const table of ["lan_accounts", "user_ids"]) {
        db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(alice);
      }
    });
    const before = h.kept();
    const plan = prepareGoBack(h.home);
    assert.deepEqual(plan.restore.options, [`--revoke=${SPARE}`, "--removed-user", "alice"]);
    assert.deepEqual([plan.stale, plan.about.from, plan.devices], [false, OLDER_DATA.slice(1), 0]);
    assert.deepEqual(h.kept(), before, "the copy is as it was");
    assert.notEqual(stepsTaken(h.dir)?.lan, LAN_THEN, "and the hub");
    assert.equal(existsSync(h.aside), false);
    assert.equal(goingBack(h.home), null);
    for (const f of readdirSync(plan.restore.path)) {
      assert.equal(statSync(join(plan.restore.path, f)).mode & 0o077, 0, f);
    }
  });

  // Fails if the hub there is now is not whole where it is put, this version would start meanwhile,
  // or undone it is not as it was.
  it("put aside whole; undone, as it was", async (t) => {
    const h = await upgraded(t, revoked);
    // But SQLite's own, there while it is read and after.
    const files = (dir: string) =>
      readdirSync(dir)
        .filter((f) => !/-(?:wal|shm)$/.test(f))
        .sort();
    const now = files(h.dir);
    prepareGoBack(h.home);
    assert.equal(putBack(h.home, ["one", "two"]), h.aside);
    assert.equal(existsSync(h.dir), false);
    assert.deepEqual(files(h.aside), now);
    const back = goingBack(h.home);
    assert.deepEqual([back?.from, back?.commands], [OLDER_DATA.slice(1), ["one", "two"]]);
    assert.equal(aboutCopies(h.home, "after-upgrade").hub?.to, OLDER_DATA.slice(1));
    assert.equal(undoGoBack(h.home), true);
    assert.deepEqual(files(h.dir), now);
    assert.equal(goingBack(h.home), null);
    assert.equal(undoGoBack(h.home), false, "once");
    const again = await startLanHub(h.dir, { log: () => {}, keepIn: h.home });
    await again.close();
    assert.deepEqual(prepareGoBack(h.home).restore.options, [`--revoke=${SPARE}`], "and again");
  });

  // Fails if what was closed since is taken out of the copy itself, which is to stay as it was; or
  // not out of what the version before is given.
  it("taken out of what is restored, not of the copy", async (t) => {
    const h = await upgraded(t);
    const on = (dir: string, f: (db: DatabaseSync) => unknown) => {
      const db = new DatabaseSync(join(dir, "control.db"));
      try {
        return f(db);
      } finally {
        db.close();
      }
    };
    const lines = (dir: string) =>
      on(dir, (db) => db.prepare("SELECT name FROM lines").all().length);
    on(h.copy, (db) => {
      const joseph = lanUser(db, "joseph") as string;
      db.prepare(
        "INSERT INTO lines (name, owner, version, rules_version, created) VALUES ('docs', ?, 1, 'v', 'x')",
      ).run(joseph);
    });
    const before = h.kept();
    const plan = prepareGoBack(h.home);
    assert.deepEqual(plan.since.lines, ["docs"]);
    assert.equal(lines(plan.restore.path), 0);
    assert.deepEqual(h.kept(), before);
  });

  // Fails if one that is over counts again, as this version does not start then and --undo brings
  // back a hub in which whoever was put out since is in; or if what may be all there is of a hub is
  // deleted by itself, or it is said to go on with it where one was restored since.
  const DAY = 24 * 3600_000;
  const LATER = Date.now() + 15 * DAY;
  for (const [what, then, is, when, left, said] of [
    ["not over: as it was", 1, 1, 0, null, null],
    ["restored, and removed after", 1, 2, 0, undefined, null],
    ["its time over, nothing restored", 1, 1, LATER, "unfinished", /was not finished, .*: batolin/],
    ["registered no more", 1, null, 0, "unclear", /If you did not, .*: batolin hub restore/],
    ["registered no more, its time over", 1, null, LATER, "unclear", /If you did not/],
    ["never registered, its time over", null, null, LATER, "unclear", /If you did not/],
    ["another certificate, no later epoch", 1, "other", 0, "unclear", /If you did not/],
    ["of another network now", 1, "elsewhere", 0, "elsewhere", /do not want it\.$/],
  ] as const) {
    it(`over or not, with no hub here: ${what}`, async (t) => {
      const h = await upgraded(t);
      const { file } = readHub(h.dir) as NonNullable<ReturnType<typeof readHub>>;
      const known = (as: number | string | null) => {
        rmSync(join(h.home, "cloud.json"), { force: true });
        if (as === null) return;
        const der = as === 1 ? "first" : "second";
        writeCloudFile(h.home, {
          ...{ origin: "https://127.0.0.1:7443", device_id: SPARE, device_name: "box" },
          ...{ mode: "lan", certificate: Buffer.from(der).toString("base64url") },
          fingerprint: certificateFingerprint(Buffer.from(der)),
          network_id: as === "elsewhere" ? `${"E".repeat(21)}A` : file.network_id,
          epoch: typeof as === "number" ? as : 1,
        });
      };
      known(then);
      prepareGoBack(h.home);
      putBack(h.home, []);
      known(is);
      const now = when === 0 ? Date.now() : when;
      clearOver(h.home, now);
      const mark = join(h.home, "before-upgrade", "going-back.json");
      if (left === null) {
        assert.ok(existsSync(mark));
        assert.throws(() => refuseGoingBack(h.home), GoingBackError);
        assert.equal(undoGoBack(h.home), true);
        return;
      }
      assert.equal(existsSync(mark), false);
      assert.equal(existsSync(join(h.home, "before-upgrade", "hub-to-restore")), false);
      assert.doesNotThrow(() => refuseGoingBack(h.home));
      assert.equal(undoGoBack(h.home), false);
      assert.equal(existsSync(h.dir), false, "nothing is brought back");
      assert.equal(aboutCopies(h.home, "after-upgrade").hub?.left, left);
      const text = asideLeftOnce(h.home, "en");
      if (said === null) assert.equal(text, null);
      else {
        assert.match(String(text), said);
        assert.ok(String(text).includes(h.aside));
      }
      assert.equal(asideLeftOnce(h.home, "en"), null, "once");
      dropOldCopies(h.home, LATER);
      assert.equal(existsSync(h.aside), left !== undefined);
      if (left === undefined) return;
      // Restored from there: it is not all there is any more.
      cpSync(h.aside, h.dir, { recursive: true });
      clearOver(h.home, now);
      dropOldCopies(h.home, LATER);
      assert.equal(existsSync(h.aside), false);
    });
  }

  // Fails if a batolin that starts just then, and sees a hub there still, takes out the mark for
  // good, or what the version before is to restore; or if that is made again with what was closed
  // since open in it.
  it("another process looks in between: marked, and there to be restored, all the same", async (t) => {
    const h = await upgraded(t);
    const lines = (dir: string, sql?: string) => {
      const db = new DatabaseSync(join(dir, "control.db"));
      try {
        if (sql !== undefined) db.prepare(sql).run(lanUser(db, "joseph") as string);
        return db.prepare("SELECT name FROM lines").all().length;
      } finally {
        db.close();
      }
    };
    const added =
      "INSERT INTO lines (name, owner, version, rules_version, created) VALUES ('docs', ?, 1, 'v', 'x')";
    assert.equal(lines(h.copy, added), 1);
    const { path } = prepareGoBack(h.home).restore;
    const { beforeMove } = putBackHooks;
    t.after(() => {
      putBackHooks.beforeMove = beforeMove;
    });
    putBackHooks.beforeMove = () => {
      clearOver(h.home);
      assert.equal(existsSync(path), false, "what is looked at here");
    };
    putBack(h.home, ["one"]);
    assert.deepEqual(goingBack(h.home)?.commands, ["one"]);
    assert.equal(lines(path), 0, "without what was removed since");
    assert.deepEqual(readdirSync(path).sort(), readdirSync(h.copy).sort());
    assert.equal(undoGoBack(h.home), true);
  });

  // Fails if one that is over is only passed over, and counts again once the hub is gone.
  it("a hub that starts again takes the mark out", async (t) => {
    const h = await upgraded(t);
    prepareGoBack(h.home);
    putBack(h.home, []);
    cpSync(join(h.home, "before-upgrade", "hub-to-restore"), h.dir, { recursive: true });
    openDatabase(join(h.dir, "relay.db"), { migrations: RELAY_MIGRATIONS }).close();
    const again = await startLanHub(h.dir, { log: () => {}, keepIn: h.home });
    await again.close();
    removeTree(h.dir);
    assert.equal(goingBack(h.home), null);
    assert.equal(undoGoBack(h.home), false);
  });

  // Fails if there is a hub again, and this version, once more in place, says that it is going back;
  // or undoing puts what was before in the place of it.
  it("a hub there again: it is over, and nothing is undone", async (t) => {
    const h = await upgraded(t);
    prepareGoBack(h.home);
    putBack(h.home, []);
    cpSync(join(h.home, "before-upgrade", "hub-to-restore"), h.dir, { recursive: true });
    assert.equal(goingBack(h.home), null);
    assert.equal(undoGoBack(h.home), false);
    assert.equal(stepsTakenOf(h.dir), LAN_THEN);
  });

  // Fails if the hub is given back while it is not known who was put out since: they would be in it.
  it("no copy, no hub, or one that cannot be read: no way back, nothing left", async (t) => {
    const none = older(t);
    assert.throws(() => prepareGoBack(none.home), why("no_copy"));
    const h = await upgraded(t);
    writeFileSync(
      join(h.dir, "control.db"),
      "nothing that is a database, though long enough to be",
    );
    assert.throws(() => prepareGoBack(h.home), why("unreadable"));
    assert.equal(existsSync(join(h.home, "before-upgrade", "hub-to-restore")), false);
    removeTree(h.dir);
    assert.throws(() => prepareGoBack(h.home), why("no_hub"));
  });

  // Fails if a new certificate since goes unsaid: every computer would have to join again.
  it("another certificate since: said, and restored all the same only by --stale", async (t) => {
    const h = await upgraded(t);
    const was = readHub(h.dir);
    const { file } = was as NonNullable<typeof was>;
    const elsewhere = mkdtempSync(join(realpathSync(tmpdir()), "bl-cert-"));
    t.after(() => removeTree(elsewhere));
    const made = initHub(elsewhere, {
      ...{ networkId: file.network_id, port: 0, listen: file.listen },
    });
    writeFileSync(join(h.dir, "cert.pem"), pemOf(made.der));
    writeFileSync(join(h.dir, "key.pem"), made.keyPem);
    writeHubFile(h.dir, { ...file, epoch: file.epoch + 1, certificate: made.file.certificate });
    const plan = prepareGoBack(h.home);
    assert.deepEqual([plan.stale, plan.restore.options], [true, ["--stale"]]);
  });

  // Fails if what is left of it stays past its time: there are messages' names and the hub's key.
  it("gone after 14 days, what was made of it too", async (t) => {
    const h = await upgraded(t);
    prepareGoBack(h.home);
    putBack(h.home, []);
    const later = Date.now() + 15 * 24 * 3600_000;
    dropOldCopies(h.home, later);
    for (const d of ["before-upgrade", "after-upgrade"])
      assert.equal(existsSync(join(h.home, d)), false);
  });

  // Fails if the hub's key stays because this computer's own part is kept for longer.
  it("gone by itself, where the other part's time is not over", async (t) => {
    const h = await upgraded(t);
    prepareGoBack(h.home);
    putBack(h.home, []);
    const later = Date.now() + 15 * 24 * 3600_000;
    const at = new Date(later - 1000).toISOString();
    for (const d of ["before-upgrade", "after-upgrade"]) {
      recordCopy(h.home, "local", { from: "0.6.1", to: "0.8.0", at }, d);
      writeFileSync(join(h.home, d, "local.db"), "this computer's own");
    }
    dropOldCopies(h.home, later);
    for (const d of ["before-upgrade", "after-upgrade"]) {
      assert.deepEqual(readdirSync(join(h.home, d)).sort(), ["about.json", "local.db"], d);
      assert.deepEqual(Object.keys(aboutCopies(h.home, d)), ["local"], d);
    }
  });

  // Fails if the version before does not take the hub made ready for it.
  it(`${OLDER_DATA} reads it as a hub put aside`, { skip: withoutTag(OLDER_DATA) }, async (t) => {
    const h = await upgraded(t, revoked);
    const { path } = prepareGoBack(h.home).restore;
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-then-")));
    t.after(() => removeTree(root));
    const src = released(root, OLDER_DATA);
    await import(`${src}hub/lan/start.ts`);
    const { hubPutAside } = await import(`${src}hub/lan/backup.ts`);
    assert.equal((hubPutAside(path) as { schema: { lan: number } }).schema.lan, LAN_THEN);
  });
});

/** The LAN steps of a directory with control.db alone. */
function stepsTakenOf(dir: string): number {
  const db = new DatabaseSync(join(dir, "control.db"), { readOnly: true });
  try {
    const sql = "SELECT value FROM meta WHERE key = 'lan_schema'";
    return Number((db.prepare(sql).get() as { value: string }).value);
  } finally {
    db.close();
  }
}
