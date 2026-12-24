import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { type LineRemoveOptions, lineRemoveHandlers } from "../src/local/line-remove-requests.ts";

// line.remove on a line on a hub (4.13, 4.14): in which order it leaves and clears, for whom.

const REMOVED = { line: "team", seats: [], sources: [], dropped: 0, moved_to: null, current: null };

function handler(over: Partial<LineRemoveOptions> = {}) {
  const did: string[] = [];
  const o: LineRemoveOptions = {
    removal: {
      isRemoving: () => false,
      remove: async () => {
        did.push("cleared");
        return REMOVED;
      },
    },
    keep: () => false,
    exists: () => true,
    joined: () => ({ view: "collaborator" }),
    currentLine: () => "default",
    preflight: () => void did.push("looked"),
    proposedFor: (p) => (p === "P" ? "team" : null),
    proposalState: async () => ({ state: "confirmed" }),
    gone: () => void did.push("gone"),
    leave: async () => void did.push("left"),
    contents: () => ({ seats: [], sources: [], queued: 0, declared: 0, rules_file: null }),
    ...over,
  };
  const [[, handle]] = lineRemoveHandlers(o) as [[string, (c: RequestContext) => unknown]];
  const remove = async (params: Record<string, unknown> = {}) => {
    const request = { frame: { line: "team", ...params } };
    try {
      await handle({ caller: { kind: "operator" }, request } as unknown as RequestContext);
      return "done";
    } catch (err) {
      assert.ok(err instanceof ProtocolError, String(err));
      return err.code;
    }
  };
  return { did, remove };
}

describe("line.remove of a shared line", () => {
  // Fails if a collaborator needs a proposal, or their computer is cleared before it has left.
  it("a collaborator: leaves, then clears", async () => {
    const h = handler();
    assert.equal(await h.remove(), "done");
    assert.deepEqual(h.did, ["looked", "left", "cleared"]);
  });

  // Fails if a leave that failed is followed by the clearing.
  it("not left: nothing cleared", async () => {
    const h = handler({
      leave: async () => {
        throw new ProtocolError("internal", "leaving.json cannot be read");
      },
    });
    assert.equal(await h.remove(), "internal");
    assert.ok(!h.did.includes("cleared"));
  });

  // Fails if the owner's is cleared when the hub cannot be asked, or says anything but confirmed;
  // or, when whose the line is is not known, without a proposal.
  it("an owner: only a confirmed removal", async () => {
    const owner = { joined: () => ({ view: "owner" as const }) };
    const ok = handler(owner);
    assert.equal(await ok.remove({ proposal_id: "P" }), "done");
    assert.deepEqual(ok.did, ["looked", "gone", "cleared"]);
    for (const state of ["pending", "rejected", "failed", "expired", "cancelled"]) {
      const h = handler({ ...owner, proposalState: async () => ({ state }) });
      assert.equal(await h.remove({ proposal_id: "P" }), "not_allowed", state);
      assert.deepEqual(h.did, ["looked"], state);
    }
    const offline = handler({
      ...owner,
      proposalState: async () => {
        throw new ProtocolError("offline", "the hub cannot be reached");
      },
    });
    assert.equal(await offline.remove({ proposal_id: "P" }), "offline");
    assert.deepEqual(offline.did, ["looked"]);
    for (const view of ["owner", null] as const) {
      const h = handler({ joined: () => ({ view }) });
      assert.equal(await h.remove(), "not_allowed", String(view));
      assert.deepEqual(h.did, ["looked"]);
    }
  });
});
