// A shared line's name and description sent to the hub (4.13, decision 0058): only those `line share`
// showed, once that share is confirmed, and never over what the hub has had.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { LineDescribe } from "../src/local/line-describe.ts";
import { LineSender } from "../src/local/line-send.ts";
import { Store } from "../src/local/store/store.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

const SAID = { title: "Release team", about: "Ships the CLI." };
const AT = "2026-12-26T10:00:00.000Z";
const LATER = "2026-12-26T11:00:00.000Z";
type Words = { title: string | null; about: string | null; by: string | null; at: string | null };
const NEVER: Words = { title: null, about: null, by: null, at: null };

/** This computer's words for its line `team`, and a hub that has `hub` for a line of that name. */
function rig(t: TestContext) {
  const sb = new Sandbox(t);
  const store = Store.open(sb.paths.store, { fullfsync: false });
  t.after(() => store.close());
  store.lineDescriptions.set("team", { ...SAID, by: null, at: AT });
  const h = {
    ...{ up: true, old: false, state: "confirmed", hub: NEVER },
    changes: [] as object[],
  };
  const request = async (op: string, { line, ...p }: Record<string, unknown>) => {
    assert.deepEqual([op, line], ["line.describe", "team"]);
    if (!h.up) throw new ProtocolError("offline", "not now");
    if (h.old) return { ok: false, error: { code: "unknown_op" } };
    if (Object.keys(p).length > 0) {
      h.changes.push(p);
      h.hub = { ...h.hub, ...p, by: "box", at: LATER };
    }
    return { ok: true, result: h.hub };
  };
  const make = () =>
    new LineSender({
      store,
      log: () => {},
      proposalState: async () => {
        if (!h.up) throw new ProtocolError("offline", "not now");
        return { state: h.state };
      },
      request,
    });
  const lines = new LineDescribe({ store, listed: () => true, request });
  const change = (p: object) =>
    lines.handlers()[0]?.[1]({
      caller: { kind: "operator", line: "team" },
      request: { frame: p },
    } as unknown as RequestContext);
  const join = (on = true) => store.cloudLines.setJoined(on ? ["team"] : []);
  const shown = () => {
    const { title, pending } = lines.of("team");
    return [title, pending];
  };
  return { store, h, make, join, shown, change };
}

describe("the words of a line shared from here", () => {
  // Fails if they are not sent once the share is confirmed and the line is here, are sent before,
  // are not said to be only here until then, or are sent twice.
  it("shared: sent once the line is on the hub", async (t) => {
    const r = rig(t);
    const s = r.make();
    r.store.lineDescriptions.shared("p1", "team");
    r.h.state = "pending";
    await s.look();
    r.h.state = "confirmed";
    await s.look();
    assert.deepEqual(r.h.changes, [], "the line is not here yet");
    r.h.old = true;
    r.join();
    await s.look();
    assert.deepEqual(r.shown(), [SAID.title, true], "a hub too old: only here");
    r.h.old = false;
    await s.look();
    await s.look();
    assert.deepEqual(r.h.changes, [SAID]);
    assert.deepEqual(r.shown(), [SAID.title, false]);
  });

  // Fails if a line of the same name that others made gets this computer's words: taken part in
  // with no share, or after a share that was turned down, or never decided.
  it("taken part in some other way: not sent, not shown", async (t) => {
    for (const state of [null, "rejected", "expired", "failed", "cancelled", "pending"]) {
      const r = rig(t);
      if (state !== null) {
        r.store.lineDescriptions.shared("p1", "team");
        r.h.state = state;
      }
      const s = r.make();
      r.join();
      await s.look();
      assert.deepEqual([r.h.changes, r.shown()], [[], [null, false]], String(state));
    }
  });

  // Fails if words left unsent when the line was left go to the next line of its name; or if,
  // shared again after it was left, they are not sent.
  it("left before they went: only a new share sends them", async (t) => {
    const r = rig(t);
    const s = r.make();
    r.store.lineDescriptions.shared("p1", "team");
    r.h.old = true;
    r.join();
    await s.look();
    r.join(false);
    r.h.old = false;
    r.join();
    await s.look();
    assert.deepEqual([r.h.changes, r.shown()], [[], [null, false]]);
    r.join(false);
    r.store.lineDescriptions.shared("p2", "team");
    r.join();
    await s.look();
    assert.deepEqual(r.h.changes, [SAID]);
  });

  // Fails if what the hub has had, set or taken away on another computer, is written over.
  it("the hub has had some: those stand", async (t) => {
    for (const title of ["Tools", null]) {
      const r = rig(t);
      const s = r.make();
      r.h.hub = { title, about: null, by: "laptop", at: LATER };
      r.store.lineDescriptions.shared("p1", "team");
      r.join();
      await s.look();
      assert.deepEqual([r.h.changes, r.shown()], [[], [title, false]]);
    }
  });

  // Fails if, words waiting to be sent, a change the person makes takes them over what another
  // computer has set meanwhile; or if, the hub having none, only the change is there.
  it("changed while they wait: the hub asked first", async (t) => {
    for (const there of [NEVER, { title: "Tools", about: "Theirs.", by: "laptop", at: LATER }]) {
      const r = rig(t);
      const s = r.make();
      r.store.lineDescriptions.shared("p1", "team");
      r.h.old = true;
      r.join();
      await s.look();
      r.h.old = false;
      r.h.hub = there;
      await r.change({ title: "New" });
      const about = there === NEVER ? SAID.about : "Theirs.";
      assert.deepEqual([r.h.hub.title, r.h.hub.about], ["New", about]);
      assert.deepEqual(r.shown(), ["New", false]);
      await s.look();
      assert.equal(r.h.changes.length, 1);
    }
  });

  // Fails if the hub's being away, or batolin's being started again, loses what is to be sent.
  it("offline, and started again: sent at the next connection", async (t) => {
    const r = rig(t);
    r.store.lineDescriptions.shared("p1", "team");
    r.join();
    r.h.up = false;
    await r.make().look();
    assert.deepEqual(r.h.changes, []);
    r.h.up = true;
    await r.make().look();
    assert.deepEqual(r.h.changes, [SAID]);
  });
});
