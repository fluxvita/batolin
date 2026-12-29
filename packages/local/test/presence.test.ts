// The local process notes that it is there, and on its return, how long it was not (4.14 `away`).

import assert from "node:assert/strict";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { AWAY_MS, Presence } from "../src/local/presence.ts";
import { Store } from "../src/local/store/store.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

const T = Date.parse("2026-12-29T08:00:00.000Z");
const MIN = 60_000;
const at = (ms: number) => new Date(T + ms).toISOString();

function there(t: TestContext) {
  const sb = new Sandbox(t);
  const store = Store.open(join(sb.home, "presence.db"));
  t.after(() => store.close());
  const clock = { ms: 0 };
  const said: string[] = [];
  const presence = new Presence(
    store,
    (line) => said.push(line),
    () => T + clock.ms,
  );
  return {
    ...{ store, presence, said, clock },
    note: (ms: number) => {
      clock.ms = ms;
      presence.note();
    },
    away: () => store.events().map((e) => [e.type, e.action, e.ts, e.line]),
  };
}

// Fails if every minute has an entry, a late timer or a quick restart is an absence, or a real one
// is not told, or told as of a line.
it("an entry on the return only, from when it was last there", (t) => {
  const p = there(t);
  for (const ms of [0, MIN, 2 * MIN, 2 * MIN + AWAY_MS]) p.note(ms);
  assert.deepEqual(p.away(), []);
  const last = 2 * MIN + AWAY_MS;
  p.note(last + AWAY_MS + 1);
  assert.deepEqual(p.away(), [["away", at(last), at(last + AWAY_MS + 1), undefined]]);
  p.note(last + AWAY_MS + MIN);
  assert.equal(p.away().length, 1, "said once");
  assert.equal(p.store.presence.read()?.since, T);
});

// Fails if a clock set back writes an absence that ends before it began, or leaves the note in a
// time to come, so that the next real one is missed.
it("a clock set back: no entry, and the next absence is told", (t) => {
  const p = there(t);
  p.note(0);
  p.note(-60 * MIN);
  assert.deepEqual(p.away(), []);
  assert.deepEqual(p.store.presence.read(), { since: T - 60 * MIN, last: T - 60 * MIN });
  p.note(-50 * MIN);
  assert.deepEqual(p.away(), [["away", at(-60 * MIN), at(-50 * MIN), undefined]]);
});

// Fails if an entry stands without its note, which would tell it again; or a failure every minute
// fills the log.
it("a store that cannot be written: said once, and nothing half done", (t) => {
  const p = there(t);
  p.note(0);
  const write = p.store.presence.write.bind(p.store.presence);
  p.store.presence.write = () => {
    throw new Error("disk full");
  };
  for (const ms of [10 * MIN, 11 * MIN]) p.note(ms);
  assert.deepEqual([p.away(), p.said.length], [[], 1]);
  p.store.presence.write = write;
  p.note(12 * MIN);
  assert.deepEqual(p.away(), [["away", at(0), at(12 * MIN), undefined]]);
});

// Fails if the time between the last minute and the end is taken for an absence.
it("noted as it stops too", (t) => {
  const p = there(t);
  p.presence.start();
  p.clock.ms = 30_000;
  p.presence.stop();
  assert.equal(p.store.presence.read()?.last, T + 30_000);
});
