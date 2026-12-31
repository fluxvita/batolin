import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RequestContext } from "../src/local/connections.ts";
import { type SeatControlOptions, seatControlHandlers } from "../src/local/seat-control.ts";
import { notHere, type SeatElsewhere } from "../src/local/seat-elsewhere.ts";

// What a person is told who does here to a seat what is done where it is (#1135), or starts a
// declared seat whose name this computer has not got (#1103).

/** alice-qa is alice's; mine and away this person's, on laptop and on a hub not reached; odd's user not said. */
const elsewhere: SeatElsewhere = {
  isRemote: (_, seat) => ["alice-qa", "mine", "away", "odd"].includes(seat),
  user: (_, seat) => (seat === "alice-qa" ? "lan:alice" : seat === "odd" ? null : "lan:joseph"),
  self: () => "lan:joseph",
  device: async (_, seat) => {
    if (seat === "away") throw new Error("offline");
    return seat === "mine" ? "laptop" : null;
  },
};

describe("a seat that is on another computer (#1135)", () => {
  // Fails if it is said that there is no such seat, whose it is or where is left out; if a hub that
  // is not reached fails the answer; or if anything is said of a name this device does not know.
  it("whose it is, or on which computer", async () => {
    const said = async (seat: string) => {
      const e = await notHere(elsewhere, "team", seat, "start or stop it");
      return e === null ? null : `${e.code}: ${e.message}`;
    };
    assert.deepEqual(await Promise.all(["alice-qa", "mine", "away", "odd", "none"].map(said)), [
      "not_local: alice-qa is a seat of lan:alice, on their computer: only they start or stop it",
      'not_local: mine is on your computer "laptop": start or stop it there',
      "not_local: away is on another computer: start or stop it there",
      "not_local: odd is on another computer: start or stop it there",
      null,
    ]);
    assert.equal(await notHere(undefined, "team", "alice-qa", "x"), null);
  });
});

describe("seat start, the name not this computer's (#1103)", () => {
  const start = async (
    seat: string,
    refused: { code: string; device: string | null } | null = null,
    op = "seat.start",
  ) => {
    const done: string[] = [];
    const did = (what: string) => (_: string, name: string) => void done.push(`${what} ${name}`);
    const o = {
      launcher: { resumeSeat: did("start"), pauseSeat: did("stop"), clearSeat: did("clear") },
      config: { view: () => ({ config: { seats: [{ line: "team", name: seat }] } }) },
      ...{ records: null, identities: null, policy: {}, elsewhere, refused: () => refused },
    } as unknown as SeatControlOptions;
    const handler = new Map(seatControlHandlers(o)).get(op);
    const ctx = { caller: { kind: "operator", line: "team" }, request: { frame: { seat } } };
    const error = await Promise.resolve(handler?.(ctx as unknown as RequestContext)).then(
      () => null,
      (e: Error & { code: string }) => `${e.code}: ${e.message}`,
    );
    return { error, done };
  };

  // Fails if a seat that cannot start here is said to have been started; if why, or the way out, is
  // not said; if one the hub only has not answered for, or with its name, is not started; or if
  // stop is refused with it.
  it("said at once, and nothing is resumed", async () => {
    const out = (seat: string) =>
      `: it does not start here. To take the declaration out: batolin seat rm team:${seat}`;
    for (const [seat, refused, why] of [
      ["alice-qa", null, "the name is a seat of lan:alice, on their computer"],
      ["desk", { code: "name_taken", device: "laptop" }, 'your device "laptop" holds the name'],
      ["desk", { code: "name_taken", device: null }, "another device holds the name"],
      ["desk", { code: "not_allowed", device: null }, "this computer may not register the name"],
    ] as const) {
      const r = await start(seat, refused);
      assert.equal(r.error, `not_registered: ${seat} is declared here, but ${why}${out(seat)}`);
      assert.deepEqual(r.done, []);
    }
    for (const refused of [null, { code: "offline", device: null }]) {
      assert.deepEqual(await start("desk", refused), { error: null, done: ["start desk"] });
    }
    const stop = await start("desk", { code: "not_allowed", device: null }, "seat.stop");
    assert.deepEqual(stop, { error: null, done: ["stop desk"] });
  });
});
