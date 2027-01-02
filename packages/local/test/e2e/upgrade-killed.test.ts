import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { LAN_CHAIN } from "../../src/hub/lan/accounts.ts";
import { OLDER_DATA as GOES_BACK_TO } from "../../src/hub/lan/go-back.ts";
import { CONTROL_MIGRATIONS } from "../../src/hub/storage.ts";
import { MIGRATIONS } from "../../src/local/store/schema.ts";
import { removeTree } from "../helpers.ts";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { LATEST, OLDER_DATA, released, withoutTag } from "./release.ts";
import { connected, hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// batolin updated on the hub's computer (upgrade.test.ts), and the computer going off in the middle
// of it: while the local process, or the hub, brings its storage up to date (dies-migrating.ts).
// What each step leaves in the store itself is in upgrade-store.test.ts.

const NEXT = "99.0.0";

/**
 * The chains of steps, in the order they are run, each its own transaction: `named` as sqlite.ts
 * runSteps has it. The hub's database has two, the core's and a LAN hub's; between them it can be
 * left with the first one done and the second not begun. relay.db is not among them: it has had no
 * step since v0.3.0, so from a release of today there is nothing to be killed in there. A step
 * added to it has to be added here too: the check on KILLED looks at these alone.
 */
const CHAINS = {
  "local.db": { at: ["local.db"], named: "version", steps: MIGRATIONS },
  "control.db": { at: ["hub", "control.db"], named: "version", steps: CONTROL_MIGRATIONS },
  // Counted in meta, not in user_version.
  "control.db, LAN": { at: ["hub", "control.db"], named: "LAN version", steps: LAN_CHAIN.steps },
};
type Chain = keyof typeof CHAINS;
const NAMES = Object.keys(CHAINS) as Chain[];
/** The chains of the database `chain` is in. */
const beside = (chain: Chain) =>
  NAMES.filter((c) => CHAINS[c].at.join("/") === CHAINS[chain].at.join("/"));

/** How many steps of each chain of its database have run on `d`, as a power cut would leave it. */
function stepsRun(d: Device, chain: Chain, root: string): Partial<Record<Chain, number>> {
  // On a copy, its log with it: to open the database itself could change it.
  const dir = mkdtempSync(join(root, "as-left-"));
  const path = join(d.home, ...CHAINS[chain].at);
  for (const side of ["", "-wal"])
    if (existsSync(path + side)) copyFileSync(path + side, join(dir, `db${side}`));
  const db = new DatabaseSync(join(dir, "db"));
  try {
    const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    const lan = () =>
      db.prepare("SELECT value FROM meta WHERE key = ?").get(LAN_CHAIN.key) as { value: string };
    return Object.fromEntries(
      beside(chain).map((c) => [c, c === "control.db, LAN" ? Number(lan().value) : user_version]),
    );
  } finally {
    db.close();
  }
}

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

/** Fails unless the database of `d` that `chain` is in has all its steps make, as from nothing. */
function assertWhole(d: Device, chain: Chain): void {
  const { at } = CHAINS[chain];
  const chains = beside(chain).map((c) => CHAINS[c].steps);
  const fresh = new DatabaseSync(":memory:");
  const db = new DatabaseSync(join(d.home, ...at), { readOnly: true });
  try {
    for (const step of chains.flat()) fresh.exec(step);
    fresh.exec(`PRAGMA user_version = ${chains[0]?.length}`);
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
 * What is killed in, from which release: each chain from the last since which it has changed, and
 * from the first. With no step to run there is nothing to be killed in.
 */
const KILLED: readonly (readonly [string, readonly Chain[]])[] = [
  // The invitations for a computer of one's own (0069). Once a release has the step, the check
  // below asks for the last one without it by name.
  [OLDER_DATA, ["control.db, LAN"]],
  // Those of joining with one text (0063).
  ["v0.6.1", ["control.db, LAN"]],
  ["v0.5.1", ["local.db"]],
  ["v0.4.2", ["control.db", "control.db, LAN"]],
  ["v0.2.0", ["local.db", "control.db", "control.db, LAN"]],
];

// Fails if a chain has a step more than the last release's and is not killed in from there: the
// update everybody makes next would be the one that is not tried. Or if one is that has none. Or if
// `batolin local go-back` is not told of the step: with no copy kept, it would have the last release
// installed again over data that release cannot read (#1254).
it(`KILLED has, from ${LATEST}, the chains that changed since`, {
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
    "control.db": core.CONTROL_MIGRATIONS.length,
    "control.db, LAN": lan.LAN_CHAIN.steps.length,
  };
  const changed = NAMES.filter((c) => CHAINS[c].steps.length > then[c]);
  const listed = KILLED.find(([tag]) => tag === LATEST)?.[1] ?? [];
  assert.deepEqual([...listed], changed);
  assert.equal(`v${GOES_BACK_TO}`, OLDER_DATA, "OLDER_DATA of go-back.ts and of release.ts differ");
  if (changed.length > 0) {
    const both = `${changed} changed since ${LATEST}: OLDER_DATA is ${LATEST}, in both places`;
    const local = "; and with local.db, go-back is needed on a computer without a hub too";
    assert.equal(OLDER_DATA, LATEST, changed.includes("local.db") ? both + local : both);
  }
});

describe("start, killed while it brings a store up to date", { skip: NOT_AMONG_FEW }, () => {
  // Fails if, start run again, the store is left half-way or cannot be opened: the seats, or a
  // message that waited or was sent since, not there or there twice; the hub not this version's, or
  // of another network, certificate or epoch; the store not one with every step run; or if laptop,
  // on the earlier batolin, is not back. Or if, killed, any of the chain's steps is kept, or one of
  // the chain before it is not.
  for (const [tag, chains] of KILLED) {
    for (const chain of chains) {
      it(`over ${tag}, in ${chain}: run again, nothing lost`, {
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
        const had = stepsRun(box, chain, all.root);
        box.runs(null);
        await all.step(`this version's start on box, killed in ${chain}`, async () => {
          box.also("./dies-migrating.ts", {
            BL_E2E_DIES_IN: CHAINS[chain].at.at(-1) as string,
            BL_E2E_DIES_NAMED: CHAINS[chain].named,
            BL_E2E_DIED: died,
          });
          const r = await box.cli(["start", "--yes", "--line", "team"]);
          assert.ok(existsSync(died), `nothing was brought up to date in ${chain}:\n${r.all}`);
          t.diagnostic(`steps undone in ${chain}: ${readFileSync(died, "utf8").trim()}`);
          const its = beside(chain);
          const left = its.map((c) => [
            c,
            its.indexOf(c) < its.indexOf(chain) ? CHAINS[c].steps.length : had[c],
          ]);
          assert.deepEqual(stepsRun(box, chain, all.root), Object.fromEntries(left));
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
          assertWhole(box, chain);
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
