// The confirm page (cli/confirm-page.ts) of proposals a LAN hub made, as the hub gives them
// (proposal.show): who proposed it is named by their stable identifier (lan:<name>, 5.10, 5.11),
// never by the hub's own id for them; and a hand-over to the administrator's own device does not
// say the administrator's identity moves.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { confirmPage } from "../../src/cli/confirm-page.ts";
import { lanUser } from "../../src/hub/lan/accounts.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { type Channel, result, rig } from "./lan-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

/** The page of what `admin` submits, as the hub shows it to that device. */
async function pageOf(r: Rig, ch: Channel, kind: string, params: Record<string, unknown>) {
  const submitted = await r.submit(ch, r.members.admin, kind, params);
  const id = result(submitted)["proposal_id"] as string;
  const shown = await ch.ask("proposal.show", { proposal_id: id });
  const content = result(shown)["content"] as Record<string, unknown>;
  return { content, page: confirmPage(content, "en").join("\n") };
}

/** julian's id on the hub (users.id): what a page must never show. */
function internalId(r: Rig): string {
  const s = openLanStores(r.dir);
  try {
    return lanUser(s.control, "julian") as string;
  } finally {
    s.relay.close();
    s.control.close();
  }
}

describe("the confirm page of a LAN hub's proposals (5.10, 5.11)", () => {
  // Fails if a kind's content names its initiator by the hub's id for them rather than lan:<name>,
  // or the page shows that id as who proposed it.
  it("proposed by lan:julian, for each kind", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const hidden = internalId(r);
    assert.notEqual(hidden, "lan:julian");
    const kinds: [string, Record<string, unknown>][] = [
      ["device.revoke", { device: r.members.spare.device.id }],
      ["line.create", { name: "team", rules: '{"version": 1}' }],
      ["hub.handover", { device: r.members.other.device.id }],
    ];
    for (const [kind, params] of kinds) {
      const { content, page } = await pageOf(r, ch, kind, params);
      assert.equal((content["initiator"] as { user: string }).user, "lan:julian", kind);
      assert.match(page, /proposed by lan:julian, .*\n {2}on the device named:\n {2}│ "box"/, kind);
      assert.ok(!page.includes(hidden), `${kind}: the hub's id for julian not shown`);
    }
  });

  // Fails if a hand-over to julian's own device says the administrator's identity moves, or one to
  // maria's device does not.
  it("hub.handover: the identity moves only to another account", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const own = await pageOf(r, ch, "hub.handover", { device: r.members.spare.device.id });
    assert.match(own.page, /to a device of lan:julian.*\n {2}device name:\n {2}│ "spare"/);
    assert.doesNotMatch(own.page, /administrator's identity/);
    // One hand-over at a time: the first withdrawn before the second.
    const ownId = own.content["proposal_id"] as string;
    assert.equal(result(await r.decide(ch, r.members.admin, ownId, "reject"))["state"], "rejected");
    const other = await pageOf(r, ch, "hub.handover", { device: r.members.other.device.id });
    assert.match(other.page, /the administrator's identity goes to lan:maria/);
    assert.match(other.page, /until then it can be withdrawn/);
  });
});

describe("a user with no stable identifier (5.10)", () => {
  // Fails if a proposal is made for a user the hub has no stable identifier for: its content
  // would then name them by something else (the hub's own id for them). internal, nothing
  // recorded.
  it("internal; no proposal recorded", async (t) => {
    const r = await rig(t);
    const s = openLanStores(r.dir);
    t.after(() => {
      s.relay.close();
      s.control.close();
    });
    const julian = lanUser(s.control, "julian") as string;
    s.control.prepare("DELETE FROM user_ids WHERE user_id = ?").run(julian);
    const before = (s.control.prepare("SELECT count(*) AS n FROM proposals").get() as { n: number })
      .n;
    const ch = await r.connect(r.members.admin);
    const reply = await r.submit(ch, r.members.admin, "device.revoke", {
      device: r.members.spare.device.id,
    });
    assert.equal(reply["ok"], false);
    assert.equal((reply["error"] as { code: string }).code, "internal");
    const after = (s.control.prepare("SELECT count(*) AS n FROM proposals").get() as { n: number })
      .n;
    assert.equal(after, before, "no proposal recorded");
  });
});
