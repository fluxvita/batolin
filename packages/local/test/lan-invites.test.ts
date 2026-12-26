import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { confirmPage } from "../src/cli/confirm-page.ts";
import { noticesText } from "../src/cli/notices.ts";
import { waitingInviteLine, waitingInvites } from "../src/cli/waiting-invites.ts";
import { parseNotice } from "../src/cloud/notices.ts";
import { LOOK_AGAIN_MS, WaitingInvites } from "../src/cloud/waiting-invites.ts";

// Invitations on a LAN hub (5.11 "邀请", decision 0053) on a person's computer: what they read
// before they confirm, the notices, and the ones that wait. The commands with a hub: e2e/invited.

const CREATED = Math.floor(Date.now() / 1000);
const page = (kind: string, params: object) =>
  confirmPage(
    {
      kind,
      proposal_id: "AbCdEfGhIjKlMnOpQrStUv",
      created: CREATED,
      exp: CREATED + 900,
      initiator: { user: "lan:bob", device: "d", device_name: "bob-laptop" },
      params,
    },
    "en",
  ).join("\n");

describe("the pages of an invitation", () => {
  const created = {
    ...{ line: "ops", prefix: "bob-", bind: "lan:bob", expires_in: 7 * 86_400 },
    ...{ bind_shown: "bob", has_device: true, replaces: null },
  };

  it("made: whom, their names, and that nothing is opened by it", () => {
    const text = page("invite.create", created);
    assert.match(text, /\n {2}invite lan:bob to the line "ops"\n/);
    assert.match(text, /names that begin with "bob-"\n/);
    assert.match(text, /their seats and yours still cannot write to each other$/);
    assert.doesNotMatch(text, /no device yet|takes the place/);
    const more = page("invite.create", {
      ...created,
      has_device: false,
      replaces: { prefix: "b-", created: CREATED - 86_400 },
    });
    assert.match(more, /\n {2}lan:bob has no device yet: they see the invitation once/);
    assert.match(
      more,
      /takes the place of the invitation you made at \d{4}-.* \(names with "b-"\)/,
    );
  });

  // Fails if whoever accepts is not told what they agree to for good.
  it("accepted: what the owner sees and may allow later, and which computer joins", () => {
    const params = {
      ...{ line: "ops", invite_id: "i", prefix: "bob-" },
      inviter: { user: "lan:alice", name: "alice" },
      joining: { device: "d", name: "bob-laptop" },
    };
    const text = page("invite.accept", params);
    assert.match(text, /accept the invitation of lan:alice to the line "ops"/);
    assert.match(text, /lan:alice sees your account's name, and your seats there with their state/);
    assert.match(text, /let such messages wake your sessions, WITHOUT ASKING YOU AGAIN\n/);
    assert.match(text, /leave at any time: batolin line leave ops\n/);
    assert.match(text, /this computer, "bob-laptop", takes part in the line/);
    const not = page("invite.accept", { ...params, joining: null });
    assert.match(not, /"bob-laptop" has a line "ops" of its own already, so it does NOT take part/);
    assert.doesNotMatch(not, /takes part in the line;/);
  });

  it("taken back; and nothing on a page passes for a line of batolin's", () => {
    const params = { line: "ops", invite_id: "i", user: "lan:bob" };
    assert.match(page("invite.revoke", params), /take back the invitation of lan:bob to the line/);
    const text = page("invite.create", { ...created, prefix: 'x"\n  confirmed', line: "a\nb" });
    assert.equal(text.split("\n").length, page("invite.create", created).split("\n").length);
  });
});

describe("the notices of invitations", () => {
  const frame = { seq: 3, at: CREATED, line: "ops", account: "lan:bob" };

  // Fails if they are shown with the warning for what was done to an account, or with none beside a
  // notice that needs it.
  it("say what happened, without the warning meant for others", () => {
    const say = (...events: string[]) =>
      noticesText(
        events.map((action) => ({ action, at: CREATED, line: "ops", account: "lan:bob" })),
        "the hub",
      );
    const waiting = say("invite.waiting");
    assert.match(waiting, /lan:bob invites you to the line ops: batolin invite accept ops, or/);
    assert.doesNotMatch(waiting, /if this was not you/);
    assert.match(say("invite.accepted"), /accepted your invitation to ops\. Their seats and yours/);
    assert.match(say("invite.declined"), /lan:bob declined your invitation to ops/);
    assert.match(say("invite.expired"), /batolin invite create ops --to bob\n/);
    assert.match(say("invite.waiting", "user.reset"), /if this was not you/);
  });

  it("taken only when they name a line and an account", () => {
    const ok = parseNotice({ event: "invite.waiting", ...frame, prefix: "bob-", expires: 1 });
    assert.deepEqual((ok as { invite?: object }).invite, { line: "ops", account: "lan:bob" });
    for (const over of [{ line: "a b" }, { account: "bob" }, { account: "lan:b\u001b[2J" }])
      assert.equal(typeof parseNotice({ event: "invite.waiting", ...frame, ...over }), "string");
  });
});

describe("the invitations that wait (local.status `invites`)", () => {
  const settle = () => new Promise((r) => setImmediate(r));
  function make() {
    let clock = 1_000_000;
    let reply: Record<string, unknown> = { ok: true, result: { sent: [], received: [] } };
    let asked = 0;
    const w = new WaitingInvites({
      request: async (op) => {
        assert.equal(op, "invite.list");
        asked++;
        return reply;
      },
      lan: () => true,
      log: () => {},
      now: () => clock,
    });
    const received = (...of: (object | null)[]) => {
      reply = { ok: true, result: { sent: [], received: of } };
    };
    return {
      w,
      received,
      asked: () => asked,
      later: (ms: number) => (clock += ms),
      refuse: () => (reply = { ok: false, error: { code: "unknown_op" } }),
    };
  }
  const invite = { line: "ops", inviter: "lan:alice", prefix: "bob-", expires: 1_060_000 };

  // Fails if one is still said to wait once it is over, or what is no name of a line gets into the
  // command a person is told to run.
  it("asked for when connected and on a change; kept offline; those over left out", async () => {
    const m = make();
    m.received(invite, { ...invite, line: "x; rm" }, null);
    m.w.state("connected");
    await settle();
    assert.deepEqual(m.w.list(), [invite]);
    m.w.state("offline");
    assert.deepEqual(m.w.list(), [invite], "the last ones known");
    assert.equal(m.w.event({ event: "invite.waiting" }), false, "the notice is still to be kept");
    assert.equal(m.w.event({ event: "proposals.changed" }), false);
    assert.equal(m.w.event({ event: "lines.changed" }), false);
    await settle();
    await settle();
    assert.equal(m.asked(), 3, "one after the one out");
    m.later(60_000);
    assert.deepEqual(m.w.list(), []);
  });

  // Fails if one taken back, which nobody is told of, is said to wait until the next connection.
  it("looked at a while later: asked for again, not each time", async () => {
    const m = make();
    m.received({ ...invite, expires: 9_000_000 });
    m.w.state("connected");
    await settle();
    m.received();
    m.w.list();
    m.later(LOOK_AGAIN_MS);
    m.w.list();
    assert.equal(m.asked(), 1);
    m.later(1);
    assert.equal(m.w.list().length, 1);
    await settle();
    assert.deepEqual([m.w.list(), m.asked()], [[], 2]);
    m.w.state("offline");
    m.later(LOOK_AGAIN_MS + 1);
    m.w.list();
    assert.equal(m.asked(), 2, "nobody to ask");
  });

  // Fails if those of the hub before it are still said to wait, on one that knows of none.
  it("a hub of an earlier batolin: none, also after another hub's", async () => {
    const m = make();
    m.received(invite);
    m.w.state("connected");
    await settle();
    assert.equal(m.w.list().length, 1);
    m.w.state("offline");
    m.refuse();
    m.w.state("connected");
    await settle();
    assert.deepEqual(m.w.list(), []);
  });

  it("a line of status for each, with both commands", () => {
    const line = waitingInviteLine({ ...invite, expires: Date.now() + 86_400_000 }, "en");
    assert.match(line, /^lan:alice invites you to the line ops, until \d{4}-\d\d-\d\d \d\d:\d\d: /);
    assert.match(
      line,
      /batolin invite accept ops \(it says what that means first\), or batolin invite decline ops$/,
    );
    assert.deepEqual(waitingInvites({}), [], "an earlier local process");
  });
});
