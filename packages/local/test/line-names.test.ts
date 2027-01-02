import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { CloudHandler } from "../src/cloud/cloud-link.ts";
import {
  byNamesHere,
  HUB_REQUESTS,
  type HubOp,
  type Incoming,
  LineNames,
  PROPOSALS,
} from "../src/cloud/line-names.ts";
import { FROZEN_OPS } from "../src/hub/device/server.ts";
import { CONTROL_OPS, DEVICE_PROPOSAL_KINDS } from "../src/local/cloud-proposals.ts";
import { Store } from "../src/local/store/store.ts";
import { Sandbox } from "./helpers.ts";

// A line with one name on this computer and another on its hub (0043): changed in one place, as a
// frame goes out or comes in. In use, on a real hub: hub/line-names-hub.test.ts.

const names = new LineNames(() => [{ here: "default", there: "home" }]);
const from = (f: object) => f as Incoming;

describe("a line's two names", () => {
  // Fails if a name goes out, or comes in, as it is on the other side; if a line with one name is
  // changed; or if anything a person wrote is.
  it("changed where a frame names a line, and nowhere else", () => {
    assert.deepEqual(
      names.out("name.register", { line: "default", kind: "seat", name: "default" }),
      {
        ...{ line: "home", kind: "seat", name: "default" },
      },
    );
    assert.deepEqual(names.out("name.register", { line: "team", name: "a" }), {
      line: "team",
      name: "a",
    });
    assert.deepEqual(names.out("sync.pull", { lines: ["team", "default"] }), {
      lines: ["team", "home"],
    });
    const envelope = { line: "default", body: "default", subject: "seat.default" };
    assert.deepEqual(names.out("msg.send", { envelope }), {
      envelope: { ...envelope, line: "home" },
    });
    assert.deepEqual(
      names.event(from({ event: "msg.deliver", envelope: { line: "home", body: "home" } })),
      {
        ...{ event: "msg.deliver", envelope: { line: "default", body: "home" } },
      },
    );
    assert.deepEqual(
      names.hello(
        from({ lines: ["home", "team"], notices: [{ line: "home", event: "line.removed" }] }),
      ),
      {
        ...{ lines: ["default", "team"], notices: [{ line: "default", event: "line.removed" }] },
      },
    );
    const invites = { sent: [{ line: "home" }], received: [], opening: [{ line: "team" }] };
    assert.deepEqual(names.reply("invite.list", from({ ok: true, result: invites })), {
      ...{ ok: true, result: { ...invites, sent: [{ line: "default" }] } },
    });
    const invitation = from({ ok: true, result: { id: "i", line: "home" } });
    assert.deepEqual(
      names.reply("admission.create", invitation),
      invitation,
      "for another computer",
    );
    const refused = from({ ok: false, error: { code: "not_joined", message: "home" } });
    assert.equal(names.reply("status.list", refused), refused);
  });

  // Fails if a proposal is signed with a name its hub does not know, or the content of one that came
  // in, which is what is signed, is changed.
  it("what is signed has the hub's name", () => {
    assert.deepEqual(names.proposal("line.create", { name: "default", rules: "default" }), {
      ...{ name: "home", rules: "default" },
    });
    assert.deepEqual(names.proposal("device.lines", { lines: ["default"], base: [] }), {
      lines: ["home"],
      base: [],
    });
    const shown = from({ ok: true, result: { content: { params: { line: "home" } } } });
    assert.equal(names.reply("proposal.show", shown), shown);
  });

  // Fails if a line of this computer's own that has the name another one has on the hub is taken for
  // that one; or if one the hub has by a name that is another's here is let in as it.
  it("never another line's: not sent, not let in", () => {
    assert.throws(
      () => names.out("msg.send", { envelope: { line: "home" } }),
      /home here is not the hub's/,
    );
    assert.throws(() => names.proposal("line.remove", { line: "home" }), /home here is not/);
    assert.equal(names.event(from({ event: "sync.changed", line: "default" })), null);
    // The relay's has to be answered: marked, for the inbox to refuse.
    const queued = {
      event: "msg.deliver",
      queue: { id: "q", seq: 1 },
      envelope: { line: "default" },
    };
    assert.deepEqual(names.event(from(queued)), { ...queued, line_not_here: true });
    assert.deepEqual(
      names.hello(from({ lines: ["default", "home"] })),
      { lines: ["default"] },
      "home's alone",
    );
    const taken: unknown[] = [];
    const refused: unknown[] = [];
    const handler: CloudHandler = { event: (f) => taken.push(f) > 0 };
    const h = byNamesHere(names, handler, (f) => refused.push(f["event"]));
    assert.equal(
      h.event?.(from({ event: "sync.changed", line: "default" })),
      true,
      "nobody else asked",
    );
    assert.deepEqual([taken, refused], [[], ["sync.changed"]]);
  });

  // Fails if a request a command may have forwarded, one that changes something on a hub, or a kind
  // of proposal is not in the table. (That one is sent at all, and is not, does not compile.)
  it("every request and proposal is listed", () => {
    for (const op of [...CONTROL_OPS, ...FROZEN_OPS]) assert.ok(op in HUB_REQUESTS, op);
    const nameless = [
      "device.revoke",
      "join_key.issue",
      "device.rejoin",
      "user.add",
      "user.reset",
      "user.remove",
      "hub.handover",
      "hub.rekey",
    ];
    for (const kind of DEVICE_PROPOSAL_KINDS) {
      assert.notEqual(kind in PROPOSALS, nameless.includes(kind), kind);
    }
    const op: HubOp = "sync.pull";
    assert.ok(op in HUB_REQUESTS);
  });

  // Fails if the names are another network's too, are gone with the process, or are given where
  // either is another line's.
  it("kept by network; refused where one is another line's", (t) => {
    const sb = new Sandbox(t);
    const path = join(sb.home, "local.db");
    let store = Store.open(path);
    const free = { taken: () => false, joined: () => false };
    store.hubSettings("").nameLine("lan:one", { here: "default", there: "home" }, free);
    assert.throws(
      () => store.hubSettings("").nameLine("lan:one", { here: "ops", there: "home" }, free),
      { code: "name_taken" },
    );
    assert.throws(
      () =>
        store
          .hubSettings("")
          .nameLine(
            "lan:one",
            { here: "ops", there: "team" },
            { ...free, taken: (l: string) => l === "team" },
          ),
      { code: "name_taken" },
    );
    assert.throws(
      () =>
        store
          .hubSettings("")
          .nameLine(
            "lan:one",
            { here: "ops", there: "other" },
            { ...free, joined: (l) => l === "ops" },
          ),
      { code: "not_allowed" },
    );
    store.close();
    store = Store.open(path);
    t.after(() => store.close());
    const its = store.hubSettings("");
    assert.deepEqual(its.lineNames("lan:one"), [{ here: "default", there: "home" }]);
    assert.deepEqual([its.lineNames("lan:two"), its.lineNames(null)], [[], []]);
    its.nameLine("lan:one", { here: "default", there: "default" }, free);
    assert.deepEqual(its.lineNames("lan:one"), [], "one name again");
  });
});
