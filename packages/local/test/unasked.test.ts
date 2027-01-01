// An open seat that comes to run commands without asking: its person is told once (5.11; decision
// 0065), by a notice of this computer's own.

import assert from "node:assert/strict";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { noticesText } from "../src/cli/notices.ts";
import { givenNotice, NOTICE_EVENTS } from "../src/cloud/notices.ts";
import type { Asks } from "../src/local/asks.ts";
import { Store } from "../src/local/store/store.ts";
import { UNASKED_TELL_MS, Unasked } from "../src/local/unasked.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();
process.env["TZ"] = "UTC";

const T = Date.parse("2026-12-29T08:00:00.000Z");
const ANN = { user: "lan:ann", name: "Ann", deliver: "turn" as const };
const BOB = { user: "lan:bob", name: "Bob", deliver: "passive" as const };

function rig(t: TestContext) {
  const sb = new Sandbox(t);
  const now = { ms: T };
  const store = Store.open(join(sb.home, "u.db"), { now: () => now.ms });
  t.after(() => store.close());
  const seats = new Map<string, { asks: Asks | null; to: (typeof ANN | typeof BOB)[] | null }>();
  const device = { id: "d1" as string | null };
  const make = () =>
    new Unasked({
      ...{ store, now: () => now.ms, log: () => {}, deviceId: () => device.id },
      seats: () => [...seats.keys()].map((seat) => ({ line: "team", seat })),
      asks: (_l, seat) => ({ asks: seats.get(seat)?.asks ?? null, mode: null }),
      openedTo: (_l, seat) => seats.get(seat)?.to ?? null,
    });
  const told = () =>
    store.cloudNotices
      .all("d1")
      .reverse()
      .map((n) => `${n.unasked?.seat}: ${n.unasked?.users.map((u) => u.name)}`);
  /** The seat as it is from here on, looked at; by another process each time, as after a restart. */
  const is = (seat: string, asks: Asks | null, to: (typeof ANN | typeof BOB)[] | null) => {
    seats.set(seat, { asks, to });
    now.ms += 1000;
    make().check();
    return told();
  };
  return { store, now, is, told, device, make };
}

// Fails if a seat that stops asking while it is open is not told of, or without everybody it is open
// to; if one that its host decides for is; or if it is told of again at each look.
it("told once, with everybody it is open to", (t) => {
  const r = rig(t);
  assert.deepEqual(r.is("dev", "reported", [ANN, BOB]), []);
  assert.deepEqual(r.is("dev", "host_decides", [ANN, BOB]), []);
  assert.deepEqual(r.is("dev", "never", [ANN, BOB]), ["dev: Ann,Bob"]);
  r.now.ms += 2 * UNASKED_TELL_MS;
  assert.equal(r.is("dev", "never", [ANN, BOB]).length, 1, "still so: said already");
});

// Fails if one that goes back and forth is told of each time; if it is never told of again; or if a
// session closed, and so not known for a while, is taken for one that began to ask.
it("at most once a day; not known is as it was", (t) => {
  const r = rig(t);
  r.is("dev", "reported", [ANN]);
  assert.equal(r.is("dev", "never", [ANN]).length, 1);
  r.is("dev", "reported", [ANN]);
  assert.equal(r.is("dev", "never", [ANN]).length, 1, "the same day");
  r.now.ms += UNASKED_TELL_MS;
  r.is("dev", null, [ANN]);
  assert.equal(r.is("dev", "never", [ANN]).length, 1, "closed and opened again");
  r.is("dev", "reported", [ANN]);
  assert.equal(r.is("dev", "never", [ANN]).length, 2, "another day");
});

// Fails if a new seat under an opened prefix is passed over; or if a person who opened a seat that
// did not ask, and was asked about it then, is told as if it were news.
it("a new seat is told of; one opened as it is, not", (t) => {
  const r = rig(t);
  assert.deepEqual(r.is("dev-2", "never", [ANN]), ["dev-2: Ann"]);
  r.is("own", "never", []);
  assert.deepEqual(r.is("own", "never", [ANN]), ["dev-2: Ann"]);
  // Opened, and in another mode before the next look: nobody was asked about that.
  r.is("both", "reported", []);
  assert.deepEqual(r.is("both", "never", [ANN]), ["dev-2: Ann", "both: Ann"]);
  r.is("both", "never", [ANN]);
  assert.deepEqual(
    r.is("far", "never", null),
    ["dev-2: Ann", "both: Ann"],
    "not known whom it is open to",
  );
});

// Fails if a computer on no hub writes one, or forgets then what it saw.
it("on no hub: nothing", (t) => {
  const r = rig(t);
  r.device.id = null;
  assert.deepEqual(r.is("dev", "never", [ANN]), []);
  assert.deepEqual(r.store.unasked.read(), {});
});

// Fails if one of its own is counted among the hub's, which would be acknowledged by its number or
// hide one that is missing; if two meet; or if a hub can send one.
it("beside the hub's notices, and none of theirs", (t) => {
  const r = rig(t);
  const { cloudNotices: n } = r.store;
  const added = (seq: number) =>
    n.keep("d1", { ...{ seq, event: "passkey.added", at: 1, device_name: null, method: null } });
  added(4);
  r.is("dev", "never", [ANN]);
  r.is("qa", "never", [ANN]);
  added(5);
  assert.equal(n.contiguous("d1"), 5);
  assert.equal(n.gapAfter("d1", null), null);
  assert.deepEqual(r.told().filter((x) => !x.startsWith("undefined")).length, 2);
  n.countAnew("d1", "again");
  r.is("ops", "never", [ANN]);
  assert.equal(n.all("d1").length, 5);
  assert.ok(!(NOTICE_EVENTS as readonly string[]).includes("seat_stopped_asking"));
});

// Fails if it is said as the hub's word, with what to do about a stranger; or a name acts on the
// terminal.
it("the sentence, as this computer's own word", (t) => {
  const r = rig(t);
  r.is("dev", "never", [ANN, { ...BOB, name: "B\u001b[31mob" }]);
  const given = r.store.cloudNotices.all("d1").map((n) => ({ ...givenNotice(n, () => null) }));
  assert.equal(
    noticesText(given, "the hub", "en"),
    "batolin: !! 2026-12-29 08:00: dev now runs commands without asking, and it is open to Ann, B?[31mob: " +
      "it may do at once what they write. Put it back to a mode that asks you. Or close it to them: " +
      "batolin rules explain dev --line team shows which rule opens it, and the rules file is where to change it\n",
  );
  assert.match(noticesText(given, "the hub", "zh"), /dev 现在不问你就执行，而它放开给了 Ann、B/);
});
