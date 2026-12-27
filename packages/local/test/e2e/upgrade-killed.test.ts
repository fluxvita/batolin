import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { LAN_CHAIN } from "../../src/hub/lan/accounts.ts";
import { CONTROL_MIGRATIONS } from "../../src/hub/storage.ts";
import { MIGRATIONS } from "../../src/local/store/schema.ts";
import { removeTree } from "../helpers.ts";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { LATEST, released, withoutTag } from "./release.ts";
import { connected, hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// batolin updated on the hub's computer (upgrade.test.ts), and the computer going off in the middle
// of it: while the local process, or the hub, brings its storage up to date (dies-migrating.ts).
// What each step leaves in the store itself is in upgrade-store.test.ts.

const NEXT = "99.0.0";

/**
 * The databases with steps to run. relay.db is not among them: it has had none since v0.3.0, so
 * from a release of today there is nothing to be killed in there. A step added to it has to be
 * added here too: the check on KILLED looks at these two alone.
 */
const STORES = {
  "local.db": { at: ["local.db"], steps: MIGRATIONS, beside: [] },
  // Beside the core's, those of a LAN hub: counted in meta, not in user_version.
  "control.db": { at: ["hub", "control.db"], steps: CONTROL_MIGRATIONS, beside: LAN_CHAIN.steps },
};

/** The tables, indexes and triggers of a database, each as it was made, and its version. */
function schemaOf(db: DatabaseSync): Map<string, string | null> {
  const all = db.prepare("SELECT type, name, sql FROM sqlite_master").all() as {
    type: string;
    name: string;
    sql: string | null;
  }[];
  const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return new Map<string, string | null>([
    ["version", String(user_version)],
    ...all.map((x): [string, string | null] => [`${x.type} ${x.name}`, x.sql]),
  ]);
}

/** Fails unless the database `file` of `d` has all that its steps make, as from nothing. */
function assertWhole(d: Device, file: keyof typeof STORES): void {
  const { at, steps, beside } = STORES[file];
  const fresh = new DatabaseSync(":memory:");
  const db = new DatabaseSync(join(d.home, ...at), { readOnly: true });
  try {
    for (const step of [...steps, ...beside]) fresh.exec(step);
    fresh.exec(`PRAGMA user_version = ${steps.length}`);
    const has = schemaOf(db);
    const wanted = schemaOf(fresh);
    assert.deepEqual(new Map([...wanted.keys()].map((k) => [k, has.get(k)])), wanted);
  } finally {
    fresh.close();
    db.close();
  }
}

interface Hub {
  running: boolean;
  version?: string | null;
  fingerprint: string;
  network_id: string;
  epoch: number;
}
const waiting = async (d: Device, name: string) =>
  (
    await d.json<{ message: { body: string; from: { kind: string } } }[]>([
      "queue",
      name,
      "--line",
      "team",
    ])
  )
    .filter((e) => e.message.from.kind === "seat")
    .map((e) => e.message.body);

/**
 * What is killed in, from which release: each database from the last since which it has changed,
 * and from the first. With no step to run there is nothing to be killed in.
 */
const KILLED: readonly (readonly [string, readonly (keyof typeof STORES)[]])[] = [
  ["v0.4.1", ["control.db"]],
  ["v0.4.0", ["local.db"]],
  ["v0.2.0", ["local.db", "control.db"]],
];

// Fails if a database has a step more than the last release's and is not killed in from there: the
// update everybody makes next would be the one that is not tried. Or if one is that has none.
it(`KILLED has, from ${LATEST}, the databases that changed since`, {
  skip: withoutTag(LATEST),
}, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-up-")));
  t.after(() => removeTree(root));
  const src = released(root, LATEST);
  const [local, core, lan] = (await Promise.all(
    ["local/store/schema.ts", "hub/storage.ts", "hub/lan/accounts.ts"].map((f) => import(src + f)),
  )) as [
    { MIGRATIONS: readonly string[] },
    { CONTROL_MIGRATIONS: readonly string[] },
    { LAN_CHAIN: typeof LAN_CHAIN },
  ];
  const then = {
    "local.db": local.MIGRATIONS.length,
    "control.db": core.CONTROL_MIGRATIONS.length + lan.LAN_CHAIN.steps.length,
  };
  const files = Object.keys(STORES) as (keyof typeof STORES)[];
  const changed = files.filter((f) => STORES[f].steps.length + STORES[f].beside.length > then[f]);
  const listed = KILLED.find(([tag]) => tag === LATEST)?.[1] ?? [];
  assert.deepEqual([...listed], changed);
});

describe("start, killed while it brings a store up to date", { skip: NOT_AMONG_FEW }, () => {
  // Fails if, start run again, the store is left half-way or cannot be opened: the seats, or a
  // message that waited or was sent since, not there or there twice; the hub not this version's, or
  // of another network, certificate or epoch; the store not one with every step run; or if laptop,
  // on the earlier batolin, is not back.
  for (const [tag, files] of KILLED) {
    for (const file of files) {
      it(`over ${tag}, in ${file}: run again, nothing lost`, {
        timeout: 240_000,
        skip: withoutTag(tag),
      }, async (t) => {
        const all = devices(t);
        const box = all.device("box");
        const laptop = all.device("laptop");
        const port = await freePort("127.0.0.1");
        const old = released(all.root, tag);
        for (const d of [box, laptop]) d.runs(old);
        await localsUp(all, [box, laptop]);
        await hubUp(all, box, port);
        await joined(all, box, laptop, port);
        await teamShared(all, box, laptop);
        const dev = await seat(box, "dev");
        const ops = await seat(laptop, "ops");
        await all.wait("each shows the other's seat", async () =>
          (await seats(box)).has("ops") && (await seats(laptop)).has("dev") ? true : null,
        );
        const sent = (from: Device, as: typeof dev, to: string, input: string) =>
          from.ok(["send", to, "-", "--line", "team"], { ...as, input });
        await sent(laptop, ops, "dev", "before, to dev");
        await sent(box, dev, "ops", "before, to ops");
        await all.wait("both there", async () =>
          (await waiting(box, "dev")).length === 1 && (await waiting(laptop, "ops")).length === 1
            ? true
            : null,
        );
        const before = await box.json<Hub>(["hub", "status"]);

        const died = join(all.root, "died");
        box.runs(null);
        await all.step(`this version's start on box, killed in ${file}`, async () => {
          box.also("./dies-migrating.ts", { BL_E2E_DIES_IN: file, BL_E2E_DIED: died });
          const r = await box.cli(["start", "--yes", "--line", "team"]);
          assert.ok(existsSync(died), `nothing was brought up to date in ${file}:\n${r.all}`);
          t.diagnostic(`steps undone in ${file}: ${readFileSync(died, "utf8").trim()}`);
        });
        await all.step("start again", async () => {
          box.also("./next-version.ts");
          await box.ok(["start", "--yes", "--line", "team"]);
          const now = await box.json<Hub>(["hub", "status"]);
          assert.deepEqual([now.running, now.version], [true, NEXT]);
          for (const k of ["fingerprint", "network_id", "epoch"] as const) {
            assert.equal(now[k], before[k], k);
          }
          const local = await box.json<{ version: string }>(["local", "status"]);
          assert.equal(local.version, NEXT);
          assertWhole(box, file);
        });
        await all.step("all there; messages each way", async () => {
          await connected(all, box);
          await connected(all, laptop);
          await all.wait("each shows the other's seat", async () =>
            (await seats(box)).has("ops") && (await seats(laptop)).has("dev") ? true : null,
          );
          await sent(laptop, ops, "dev", "after, to dev");
          await sent(box, dev, "ops", "after, to ops");
          for (const [d, name] of [
            [box, "dev"],
            [laptop, "ops"],
          ] as const) {
            await all.wait(`${name}'s after`, async () =>
              (await waiting(d, name)).includes(`after, to ${name}`) ? true : null,
            );
            assert.deepEqual(await waiting(d, name), [`before, to ${name}`, `after, to ${name}`]);
          }
        });
        all.done();
      });
    }
  }
});
