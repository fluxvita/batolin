// A hub handed over from this machine and coming back (5.11 "移回来"), its files alone: set
// aside, put back, or signing the new hub's hub.moved and gone; and each of these gone on with
// from wherever it was cut short (hand-back.ts settle). No hub runs here.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { sayLeftBehind } from "../../src/cli/commands/hub.ts";
import {
  type AcceptStage,
  readAcceptRecord,
  writeAcceptRecord,
} from "../../src/hub/lan/accept-record.ts";
import { hubDir } from "../../src/hub/lan/control.ts";
import {
  handedOverHub,
  heldByHandedOver,
  isSetAside,
  leftBehind,
  setAside,
  setAsideDir,
  settle,
} from "../../src/hub/lan/hand-back.ts";
import { type HandedOver, readHandedOver, writeHandedOver } from "../../src/hub/lan/handed-over.ts";
import { type Hub, initHub } from "../../src/hub/lan/hub-data.ts";
import { keepMoved, readKeptMoved } from "../../src/hub/lan/kept-moved.ts";
import {
  checkAnyMoved,
  checkMoved,
  MOVED_S,
  type Moved,
  signMoved,
} from "../../src/hub/lan/moved.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { keepSettled } from "../../src/local/hub-accept.ts";
import { lastRun } from "../../src/local/hub-standing.ts";
import { until } from "../helpers.ts";

const NET = "KioqKioqKioqKioqKioqKg";
const NOW = Math.floor(Date.now() / 1000);
const LISTEN = {
  address: "192.0.2.5",
  explicit: true,
  interface: null,
  network: null,
  gateway: null,
};
const none = async () => ({ state: "not_running" }) as const;

const keyOf = (dir: string) => readFileSync(join(dir, "key.pem"), "utf8");
const pinned = (hub: Hub, epoch: number) => ({ certificate: hub.der, network_id: NET, epoch });

/** The hub.moved that `from`'s key signs for `to`. */
function moved(from: string, to: Hub, epoch: number): Moved {
  return signMoved(from, {
    v: 1,
    network_id: NET,
    epoch,
    address: "https://192.0.2.5:7443",
    fingerprint: to.file.certificate.fingerprint,
    certificate: to.der.toString("base64url"),
    at: NOW,
    exp: NOW + MOVED_S,
  });
}

/** A hub's directory `dir`, as hub start makes it. */
function hubIn(dir: string): Hub {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const hub = initHub(dir, { networkId: NET, port: 7443, listen: LISTEN });
  const stores = openLanStores(dir);
  stores.relay.close();
  stores.control.close();
  return hub;
}

/** This machine: its hub (epoch 1) handed over to another machine's (`away`, epoch 2). */
function machine(t: TestContext, exp = NOW + MOVED_S) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-back-")));
  chmodSync(root, 0o700);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const first = hubIn(hubDir(home));
  writeFileSync(join(hubDir(home), "enabled"), "", { mode: 0o600 });
  const away = hubIn(join(root, "away"));
  const to = moved(keyOf(hubDir(home)), away, 2);
  const { control, relay } = openLanStores(hubDir(home));
  control
    .prepare(
      `INSERT INTO lan_handovers (proposal_id, target_device, target_user, state, staged_at,
         started_at, moved_content, moved_signature, exp)
       VALUES ('p', 'd', 'u', 'moved', 1, 1, ?, ?, ?)`,
    )
    .run(to.content, to.signature, exp);
  relay.close();
  control.close();
  /** The new hub made here, its hand-over at `stage`; committed: with away's hub.moved. */
  const taking = (stage: AcceptStage) => {
    const hub = hubIn(hubDir(home));
    const m = moved(keyOf(join(root, "away")), hub, 3);
    const past = stage === "committed" || stage === "started";
    writeAcceptRecord(hubDir(home), {
      v: 1,
      proposal_id: "q",
      stage,
      address: "https://192.0.2.5:7443",
      fingerprint: hub.file.certificate.fingerprint,
      port: 7443,
      old_certificate: away.der.toString("base64url"),
      old_epoch: 2,
      ...(past ? { moved: m } : {}),
    });
    return { hub, moved: m };
  };
  /** Devices registered in the hub here, by name: when each was last seen (Unix ms). */
  const devices = (seen: Record<string, number | null>) => {
    const { control, relay } = openLanStores(hubDir(home));
    control.exec("PRAGMA foreign_keys = OFF");
    for (const [name, at] of Object.entries(seen)) {
      control
        .prepare(
          "INSERT INTO devices (id, user, name, created, last_seen) VALUES (?, 'u', ?, 'x', ?)",
        )
        .run(`id-${name}`, name, at);
    }
    relay.close();
    control.close();
  };
  return { home, dir: hubDir(home), aside: setAsideDir(home), first, away, taking, devices };
}

/**
 * Every file of `dir`, its contents and its mode; not SQLite's -shm and an empty -wal, which only
 * looking into the storage makes.
 */
const all = (dir: string) =>
  readdirSync(dir)
    .sort()
    .filter((n) => !n.endsWith("-shm") && !(n.endsWith("-wal") && !statSync(join(dir, n)).size))
    .map((n) => [n, statSync(join(dir, n)).mode, readFileSync(join(dir, n)).toString("base64")]);

describe("the hub handed over from here, set aside for the network to come back (5.11)", () => {
  // Fails if anything in it changes on the way there or back, its mark to be run included; or if
  // hub/ is not free meanwhile.
  it("set aside, then put back: every file as it was", async (t) => {
    const m = machine(t);
    const before = all(m.dir);
    await setAside(m.home, none);
    assert.equal(existsSync(m.dir), false);
    // With when its key is to go, beside its storage.
    assert.equal(readHandedOver(m.aside)?.exp, NOW + MOVED_S);
    rmSync(join(m.aside, "handed-over.json"));
    assert.deepEqual(all(m.aside), before);
    writeHandedOver(m.aside, handedOverHub(m.aside) as HandedOver);
    await setAside(m.home, none);
    mkdirSync(m.dir, { mode: 0o700 });
    assert.equal(settle(m.home), "put_back");
    assert.deepEqual(all(m.dir), before);
    assert.equal(isSetAside(m.home), false);
    assert.equal(settle(m.home), "none");
  });

  // Fails if a hub that did not stop, or may be another process, is moved from under it.
  it("a hub that does not stop is left where it is", async (t) => {
    const m = machine(t);
    const before = all(m.dir);
    for (const stopped of [
      { state: "timeout", pid: 7, sure: true },
      { state: "unsure", pid: 7, is: "unknown" },
    ] as const) {
      await assert.rejects(
        setAside(m.home, async () => stopped),
        /did not stop \(pid 7\)/,
      );
    }
    assert.deepEqual(all(m.dir), before);
    assert.equal(isSetAside(m.home), false);
  });

  // Fails if the hub set aside goes, or signs, or is put back over the new one's files, while the
  // hand-over is not committed.
  it("not yet committed: it waits", async (t) => {
    for (const stage of ["initialized", "transferred", "committing"] as const) {
      const m = machine(t);
      await setAside(m.home, none);
      const before = all(m.aside);
      m.taking(stage);
      assert.equal(settle(m.home), "waiting", stage);
      assert.deepEqual(all(m.aside), before, stage);
      assert.equal(readAcceptRecord(m.dir)?.stage, stage);
      assert.equal(readKeptMoved(m.dir), null, stage);
    }
  });
});

describe("the network back here: the hub set aside signs the move, and goes (5.11)", () => {
  // Fails if a device that still pins the first certificate does not take the new hub by `also`,
  // or takes other bytes than the current hub signed; if one that pins the second does not take
  // it by its own signature; or if the old key or anything of the old hub is left.
  it("signed by both, the very same content; nothing of it left", async (t) => {
    const m = machine(t);
    await setAside(m.home, none);
    const back = m.taking("committed");
    assert.equal(settle(m.home), "signed");
    assert.equal(existsSync(m.aside), false);
    const kept = readKeptMoved(m.dir);
    assert.deepEqual([kept?.content, kept?.signature], [back.moved.content, back.moved.signature]);
    assert.deepEqual(
      kept?.also?.map((a) => a.content),
      [back.moved.content],
    );
    const at = (hub: Hub, epoch: number) => {
      const c = checkAnyMoved(kept, pinned(hub, epoch), NOW);
      return typeof c === "string" ? c : [c.epoch, c.fingerprint];
    };
    const there = [3, back.hub.file.certificate.fingerprint];
    assert.deepEqual(at(m.first, 1), there);
    assert.deepEqual(at(m.away, 2), there);
    // Only by `also`: the current hub's signature is not the first one's.
    assert.equal(typeof checkMoved(kept, pinned(m.first, 1), NOW), "string");
    // A device already past this epoch, or of another network's hub, is not brought here.
    assert.equal(typeof at(m.first, 3), "string");
    assert.equal(typeof at(hubIn(join(m.home, "other")), 1), "string");
  });

  // Fails if one cut short between signing and removing, or between removing the key and the
  // rest, does not come to the same when gone on with.
  it("cut short at each step: the same in the end", async (t) => {
    const cuts = {
      "signed, the key there still": () => {},
      "the key gone, the rest there": (aside: string) => rmSync(join(aside, "key.pem")),
    };
    for (const [name, cut] of Object.entries(cuts)) {
      const m = machine(t);
      await setAside(m.home, none);
      const back = m.taking("committed");
      // A copy of what was set aside, put there again after it was done: as if it had not gone on.
      const copy = readdirSync(m.aside).map((n) => [n, readFileSync(join(m.aside, n))] as const);
      assert.equal(settle(m.home), "signed");
      mkdirSync(m.aside, { mode: 0o700 });
      for (const [n, data] of copy) writeFileSync(join(m.aside, n), data, { mode: 0o600 });
      cut(m.aside);
      // hub accept, run again, writes the hub.moved anew.
      keepMoved(m.dir, back.moved);
      assert.equal(settle(m.home), "signed", name);
      assert.equal(existsSync(m.aside), false, name);
      const kept = readKeptMoved(m.dir);
      assert.equal(kept?.also?.length, 1, name);
      assert.equal(typeof checkAnyMoved(kept, pinned(m.first, 1), NOW), "object", name);
    }
  });

  // Fails if a hub past its exp signs all the same, or keeps its key, wherever it was left.
  it("past its exp: it signs nothing and its key goes", async (t) => {
    const late = (NOW + MOVED_S + 1) * 1000;
    const done = machine(t);
    await setAside(done.home, none);
    done.taking("committed");
    assert.equal(settle(done.home, undefined, late), "retired");
    assert.equal(readKeptMoved(done.dir)?.also, undefined);
    assert.equal(existsSync(done.aside), false);

    const waiting = machine(t);
    await setAside(waiting.home, none);
    waiting.taking("committing");
    assert.equal(settle(waiting.home, undefined, late), "retired");
    assert.equal(existsSync(join(waiting.aside, "key.pem")), false);
    assert.equal(readAcceptRecord(waiting.dir)?.stage, "committing", "the hand-over goes on");

    const given = machine(t);
    await setAside(given.home, none);
    assert.equal(settle(given.home, undefined, late), "retired");
    assert.equal(existsSync(join(given.dir, "key.pem")), false);
    assert.equal(readHandedOver(given.dir)?.epoch, 2, "what it was is still told");
  });
});

// Fails if a hub set aside whose storage cannot be read signs past its exp, or keeps its key then;
// or if one with no exp to be read at all does. Before its exp, a storage broken changes nothing.
it("its storage broken: its key goes at its exp all the same", async (t) => {
  const late = (NOW + MOVED_S + 1) * 1000;
  for (const [what, record, now, signs] of [
    ["past", true, late, false],
    ["not yet", true, NOW * 1000, true],
    ["no exp to read", false, NOW * 1000, false],
  ] as const) {
    for (const stage of ["committed", "committing"] as const) {
      const m = machine(t);
      await setAside(m.home, none);
      writeFileSync(join(m.aside, "control.db"), "not a database at all");
      if (!record) rmSync(join(m.aside, "handed-over.json"));
      m.taking(stage);
      settle(m.home, undefined, now);
      const name = `${what}, ${stage}`;
      if (stage === "committed") {
        assert.equal(existsSync(m.aside), false, name);
        assert.equal(readKeptMoved(m.dir)?.also !== undefined, signs, name);
      } else {
        assert.equal(existsSync(join(m.aside, "key.pem")), signs, name);
      }
    }
  }
});

// Fails if the new hub's files, not to be read, keep the old one's key past its exp.
it("the new hub's files broken: the old key goes at its exp all the same", async (t) => {
  const m = machine(t);
  await setAside(m.home, none);
  m.taking("committed");
  writeFileSync(join(m.dir, "hub.json"), "{");
  assert.throws(() => settle(m.home, undefined, (NOW + MOVED_S + 1) * 1000));
  assert.equal(existsSync(join(m.aside, "key.pem")), false);
});

// Fails if a hub set aside outlives its exp because the local process runs on; or is looked at
// after the process has stopped.
it("looked at again while the local process runs, until it stops", async (t) => {
  const m = machine(t);
  await setAside(m.home, none);
  m.taking("committing");
  const key = join(m.aside, "key.pem");
  let now = NOW * 1000;
  let looks = 0;
  const end = keepSettled(m.home, {
    log: () => {},
    back: () => assert.fail("not back: the hand-over waits"),
    everyMs: 5,
    now: () => {
      looks++;
      return now;
    },
  });
  t.after(end);
  await until(() => looks > 2);
  assert.equal(existsSync(key), true, "before its exp");
  now = (NOW + MOVED_S + 1) * 1000;
  await until(() => !existsSync(key));
  end();
  const then = looks;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(looks, then);
});

// Fails if a device tries more than a few of the signatures it is shown.
it("a device tries eight more signatures, no more", (t) => {
  const m = machine(t);
  const real = moved(keyOf(m.dir), m.away, 2);
  const wrong = moved(keyOf(join(m.home, "..", "away")), m.away, 2);
  const shown = (n: number) => ({ ...wrong, also: [...Array(n).fill(wrong), real] });
  const takes = (n: number) => typeof checkAnyMoved(shown(n), pinned(m.first, 1), NOW) === "object";
  assert.deepEqual([takes(7), takes(8)], [true, false]);
});

// Fails if, the hub coming back here for the second time, a device off since before the first is
// not named; if one seen since, by this hub or by the current one, is; or if any is the first time,
// or once the record that would bring it on has expired.
it("coming back a second time: who is left behind is said", async (t) => {
  const m = machine(t);
  const at = NOW * 1000;
  m.devices({ never: null, before: at - 1, "seen here": at, "seen there": at - 1 });
  const said = async (now?: number) => {
    let text = "";
    const stderr = { write: (s: string) => (text += s) };
    const listed = [
      { device: "id-before", last_seen: at - 1 },
      { device: "id-seen there", last_seen: at + 1 },
    ];
    await sayLeftBehind({ stderr } as never, async () => ({ devices: listed }), m.dir, "en");
    return now === undefined ? text : leftBehind(m.dir, now).length;
  };
  assert.equal(await said(), "", "the first time");
  const kept = moved(keyOf(m.dir), m.first, 1);
  const file = join(m.dir, "moved.json");
  writeFileSync(file, JSON.stringify({ ...kept, also: [kept] }), { mode: 0o600 });
  assert.match((await said()) as string, /came back here: before, never\. /);
  assert.equal(await said((NOW + MOVED_S) * 1000), 0, "expired");
});

// Fails if a hub that ran lately, what it wrote in its storage's -wal still, is taken for one not
// run for long; or if only looking into it counts as its running.
it("when a hub last ran: its storage's -wal counts, an empty one does not", (t) => {
  const m = machine(t);
  const old = new Date("2026-01-01T00:00:00Z");
  for (const n of readdirSync(m.dir)) utimesSync(join(m.dir, n), old, old);
  const wal = join(m.dir, "control.db-wal");
  writeFileSync(wal, "");
  assert.equal(lastRun(m.dir), old.getTime());
  writeFileSync(wal, "x");
  assert.equal(lastRun(m.dir), statSync(wal).mtimeMs);
});

// Fails if a port is taken for the old hub's when that hub does not run: something else has it.
it("a port taken by something else is not the handed-over hub's", async (t) => {
  const m = machine(t);
  assert.equal(await heldByHandedOver(m.home, "192.0.2.5", 7443), false);
});
