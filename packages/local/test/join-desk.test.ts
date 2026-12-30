// The session the person chose takes its seat once they are let in (5.11 "一段话加入", 0063): when, and
// when not. Each test says what makes it fail.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { Ask } from "../src/cloud/admission-wait.ts";
import {
  DESK_AGAIN_MS,
  DESK_WAIT_MS,
  JoinDesk,
  type JoinDeskOptions,
  type LinePlace,
  linePlace,
} from "../src/local/join-desk.ts";

const PROCESS = { pid: 42, start: 1000 };
const ASK = {
  ...{ state: "admitted", seat: true, session: "claude-code s 1", process: PROCESS },
  invitation: { line: "apps", prefix: "mick-" },
} as unknown as Ask;

function rig(o: Partial<JoinDeskOptions> = {}, given: Partial<Ask> = {}) {
  let ask: Ask = { ...ASK, ...given };
  let now = 0;
  const due: { at: number; fn: () => void }[] = [];
  const did: unknown[] = [];
  const wait: JoinDeskOptions["wait"] = {
    current: () => ask,
    carried: () => {
      ask = { ...ask, carried: true };
    },
    seated: (desk) => {
      ask = { ...ask, desk };
    },
  };
  const make = () =>
    new JoinDesk({
      wait,
      askedLately: () => false,
      place: () => "here",
      skips: () => false,
      seat: async (...a) => {
        did.push(["seat", ...a]);
        return { already: false, name: "work" };
      },
      tellSession: (...a) => {
        did.push(["session", ...a]);
        return true;
      },
      tellPerson: (n) => did.push(["person", n]),
      nameOf: async () => "work",
      log: () => {},
      now: () => now,
      timers: {
        setTimeout: (fn, ms) => due.push({ at: now + ms, fn }),
        clearTimeout: () => {},
      },
      ...o,
    });
  const pass = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = due[0];
      if (next === undefined || next.at > end) break;
      due.shift();
      now = next.at;
      next.fn();
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    }
    now = end;
  };
  return {
    ...{ did, pass, make, desk: make() },
    ask: () => ask,
    set: (a: Partial<Ask>) => {
      ask = { ...ask, ...a };
    },
  };
}

const notSeated = (why: string) => [
  "person",
  { line: "apps", seat: "mick-desk", session: "work", why },
];

describe("how a line stands here once let in", () => {
  const there = {
    joined: true,
    rules: true,
    registered: true,
    unlisted: false,
    state: "connected",
  };
  // Each row fails if what it names is not looked at.
  for (const [what, over, place] of [
    ["on it, with its rules", {}, "here"],
    ["the hub away since", { state: "offline" }, "here"],
    ["its rules not here", { rules: false }, "coming"],
    ["not on it yet", { joined: false, rules: false }, "coming"],
    ["connecting", { joined: false, rules: false, state: "connecting" }, "coming"],
    ["no connection made yet", { joined: false, rules: false, state: null }, "coming"],
    // The list of before is not taken for the one to come (CloudSync.isOff, cloud-sync.test.ts).
    ["connected again, nothing pulled", { rules: false, unlisted: false }, "coming"],
    ["the hub's list is without it", { joined: false, rules: false, unlisted: true }, "off"],
    ["no cloud.json", { joined: false, rules: false, registered: false, state: null }, "off"],
    ["revoked", { joined: false, rules: false, state: "revoked" }, "off"],
    ["replaced", { joined: false, rules: false, state: "replaced" }, "off"],
    ["to register again", { joined: false, rules: false, state: "reregister_required" }, "off"],
  ] as const) {
    it(what, () => assert.equal(linePlace({ ...there, ...over }), place));
  }
});

describe("the seat of the session that was chosen", () => {
  // Fails if another session or seat than the one agreed to is taken, the person is not told, or it
  // is done again once done: they may have had it leave since.
  it("seated once, and both are told", async () => {
    const r = rig();
    r.desk.look();
    await r.pass(0);
    const session = { host: "claude-code", sessionId: "s 1", process: PROCESS };
    assert.deepEqual(r.did, [
      ["seat", "apps", "mick-desk", session],
      ["session", "apps", "mick-desk"],
      ["person", { line: "apps", seat: "mick-desk", session: "work", woken: true }],
    ]);
    const seated = { how: "seated", seat: "mick-desk", session: "work", wakes: true };
    assert.deepEqual(r.ask().desk, seated);
    for (const desk of [r.desk, r.make()]) desk.look();
    await r.pass(DESK_WAIT_MS);
    assert.equal(r.did.length, 3);
  });

  // Fails if the person, who may have closed the page, is not told that the session waits for them.
  it("seated, but not woken: the person is told that too", async () => {
    const quiet = () => false;
    const broken = () => {
      throw new Error("no store");
    };
    for (const tellSession of [quiet, broken]) {
      const r = rig({ tellSession });
      r.desk.look();
      await r.pass(0);
      const told = { line: "apps", seat: "mick-desk", session: "work", woken: false };
      assert.deepEqual(r.did.slice(1), [["person", told]]);
      const desk = { how: "seated", seat: "mick-desk", session: "work", wakes: false };
      assert.deepEqual(r.ask().desk, desk);
    }
  });

  // Fails if it is done for a session nobody chose, or before this computer is let in.
  it("not without the click, or before the hub's owner said yes", async () => {
    const none: Partial<Ask>[] = [
      { seat: false },
      { session: null },
      { state: "waiting" },
      { state: "differs" },
      { state: "refused" },
      { carried: true },
    ];
    for (const given of none) {
      const r = rig({}, given);
      r.desk.look();
      await r.pass(DESK_WAIT_MS);
      assert.deepEqual([r.did, r.ask().desk], [[], undefined], JSON.stringify(given));
    }
  });

  // Fails if a command that still waits is overtaken, and the session told twice.
  it("a command that waits goes on by itself", async () => {
    let lately = true;
    const r = rig({ askedLately: () => lately });
    r.desk.look();
    await r.pass(DESK_AGAIN_MS * 2);
    assert.deepEqual(r.did, []);
    lately = false;
    await r.pass(DESK_AGAIN_MS);
    assert.equal(r.did.length, 3);
  });

  // Fails if the names are those of the invitation though the person agreed to others.
  it("as it was agreed to the second time", async () => {
    const now = { line: "infra", prefix: "m-" } as NonNullable<Ask["now"]>;
    const r = rig({}, { now });
    r.desk.look();
    await r.pass(0);
    assert.deepEqual((r.did[0] as string[]).slice(1, 3), ["infra", "m-desk"]);
  });

  // Fails if a session that asks no more is seated though the person was not told so, or is not
  // though they were; or they are not told that it was not.
  it("runs commands without asking by now", async () => {
    const r = rig({ skips: () => true });
    r.desk.look();
    await r.pass(0);
    assert.deepEqual([r.did, r.ask().desk], [[notSeated("never")], { how: "skips" }]);
    const known = rig({ skips: () => true }, { sure: true });
    known.desk.look();
    await known.pass(0);
    assert.equal(known.did.length, 3);
  });

  // Fails if it gives up before the line is here, however long that takes: the session may have been
  // told that it is seated then; or if it is told twice; or if the wait for the line is taken off
  // the time there is for the seat.
  it("the line: waited for, and one that never comes any more is not", async () => {
    let place: LinePlace = "coming";
    let tries = 0;
    const r = rig({
      place: () => place,
      seat: async () => {
        if (tries++ === 0) throw new Error("not listed");
        return { already: false, name: "work" };
      },
    });
    r.desk.look();
    await r.pass(DESK_WAIT_MS * 10);
    assert.deepEqual([r.did, r.ask().desk], [[], undefined]);
    place = "here";
    await r.pass(DESK_AGAIN_MS * 3);
    assert.deepEqual(
      r.did.map((d) => (d as unknown[])[0]),
      ["session", "person"],
    );
    const off = rig({ place: () => "off" });
    off.desk.look();
    await off.pass(0);
    assert.deepEqual([off.did, off.ask().desk], [[notSeated("other")], { how: "not" }]);
  });

  // Fails if it is forgotten in silence that the session never got its seat; or the person is told so
  // of one that has it, knows, or was told of already (#1219).
  it("not come of it for as long as it is kept: told once", async () => {
    const r = rig({ place: () => "coming" });
    r.desk.look();
    await r.pass(10_000);
    r.desk.lapsed(r.ask());
    // At once, for what became of it is deleted next.
    assert.deepEqual(r.did, [notSeated("other")]);
    const others: Partial<Ask>[] = [
      { seat: false },
      { session: null },
      { state: "refused" },
      { carried: true },
      { desk: { how: "not" } },
      { desk: { how: "seated", seat: "mick-desk", session: null, wakes: true } },
    ];
    for (const o of others) r.desk.lapsed({ ...r.ask(), ...o });
    assert.equal(r.did.length, 1);
  });

  // Fails if a refusal that stands is tried again, one that may pass is not, or the session is told
  // that it has a seat it has not.
  it("refused: for good, or for now", async () => {
    for (const code of ["taken", "instance_changed", "not_allowed"] as const) {
      let tries = 0;
      const r = rig({
        seat: async () => {
          tries++;
          throw new ProtocolError(code, "no");
        },
      });
      r.desk.look();
      await r.pass(DESK_WAIT_MS);
      assert.deepEqual(
        [tries, r.did, r.ask().desk],
        [1, [notSeated("other")], { how: "not" }],
        code,
      );
    }
    let tries = 0;
    const r = rig({
      seat: async () => {
        if (++tries < 3) throw new ProtocolError("offline", "not now");
        return { already: false, name: null };
      },
      tellSession: () => false,
    });
    r.desk.look();
    await r.pass(DESK_AGAIN_MS * 2);
    assert.equal(tries, 3);
    assert.deepEqual(r.ask().desk, {
      ...{ how: "seated", seat: "mick-desk", session: null, wakes: false },
    });
  });

  // Fails if a session that took the seat itself is told so again.
  it("seated already: nothing is changed or said", async () => {
    const r = rig({ seat: async () => ({ already: true, name: "work" }) });
    r.desk.look();
    await r.pass(DESK_WAIT_MS);
    assert.deepEqual([r.did, r.ask().carried, r.ask().desk], [[], true, undefined]);
  });
});
