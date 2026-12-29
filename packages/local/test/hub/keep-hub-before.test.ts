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
import { describe, it, type TestContext } from "node:test";
import { aboutCopies, NoRoomError } from "../../src/before-upgrade.ts";
import { initNetwork, LAN_CHAIN } from "../../src/hub/lan/accounts.ts";
import { keepHubBefore, stepsTaken } from "../../src/hub/lan/before-upgrade.ts";
import { initHub, readHub } from "../../src/hub/lan/hub-data.ts";
import { startLanHub } from "../../src/hub/lan/start.ts";
import { CONTROL_MIGRATIONS, migrateChain, RELAY_MIGRATIONS } from "../../src/hub/storage.ts";
import { openDatabase } from "../../src/sqlite.ts";
import { LATEST, released, withoutTag } from "../e2e/release.ts";
import { removeTree } from "../helpers.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { NETWORK } from "./lan-rig.ts";

// The hub as it was before an upgrade changes the form of its storage (4.13, decision 0066).

const LAN_THEN = 10;
const listen = { address: null, explicit: false, interface: null, network: null, gateway: null };

/** A data directory with a hub whose storage is `lan` steps along its own chain. */
function older(t: TestContext, lan = LAN_THEN) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-before-")));
  chmodSync(home, 0o700);
  t.after(() => removeTree(home));
  const dir = join(home, "hub");
  mkdirSync(dir, { mode: 0o700 });
  initHub(dir, { networkId: NETWORK, port: 0, listen });
  const path = join(dir, "control.db");
  const control = openDatabase(path, { migrations: CONTROL_MIGRATIONS });
  migrateChain(control, path, { ...LAN_CHAIN, steps: LAN_CHAIN.steps.slice(0, lan) });
  const device = { id: "A".repeat(43), name: "box", confirmKey: confirmJwk() };
  initNetwork(control, { admin: "joseph", device });
  control.close();
  openDatabase(join(dir, "relay.db"), { migrations: RELAY_MIGRATIONS }).close();
  const copy = join(home, "before-upgrade", "hub");
  return { home, dir, copy, keep: (o = {}) => keepHubBefore(dir, { home, to: "0.7.0", ...o }) };
}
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
    assert.equal(aboutCopies(h.home).hub?.from, "0.6.1");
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
  it(`${LATEST} reads the copy as a hub put aside`, { skip: withoutTag(LATEST) }, async (t) => {
    const h = older(t);
    await h.keep();
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-then-")));
    t.after(() => removeTree(root));
    const src = released(root, LATEST);
    await import(`${src}hub/lan/start.ts`);
    const { hubPutAside } = await import(`${src}hub/lan/backup.ts`);
    const read = hubPutAside(h.copy) as { hub: { network_id: string }; schema: { lan: number } };
    assert.deepEqual([read.hub.network_id, read.schema.lan], [NETWORK, LAN_THEN]);
  });
});
