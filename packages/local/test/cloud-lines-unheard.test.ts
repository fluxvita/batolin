// Which lines it is not known of whether they are taken part in, another cloud or hub in the place of
// the one before (local/store/cloud-lines.ts): who else is there is then not known either (4.11).

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { othersOn } from "../src/local/seat-access.ts";
import { Store } from "../src/local/store/store.ts";
import { removeTree } from "./helpers.ts";

const [A, B, C] = ["https://a.example", "https://b.example", "https://c.example"] as const;

function rig(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-unheard-")));
  const store = Store.open(join(dir, "local.db"));
  t.after(() => {
    store.close();
    removeTree(dir);
  });
  const lines = store.cloudLines;
  lines.claim(A, "dev-1");
  lines.setJoined(["team", "ops"]);
  /** What each that is told finds as it looks. */
  const told: [string, boolean | null][] = [];
  lines.onLineChanged((line) => void told.push([line, othersOn(lines, line)]));
  const now = (...of: string[]) => of.map((line) => othersOn(lines, line));
  return { lines, told, now };
}

// Fails if a line that was on the hub before passes for one of this computer alone while the next
// has not said which lines it has here, also to whoever looks as it is told; if one never on any
// does not; or if who this device's user is, which comes first, is taken for that word.
test("another hub: not known, of what was on the one before alone", (t) => {
  const { lines, told, now } = rig(t);
  lines.claim(B, "dev-1");
  assert.deepEqual(told, [
    ["ops", null],
    ["team", null],
  ]);
  assert.deepEqual(now("team", "ops", "own"), [null, null, false]);
  lines.setSelfUser("corp:alice");
  assert.deepEqual(now("team", "own"), [null, false]);
});

// Fails if a line the new hub does not list is told of to nobody, and what waits on it waits for
// good; whether the hub says who the user is or not.
test("its list has come: known, and each is told of, in the list or not", (t) => {
  const { lines, told, now } = rig(t);
  lines.claim(B, "dev-1");
  // Set without its word (a line left here meanwhile, say): nothing more is known.
  lines.setJoined([]);
  assert.deepEqual(now("team", "ops"), [null, null]);
  lines.setJoined(["team"]);
  told.length = 0;
  lines.listHeard();
  assert.deepEqual(told.sort(), [
    ["ops", false],
    ["team", null],
  ]);
  assert.deepEqual(now("ops"), [false]);
  told.length = 0;
  lines.listHeard();
  assert.deepEqual(told, [], "nothing more to be told");
});

// Fails if what was not known after the first change is taken for known after the second.
test("another hub twice, with no list between: of both", (t) => {
  const { lines, now, told } = rig(t);
  lines.claim(B, "dev-1");
  lines.claim(C, "dev-1");
  assert.deepEqual(now("team", "ops"), [null, null]);
  told.length = 0;
  lines.listHeard();
  assert.deepEqual(told.sort(), [
    ["ops", false],
    ["team", false],
  ]);
});

// Fails if a computer that is on no hub any more goes on not knowing.
test("no hub any more: known, and told of", (t) => {
  const { lines, told, now } = rig(t);
  lines.claim(B, "dev-1");
  told.length = 0;
  lines.clear();
  assert.deepEqual(told.sort(), [
    ["ops", false],
    ["team", false],
  ]);
  assert.deepEqual(now("team", "ops"), [false, false]);
});

// Fails if one hub's list, or this computer's leaving it, makes known what another hub has not said
// (0043): a seat in a sandbox would be let write to a line others may be on.
test("two hubs: what one says is of its own lines", (t) => {
  const { lines, now, told } = rig(t);
  const second = lines.of("second");
  second.claim(A, "dev-2");
  second.setJoined(["docs"]);
  lines.of("").claim(B, "dev-1");
  assert.deepEqual(now("team", "ops"), [null, null]);
  told.length = 0;
  second.listHeard();
  assert.deepEqual([now("team", "ops"), told], [[null, null], []]);
  assert.deepEqual([second.isUnheard("team"), lines.of("").isUnheard("team")], [false, true]);
  second.claim(C, "dev-2");
  assert.deepEqual(now("team", "docs"), [null, null]);
  lines.of("").listHeard();
  assert.deepEqual(now("team", "docs"), [false, null], "each by its own hub's word");
  second.clear();
  assert.deepEqual(now("docs"), [false]);
  lines.of("").setJoined(["team"]);
  lines.of("").claim(C, "dev-1");
  second.clear();
  assert.deepEqual(now("team"), [null], "left the one: nothing is known of the other's");
});
