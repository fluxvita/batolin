// join.ask (4.14, 5.11 "一段话加入"): a session hands over an invitation and the person answers it on a
// page good for nothing else. The page's requests go over real HTTP; what waits for the hub is a
// stand-in (admission-wait.test.ts has the real one). Each test says what makes it fail.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import type { Ask } from "../src/cloud/admission-wait.ts";
import { LanJoinError } from "../src/cloud/lan-join.ts";
import {
  ASKED_LATELY_MS,
  type AskingSession,
  JoinAsks,
  type JoinAsksOptions,
  type JoinView,
  LINE_WAIT_MS,
  PAGE_AGAIN_MS,
  PAGE_CLOSED_MS,
  PAGE_IDLE_MS,
  PAGE_WAIT_MS,
} from "../src/local/join-asks.ts";
import type { LinePlace } from "../src/local/join-desk.ts";
import {
  ADMISSION_PAGE_MS,
  type Invitation,
  readInvite,
  writeInvite,
} from "../src/protocol/admission.ts";
import { CHANGES, INBOX, READ_ONLY } from "../src/ui/server.ts";

const T0 = 1_800_000_000_000;
const invitation = (n = 1, o: Partial<Invitation> = {}): Invitation => ({
  id: Buffer.alloc(16, n).toString("base64url"),
  origin: "https://192.168.1.5:7443",
  fingerprint: Buffer.alloc(32, 3).toString("base64url"),
  from: "lin",
  name: "mick",
  line: "apps",
  prefix: "mick-",
  open: { match: ["lin-desk"], to: "mick-desk", wake: true },
  expires: T0 + 20 * 3600_000,
  ...o,
});
const OTHER = { match: ["eve"], to: "e-desk", wake: false };
const text = (n = 1, o: Partial<Invitation> = {}) => writeInvite(invitation(n, o));
const SESSION: AskingSession = { key: "claude s1", name: "work", directory: "/w", asks: true };

interface Said {
  ok: boolean;
  page: JoinView & { ask: NonNullable<JoinView["ask"]>; session: AskingSession };
  error: { code: string; reason?: string };
}

function rig(t: TestContext, o: Partial<JoinAsksOptions> = {}) {
  let now = T0;
  const due: { at: number; fn: () => void }[] = [];
  const opened: string[] = [];
  let removed = 0;
  const agreed: { invite: string; seat: boolean; session: string | null }[] = [];
  const again: boolean[] = [];
  let ask: Ask | null = null;
  let fails: Error | null = null;
  const asks = new JoinAsks({
    wait: {
      current: () => ask,
      agree: async (invite, { seat, session }) => {
        if (fails !== null) throw fails;
        agreed.push({ invite, seat, session });
        const i = readInvite(invite);
        const mine: Ask = {
          ...{ state: "waiting", invitation: i, seat, session, asked: now, until: i.expires },
          checkCode: "EV2F6-9YDAX",
        };
        ask = mine;
        return mine;
      },
      carried: () => {
        if (ask !== null) ask = { ...ask, carried: true };
      },
      answer: async (yes) => {
        again.push(yes);
        if (ask !== null) ask = { ...ask, state: yes ? "admitted" : "declined" };
        return ask;
      },
    },
    lines: () => ["default"],
    takesPart: () => false,
    place: () => "here",
    registered: () => null,
    knownNotBy: () => null,
    deviceName: () => "bogon",
    assets: () => new Map(),
    render: (view) => view,
    open: async (url) => {
      opened.push(url);
      return () => {
        removed++;
      };
    },
    log: () => {},
    now: () => now,
    timers: {
      setTimeout: (fn, ms) => {
        const one = { at: now + ms, fn };
        due.push(one);
        return one;
      },
      clearTimeout: (h) => {
        const i = due.indexOf(h as (typeof due)[number]);
        if (i >= 0) due.splice(i, 1);
      },
    },
    ...o,
  });
  t.after(() => asks.close());
  return {
    ...{ asks, opened, agreed, again },
    removed: () => removed,
    /** In the person's terminal: looked at, then answered. */
    answer: (invite: string, answer: string) =>
      asks.answer(invite, answer, { sure: false, shown: asks.look(invite).shown }),
    fail: (e: Error | null) => {
      fails = e;
    },
    set: (a: Partial<Ask>) => {
      if (ask !== null) ask = { ...ask, ...a };
    },
    pass(ms: number) {
      const end = now + ms;
      for (;;) {
        due.sort((a, b) => a.at - b.at);
        const next = due[0];
        if (next === undefined || next.at > end) break;
        due.shift();
        now = next.at;
        next.fn();
      }
      now = end;
    },
    /** The person's browser on the page last opened. */
    async browser() {
      const url = new URL(opened.at(-1) as string);
      const base = `${url.origin}${url.pathname}`;
      const post = async (name: string, value: unknown, headers: Record<string, string> = {}) => {
        const r = await fetch(`${base}${name}`, {
          ...{ method: "POST", body: JSON.stringify(value) },
          headers: { origin: url.origin, ...headers },
        });
        return { status: r.status, body: (await r.json()) as Record<string, unknown> };
      };
      const token = url.hash.slice("#token=".length);
      const { credential } = (await post("session", { token })).body;
      let shown: string | undefined;
      // As the page does: what it shows is given back with the answer.
      const first = await post("api", { op: "look" }, { authorization: `Bearer ${credential}` });
      shown = (first.body as unknown as Said).page.shown;
      return async (value: object) => {
        const r = await post("api", { shown, ...value }, { authorization: `Bearer ${credential}` });
        const said = r.body as unknown as Said;
        shown = said.page?.shown ?? shown;
        return { status: r.status, ...said };
      };
    },
  };
}

describe("a session asks", () => {
  // Fails if the session is told where the page is, or the check code: it could answer for the
  // person, or give the code to somebody who asks it.
  it("the page's address and the check code are not the session's", async (t) => {
    const r = rig(t);
    const first = await r.asks.ask(text(), SESSION);
    assert.deepEqual(first, {
      ...{ state: "asked", name: "mick", line: "apps", expires: invitation().expires },
      ...{ seat: null, page: false },
    });
    const page = await r.browser();
    await page({ op: "look" });
    assert.equal((await r.asks.ask(text(), SESSION)).page, true);
    const joined = await page({ op: "answer", answer: "session" });
    assert.equal(joined.page.ask.checkCode, "EV2F6-9YDAX");
    r.set({ state: "refused" });
    // The hub did not say why: said as that, not left out.
    assert.equal((await r.asks.ask(text(), SESSION)).reason, null);
    for (const state of ["waiting", "differs", "admitted", "refused", "expired"] as const) {
      r.set({ state });
      const said = JSON.stringify(await r.asks.ask(text(), SESSION));
      for (const secret of ["EV2F6", "127.0.0.1", "token", r.opened[0] as string]) {
        assert.equal(said.includes(secret), false, `${state}: ${secret}`);
      }
    }
  });

  // Fails if the same asked again opens another page while the first is open, or a session gets
  // one more often than every 5 minutes, by another invitation or as another session.
  it("one page; again after 5 minutes at the earliest", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    await r.asks.ask(text(), SESSION);
    assert.equal(r.opened.length, 1);
    await assert.rejects(r.asks.ask(text(2), SESSION), { code: "limit_reached" });
    await assert.rejects(r.asks.ask(text(2), { ...SESSION, key: "claude s2" }), {
      code: "limit_reached",
    });
    r.pass(ADMISSION_PAGE_MS);
    await r.asks.ask(text(2), SESSION);
    assert.equal(r.opened.length, 2);
  });

  // Fails if a page nobody came to within a minute still counts as open: the session would wait and
  // not send its person to a terminal.
  it("no browser, or nobody came: the session is told", async (t) => {
    const none = rig(t, { open: async () => null });
    assert.equal((await none.asks.ask(text(), SESSION)).page, false);
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    r.pass(PAGE_WAIT_MS);
    const later = r.asks.ask(text(), SESSION);
    await assert.rejects(later, { code: "limit_reached" });
    // From the person's terminal it is answered at any time, and opens nothing.
    assert.equal((await r.asks.ask(text(), "person")).state, "asked");
    assert.equal(r.opened.length, 1);
  });

  // Fails if a session that is not known is offered on the page as if it were, or takes the place of
  // the one before unseen.
  it("not known which session: none is offered", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    r.pass(ADMISSION_PAGE_MS);
    await r.asks.ask(text(), null);
    const page = await r.browser();
    assert.equal((await page({ op: "look" })).page.session, null);
    assert.equal((await page({ op: "answer", answer: "session" })).ok, false);
    assert.deepEqual(r.agreed, []);
  });

  // Fails if a text that is no invitation gets a page, or its words come back.
  it("no invitation: refused, its text not repeated", async (t) => {
    const r = rig(t);
    for (const bad of [1, "", "batolin-invite-1.x", `${text()}x`]) {
      await assert.rejects(r.asks.ask(bad, SESSION), (e: { code: string; message: string }) => {
        return e.code === "bad_request" && !e.message.includes("batolin-invite");
      });
    }
    assert.deepEqual(r.opened, []);
  });
});

describe("the page", () => {
  // Fails if the page can do anything of batolin ui's, or answer for another invitation.
  it("its own request and nothing else", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    const page = await r.browser();
    for (const op of [...READ_ONLY, ...CHANGES, ...INBOX, "join.ask", "toString"]) {
      const got = await page({ op, params: {}, invite: text(2) });
      assert.deepEqual([got.status, got.error?.code], [403, "not_listed"], op);
    }
    await page({ op: "answer", answer: "only", invite: text(2) });
    assert.deepEqual(r.agreed, [{ invite: text(), seat: false, session: SESSION.key }]);
  });

  // Fails if looking does anything, or anything but an answer there is counts as yes.
  it("nothing is asked of the hub until an answer", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    const page = await r.browser();
    const seen = await page({ op: "look" });
    const { shown, ...rest } = seen.page;
    assert.equal(typeof shown, "string");
    assert.deepEqual(rest, {
      invite: text(),
      ...{ from: "lin", name: "mick", line: "apps", prefix: "mick-", seats: ["lin-desk"] },
      ...{ wake: true, session: { name: "work", directory: "/w", asks: true } },
      ...{ hindrance: null, replaces: null, declined: false, ask: null, carries: false },
    });
    for (const answer of [undefined, "", "yes", true, ["session"]]) {
      assert.equal((await page({ op: "answer", answer })).ok, false);
    }
    assert.deepEqual(r.agreed, []);
  });

  // Fails if a session known not to ask takes the seat without the person saying they know; or if
  // one of which it is not known is taken for one that asks.
  it("a session that runs commands without asking: only when they say so", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), { ...SESSION, asks: false });
    const page = await r.browser();
    assert.equal((await page({ op: "answer", answer: "session" })).error.code, "not_allowed");
    assert.equal((await page({ op: "answer", answer: "session", sure: 1 })).ok, false);
    assert.deepEqual(r.agreed, []);
    assert.equal((await page({ op: "answer", answer: "session", sure: true })).ok, true);
    const other = rig(t);
    await other.asks.ask(text(), { ...SESSION, asks: null });
    assert.equal((await (await other.browser())({ op: "look" })).page.session.asks, null);
  });

  // Fails if no is told to the hub, or forgotten when the session asks again.
  it("no: the hub hears nothing, the session does", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    const page = await r.browser();
    assert.equal((await page({ op: "answer", answer: "no" })).page.declined, true);
    assert.deepEqual(r.agreed, []);
    r.pass(ADMISSION_PAGE_MS);
    assert.equal((await r.asks.ask(text(), SESSION)).state, "declined");
    assert.equal(r.opened.length, 1);
    // The person may change their mind, in their terminal.
    assert.notEqual((await r.answer(text(), "only")).ask, null);
    assert.equal((await r.asks.ask(text(), SESSION)).state, "waiting");
  });

  // Fails if the page gives a way in where there is none, or hides that another request is given up.
  it("what stands in the way, and what is given up, is said first", async (t) => {
    for (const [o, hindrance] of [
      [{ registered: () => ({ origin: "https://10.0.0.9:7443", fingerprint: "x" }) }, "other_hub"],
      [
        {
          registered: () => ({
            origin: "https://10.0.0.9:7443",
            fingerprint: invitation().fingerprint,
          }),
        },
        "this_hub",
      ],
      [
        {
          takesPart: (line: string) => line === "apps",
          registered: () => ({ origin: "x", fingerprint: invitation().fingerprint }),
        },
        "this_line",
      ],
      // The hub this computer holds to has no such device: its own word.
      [
        {
          takesPart: (line: string) => line === "apps",
          registered: () => ({ origin: "x", fingerprint: invitation().fingerprint }),
          knownNotBy: () => invitation().fingerprint,
        },
        "not_known",
      ],
      // Another hub's invitation, at the very address of this one's: never the way out, though
      // this computer's own hub has no such device either.
      [
        {
          registered: () => ({ origin: "https://10.0.0.9:7443", fingerprint: "x" }),
          knownNotBy: () => "x",
        },
        "other_hub",
      ],
      // Said by a hub this computer has left since.
      [
        {
          registered: () => ({ origin: "x", fingerprint: invitation().fingerprint }),
          knownNotBy: () => "x",
        },
        "this_hub",
      ],
      [{ lines: () => ["apps"] }, "same_line"],
    ] as const) {
      const r = rig(t, o);
      await r.asks.ask(text(), SESSION);
      const page = await r.browser();
      const { page: result } = await page({ op: "look" });
      assert.equal(result.hindrance, hindrance);
      const at = hindrance === "other_hub" ? "https://10.0.0.9:7443" : undefined;
      assert.equal(result.joined, at);
      const got = await page({ op: "answer", answer: "session" });
      assert.deepEqual([got.error.code, got.error.reason], ["not_allowed", hindrance]);
      assert.deepEqual(r.agreed, []);
    }
    const r = rig(t);
    await r.answer(text(2, { from: "eve", line: "other" }), "only");
    await r.asks.ask(text(), SESSION);
    const seen = await (await r.browser())({ op: "look" });
    assert.deepEqual(seen.page.replaces, { from: "eve", line: "other" });
  });

  // Fails if what a hub says reaches the page, or the person is not told which it is.
  it("a request that cannot be made: which, not the hub's words", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    const page = await r.browser();
    for (const [code, reason] of [
      ["hub_changed", "hub_changed"],
      ["temporarily_unavailable", "full"],
      ["invalid_grant", "invite_cancelled"],
      ["unavailable", "no_hub"],
      ["kept_off", "kept_off"],
      ["server_error", "failed"],
    ] as const) {
      r.fail(new LanJoinError({ code, message: "<b>click here</b>" }));
      const got = await page({ op: "answer", answer: "session" });
      assert.deepEqual(got.error, { code: "not_allowed", reason }, code);
    }
    r.fail(null);
    assert.equal((await page({ op: "answer", answer: "session" })).ok, true);
  });

  // Fails if what the owner changed is taken without the person, or shown to the session.
  it("changed by the owner: asked again on the same page", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    const page = await r.browser();
    assert.equal((await page({ op: "again", yes: true })).page.ask, null);
    await page({ op: "answer", answer: "session" });
    r.set({ state: "differs", differs: ["line"] });
    assert.equal((await r.asks.ask(text(), SESSION)).state, "waiting");
    assert.equal((await page({ op: "again" })).ok, false);
    assert.deepEqual(r.again, []);
    assert.equal((await page({ op: "again", yes: true })).page.ask.state, "admitted");
    assert.deepEqual(r.again, [true]);
  });

  // Fails if a yes given to one session, read in a terminal and answered later, counts for another
  // that asked meanwhile; or an answer to what the owner changed counts for another change.
  it("an answer is to what was shown", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    const read = r.asks.look(text());
    r.pass(ADMISSION_PAGE_MS);
    await r.asks.ask(text(), { ...SESSION, key: "claude s2" });
    // Even one that looks the same: it is another session.
    const got = await r.asks.answer(text(), "session", { sure: false, shown: read.shown });
    assert.deepEqual([got.changed, got.change, got.ask, r.agreed], [true, "session", null, []]);
    await assert.rejects(r.asks.answer(text(), "only", { sure: false, shown: undefined }), {
      code: "bad_request",
    });
    await r.asks.answer(text(), "session", { sure: false, shown: got.shown });
    assert.equal(r.agreed[0]?.session, "claude s2");
    const now = { name: "mick", line: "infra", prefix: "mick-", devices: 1 };
    const { open } = invitation();
    r.set({ state: "differs", differs: ["line"], now: { ...now, open } });
    const first = r.asks.look(text());
    r.set({ now: { ...now, line: "third", open } });
    const moved = await r.asks.again(text(), true, first.shown);
    assert.deepEqual([moved.changed, moved.change], [true, "other"]);
    assert.deepEqual(r.again, []);
  });

  // Fails if the page keeps the permission mode from when it opened, or reports a mode change as
  // another session asking (#1211).
  it("the asking session changes its permission mode: shown live, stale answer refused as mode", async (t) => {
    let currentAsks: boolean | null = null;
    const r = rig(t, { asks: () => currentAsks });
    await r.asks.ask(text(), { ...SESSION, asks: null });
    const page = await r.browser();
    const initial = await page({ op: "look" });
    assert.equal(initial.page.session.asks, null);

    // Switches from unknown to skipping without asking: look() shows it at once.
    currentAsks = false;
    assert.equal((await page({ op: "look" })).page.session.asks, false);

    // Answering from the stale unknown view is refused with change: "mode" and does not agree.
    const stale = await r.asks.answer(text(), "session", {
      sure: false,
      shown: initial.page.shown,
    });
    assert.deepEqual(
      [stale.changed, stale.change, stale.session?.asks, stale.ask, r.agreed],
      [true, "mode", false, null, []],
    );

    // Even with the fresh shown token, skipping requires explicit confirmation.
    await assert.rejects(r.asks.answer(text(), "session", { sure: false, shown: stale.shown }), {
      code: "not_allowed",
    });

    // Toggling to true and back to false is reflected live as well.
    currentAsks = true;
    const asksNow = r.asks.look(text());
    assert.equal(asksNow.session?.asks, true);
    const staleTrue = await r.asks.answer(text(), "session", {
      sure: true,
      shown: stale.shown,
    });
    assert.deepEqual([staleTrue.changed, staleTrue.change], [true, "mode"]);

    currentAsks = false;
    const backToSkip = r.asks.look(text());
    assert.equal(backToSkip.session?.asks, false);
    const done = await r.asks.answer(text(), "session", {
      sure: true,
      shown: backToSkip.shown,
    });
    assert.equal(done.ask?.state, "waiting");
    assert.equal(r.agreed.length, 1);

    // Once agreed to and in `differs`, the page no longer shows the mode, so a mode change must
    // not invalidate `again()`.
    const now = { name: "mick", line: "infra", prefix: "mick-", devices: 1 };
    r.set({ state: "differs", differs: ["line"], now: { ...now, open: invitation().open } });
    const differs = r.asks.look(text());
    currentAsks = true;
    const confirmed = await r.asks.again(text(), true, differs.shown);
    assert.deepEqual(
      [confirmed.changed, confirmed.ask?.state, r.again],
      [undefined, "admitted", [true]],
    );
  });

  // Fails if a text with the same id and other words takes the place of what was agreed to: a change
  // of the owner's would then look like none.
  it("the same id with other words: what was agreed to is shown", async (t) => {
    const r = rig(t);
    await r.answer(text(), "only");
    const view = r.asks.look(text(1, { from: "eve", line: "infra", prefix: "e-", open: OTHER }));
    assert.deepEqual([view.from, view.line, view.prefix], ["lin", "apps", "mick-"]);
    assert.deepEqual(view.seats, ["lin-desk"]);
  });

  // Fails if the person is sent back to read again for what they do not answer to.
  it("the hub away for a moment is not another thing to answer", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    await r.answer(text(), "only");
    const { shown } = r.asks.look(text());
    r.set({ away: true });
    r.pass(60_000);
    assert.equal(r.asks.look(text()).shown, shown);
  });

  // Fails if a session that asks how things stand brings up a page each time; or the page comes up
  // while it is open, for another session, or more than once a minute.
  it("closed and wanted again: only when it is asked for", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    const page = await r.browser();
    await page({ op: "answer", answer: "only" });
    assert.equal((await r.asks.ask(text(), SESSION, true)).page, false);
    assert.equal(r.opened.length, 1);
    await page({ op: "closed" });
    await r.asks.ask(text(), SESSION);
    assert.equal(r.opened.length, 1);
    const other = { ...SESSION, key: "claude s2" };
    assert.equal((await r.asks.ask(text(), other, true)).page, false);
    assert.equal((await r.asks.ask(text(), null, true)).page, false);
    assert.equal(r.opened.length, 1);
    assert.equal((await r.asks.ask(text(), SESSION, true)).page, true);
    assert.equal(r.opened.length, 2);
    const again = await r.browser();
    assert.equal((await again({ op: "look" })).page.ask.checkCode, "EV2F6-9YDAX");
    await again({ op: "closed" });
    assert.equal((await r.asks.ask(text(), SESSION, true)).page, false);
    assert.equal(r.opened.length, 2);
    r.pass(PAGE_AGAIN_MS);
    await r.asks.ask(text(), SESSION, true);
    assert.equal(r.opened.length, 3);
    // Nobody said that it was closed: known by its not being looked at.
    await (await r.browser())({ op: "look" });
    r.pass(PAGE_CLOSED_MS);
    await r.asks.ask(text(), SESSION, true);
    assert.equal(r.opened.length, 4);
  });

  // Fails if the person is sent back to a session that knows already, or is not to one that does not.
  it("let in: whether the session knows", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    await r.answer(text(), "session");
    r.set({ state: "admitted" });
    r.pass(ASKED_LATELY_MS - 1);
    assert.equal(r.asks.look(text()).carries, true);
    r.pass(1);
    assert.equal(r.asks.look(text()).carries, false);
    r.asks.heard(await r.asks.ask(text(), { ...SESSION, key: "claude s2" }));
    assert.equal(r.asks.look(text()).carries, false);
    // Asked, but the answer did not get to it.
    await r.asks.ask(text(), SESSION);
    r.pass(3600_000);
    assert.equal(r.asks.look(text()).carries, false);
    r.asks.heard(await r.asks.ask(text(), SESSION));
    r.pass(3600_000);
    assert.equal(r.asks.look(text()).carries, true);
  });

  // Fails if a session is told that it can take the seat, or taken to know, before the line it was
  // let in to is here (#1219); or if the line is not the one agreed to the second time.
  it("let in: the line not here yet", async (t) => {
    let place: LinePlace = "coming";
    const asked: string[] = [];
    const r = rig(t, {
      place: (line) => {
        asked.push(line);
        return place;
      },
    });
    await r.asks.ask(text(), SESSION);
    await r.answer(text(), "session");
    assert.equal((await r.asks.ask(text(), SESSION)).place, undefined);
    r.set({ state: "admitted", now: { line: "infra" } as NonNullable<Ask["now"]> });
    for (const p of ["coming", "off", "here"] as const) {
      place = p;
      const reply = await r.asks.ask(text(), SESSION);
      assert.deepEqual([reply.state, reply.seat, reply.place], ["admitted", true, p]);
      r.asks.heard(reply);
      r.pass(ASKED_LATELY_MS);
      assert.equal(r.asks.look(text()).carries, p === "here", p);
    }
    assert.deepEqual([...new Set(asked)], ["infra"]);
    assert.equal((await r.asks.ask(text(), { ...SESSION, key: "claude s2" })).place, undefined);
  });

  // Fails if the page goes on saying that the session is being told, while the hub is out of reach;
  // or says so of one that has just been let in, or that is all done (#1219).
  it("let in, and the line does not come: the person is told that too", async (t) => {
    let place: LinePlace = "coming";
    const r = rig(t, { place: () => place });
    const away = () => {
      const { ask, carries } = r.asks.look(text());
      return [ask?.away === true, carries];
    };
    await r.asks.ask(text(), SESSION);
    await r.answer(text(), "session");
    r.set({ state: "admitted", ended: T0 });
    r.pass(LINE_WAIT_MS - 1);
    assert.deepEqual(away(), [false, false]);
    r.pass(1);
    await r.asks.ask(text(), SESSION);
    assert.deepEqual(away(), [true, false], "though its command asks");
    for (const p of ["here", "off"] as const) {
      place = p;
      assert.equal(away()[0], false, p);
    }
    place = "coming";
    r.set({ desk: { how: "not" } });
    assert.equal(away()[0], false);
  });

  // Fails if any session that runs the same command is told that it may take the seat.
  it("the seat: only the session that the person said yes to", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    await r.answer(text(), "session");
    for (const state of ["waiting", "admitted"] as const) {
      r.set({ state });
      assert.equal((await r.asks.ask(text(), SESSION)).seat, true);
      assert.equal((await r.asks.ask(text(), { ...SESSION, key: "claude s2" })).seat, false);
      assert.equal((await r.asks.ask(text(), null)).seat, false);
    }
  });

  // Fails if the server of a page that was closed goes on listening, or one looked at is closed.
  it("open while it is looked at, gone after", async (t) => {
    const r = rig(t);
    await r.asks.ask(text(), SESSION);
    const page = await r.browser();
    for (let i = 0; i < 4; i++) {
      r.pass(PAGE_IDLE_MS / 2);
      assert.equal((await page({ op: "look" })).ok, true);
    }
    r.pass(PAGE_IDLE_MS + PAGE_WAIT_MS);
    await new Promise((done) => setImmediate(done));
    await assert.rejects(page({ op: "look" }));
  });
});
