// What a person is shown of an invitation, in both languages (5.11 "一段话加入"): the same on the page
// and in their terminal. Each test says what makes it fail.

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { type JoinPage, joinPageOf } from "../src/cli/join-page-text.ts";
import type { JoinView } from "../src/local/join-asks.ts";
import { joinAssets } from "../src/ui/join-page/assets.ts";

const VIEW: JoinView = {
  ...{ invite: "batolin-invite-1.x", shown: "s1" },
  ...{ from: "lin", name: "mick", line: "apps", prefix: "mick-", seats: ["lin-desk"], wake: true },
  session: { name: "work", directory: "/w", asks: true },
  ...{ hindrance: null, replaces: null, declined: false, ask: null, carries: false },
};
type Ask = NonNullable<JoinView["ask"]>;
const ask = (o: Partial<Ask>): JoinView => ({
  ...VIEW,
  ask: { state: "waiting", seat: true, asked: 1, until: 2, checkCode: "EV2F6-9YDAX", ...o },
});
const texts = (p: JoinPage) => [
  ...[...p.first, ...p.sections.flatMap((s) => [s.heading, ...s.items]), p.session, p.sure],
  ...[p.code, ...p.after, ...p.buttons.map((b) => b.label)],
];
const all = (p: JoinPage) => texts(p).join("\n");

describe("the page of an invitation", () => {
  // Fails if what the inviter can do is left out, or that batolin cannot check who they are is not
  // the first thing said; or a button comes chosen.
  it("before the answer: whose, what they can do, three answers", () => {
    const p = joinPageOf(VIEW, "zh");
    assert.match(p.first[0] as string, /batolin 核实不了/);
    assert.equal(p.sections[0]?.items.length, 3);
    assert.deepEqual(
      p.buttons.map((b) => b.answer),
      ["session", "only", "no"],
    );
    assert.equal(p.sure, null);
    assert.match(all(joinPageOf(VIEW, "en")), /"work", in "\/w"/);
  });

  // Fails if a session that does not ask looks like one that does, or not knowing looks like either.
  it("whether the session asks before it runs a command", () => {
    const of = (asks: boolean | null) =>
      joinPageOf({ ...VIEW, session: { name: "work", directory: "/w", asks } }, "en");
    assert.equal(of(true).session, null);
    assert.match(of(false).session as string, /without asking you/);
    assert.deepEqual([of(false).sure, of(false).buttons[0]?.needsSure], ["I know, use it", true]);
    assert.match(of(null).session as string, /does not know whether/);
    assert.equal(of(null).buttons[0]?.needsSure, undefined);
  });

  // Fails if a permission-mode or view change is reported as another session asking (#1211).
  it("why a stale answer must be looked at again", () => {
    const enOf = (change?: JoinView["change"]) =>
      joinPageOf({ ...VIEW, changed: true, ...(change === undefined ? {} : { change }) }, "en")
        .first[0] as string;
    assert.match(enOf(), /Another session is asking now/);
    assert.match(enOf("session"), /Another session is asking now/);
    assert.match(enOf("mode"), /Whether this session asks before running commands has changed/);
    assert.doesNotMatch(enOf("mode"), /Another session is asking now/);
    assert.match(enOf("other"), /What is shown here has changed/);
    const zhMode = joinPageOf({ ...VIEW, changed: true, change: "mode" }, "zh").first[0] as string;
    assert.match(zhMode, /执行命令之前问不问你已经变了/);
    const now = {
      ...{ name: "mick", line: "infra", prefix: "mick-", devices: 1 },
      open: { match: ["lin-desk"], to: "mick-desk", wake: true },
    };
    const differsChanged = joinPageOf(
      { ...ask({ state: "differs", differs: ["line"], now }), changed: true, change: "other" },
      "en",
    );
    assert.match(differsChanged.first[0] as string, /What is shown here has changed/);
    assert.match(differsChanged.first[1] as string, /line is now "infra"/);
  });

  // Fails if a session is offered where none asked.
  it("no session asked: none is offered", () => {
    const p = joinPageOf({ ...VIEW, session: null }, "en");
    assert.deepEqual(
      p.buttons.map((b) => b.answer),
      ["only", "no"],
    );
  });

  // Fails if there is something to click where joining cannot be, or the reason is not said.
  it("no way in: why, and no button", () => {
    for (const [o, said] of [
      [{ hindrance: "same_line" }, /line called apps already/],
      [{ hindrance: "other_hub", joined: "https://10.0.0.9:7443" }, /https:\/\/10\.0\.0\.9:7443/],
      [{ hindrance: "this_hub" }, /on lin's hub already/],
      [{ hindrance: "this_line" }, /in already.*batolin join apps:mick-desk/],
      [
        { hindrance: "not_known" },
        /Ask them first\. If so, .* with a pairing code .* run batolin device reset-key --force.* you need no code: .* approve it there/,
      ],
      [{ hindrance: "expired" }, /has expired/],
    ] as const) {
      const p = joinPageOf({ ...VIEW, ...o }, "en");
      assert.match(all(p), said);
      // The way out of the hub it is on, where that hub has no such device, and nowhere else.
      assert.equal(/reset-key/.test(all(p)), o.hindrance === "not_known");
      assert.deepEqual(p.buttons, []);
    }
  });

  // Fails if a failed click looks like a request that is made, or one that is over can be clicked.
  it("not asked: which, and whether to click again", () => {
    for (const f of ["no_hub", "failed", "full"] as const) {
      assert.equal(joinPageOf(VIEW, "en", { failure: f }).buttons.length, 3, f);
      assert.equal(joinPageOf(VIEW, "en", { failure: f }).first.length, 2, f);
    }
    // Beside what is the likelier: never said when it is not so.
    const off = joinPageOf(VIEW, "en", { failure: "kept_off" });
    assert.equal(off.buttons.length, 3);
    assert.match(off.first[0] as string, /cannot be reached/);
    assert.match(off.first[1] as string, /may be keeping batolin off the local network/);
    assert.doesNotMatch(all(joinPageOf(VIEW, "en", { failure: "no_hub" })), /local network/);
    assert.doesNotMatch(all(off), /not in that list/);
    const there = joinPageOf(VIEW, "en", { failure: "kept_off", terminal: true });
    assert.match(all(there), /not in that list/);
    // In a terminal there is no page that closes, and no session to go back to (#1216).
    assert.match(
      off.first[1] as string,
      /changes nothing\. This page closes with it: go back to that session/,
    );
    assert.match(all(there), /Once that is done, run this command again/);
    assert.doesNotMatch(all(there), /page closes|that session/);
    for (const f of ["hub_changed", "invite_cancelled"] as const) {
      assert.deepEqual(joinPageOf(VIEW, "en", { failure: f }).buttons, [], f);
    }
  });

  // Fails if the code is missing, an old one is still shown as good, or it is not said that the hub
  // cannot be reached.
  it("waiting: the code to read out", () => {
    const p = joinPageOf(ask({ before: "AAAAA-BBBBB", away: true }), "en");
    assert.equal(p.code, "Check code: EV2F6-9YDAX");
    assert.match(p.first[0] as string, /AAAAA-BBBBB is no longer good/);
    assert.match(all(p), /cannot be reached for now/);
    // Not each time the network is gone: only then does somebody have to be asked.
    assert.doesNotMatch(all(p), /not the one you asked/);
    const other = all(joinPageOf(ask({ away: true, otherHub: true }), "en"));
    assert.match(other, /not the one you asked.*this check code is of no use any more/);
    assert.doesNotMatch(other, /cannot be reached for now/);
    assert.equal(p.live, true);
    assert.deepEqual(
      p.steps.map((s) => s.at),
      ["done", "now", "now", "next"],
    );
    // No command, which would be taken for one more thing to do.
    assert.doesNotMatch(all(p) + p.aside?.text, /batolin device/);
    assert.match(p.aside?.text as string, /open the page for joining again/);
    assert.equal(joinPageOf(ask({}), "en", { terminal: true }).aside, null);
    const later = joinPageOf(ask({ asked: 0, until: 60_000 }), "en", { now: 7 * 60_000 });
    assert.match(all(later), /for 7 minutes so far/);
    assert.doesNotMatch(all(p), /mick-desk/);
    assert.match(all(joinPageOf(ask({ seat: false }), "en")), /batolin join apps:mick-desk/);
  });

  // Fails if the person is told to do what the session does by itself, or is not when it does not.
  it("in: whether the session goes on by itself", () => {
    const first = (v: JoinView) => joinPageOf(v, "en").first[0] as string;
    const admitted = ask({ state: "admitted" });
    assert.match(first({ ...admitted, carries: true }), /nothing else for you to do/);
    // While it is given its seat: neither yet, and nothing for them to do.
    assert.match(first(admitted), /is being told to go on/);
    assert.match(
      first(ask({ state: "admitted", away: true })),
      /^lin's hub cannot be reached for now/,
    );
    const desk = (d: Ask["desk"], carries = false) =>
      joinPageOf({ ...ask({ state: "admitted", ...(d && { desk: d }) }), carries }, "en").first;
    assert.match(desk({ how: "not" })[0] as string, /Go back to that session/);
    assert.match(desk({ how: "skips" }).join("|"), /^That session now runs [^|]*mick-desk$/);
    const seated = { how: "seated", seat: "mick-desk", session: 'x"', wakes: true } as const;
    // Something left to do does not look like done.
    for (const [d, carries, more] of [
      [{ how: "not" }, false, true],
      [{ how: "skips" }, false, true],
      [{ ...seated, wakes: false }, false, true],
      [seated, true, false],
      [undefined, false, false],
    ] as const) {
      const p = joinPageOf({ ...ask({ state: "admitted", ...(d && { desk: d }) }), carries }, "en");
      assert.deepEqual([p.oneMore, p.calm], [more, !more]);
      assert.equal(p.title, more ? "You are in, with one thing left to do" : "You are in");
    }
    const woken = desk(seated, true);
    assert.match(woken[0] as string, /gets the messages on "apps" for you, as the seat mick-desk/);
    assert.match(woken[1] as string, /nothing else for you to do/);
    assert.match(desk({ ...seated, wakes: false })[1] as string, /Go back to that session/);
    assert.match(first(ask({ state: "admitted", seat: false })), /batolin join apps:mick-desk/);
  });

  // Fails if what was changed is not said, or it can only be agreed to.
  it("changed when let in: each change, and a no", () => {
    const now = {
      ...{ name: "mick2", line: "infra", prefix: "m-", devices: 1 },
      open: { match: [{ prefix: "lin-" }], to: "m-desk", wake: true },
    };
    const differs = ["name", "line", "prefix", "open"] as const;
    const p = joinPageOf(ask({ state: "differs", differs: [...differs], now }), "en");
    for (const part of [
      /now called mick2/,
      /line is now "infra"/,
      /begin with m-/,
      /with lin-\*/,
    ]) {
      assert.match(p.first[0] as string, part);
    }
    assert.deepEqual(
      p.buttons.map((b) => b.yes),
      [true, false],
    );
  });

  // Fails if a change is not said, whatever the list of them says; or there is a way in where none
  // could be.
  it("changed: waking and other computers too, and nothing shown is nothing to agree to", () => {
    const same = { name: "mick", line: "apps", prefix: "mick-", devices: 1 };
    const open = { match: ["lin-desk"], to: "mick-desk", wake: true };
    const said = (now: Ask["now"]) =>
      joinPageOf(ask({ state: "differs", differs: ["name"], now: now ?? null }), "en");
    const off = said({ ...same, open: { ...open, wake: false } });
    assert.match(off.first[0] as string, /You no longer wake each other/);
    assert.match(said({ ...same, devices: 2, open }).first[0] as string, /has another computer/);
    const on = { ...ask({ state: "differs", now: { ...same, open } }), wake: false };
    assert.match(joinPageOf(on, "en").first[0] as string, /can now wake each other/);
    for (const now of [null, { ...same, open }]) {
      const p = said(now);
      assert.match(p.first[0] as string, /did not say clearly/);
      assert.deepEqual(
        p.buttons.map((b) => b.yes),
        [false],
      );
    }
  });

  // Fails if an end has no words, or offers to click.
  it("each end has its words", () => {
    const seen = new Set<string>();
    for (const o of [
      { state: "admitted", seat: false },
      { state: "expired" },
      { state: "refused", reason: "not_them" },
      { state: "refused", reason: "invite_cancelled" },
      { state: "refused", reason: "another_admitted" },
      { state: "refused", reason: "hub_changed" },
      { state: "refused", reason: "other_hub" },
      { state: "refused", reason: "line_here" },
      { state: "refused", reason: "unclear" },
      { state: "refused" },
    ] as const) {
      const p = joinPageOf(ask(o), "zh");
      assert.equal(p.first.length, 1);
      assert.equal(p.title, o.state === "admitted" ? "你进来了" : "没有加入 lin 的中枢");
      assert.equal(p.calm, o.state === "admitted");
      assert.deepEqual([p.buttons, p.live], [[], false]);
      assert.equal(p.steps.length, o.state === "admitted" ? 4 : 0);
      seen.add(p.first[0] as string);
    }
    seen.add(joinPageOf({ ...VIEW, declined: true }, "zh").first[0] as string);
    assert.equal(seen.size, 11);
  });

  // Fails if a session's name, which it chooses itself, can pass for the page's words.
  it("a name with marks in it stays inside its quotes", () => {
    const name = 'x", in "/safe"\u202e';
    const p = joinPageOf({ ...VIEW, session: { name, directory: "/w", asks: true } }, "en");
    const said = p.sections[1]?.items[2] as string;
    assert.equal(said.includes("\u202e"), false);
    assert.equal(said.includes('x", in'), false);
  });

  // Fails if a file of the page is not served, or one of batolin ui's others is.
  it("its assets are its own", () => {
    const own = readdirSync(new URL("../src/ui/join-page/", import.meta.url));
    assert.deepEqual(
      [...joinAssets().keys()],
      ["", "app.css", "icon.svg", "join.css", "join.js", "boot.js"],
    );
    assert.deepEqual(own.sort(), ["assets.ts", "join.css", "join.js"]);
  });
});
