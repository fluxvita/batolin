import assert from "node:assert/strict";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { hubRestoreHooks, notDone } from "../../src/cli/commands/hub-restore.ts";
import { main } from "../../src/cli/main.ts";
import { type CloudFile, writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { deviceKey } from "../../src/device-key.ts";
import { HOME_ENV } from "../../src/home.ts";
import { makeBackup, openBackup } from "../../src/hub/lan/backup.ts";
import { hubDir, initializeHub } from "../../src/hub/lan/control.ts";
import { readHub } from "../../src/hub/lan/hub-data.ts";
import { certificateCode } from "../../src/hub/lan/join-check-code.ts";
import { readKeptMoved } from "../../src/hub/lan/kept-moved.ts";
import type { ObservedHub } from "../../src/hub/lan/observe.ts";
import { removedWith } from "../../src/hub/lan/removal.ts";
import { installRestored, restoreHub } from "../../src/hub/lan/restore.ts";
import { CONTROL_MIGRATIONS, VERSIONS_FLOOR } from "../../src/hub/storage.ts";
import { readAll, Sandbox, writeFileSync } from "../helpers.ts";
import { TEST_COMMANDS } from "../test-commands.ts";
import { confirmJwk } from "./confirm-jwk.ts";

// What `batolin hub restore` (5.11, decision 0052) refuses or asks before it changes anything; the
// restore itself, by processes of its own: ../e2e/hub-restored.test.ts.

const PASS = "correct horse battery staple";
const BOX = "A".repeat(43);
const REAL = { ...hubRestoreHooks };
const LISTEN = {
  address: "192.0.2.7",
  explicit: true,
  interface: null,
  network: null,
  gateway: null,
};

/** box's hub, its backup, and another computer to restore on, the network and the person faked. */
function place(
  t: TestContext,
  change: (db: DatabaseSync, here: string) => void = () => {},
  /** The device of the computer the hub was on, given this one's; null: the backup does not say. */
  own: (here: string) => string | null = () => null,
) {
  const [box, spare] = [new Sandbox(t), new Sandbox(t)];
  mkdirSync(spare.home, { recursive: true, mode: 0o700 });
  initializeHub(box.home, {
    port: 7443,
    listen: LISTEN,
    admin: "julian",
    device: { id: BOX, name: "box", confirmKey: confirmJwk() },
  });
  const here = deviceKey(spare.home).thumbprint;
  const db = new DatabaseSync(join(hubDir(box.home), "control.db"));
  change(db, here);
  db.close();
  const text = makeBackup(hubDir(box.home), PASS, own(here));
  const files = { backup: join(box.home, "kept.backup"), pass: join(box.home, "pass") };
  writeFileSync(files.backup, text, { mode: 0o600 });
  writeFileSync(files.pass, `${PASS}\n`, { mode: 0o600 });
  const backup = openBackup(text, PASS);
  t.after(() => Object.assign(hubRestoreHooks, REAL));
  const asked: string[] = [];
  /** At which origins a hub answers, and as what. */
  const net = new Map<string, { certificate: Buffer; moved?: unknown }>();
  Object.assign(hubRestoreHooks, {
    discover: async () => [],
    observe: async (origin: string): Promise<ObservedHub> => {
      const at = net.get(origin);
      if (at === undefined) throw new Error("nobody there");
      const { certificate, moved = null } = at;
      return { certificate, moved: async () => moved, close: () => {} };
    },
  });
  /** In a terminal, each question answered as `answers` says (by a part of it); others, no. */
  const terminal = (answers: Record<string, boolean>) =>
    Object.assign(hubRestoreHooks, {
      interactive: () => true,
      yes: async (_: unknown, question: string) => {
        asked.push(question);
        return Object.entries(answers).find(([part]) => question.includes(part))?.[1] ?? false;
      },
      line: async (_: unknown, question: string) => {
        asked.push(question);
        return null;
      },
    });
  const files0 = () => readdirSync(spare.home).sort();
  const run = async (args: string[] = [], env: NodeJS.ProcessEnv = {}) => {
    const before = files0();
    const [stdout, stderr] = [new PassThrough(), new PassThrough()];
    const code = await main(
      ["hub", "restore", files.backup, "--backup-passphrase-file", files.pass, ...args],
      {
        env: { [HOME_ENV]: spare.home, PATH: "/usr/bin:/bin", ...env },
        stdin: Readable.from([]),
        stdout,
        stderr,
      },
      TEST_COMMANDS,
    );
    // Whatever it said, none of these restores anything.
    assert.deepEqual(files0(), before, "nothing changed");
    return { code, err: readAll(stderr) };
  };
  return { spare: spare.home, here, backup, net, terminal, asked, run };
}
type Place = ReturnType<typeof place>;

const member = (p: Place, o: Partial<CloudFile> = {}) =>
  writeCloudFile(p.spare, {
    origin: "https://192.0.2.7:7443",
    device_id: p.here,
    device_name: "spare",
    mode: "lan",
    certificate: p.backup.der.toString("base64url"),
    fingerprint: p.backup.hub.certificate.fingerprint,
    network_id: p.backup.hub.network_id,
    epoch: p.backup.hub.epoch,
    ...o,
  });

/** A hub made from the same backup already, at 192.0.2.9: its certificate's code. */
function another(t: TestContext, p: Place): string {
  const sb = new Sandbox(t);
  mkdirSync(sb.home, { recursive: true, mode: 0o700 });
  restoreHub(sb.home, p.backup, { listen: { ...LISTEN, address: "192.0.2.9" }, port: 7443 });
  const dir = installRestored(sb.home);
  const hub = readHub(dir);
  assert.ok(hub !== null);
  p.net.set("https://192.0.2.7:7443", { certificate: hub.der, moved: readKeptMoved(dir) });
  return certificateCode(hub.file.certificate.fingerprint);
}

const device = (db: DatabaseSync, id: string, user: string, revoked: string | null = null) =>
  db
    .prepare("INSERT INTO devices (id, user, name, created, revoked_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, user, "spare", "2026-01-01T00:00:00.000Z", revoked);
const admin = (db: DatabaseSync) =>
  (db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as { value: string }).value;

describe("batolin hub restore, before anything is changed", () => {
  it("is the operator's, not a session's", async (t) => {
    const p = place(t);
    const r = await p.run([], { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s" });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /is for an operator/);
  });

  it("refuses a computer in another network, and one that has a later hub's certificate", async (t) => {
    const p = place(t);
    member(p, { network_id: "A".repeat(22) });
    assert.match((await p.run()).err, /belongs to another hub/);
    member(p, { epoch: p.backup.hub.epoch + 1 });
    assert.match((await p.run()).err, /has had another hub since this backup/);
    // With --stale it goes on, to the next thing to say.
    assert.match((await p.run(["--stale"])).err, /give --old-hub-gone/);
  });

  it("refuses this computer's device when revoked, or a collaborator's", async (t) => {
    const p = place(t, (db, here) => device(db, here, admin(db), "2026-01-02T00:00:00.000Z"));
    assert.match((await p.run()).err, /was revoked in the backup/);
    const q = place(t, (db, here) => {
      db.prepare("INSERT INTO users (id, created) VALUES ('u-other', '2026-01-01')").run();
      device(db, here, "u-other");
    });
    assert.match((await q.run()).err, /is a collaborator's/);
  });

  // Fails if a hub that runs is restored beside by options that say something else, or by a no; or
  // if its owner is kept from it when the hub is in somebody else's hands.
  it("while the old hub answers: only when it is out of the person's hands", async (t) => {
    const p = place(t);
    p.net.set("https://192.0.2.7:7443", { certificate: p.backup.der });
    const off = await p.run(["--stale", "--old-hub-gone"]);
    assert.notEqual(off.code, 0);
    assert.match(off.err, /the hub is still there, at https:\/\/192\.0\.2\.7:7443/);
    assert.match(off.err, /--old-hub-taken/);
    p.terminal({ "in somebody else": false, "": true });
    const no = await p.run(["--stale", "--old-hub-gone"]);
    assert.notEqual(no.code, 0);
    assert.match(no.err, /nothing is to be restored/);
    assert.equal(p.asked.length, 1);
    // Yes: told what it means, not asked whether it is stopped, and on to the next question.
    p.asked.length = 0;
    p.terminal({ "in somebody else": true });
    const yes = await p.run();
    assert.equal(yes.code, 0, yes.err);
    assert.match(yes.err, /does not come to yours by itself/);
    assert.match(yes.err, /What it sends meanwhile can be read there/);
    assert.deepEqual(
      p.asked.map((q) => /in somebody else|stopped for good|by number/.exec(q)?.[0]),
      ["in somebody else", "by number"],
    );
    // Off a terminal, by the option alone; one made from the backup too is still asked about.
    p.asked.length = 0;
    Object.assign(hubRestoreHooks, { interactive: () => false });
    const said = await p.run(["--old-hub-taken"]);
    assert.match(said.err, /give --same-user/);
    const both = await p.run(["--old-hub-taken", "--old-hub-gone"]);
    assert.match(both.err, /usage: --old-hub-taken is for/);
    another(t, p);
    p.net.set("https://127.0.0.1:7443", { certificate: p.backup.der });
    member(p, { origin: "https://127.0.0.1:7443" });
    assert.match(
      (await p.run(["--old-hub-taken"])).err,
      /another hub of this network is running: nothing changed/,
    );
  });

  // Fails if a stolen computer that is asleep keeps the owner from restoring, or is taken for gone.
  it("in somebody else's hands, though it does not answer now: by the option", async (t) => {
    const p = place(t);
    assert.match((await p.run()).err, /or --old-hub-taken when somebody else has it/);
    const off = await p.run(["--old-hub-taken"]);
    assert.match(off.err, /not found now\. It may come back/);
    assert.match(off.err, /What it sends meanwhile can be read there/);
    // The backup does not say which computer it was on.
    assert.doesNotMatch(off.err, /the device of the computer it was on/);
    assert.match(off.err, /give --same-user/);
    p.terminal({});
    assert.equal((await p.run(["--old-hub-taken"])).code, 0);
    assert.deepEqual(
      p.asked.map((q) => /stopped for good|by number/.exec(q)?.[0]),
      ["by number"],
    );
  });

  // Fails if a person is asked twice about a stolen computer, or stopped for having said so; if the
  // device of one they still have is said to be revoked; or if one is guessed about off a terminal.
  it("the computer it was on: asked about first, and stolen is in somebody else's hands", async (t) => {
    const p = place(t, undefined, () => BOX);
    const topics = () =>
      p.asked.map((q) => /lost or stolen|in somebody else|stopped for good|by number/.exec(q)?.[0]);
    const revoked = /the device of the computer it was on \("box"\) is revoked/;
    for (const extra of [[], ["--old-hub-taken"], ["--old-hub-gone"]]) {
      assert.match(
        (await p.run(extra)).err,
        /say what became of the computer the hub was on \("box"\)/,
      );
    }
    p.terminal({ "lost or stolen": true });
    const silent = await p.run();
    assert.match(silent.err, /not found now\. It may come back/);
    assert.match(silent.err, revoked);
    assert.deepEqual(topics(), ["lost or stolen"]);
    // Not lost, and one answers: somebody may have opened it from the backup.
    p.net.set("https://192.0.2.7:7443", { certificate: p.backup.der });
    for (const args of [[], ["--old-computer", "kept"]]) {
      p.asked.length = 0;
      p.terminal({ "in somebody else": true });
      const kept = await p.run(args);
      assert.match(kept.err, /still there.* While it runs:/);
      assert.doesNotMatch(kept.err, revoked);
      assert.match(
        kept.err,
        /the hub on "box" itself is yours to stop[^\n]*batolin hub stop, on it/,
      );
      const first = args.length === 0 ? ["lost or stolen"] : [];
      assert.deepEqual(topics(), [...first, "in somebody else"]);
    }
    p.asked.length = 0;
    p.terminal({ "lost or stolen": true });
    const lost = (await p.run()).err;
    assert.match(lost, revoked);
    assert.doesNotMatch(lost, /yours to stop/);
    assert.deepEqual(topics(), ["lost or stolen"]);
    // Named by --revoke too: what was said of the computer holds all the same.
    p.terminal({});
    p.asked.length = 0;
    assert.match((await p.run(["--revoke", "box", "--old-computer", "lost"])).err, revoked);
    assert.deepEqual(topics(), []);
  });

  // Fails if a person who restores on the very computer the hub was on cannot say that somebody
  // else opened one from the backup, or is told that this computer's own device goes.
  it("on the computer it was on, with one opened from the backup elsewhere", async (t) => {
    const p = place(
      t,
      (db, here) => device(db, here, admin(db)),
      (here) => here,
    );
    p.net.set("https://192.0.2.7:7443", { certificate: p.backup.der });
    assert.match((await p.run()).err, /nothing is to be restored/);
    const off = await p.run(["--old-hub-taken"]);
    assert.match(off.err, /give --same-user/);
    assert.doesNotMatch(off.err, /is revoked, before yours starts/);
    p.terminal({ "in somebody else": true });
    await p.run();
    assert.doesNotMatch(p.asked.join(), /lost or stolen|stopped for good/);
    assert.match(p.asked[0] ?? "", /in somebody else/);
  });

  it("one made from the backup already: shows its code, and asks whose it is", async (t) => {
    const p = place(t);
    const code = another(t, p);
    const off = await p.run(["--old-hub-gone"]);
    assert.ok(off.err.includes(code), off.err);
    assert.match(off.err, /another hub of this network is running: nothing changed/);
    p.terminal({ "one of them yours": true });
    assert.match((await p.run()).err, /the network has its hub already/);
    // Not theirs: asked whether to go on, then what is asked anyway.
    p.asked.length = 0;
    p.terminal({ "one of them yours": false, "all the same": true });
    const r = await p.run();
    assert.equal(r.code, 0);
    assert.deepEqual(
      p.asked.map((q) => /yours \(|all the same|stopped for good/.exec(q)?.[0]),
      ["yours (", "all the same", "stopped for good"],
    );
  });

  // Fails if any hub with a word of its own is taken for one made from the backup.
  it("one that only copies another's hub.moved is not taken for it", async (t) => {
    // First: the last place's network is the one looked at.
    const other = place(t).backup.der;
    const p = place(t);
    another(t, p);
    const at = p.net.get("https://192.0.2.7:7443");
    p.net.set("https://192.0.2.7:7443", { certificate: other, moved: at?.moved });
    const r = await p.run();
    assert.doesNotMatch(r.err, /Another hub of this network/);
    assert.match(r.err, /give --old-hub-gone/);
  });

  it("asks about a clock behind the backup, and refuses off a terminal", async (t) => {
    const p = place(t);
    Object.assign(hubRestoreHooks, { now: () => new Date(p.backup.at.getTime() - 1000) });
    assert.match((await p.run(["--old-hub-gone"])).err, /clock .* is behind/);
    p.terminal({});
    assert.equal((await p.run()).code, 0);
    assert.deepEqual(p.asked, ["Go on with this clock?"]);
  });

  // Fails if a person who removed an account since the backup is not told that it is back, or cannot
  // tell its devices from their own when asked which to revoke.
  it("says that an account removed is back, and whose each device is", async (t) => {
    const p = place(t, (db) => {
      db.prepare("INSERT INTO users (id, created) VALUES ('u-bob', '2026-01-01')").run();
      db.prepare(
        "INSERT INTO lan_accounts (user_id, name, created) VALUES ('u-bob', 'bob', '2026-01-01')",
      ).run();
      db.prepare(
        "INSERT INTO lines (name, owner, version, created) VALUES ('bobs-line', 'u-bob', 1, '2026-01-01')",
      ).run();
      for (const [id, name, user] of [
        ["B".repeat(43), "bobs", "u-bob"],
        ["C".repeat(43), "mine", admin(db)],
      ] as const) {
        device(db, id, user);
        db.prepare("UPDATE devices SET name = ? WHERE id = ?").run(name, id);
      }
    });
    p.terminal({ "stopped for good": true });
    const answers = (...given: string[]) =>
      Object.assign(hubRestoreHooks, {
        line: async (_: unknown, question: string) => {
          p.asked.push(question);
          return given.shift() ?? null;
        },
      });
    answers("");
    const kept = (await p.run()).err;
    assert.match(kept, /- an account removed: valid again, and its devices with it/);
    assert.match(kept, /- an account made and removed since:[^\n]*--removed-user <name>/);
    assert.match(kept, /1\. lan:bob: "bobs" \(last seen never\)/);
    assert.match(kept, /\d\. "bobs", of lan:bob \(last seen never\)/);
    assert.match(kept, /\d\. "mine" \(last seen never\)/);
    // Removed: what goes with it is shown, and asked; then not among the devices asked about.
    answers("1");
    const no = (await p.run()).err;
    assert.match(no, /THE LINES OF lan:bob ARE REMOVED[^\n]*\n[^\n]*bobs-line[^\n]*nobody else's/);
    assert.match(p.asked.at(-1) ?? "", /Is that right/);
    assert.doesNotMatch(no, /"mine" \(last seen never\)/, "a no: nothing more is asked");
    p.terminal({ "stopped for good": true, "Is that right": true });
    answers("1 lan:zoe");
    const gone = (await p.run()).err;
    assert.match(gone, /lan:zoe is not in the backup: its name is not given again/);
    assert.match(gone, /\d\. "mine" \(last seen never\)/);
    assert.doesNotMatch(gone, /"bobs", of lan:bob/);
    answers("2");
    assert.match((await p.run()).err, /2 is none of them: nothing changed/);
    Object.assign(hubRestoreHooks, { interactive: () => false });
    const off = (await p.run(["--old-hub-gone"])).err;
    assert.match(
      off,
      /Not asked which accounts were removed since the backup: lan:bob valid again/,
    );
    const said = async (name: string) =>
      (await p.run(["--old-hub-gone", "--removed-user", name])).err;
    assert.match(await said("julian"), /lan:julian is the administrator, who is not removed/);
    assert.match(await said("No Name"), /No Name is not an account's name: nothing changed/);
    assert.match(await said("lan:bob"), /Removed again, before the hub starts:\n.*lan:bob/);
  });

  // Fails if what is asked for of a hub that is restored already is left out without a word, or
  // what is done in it is taken for not done: a restore cut short could not be finished then.
  it("restored already, and not running: what is not done in it is said, nothing started", async (t) => {
    const [bobs, mine, box] = ["B", "C", "D"].map((c) => c.repeat(43)) as [string, string, string];
    const p = place(t, (db) => {
      db.prepare("INSERT INTO users (id, created) VALUES ('u-bob', '2026-01-01')").run();
      db.prepare(
        "INSERT INTO lan_accounts (user_id, name, created) VALUES ('u-bob', 'bob', '2026-01-01')",
      ).run();
      for (const [id, name, user] of [
        [bobs, "bobs", "u-bob"],
        [mine, "mine", admin(db)],
        [box, "box", admin(db)],
      ] as const) {
        device(db, id, user);
        db.prepare("UPDATE devices SET name = ? WHERE id = ?").run(name, id);
      }
    });
    const backup = { ...p.backup, own: box };
    const restored = (o: object) => {
      rmSync(join(p.spare, "hub"), { recursive: true, force: true });
      const made = restoreHub(p.spare, p.backup, {
        ...{ listen: { ...LISTEN, address: "192.0.2.7" }, port: 7443, ...o },
      });
      installRestored(p.spare);
      const { fingerprint } = made.file.certificate;
      const certificate = made.der.toString("base64url");
      member(p, { fingerprint, certificate, epoch: made.file.epoch });
    };
    const missing = (values: object) =>
      notDone(join(p.spare, "hub"), backup, { ...values }).map((m) => m.what);
    const all = {
      ...{ revoke: ["mine"], "removed-user": ["lan:bob", "zoe"], "old-computer": "lost" },
      listen: "192.0.2.7",
    };
    restored({});
    assert.deepEqual(missing({}), []);
    assert.deepEqual(missing({ ...all, listen: "192.0.2.8:7443" }), [
      'device "mine" revoked',
      'device "box" revoked',
      "account lan:bob removed",
      "the name lan:zoe kept from others",
      "listening on 192.0.2.8:7443",
    ]);
    const r = await p.run(["--revoke", "mine", "--removed-user", "bob"]);
    assert.equal(r.code, 1);
    assert.match(r.err, /and device "mine" revoked, account lan:bob removed are not done in it/);
    assert.match(r.err, /run this again without --revoke, --removed-user\n/);
    assert.match(
      r.err,
      /Once it runs: batolin device revoke <device>, batolin hub user remove <name>/,
    );
    assert.match((await p.run(["--revoke", "nobody"])).err, /the backup has no such device/);
    const db = new DatabaseSync(":memory:");
    db.deserialize(p.backup.control);
    const bob = removedWith(db, "bob", () => false);
    db.close();
    restored({ revoke: [mine, box], removed: [bob], unknownRemoved: ["zoe"] });
    assert.deepEqual(missing(all), []);
  });

  // Fails if a device is judged by its version, whose number moves with the plans for a release: by
  // the storage step it reports only. One that has not that step, or did not say, is named.
  it("names a device with a batolin that takes part again in a line removed", async (t) => {
    const step = CONTROL_MIGRATIONS.indexOf(VERSIONS_FLOOR);
    assert.ok(step > 0);
    const schema = (core: number) => JSON.stringify({ core, lan: 1, relay: 1 });
    const p = place(t, (db) => {
      for (const [id, name, version, said] of [
        ["B".repeat(43), "old", "9.9.9", schema(step)],
        ["C".repeat(43), "new", "0.0.1", schema(step + 1)],
        ["D".repeat(43), "silent", "9.9.9", null],
      ] as const) {
        device(db, id, admin(db));
        db.prepare("UPDATE devices SET name = ? WHERE id = ?").run(name, id);
        db.prepare(
          "INSERT INTO lan_device_schemas (device, version, hub_schema, seen) VALUES (?, ?, ?, 1)",
        ).run(id, version, said);
      }
    });
    const { err } = await p.run();
    const said =
      /With an older batolin than a restore needs when the backup was made, or not known which: ([^.]*)\./.exec(
        err,
      )?.[1];
    for (const d of ["old", "silent"]) assert.ok(said?.split(", ").includes(`"${d}"`), err);
    assert.ok(!said?.split(", ").includes('"new"'), err);
  });
});
