import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { ControlPlane } from "../../src/hub/control/plane.ts";
import { type Backup, makeBackup, openBackup } from "../../src/hub/lan/backup.ts";
import { hubDir } from "../../src/hub/lan/control.ts";
import { type Hub, type Listen, readHub, writeHubFile } from "../../src/hub/lan/hub-data.ts";
import { readKeptMoved } from "../../src/hub/lan/kept-moved.ts";
import { checkMoved } from "../../src/hub/lan/moved.ts";
import {
  installRestored,
  RESTORING_DIR,
  RestoreError,
  restoreHub,
} from "../../src/hub/lan/restore.ts";
import { startLanHub } from "../../src/hub/lan/start.ts";
import { removeTree } from "../helpers.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { fetchPinned, NETWORK, rig } from "./lan-rig.ts";

const PASS = "correct horse battery staple";
const DAY = 24 * 3600_000;

const listen = (address: string | null): Listen => ({
  address,
  explicit: true,
  interface: null,
  network: null,
  gateway: null,
});

const where = { listen: listen("192.0.2.7"), port: 7443 };

/** A data directory of its own for the hub made again. */
function place(t: TestContext): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-restore-")));
  t.after(() => removeTree(home));
  return home;
}

function on<T>(dir: string, f: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(dir, "control.db"), { timeout: 5000 });
  try {
    return f(db);
  } finally {
    db.close();
  }
}
const one = (dir: string, sql: string, ...p: string[]) =>
  on(dir, (db) => ({ ...(db.prepare(sql).get(...p) as Record<string, unknown>) }));

/** One row of what `backup` holds. */
function stateOf(backup: Backup, sql: string, ...p: string[]): Record<string, unknown> {
  const db = new DatabaseSync(":memory:");
  try {
    db.deserialize(backup.control);
    return { ...(db.prepare(sql).get(...p) as Record<string, unknown>) };
  } finally {
    db.close();
  }
}

/** A hub with a line two devices take part in, its backup, and the rig. */
async function backedUp(t: TestContext) {
  const r = await rig(t);
  const { spare, other } = r.members;
  on(r.dir, (db) => {
    const julian = (
      db.prepare("SELECT user FROM devices WHERE id = ?").get(spare.device.id) as {
        user: string;
      }
    ).user;
    const at = "2026-01-01T00:00:00.000Z";
    db.prepare("INSERT INTO lines (name, owner, version, created) VALUES ('team', ?, 7, ?)").run(
      julian,
      at,
    );
    for (const [m, name] of [
      [spare, "writer"],
      [other, "reader"],
    ] as const) {
      db.prepare("INSERT INTO device_lines VALUES (?, 'team')").run(m.device.id);
      db.prepare("INSERT INTO names VALUES ('team', ?, 'seat', ?, 3, ?)").run(
        name,
        m.device.id,
        at,
      );
      db.prepare("INSERT INTO name_holders VALUES ('team', ?, 4)").run(name);
    }
    db.prepare("INSERT INTO removed_lines VALUES ('gone', 9, ?)").run(at);
    db.prepare("UPDATE devices SET last_renewed = 1000 WHERE id = ?").run(spare.device.id);
  });
  return { ...r, backup: openBackup(makeBackup(r.dir, PASS, null), PASS) };
}

describe("a hub made again from its backup", () => {
  it("is the same network one epoch on, its hub.moved signed by the backup's key", async (t) => {
    const { backup, hub } = await backedUp(t);
    const home = place(t);
    const now = new Date("2026-03-01T00:00:00Z");
    restoreHub(home, backup, { ...where, now });
    assert.deepEqual(readdirSync(home), [RESTORING_DIR], "not a hub until it is whole");
    const dir = installRestored(home);
    assert.equal(dir, hubDir(home));
    assert.deepEqual(readdirSync(home), ["hub"]);
    const made = readHub(dir);
    assert.equal(made?.file.network_id, NETWORK);
    assert.equal(made?.file.epoch, 2);
    assert.notEqual(made?.file.certificate.fingerprint, backup.hub.certificate.fingerprint);
    const pinned = { certificate: hub.der, network_id: NETWORK, epoch: 1 };
    const seconds = now.getTime() / 1000;
    const moved = checkMoved(readKeptMoved(dir), pinned, seconds + 30 * 24 * 3600 - 1);
    assert.ok(typeof moved !== "string", String(moved));
    assert.equal(moved.address, "https://192.0.2.7:7443");
    assert.equal(moved.fingerprint, made?.file.certificate.fingerprint);
    assert.equal(typeof checkMoved(readKeptMoved(dir), pinned, seconds + 30 * 24 * 3600), "string");
    // The old key opens nothing here, and is not left lying about.
    const secret = backup.keyPem.split("\n")[1] as string;
    for (const f of readdirSync(dir)) {
      assert.ok(!readFileSync(join(dir, f)).includes(secret), f);
    }
  });

  it("goes past every number given since, and leaves the holders there are", async (t) => {
    const { backup } = await backedUp(t);
    const home = place(t);
    const now = new Date("2027-05-06T07:08:09.123Z");
    const at = now.getTime();
    restoreHub(home, backup, { ...where, now });
    const dir = installRestored(home);
    assert.equal(one(dir, "SELECT version FROM lines")["version"], at);
    assert.equal(one(dir, "SELECT version FROM removed_lines")["version"], at);
    const last = (d: string) =>
      one(d, "SELECT last FROM name_holders WHERE name = 'writer'")["last"];
    assert.equal(last(dir), Math.floor(at / 1000));
    // Raised, every seat's instance would be ended and what it had waiting refused.
    assert.equal(one(dir, "SELECT holder FROM names WHERE name = 'writer'")["holder"], 3);
    const id = (d: string) => one(d, "SELECT id FROM notices_numbering")["id"];
    assert.match(String(id(dir)), /^[\w-]{22}$/);
    // The same backup a second time: nothing given by the first comes again.
    on(dir, (db) => db.exec("UPDATE lines SET version = version + 60"));
    const again = place(t);
    restoreHub(again, backup, { ...where, now: new Date(at + 1000) });
    const second = installRestored(again);
    assert.ok(Number(one(second, "SELECT version FROM lines")["version"]) > at + 60);
    assert.ok(Number(last(second)) > Number(last(dir)));
    assert.notEqual(id(second), id(dir));
  });

  it("goes past them too by a clock that was set back", async (t) => {
    const { backup } = await backedUp(t);
    const version = (o: { now: Date; seen?: number }, b: Backup = backup) => {
      const home = place(t);
      restoreHub(home, b, { ...where, ...o });
      return Number(one(installRestored(home), "SELECT version FROM lines")["version"]);
    };
    const now = new Date("2001-01-01T00:00:00Z");
    assert.equal(version({ now }), backup.at.getTime());
    const seen = backup.at.getTime() + DAY;
    assert.equal(version({ now, seen }), seen);
    // Behind even what the backup has: past it all the same.
    assert.equal(version({ now }, { ...backup, at: new Date(3) }), now.getTime());
    assert.equal(version({ now: new Date(5) }, { ...backup, at: new Date(3) }), 8);
  });

  it("makes a line it knows nothing of past the version a device may have of it", async (t) => {
    const { backup, members } = await backedUp(t);
    const home = place(t);
    const now = new Date();
    restoreHub(home, backup, { ...where, now });
    const dir = installRestored(home);
    const made = on(dir, (db) => {
      const plane = new ControlPlane({ db, log: () => {} });
      const { user } = db
        .prepare("SELECT user FROM devices WHERE id = ?")
        .get(members.spare.device.id) as { user: string };
      plane.createLine(user, { name: "since", rules: '{"version": 1}' });
      return db.prepare("SELECT version FROM lines WHERE name = 'since'").get() as {
        version: number;
      };
    });
    assert.ok(made.version > now.getTime());
  });

  it("holds no device away for the time since the backup", async (t) => {
    const { backup, members } = await backedUp(t);
    const home = place(t);
    const now = new Date(Date.now() + 200 * DAY);
    restoreHub(home, backup, { ...where, now });
    const dir = installRestored(home);
    const of = (id: string) =>
      one(dir, "SELECT created, last_renewed FROM devices WHERE id = ?", id);
    assert.equal(of(members.spare.device.id)["last_renewed"], now.getTime());
    const never = of(members.other.device.id);
    assert.equal(never["last_renewed"], null);
    assert.equal(never["created"], now.toISOString());
  });

  it("revokes the devices named before it is ever started, with what they had", async (t) => {
    const { backup, members } = await backedUp(t);
    const home = place(t);
    const id = members.spare.device.id;
    restoreHub(home, backup, { ...where, revoke: [id] });
    const dir = installRestored(home);
    const count = (sql: string) => one(dir, `SELECT count(*) AS n FROM ${sql}`, id)["n"];
    assert.equal(count("devices WHERE revoked_at IS NOT NULL AND id = ?"), 1);
    assert.equal(count("confirm_keys WHERE revoked_at IS NULL AND device = ?"), 0);
    assert.equal(count("names WHERE device = ?"), 0);
    assert.equal(count("device_lines WHERE device = ?"), 0);
    assert.equal(one(dir, "SELECT count(*) AS n FROM names")["n"], 1, "the other's stays");
  });

  // Fails if a person who was removed since the backup can still connect; or if anyone else's
  // device goes with theirs.
  it("revokes every device of an account removed since, before it is ever started", async (t) => {
    const { backup, members } = await backedUp(t);
    const home = place(t);
    const user = (m: { device: { id: string } }) =>
      stateOf(backup, "SELECT user FROM devices WHERE id = ?", m.device.id)["user"] as string;
    const bob = user(members.other);
    restoreHub(home, backup, { ...where, removed: [bob] });
    const dir = installRestored(home);
    const live = "SELECT count(*) AS n FROM devices WHERE revoked_at IS NULL AND user";
    assert.equal(one(dir, `${live} = ?`, bob)["n"], 0);
    assert.equal(
      one(dir, `${live} != ?`, bob)["n"],
      stateOf(backup, `${live} != ?`, bob)["n"],
      "the others'",
    );
    assert.throws(
      () => restoreHub(home, backup, { ...where, removed: [user(members.spare)] }),
      /the administrator's account cannot be removed/,
    );
  });

  // Fails if a device is not marked, one revoked or this computer's own is, or any is when nothing was said of the old hub.
  it("marks the devices to join again, when the old hub runs in other hands", async (t) => {
    const { backup, members } = await backedUp(t);
    const here = "H".repeat(43);
    const register = { device: here, name: "here", confirmKey: confirmJwk() };
    const marked = (o: object) => {
      const home = place(t);
      restoreHub(home, backup, { ...where, register, ...o });
      const dir = installRestored(home);
      const is = (id: string) =>
        one(dir, "SELECT count(*) AS n FROM lan_rejoins WHERE device = ?", id)["n"];
      return [is(members.other.device.id), is(members.spare.device.id), is(here)];
    };
    assert.deepEqual(marked({ rejoin: true, revoke: [members.spare.device.id] }), [1, 0, 0]);
    assert.deepEqual(marked({}), [0, 0, 0]);
  });

  it("leaves nothing when it cannot be made, and never takes a hub's place", async (t) => {
    const { backup } = await backedUp(t);
    const home = place(t);
    const refused = (
      o: Partial<Parameters<typeof restoreHub>[2]>,
      why: RegExp,
      b: Backup = backup,
    ) =>
      assert.throws(
        () => restoreHub(home, b, { ...where, ...o }),
        (e: Error) => e instanceof RestoreError && why.test(e.message),
      );
    refused({ revoke: ["nobody"] }, /no device nobody/);
    refused({ listen: listen(null) }, /an address other devices reach/);
    refused({ listen: listen("127.0.0.1") }, /loopback/);
    refused({ port: 0 }, /a port/);
    assert.deepEqual(readdirSync(home), []);
    // What an earlier run left is thrown away, and a hub there is not replaced.
    restoreHub(home, backup, where);
    restoreHub(home, backup, where);
    installRestored(home);
    const was = readHub(hubDir(home))?.file.certificate.fingerprint;
    restoreHub(home, backup, { listen: listen("192.0.2.8"), port: 7443 });
    assert.throws(() => installRestored(home), /there already/);
    assert.equal(readHub(hubDir(home))?.file.certificate.fingerprint, was);
  });

  it("starts, and takes the devices the backup had", async (t) => {
    const r = await backedUp(t);
    await r.cloud.close();
    const home = place(t);
    restoreHub(home, r.backup, { listen: listen("192.0.2.7"), port: r.cloud.port });
    const dir = installRestored(home);
    // This computer has no such address: on 127.0.0.1 only, as a hub whose address is gone.
    writeHubFile(dir, { ...(readHub(dir) as Hub).file, listen: listen(null) });
    const cloud = await startLanHub(dir, { log: () => {} });
    t.after(() => cloud.close());
    const made = readHub(dir);
    assert.ok(made !== null && existsSync(join(dir, "enabled")));
    const endpoint = `https://127.0.0.1:${cloud.port}/oauth/token`;
    const token = async (device: typeof r.members.spare.device) =>
      JSON.parse(
        await fetchPinned(cloud.port, made.der, endpoint, {
          dpop: await device.proof({ htm: "POST", htu: endpoint }),
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: await device.assertion({ aud: `lan:${NETWORK}` }),
          }).toString(),
        }),
      ) as Record<string, unknown>;
    for (const m of [r.members.admin, r.members.spare, r.members.other]) {
      assert.equal(typeof (await token(m.device))["access_token"], "string");
    }
  });
});
