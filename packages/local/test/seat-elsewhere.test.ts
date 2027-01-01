import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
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
      "not_local: alice-qa is a seat of lan:alice, on their computer: only they can start or stop it",
      'not_local: mine is on your computer "laptop": start or stop it there',
      "not_local: away is on another computer: start or stop it there",
      "not_local: odd is on another computer: start or stop it there",
      null,
    ]);
    assert.equal(await notHere(undefined, "team", "alice-qa", "x"), null);
  });
});

describe("a declared seat whose name this computer cannot have (#1103)", () => {
  type Refused = { code: string; device: string | null } | null;
  const go = async (
    seat: string,
    o: {
      refused?: Refused;
      again?: Refused;
      unanswered?: boolean;
      answers?: boolean;
      startsMeanwhile?: boolean;
      fresh?: boolean;
      op?: string;
      kind?: string;
      wildcard?: boolean;
    } = {},
  ) => {
    const done: string[] = [];
    const did = (what: string) => (_: string, name: string) => void done.push(`${what} ${name}`);
    let refused = o.refused ?? null;
    const running: { line: string; seat: string }[] = [];
    const its = { line: "team", name: seat, ...(o.wildcard === true ? { wildcard: {} } : {}) };
    const options = {
      launcher: {
        startAfresh: did("afresh"),
        resumeSeat: did("start"),
        pauseSeat: did("stop"),
        clearSeat: did("clear"),
      },
      config: { view: () => ({ config: { seats: [its] } }) },
      ...{
        records: { active: () => running },
        identities: null,
        elsewhere,
        refused: () => refused,
      },
      policy: { hasAdmin: () => false },
      unanswered: () => o.unanswered === true,
      tryNow: async (_: string, name: string) => {
        done.push(`ask ${name}`);
        if (o.again !== undefined) refused = o.again;
        if (o.startsMeanwhile === true) running.push({ line: "team", seat: name });
        return o.answers !== false;
      },
    } as unknown as SeatControlOptions;
    const handler = new Map(seatControlHandlers(options)).get(o.op ?? "seat.start");
    const caller = { kind: o.kind ?? "operator", line: "team", name: "x" };
    const ctx = {
      caller,
      request: { frame: { seat, ...(o.fresh === true ? { new_session: true } : {}) } },
    } as unknown as RequestContext;
    const error = await Promise.resolve(handler?.(ctx)).then(
      () => null,
      (e: ProtocolError) => e,
    );
    return { said: error === null ? null : `${error.code}: ${error.message}`, error, done };
  };
  const [taken, not] = [
    { code: "name_taken", device: null },
    { code: "not_allowed", device: null },
  ];

  // Fails if a seat that cannot start here is said to have been started; if why, or the way out, is
  // not said, or the way out is one that does not work, for a seat made by a wildcard; or if it is
  // said to whom a name belongs that this device's user does not see.
  it("said at once, and nothing is resumed", async () => {
    for (const [seat, refused, why] of [
      ["alice-qa", not, "the name belongs to a seat of lan:alice, on their computer"],
      ["desk", { code: "name_taken", device: "laptop" }, 'your computer "laptop" holds the name'],
      ["desk", taken, "another computer holds the name"],
      ["desk", not, "this computer may not register the name"],
    ] as const) {
      const r = await go(seat, { refused });
      const out = `. To take the declaration out: batolin seat rm team:${seat}`;
      const said = `not_registered: ${seat} is declared here, but ${why}: it does not start here`;
      assert.equal(r.said, said + out);
      assert.deepEqual(r.done, [`ask ${seat}`]);
      assert.deepEqual(r.error?.extra, { last_error: refused.code, device: refused.device });
      assert.equal((await go(seat, { refused, wildcard: true })).said, said);
    }
  });

  // Fails if what the hub said a while ago stands though the name was let go since; or if one it only
  // has not answered for is not started, or is asked for once more each time.
  it("asked again at once: had now, it starts; not answered yet, too", async () => {
    const had = await go("desk", { refused: taken, again: null });
    assert.deepEqual([had.said, had.done], [null, ["ask desk", "start desk"]]);
    // Declared just now, and not asked for yet: what the hub says then is what counts.
    const no = await go("alice-qa", { unanswered: true, again: not });
    assert.match(no.said ?? "", /^not_registered: alice-qa is declared here, but the name belongs/);
    const yes = await go("desk", { unanswered: true });
    assert.deepEqual([yes.said, yes.done], [null, ["ask desk", "start desk"]]);
    const offline = { code: "offline", device: null };
    for (const refused of [null, offline]) {
      const r = await go("desk", { refused });
      assert.deepEqual([r.said, r.done], [null, ["start desk"]]);
    }
  });

  // Fails if a refusal of an earlier time is said again where the hub cannot be asked: the name may
  // have been let go since, and the seat would not start once the hub is back.
  it("refused before, and nobody to ask now: resumed", async () => {
    const r = await go("desk", { refused: taken, answers: false });
    assert.deepEqual([r.said, r.done], [null, ["ask desk", "start desk"]]);
  });

  // Fails if one that came to run while the hub was asked is given a new conversation beside it.
  it("a new session: not where one started while the hub was asked", async () => {
    const o = { refused: taken, again: null, fresh: true };
    const r = await go("desk", { ...o, startsMeanwhile: true });
    assert.match(r.said ?? "", /^taken: desk has an instance/);
    assert.deepEqual(r.done, ["ask desk"]);
    assert.deepEqual((await go("desk", o)).done, ["ask desk", "afresh desk"]);
  });

  // Fails if whoever may not ask is told of the seat; or if stop or clear of one declared here is
  // refused as another computer's.
  it("who may comes first; declared here, it is this computer's to stop and clear", async () => {
    const seat = await go("alice-qa", { refused: not, kind: "seat" });
    assert.match(seat.said ?? "", /^not_allowed: seat\.start is for operators/);
    assert.deepEqual(seat.done, []);
    for (const op of ["stop", "clear"]) {
      const r = await go("alice-qa", { refused: not, op: `seat.${op}` });
      assert.deepEqual([r.said, r.done], [null, [`${op} alice-qa`]]);
    }
  });
});
