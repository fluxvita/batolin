import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { DeclaredHolds } from "../src/cloud/declared-holds.ts";

// The wildcard seats' prefixes held on the cloud (5.10 name.hold, 4.8): held for each wildcard
// seat of a line taken part in, with its max_names; the cloud's refusal kept for local.status
// and doctor; let go once gone from the configuration; nothing while the configuration is
// invalid; offline stops the run.

function make(o: {
  joined?: string[];
  wildcards?: { line: string; prefix: string; max_names: number }[] | null;
  held?: { line: string; prefix: string }[];
  answer?: (op: string, params: Record<string, unknown>) => Record<string, unknown>;
}) {
  const asked: [string, Record<string, unknown>][] = [];
  const held = [...(o.held ?? [])];
  let wildcards = o.wildcards === undefined ? [] : o.wildcards;
  const h = new DeclaredHolds({
    request: async (op, params) => {
      asked.push([op, params]);
      return o.answer?.(op, params) ?? { ok: true, result: {} };
    },
    joined: () => o.joined ?? ["team"],
    wildcards: () => wildcards,
    held: {
      all: () => [...held],
      add: (line, prefix) => {
        if (!held.some((x) => x.line === line && x.prefix === prefix)) held.push({ line, prefix });
      },
      remove: (line, prefix) => {
        const i = held.findIndex((x) => x.line === line && x.prefix === prefix);
        if (i >= 0) held.splice(i, 1);
      },
    },
    log: () => {},
  });
  return {
    h,
    asked,
    held,
    set: (w: typeof wildcards) => {
      wildcards = w;
    },
  };
}

const DEV = { line: "team", prefix: "dev", max_names: 8 };

describe("the prefixes held on the cloud (5.10 name.hold)", () => {
  // Fails if a wildcard seat of a line taken part in is not held with its max_names, one of a
  // line not taken part in is, it is held again for nothing, or a changed max_names is not.
  it("held, once; again when its max_names changes; not off the lines taken part in", async () => {
    const m = make({ wildcards: [DEV, { line: "solo", prefix: "qa", max_names: 2 }] });
    assert.deepEqual(m.h.state("team", "dev"), { hold: "pending", problem: null });
    await m.h.reconcile();
    assert.deepEqual(m.asked, [["name.hold", { line: "team", prefix: "dev", max_names: 8 }]]);
    assert.deepEqual(m.h.state("team", "dev"), { hold: "held", problem: null });
    assert.deepEqual(m.held, [{ line: "team", prefix: "dev" }]);
    await m.h.reconcile();
    assert.equal(m.asked.length, 1, "not again");
    m.set([{ ...DEV, max_names: 4 }]);
    await m.h.reconcile();
    assert.deepEqual(m.asked.at(-1), ["name.hold", { line: "team", prefix: "dev", max_names: 4 }]);
  });

  // Fails if the cloud's refusal is not kept with its code, one held before and since gone from
  // the configuration is not let go (or a line left asks the cloud), or anything is done while
  // the configuration is invalid.
  it("refused: its code; gone: let go; invalid: nothing", async () => {
    const refused = make({
      wildcards: [DEV],
      answer: () => ({ ok: false, error: { code: "name_taken", message: "x" } }),
    });
    await refused.h.reconcile();
    assert.deepEqual(refused.h.state("team", "dev"), { hold: "refused", problem: "name_taken" });
    assert.deepEqual(refused.held, [], "not recorded as held");
    const gone = make({
      wildcards: [],
      held: [
        { line: "team", prefix: "dev" },
        { line: "left", prefix: "qa" },
      ],
    });
    await gone.h.reconcile();
    assert.deepEqual(gone.asked, [["name.unhold", { line: "team", prefix: "dev" }]]);
    assert.deepEqual(gone.held, [], "the left line's forgotten without asking");
    const invalid = make({ wildcards: null, held: [{ line: "team", prefix: "dev" }] });
    await invalid.h.reconcile();
    assert.deepEqual(invalid.asked, []);
    assert.equal(invalid.held.length, 1);
  });

  // Fails if offline is taken for a refusal (it stays pending), the run goes on past it, or the
  // states stay known once the connection went.
  it("offline: pending, the run stops; the connection gone: not known", async () => {
    const m = make({
      wildcards: [DEV, { ...DEV, prefix: "qa" }],
      answer: () => {
        throw new ProtocolError("offline", "not connected");
      },
    });
    await m.h.reconcile();
    assert.equal(m.asked.length, 1, "stopped at the first");
    assert.deepEqual(m.h.state("team", "dev"), { hold: "pending", problem: null });
    const ok = make({ wildcards: [DEV] });
    await ok.h.reconcile();
    ok.h.offline();
    assert.deepEqual(ok.h.state("team", "dev"), { hold: "pending", problem: null });
  });
});
