import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { EXISTING_RETRY_FIRST_MS, ExistingSeats, type Refusal } from "../src/cloud/existing.ts";
import { NameLocks } from "../src/cloud/names.ts";
import type { RunEvent } from "../src/local/store/store.ts";

// The seats a line had here before it was joined (5.0), registered there: which, in what order,
// and what each failure comes to. The end-to-end behaviour: hub/share-live-seats.test.ts.

/** `seats`: by name, whether it is in use. `answers`: what registering a name throws, if so. */
function rig(
  seats: Record<string, boolean>,
  answers: Record<string, ProtocolError> = {},
  sources: string[] = [],
) {
  const held = new Set<string>();
  const asked: string[] = [];
  const events: RunEvent[] = [];
  const gone: [string, Refusal][] = [];
  const retried: [string, string][] = [];
  let joined = true;
  let changed: (line: string) => void = () => {};
  let now = 1_000_000;
  const existing = new ExistingSeats({
    names: {
      isJoined: () => joined,
      holds: (_line, kind, name) => held.has(kind === "seat" ? name : `source ${name}`),
      register: async (_line, kind, name) => {
        const as = kind === "seat" ? name : `source ${name}`;
        asked.push(as);
        const e = answers[as];
        if (e !== undefined) throw e;
        held.add(as);
        return 1;
      },
      locks: new NameLocks(),
    },
    joined: () => (joined ? ["team"] : []),
    seats: () => Object.keys(seats),
    sources: () => sources,
    onLineChanged: (l) => {
      changed = l;
    },
    inUse: (_line, seat) => seats[seat] === true,
    declared: (_line, seat) => seat === "declared",
    record: (e) => events.push(e),
    log: () => {},
    now: () => now,
  });
  // As the local process: it takes a while (its session is told first).
  existing.letGo = (_line, seat, why) => {
    gone.push([seat, why]);
    return new Promise(() => {});
  };
  existing.retrying = (_line, seat, code) => retried.push([seat, code]);
  return {
    existing,
    retried,
    held,
    asked,
    events,
    gone,
    answers,
    changed: (line: string) => changed(line),
    leave: () => {
      joined = false;
    },
    pass: (ms: number) => {
      now += ms;
    },
  };
}

const refusal = (code: "name_taken" | "not_allowed" | "internal" | "offline", device?: string) =>
  new ProtocolError(code, code, device === undefined ? {} : { device });

describe("the seats a line had before it was joined", () => {
  // Fails if a seat in use is not registered, an old one not in use is (its name would be taken
  // up on the shared line), a declared one is (DeclaredSeats' own), or one held is asked again;
  // or if pending does not say which wait for their name.
  it("those in use; once", async () => {
    const r = rig({ dev: true, old: false, declared: true });
    assert.equal(r.existing.pending("team", "dev"), true);
    assert.equal(r.existing.pending("team", "old"), false);
    await r.existing.reconcile();
    await r.existing.reconcile();
    assert.deepEqual(r.asked, ["dev"]);
    assert.equal(r.existing.pending("team", "dev"), false);
    const left = rig({ dev: true });
    left.leave();
    await left.existing.reconcile();
    assert.deepEqual([left.asked, left.existing.pending("team", "dev")], [[], false]);
  });

  // Fails if a name refused for good is not let go, is let go twice or asked for again while it
  // goes, holds up the seats after it, or is not in the run log with its code and device.
  it("refused: let go once, the others not held up", async () => {
    const r = rig(
      { a: true, b: true, c: true },
      { a: refusal("name_taken", "desk"), b: refusal("not_allowed") },
    );
    const late = new Promise<string>((res) => setTimeout(() => res("held up"), 2_000).unref());
    const both = r.existing.reconcile().then(() => r.existing.reconcile());
    assert.equal(await Promise.race([both, late]), undefined);
    assert.deepEqual(r.gone, [
      ["a", { code: "name_taken", device: "desk" }],
      ["b", { code: "not_allowed", device: null }],
    ]);
    assert.deepEqual(r.asked, ["a", "b", "c"]);
    assert.deepEqual([r.retried, r.existing.unanswered("team", "a")], [[], false]);
    assert.deepEqual(
      r.events.map((e) => [e.type, e.seat, e.reason, e.device]),
      [
        ["registration", "a", "name_taken", "desk"],
        ["registration", "b", "not_allowed", undefined],
      ],
    );
  });

  // Fails if, the connection gone in the middle, the rest is asked for all the same, or the next
  // hello does not go on with what is left; or if another failure lets a seat go, is asked again
  // at every look, or never again.
  it("offline: gone on with at the next hello; another failure: kept, tried again later", async () => {
    const r = rig({ a: true, b: true, c: true }, { b: refusal("offline") });
    await r.existing.reconcile();
    assert.deepEqual(r.asked, ["a", "b"]);
    delete r.answers["b"];
    await r.existing.afterHello();
    assert.deepEqual(r.asked, ["a", "b", "b", "c"]);
    const f = rig({ a: true }, { a: refusal("internal") });
    // A Thread it subscribes to waits for the name's first answer, no longer; and it is told.
    assert.equal(f.existing.unanswered("team", "a"), true);
    await f.existing.reconcile();
    assert.deepEqual(
      [f.existing.unanswered("team", "a"), f.existing.pending("team", "a")],
      [false, true],
    );
    await f.existing.reconcile();
    assert.deepEqual([f.asked.length, f.gone.length, f.events.length], [1, 0, 1]);
    f.pass(EXISTING_RETRY_FIRST_MS);
    await f.existing.reconcile();
    assert.deepEqual([f.asked.length, f.events.length], [2, 1], "again; said once");
    await f.existing.afterHello();
    assert.equal(f.asked.length, 3, "a new hello: at once");
    assert.deepEqual(f.retried, [["a", "internal"]], "told once");
  });

  // Fails if a source is not registered, one the rules do not bind yet is let go or asked for
  // again at every look, or not once the rules change; if a seat by the same name is taken for
  // it; or if what is waiting is not listed with why, and when it is tried again.
  it("sources: registered; refused: kept, and tried again when the rules change", async () => {
    const r = rig({ ci: true }, { "source ci": refusal("not_allowed") }, ["ci", "cron"]);
    assert.equal(r.existing.source("team", "cron"), "pending", "not asked yet");
    assert.deepEqual(r.existing.registering()[0], {
      line: "team",
      kind: "seat",
      name: "ci",
      last_error: null,
      next_at: null,
    });
    await r.existing.reconcile();
    assert.deepEqual(r.asked, ["ci", "source ci", "source cron"]);
    assert.equal(r.existing.source("team", "cron"), null);
    assert.equal(r.existing.source("team", "ci"), "refused");
    assert.deepEqual([r.gone, r.retried], [[], []], "no seat's notice, nothing let go");
    assert.deepEqual(
      r.events.map((e) => [e.seat, e.reason]),
      [["ci", "not_allowed"]],
    );
    const at = new Date(1_000_000 + EXISTING_RETRY_FIRST_MS).toISOString();
    assert.deepEqual(r.existing.registering(), [
      { line: "team", kind: "source", name: "ci", last_error: "not_allowed", next_at: at },
    ]);
    await r.existing.reconcile();
    assert.equal(r.asked.length, 3, "not again so soon");
    delete r.answers["source ci"];
    r.changed("team");
    await r.existing.reconcile();
    assert.equal(r.existing.source("team", "ci"), null);
    assert.deepEqual(r.existing.registering(), []);
    r.leave();
    assert.equal(r.existing.source("team", "new"), null, "a line only here");
  });
});
