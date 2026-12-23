import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { localParts } from "../src/local/process.ts";
import {
  parseLstart,
  readStart,
  START_TOLERANCE_MS,
  sameStart,
  startText,
} from "../src/local/process-start.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Store } from "../src/local/store/store.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, until } from "./helpers.ts";

assertNotRoot();

const at = Date.UTC(2026, 11, 2, 11, 3, 10);
const HOUR = 3_600_000;
/** What ps prints for a process started at `ms`, on a computer `offset` ms ahead of UTC. */
const lstart = (ms: number, offset = 0) =>
  new Date(ms + offset)
    .toUTCString()
    .replace(/^(\w+), 0?(\d+) (\w+) (\d+) ([\d:]+).*$/, "$1 $3 $2 $5 $4");

// Fails if ps's text is read in this process's time zone, a text that is no start is taken for
// one, or what the store keeps does not come back the same (or an older batolin, which parses
// it with Date.parse, would read another time).
test("read as UTC, kept and read back", () => {
  assert.equal(parseLstart("Wed Dec  2 11:03:10 2026"), at);
  assert.equal(parseLstart("Wed 2 Dec 11:03:10 2026"), at);
  for (const bad of ["", "x", "Wed Foo 2 11:03:10 2026", "2026-12-02T11:03:10Z"]) {
    assert.equal(parseLstart(bad), null, bad);
  }
  const kept = startText(at) as string;
  assert.equal(readStart(kept), at);
  assert.equal(Date.parse(kept), at);
  assert.equal(readStart(null), null);
  assert.equal(readStart("x"), null);
  assert.equal(startText(readStart("Wed Dec 2 11:03:10 2026")), null, "its time is not known");
});

// Fails if two readings a second apart are two processes, a later process is the same one, or an
// unknown start is anything's.
test("two starts: within a second", () => {
  assert.ok(sameStart(at, at + START_TOLERANCE_MS));
  assert.equal(sameStart(at, at + 2 * START_TOLERANCE_MS), false);
  assert.equal(sameStart(at, at + HOUR), false, "no time zone between two absolute times");
  assert.equal(sameStart(null, at), false);
  assert.equal(sameStart(null, null), false);
});

// Fails if an older batolin's record, whatever the time zone or season it was written in, is not
// its process's; or is another process's that started later.
test("an older record: the wall clock of some time zone", () => {
  const offsets = { Kathmandu: 5.75, Tokyo: 9, "New York, winter": -5, "New York, summer": -4 };
  for (const [where, hours] of Object.entries({ ...offsets, first: 14, last: -12 })) {
    const old = readStart(lstart(at, hours * HOUR));
    assert.ok(sameStart(old, at), where);
    assert.ok(sameStart(at + 1000, old), where);
    for (const later of [2_000, 60_000, 10 * 60_000, 40 * HOUR]) {
      assert.equal(sameStart(old, at + later), false, `${where}, ${later} ms later`);
    }
  }
});

/** A local process whose process table is `rows` (pid, ppid, lstart as ps prints it in UTC). */
async function rig(t: Parameters<typeof inProcessWithStore>[0], rows: () => string[]) {
  const sb = new Sandbox(t);
  let clock = 0;
  const snapshots = new ProcessSnapshots({
    now: () => (clock += 60_000),
    read: async () => rows().join("\n"),
  });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots,
    recordedCheckMs: HOUR,
  }));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  store.identities.newInstance(
    "default",
    "bot",
    "session",
    { push: [], take: ["passive"], confirms: false },
    { host: "claude-code", sessionId: null, hostPid: 200, hostStart: at },
  );
  const db = (store as unknown as { db: DatabaseSync }).db;
  const kept = () =>
    (
      db.prepare("SELECT host_start FROM instances").get() as {
        host_start: string;
      }
    ).host_start;
  return {
    local,
    kept,
    keep: (text: string) => db.prepare("UPDATE instances SET host_start = ?").run(text),
    lives: () => store.identities.seat("default", "bot")?.instance?.ended === null,
    /** Who a command run in process 200 is: the seat, or what else. */
    who: async () => {
      const conn = await sb.raw();
      t.after(() => conn.close());
      // Closed again: a seat with a connection of its session is not judged gone.
      const caller = (await conn.helloReply({ pid: 300 }))["caller"] as Record<string, string>;
      conn.close();
      return caller["name"] ?? caller["kind"];
    },
  };
}
const uid = process.geteuid?.() ?? 0;
const table = (start: number) => [
  `200 1 ${uid} ${lstart(start)} claude /opt/bin/claude`,
  `300 200 ${uid} ${lstart(start + 5000)} node node /x/batolin status`,
];

// Fails if a session that runs through the upgrade is taken for another process: its seat's
// instance ended, or its commands no longer its seat's. In the time zone it was written in, in
// another one by now, and on both sides of a change to summer time. Or if the id's next process
// is taken for it.
test("a store an older batolin wrote: its sessions go on", async (t) => {
  // A session started on 29 March 2026 at 00:30 UTC, half an hour before Berlin's clocks change.
  const spring = Date.UTC(2026, 2, 29, 0, 30, 0);
  const cases: [string, number, number][] = [
    ["Shanghai", at, 8],
    ["Los Angeles", at, -8],
    ["Berlin, before the change", spring, 1],
    ["Berlin, read after the change", spring, 2],
  ];
  for (const [where, started, hours] of cases) {
    let rows = table(started);
    const r = await rig(t, () => rows);
    assert.equal(r.kept(), new Date(at).toISOString(), "what this batolin keeps");
    r.keep(lstart(started, hours * HOUR));
    await r.local.recorded?.check();
    assert.ok(r.lives(), where);
    assert.equal(await r.who(), "bot", where);
    // Its line left and joined again (5.0): the same session goes on, that start kept as it was.
    r.local.store?.identities.renewInstance("default", "bot");
    assert.equal(await r.who(), "bot", `${where}: renewed`);
    rows = table(started + 7 * 60_000);
    assert.notEqual(await r.who(), "bot", `${where}: another process`);
    await until(async () => {
      await r.local.recorded?.check();
      return !r.lives();
    });
  }
});

// Fails if ps is run in this computer's time zone, so a change of it makes every process another
// one: the real ps, run under two time zones of this process.
test("the time zone changed: the same start", async (t) => {
  const before = process.env["TZ"];
  t.after(() => {
    if (before === undefined) delete process.env["TZ"];
    else process.env["TZ"] = before;
  });
  const own = async (tz: string) => {
    process.env["TZ"] = tz;
    return (await new ProcessSnapshots().fresh())?.get(process.pid)?.start ?? null;
  };
  const [east, west] = [await own("Asia/Tokyo"), await own("America/New_York")];
  assert.ok(sameStart(east, west), `${east} ${west}`);
  assert.ok(Math.abs((east as number) - (Date.now() - process.uptime() * 1000)) < 5000);
});
