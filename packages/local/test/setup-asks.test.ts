// setup.ask (4.13 "装好以后的一页", decision record 0067): a session has its person asked, on a page
// good for nothing else. The page's requests go over real HTTP; config.json's writer is a stand-in
// here (setup-helper.test.ts has the real one). Each test says what makes it fail.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import {
  SETUP_AGAIN_MS,
  SETUP_ASK_MS,
  SETUP_EARLY_MS,
  SETUP_TOUCH_MS,
  SetupAsks,
  type SetupAsksOptions,
  type SetupSession,
  type SetupView,
} from "../src/local/setup-asks.ts";
import { type PasskeyAnswer, readPasskey, SETUP_PASSKEY } from "../src/local/setup-passkey.ts";
import type { RunEvent } from "../src/local/store/store.ts";
import { SETUP_ANSWERS } from "../src/setup-answers.ts";
import { CHANGES, INBOX, READ_ONLY } from "../src/ui/server.ts";
import { authenticator } from "./authenticator.ts";

const T0 = 1_800_000_000_000;

function rig(t: TestContext, o: Partial<SetupAsksOptions> = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-setup-")));
  const world = { now: T0, line: "default", config: "a", events: [] as RunEvent[] };
  const opened: string[] = [];
  const declared: unknown[] = [];
  const allowed: string[] = [];
  const session = (n = 1): SetupSession => ({
    ...{ key: `claude-code s${n}`, asked_by: { session_id: `s${n}` }, host: "claude-code" },
    ...{ name: `work ${n}`, directory: home, account: null },
  });
  const options: SetupAsksOptions = {
    home,
    lineOf: () => world.line,
    others: () => false,
    trusted: () => true,
    hasHelper: () => false,
    accountDir: (account) => account ?? "/claude",
    // Of the helper alone, but where a test says otherwise.
    allows: () => true,
    allow: async (dir, before) => {
      before([`${dir}/settings.json`]);
      allowed.push(dir);
      return null;
    },
    declare: (seat, sha256) => {
      if (sha256 !== undefined) declared.push(seat);
      return { sha256: `${world.config} ${seat.line}` };
    },
    append: (e) => void world.events.push(e),
    assets: () => new Map([["", { type: "text/html", body: Buffer.from("page") }]]),
    render: (view) => view,
    open: async (url) => {
      opened.push(url);
      return () => {};
    },
    log: () => {},
    now: () => world.now,
    timers: { setTimeout: () => null, clearTimeout: () => {} },
    ...o,
  };
  const asks = new SetupAsks(options);
  t.after(async () => {
    await asks.close();
    rmSync(home, { recursive: true, force: true });
  });
  /** The person's browser on the page opened last; `value` as it is, `shown` as it was shown. */
  const browser = async () => {
    const url = new URL(opened.at(-1) ?? "");
    const post = async (name: string, value: unknown, credential?: unknown) => {
      const r = await fetch(`${url.origin}${url.pathname}${name}`, {
        ...{ method: "POST", body: JSON.stringify(value) },
        headers: { origin: url.origin, authorization: `Bearer ${credential}` },
      });
      return {
        status: r.status,
        ...((await r.json()) as {
          page: SetupView;
          credential?: string;
          touch?: { challenge: string; id: string | null };
        }),
      };
    };
    const { credential } = await post("session", { token: url.hash.slice("#token=".length) });
    const api = (value: object) => post("api", value, credential);
    const { page } = await api({ op: "look" });
    world.now += SETUP_EARLY_MS;
    return {
      api,
      page,
      answer: (yes: boolean) =>
        api({ op: "answer", ticked: yes ? ["helper"] : [], shown: page.shown }),
      /** Both steps of an answer that takes a touch; `with_`: what the authenticator gives for it. */
      touch: async (
        ticked: string[],
        with_: (challenge: string, origin: string, id: string | null) => PasskeyAnswer | null,
        shown = page.shown,
      ) => {
        const { touch, page: other } = await api({ op: "touch", ticked, shown });
        if (touch === undefined) return { status: 200, page: other };
        const passkey = with_(touch.challenge, url.origin, touch.id);
        return api({ op: "answer", ticked, shown, passkey });
      },
    };
  };
  return { asks, world, opened, declared, allowed, session, browser, home };
}

describe("a session asks", () => {
  // Fails if the session is told where the page is or what it is shown, or the seat is declared
  // before the person agreed, or otherwise than they were shown.
  it("the page is not the session's; agreed to, the helper is declared", async (t) => {
    const r = rig(t);
    const asked = {
      state: "asked",
      line: "default",
      name: "helper",
      cwd: r.home,
      ...{ helper: "asked", allow: "there" },
      opened: true,
      page: false,
    };
    assert.deepEqual(await r.asks.ask(r.session(), {}), asked);
    assert.deepEqual(r.declared, []);
    const person = await r.browser();
    assert.deepEqual(await r.asks.ask(r.session(), {}), { ...asked, page: true });
    assert.equal(r.opened.length, 1);
    const { page } = await person.answer(true);
    assert.deepEqual([page.state, page.helper], ["answered", "done"]);
    assert.deepEqual(r.declared, [
      { line: "default", name: "helper", host: "claude-code", cwd: r.home },
    ]);
    assert.deepEqual(r.world.events, [
      {
        ...{ ts: new Date(r.world.now).toISOString(), type: "setup", caller: "operator" },
        ...{ command: "setup ask", files: [join(r.home, "config.json")], outcome: "intended" },
        ...{ answered: "page", asked_by: { session_id: "s1" } },
      },
    ]);
    assert.equal((await r.asks.ask(r.session(), {})).helper, "done");
  });

  // Fails if the page's credential is good for a request of batolin ui's, or for another request.
  it("the page can look and answer, and nothing else", async (t) => {
    const r = rig(t);
    await r.asks.ask(r.session(), {});
    const person = await r.browser();
    for (const op of [...READ_ONLY, ...CHANGES, ...INBOX, "seat.add", "setup.ask", "again", ""]) {
      const said = await person.api({ op, ticked: ["helper"], shown: person.page.shown });
      assert.equal(said.status, 403, op);
    }
    r.world.now += SETUP_AGAIN_MS;
    await r.asks.ask(r.session(2), {});
    await assert.rejects(person.api({ op: "look" }), "the page before is closed");
    assert.deepEqual(r.declared, []);
  });

  // Fails if sessions can open page after page, by another name or as another session.
  it("one page in 5 minutes on this computer", async (t) => {
    const r = rig(t);
    await r.asks.ask(r.session(), {});
    await assert.rejects(r.asks.ask(r.session(), { name: "b" }), { code: "limit_reached" });
    await assert.rejects(r.asks.ask(r.session(2), {}), { code: "limit_reached" });
    r.world.now += SETUP_AGAIN_MS;
    assert.equal((await r.asks.ask(r.session(2), {})).state, "asked");
    assert.equal(r.opened.length, 2);
  });

  // Fails if a person is asked again over a no, by any session, for any line, or after a restart; or
  // over an answer that cannot be read.
  it("a no is kept", async (t) => {
    const r = rig(t);
    await r.asks.ask(r.session(), {});
    assert.equal((await (await r.browser()).answer(false)).page.helper, "declined");
    assert.deepEqual(r.declared, []);
    const again = rig(t, { home: r.home, lineOf: () => "other" });
    const { state, helper } = await again.asks.ask(r.session(2), {});
    assert.deepEqual([state, helper, again.opened.length], ["nothing", "declined", 0]);
    writeFileSync(join(r.home, SETUP_ANSWERS), "{");
    const broken = await again.asks.ask(r.session(2), {});
    assert.deepEqual([broken.state, broken.helper], ["nothing", "unreadable"]);
  });

  // Fails if a session is told that a page is open where the browser could not be.
  it("no browser: said at once", async (t) => {
    const r = rig(t, { open: async () => null });
    const { state, opened, page } = await r.asks.ask(r.session(), {});
    assert.deepEqual([state, opened, page], ["asked", false, false]);
    assert.equal(r.asks.waiting().length, 1, "to be answered in a terminal");
  });

  // Fails if the page of a request that is over goes on being served once it is forgotten.
  it("over, and told so: its page is gone", async (t) => {
    const r = rig(t);
    await r.asks.ask(r.session(), {});
    const at = new URL(r.opened[0] ?? "");
    assert.equal((await fetch(`${at.origin}${at.pathname}`)).status, 200);
    r.world.now += SETUP_ASK_MS;
    assert.equal((await r.asks.ask(r.session(), {})).state, "expired");
    await assert.rejects(fetch(`${at.origin}${at.pathname}`), "nothing listens there");
  });

  // Fails if a page is opened where there is a helper, or where the helper could not start.
  it("no page where there is nothing to ask, or it would not start", async (t) => {
    const r = rig(t, { hasHelper: () => true });
    assert.equal((await r.asks.ask(r.session(), {})).helper, "there");
    const u = rig(t, { trusted: () => false });
    await assert.rejects(u.asks.ask(u.session(), {}), { code: "not_allowed" });
    await assert.rejects(u.asks.ask(u.session(), { cwd: "/not/there" }), { code: "bad_request" });
    assert.equal(r.opened.length + u.opened.length, 0);
  });
});

describe("the person's answer", () => {
  // Fails if it counts for something else than they read: the line, the configuration changed.
  for (const what of ["line", "config"] as const)
    it(`not to what changed meanwhile: ${what}`, async (t) => {
      const r = rig(t);
      await r.asks.ask(r.session(), {});
      const person = await r.browser();
      r.world[what] = "other";
      const { page } = await person.answer(true);
      assert.deepEqual([page.state, page.changed, r.declared], ["asked", true, []]);
      assert.equal(page.line, what === "line" ? "other" : "default");
      const looked = await person.api({ op: "look", shown: person.page.shown });
      assert.equal(looked.page.changed, true, "said to whoever only looks, too");
      const again = await person.api({ op: "answer", ticked: ["helper"], shown: page.shown });
      assert.equal(again.page.helper, "done");
    });

  // Fails if a click that was on its way when the page came up is an answer.
  it("none in the page's first second", async (t) => {
    const r = rig(t);
    await r.asks.ask(r.session(), {});
    const person = await r.browser();
    r.world.now -= 1;
    const { page } = await person.answer(true);
    assert.deepEqual([page.state, page.changed, r.declared], ["asked", true, []]);
  });

  // Fails if it is done though it could not be recorded, or said to be done though it was not; or if
  // it cannot be tried again.
  it("not recorded, not done; not written, said so", async (t) => {
    let full = true;
    const r = rig(t, {
      append: () => {
        if (full) throw new Error("disk full");
      },
    });
    await r.asks.ask(r.session(), {});
    const person = await r.browser();
    const first = await person.answer(true);
    assert.deepEqual([first.page.state, first.page.failed, r.declared], ["asked", "helper", []]);
    full = false;
    assert.equal((await person.answer(true)).page.helper, "done");

    const events: RunEvent[] = [];
    const w = rig(t, {
      append: (e) => void events.push(e),
      declare: (_seat, sha256) => {
        if (sha256 !== undefined) throw new Error("it changed");
        return { sha256: "a" };
      },
    });
    await w.asks.ask(w.session(), {});
    assert.equal((await (await w.browser()).answer(true)).page.failed, "helper");
    assert.deepEqual(
      events.map((e) => e.outcome),
      ["intended", "failed"],
    );
  });

  // Fails if two requests cannot be told apart in a terminal, if one answered there can be answered
  // again on its page, or one that is over can be answered at all.
  it("in a terminal too: the first one counts, and none after 10 minutes", async (t) => {
    const r = rig(t);
    await r.asks.ask(r.session(), {});
    r.world.now += SETUP_AGAIN_MS;
    await r.asks.ask(r.session(2), {});
    const person = await r.browser();
    const waiting = r.asks.waiting();
    assert.deepEqual(
      waiting.map((w) => w.session),
      ["work 1", "work 2"],
    );
    const id = waiting[1]?.request;
    assert.equal((await r.asks.answer(id, true, r.asks.look(id).shown)).helper, "done");
    assert.equal(r.world.events[0]?.answered, "terminal");
    assert.equal((await person.answer(false)).page.helper, "done");
    r.world.now += SETUP_ASK_MS;
    assert.deepEqual(r.asks.waiting(), []);
    const first = waiting[0]?.request;
    const late = await r.asks.answer(first, true, r.asks.look(first).shown);
    assert.deepEqual([late.state, r.declared.length], ["expired", 1]);
    assert.equal((await r.asks.ask(r.session(), {})).state, "expired");
  });
});

describe("the permission, with a touch", () => {
  const both = { allows: () => false };
  const registered = (home: string) => {
    const p = readPasskey(join(home, SETUP_PASSKEY));
    assert.ok(p !== null && !("why" in p));
    return p;
  };

  // Fails if the permission is ticked for them, or a click alone, or a touch that did not count, gives
  // it, or has the helper made though they were told that nothing was done.
  it("no touch, no permission, and nothing else either", async (t) => {
    const r = rig(t, both);
    const asked = await r.asks.ask(r.session(), {});
    assert.deepEqual([asked.helper, asked.allow], ["asked", "asked"]);
    const person = await r.browser();
    const ticked = ["helper", "allow"];
    const none = await person.api({ op: "answer", ticked, shown: person.page.shown });
    assert.deepEqual([none.page.state, none.page.failed], ["asked", "touch"]);
    const a = authenticator();
    const bad: Parameters<typeof person.touch>[1][] = [
      () => null,
      (c, o) => a.make(c, o, { flags: 0x41 }),
      (c) => a.make(c, "http://localhost:1"),
      (_c, o) => a.make("another", o),
      (c, o) => a.sign(c, o),
    ];
    for (const with_ of bad) {
      const { page } = await person.touch(ticked, with_);
      assert.deepEqual([page.state, page.failed], ["asked", "touch"]);
    }
    assert.deepEqual([r.declared, r.allowed, r.world.events], [[], [], []]);
    assert.equal(readPasskey(join(r.home, SETUP_PASSKEY)), null);
  });

  // Fails if the first touch does not register, a later one of the same does not count, or another
  // authenticator's does: a session can make one up, and would only have to ask again.
  it("the first registers, and it is that one from then on", async (t) => {
    const r = rig(t, both);
    await r.asks.ask(r.session(), {});
    const a = authenticator();
    const first = await (await r.browser()).touch(["allow", "helper"], (c, o) => a.make(c, o));
    assert.deepEqual([first.page.helper, first.page.allow], ["done", "done"]);
    assert.deepEqual([r.allowed, r.declared.length], [["/claude"], 1]);
    assert.equal(registered(r.home).id, a.id);
    assert.deepEqual(
      r.world.events.map((e) => [e.files?.[0]?.split("/").at(-1), e.answered]),
      [
        [SETUP_PASSKEY, "page"],
        ["config.json", "page"],
        ["settings.json", "page"],
      ],
    );

    const again = rig(t, { ...both, home: r.home, hasHelper: () => true });
    await again.asks.ask(again.session(2), {});
    const person = await again.browser();
    const other = authenticator();
    for (const with_ of [
      (c: string, o: string) => other.make(c, o),
      (c: string, o: string) => other.sign(c, o),
      (c: string, o: string) => ({ ...other.sign(c, o), id: a.id }),
    ]) {
      assert.equal((await person.touch(["allow"], with_)).page.failed, "touch");
    }
    assert.deepEqual([again.allowed, registered(r.home).id], [[], a.id]);
    const { page } = await person.touch(["allow"], (c, o, id) => {
      assert.equal(id, a.id, "the browser is told which");
      return a.sign(c, o);
    });
    assert.deepEqual([page.allow, page.helper, again.allowed], ["done", "there", ["/claude"]]);
  });

  // Fails if a touch counts for other ticks than it was asked for, twice, or later than two minutes.
  it("for what was ticked, once, and soon", async (t) => {
    const r = rig(t, both);
    await r.asks.ask(r.session(), {});
    const person = await r.browser();
    const { shown } = person.page;
    const a = authenticator();
    const origin = new URL(r.opened[0] ?? "").origin;
    const touch = async (ticked: string[]) =>
      (await person.api({ op: "touch", ticked, shown })).touch?.challenge ?? "";
    const answer = (ticked: string[], c: string) =>
      person.api({ op: "answer", ticked, shown, passkey: a.make(c, origin) });
    const alone = await touch(["allow"]);
    assert.equal((await answer(["allow", "helper"], alone)).page.failed, "touch", "other ticks");
    assert.equal((await answer(["allow"], alone)).page.failed, "touch", "used up by that");
    const late = await touch(["allow"]);
    r.world.now += SETUP_TOUCH_MS;
    assert.equal((await answer(["allow"], late)).page.failed, "touch", "too late");
    assert.deepEqual([r.allowed, r.declared], [[], []]);
    assert.equal((await answer(["allow"], await touch(["allow"]))).page.allow, "done");
  });

  // Fails if a no to the permission is taken for one to the helper, or the other way round; if it is
  // asked again of that account, or not of another.
  it("each no by itself, the permission's by account", async (t) => {
    const r = rig(t, both);
    await r.asks.ask(r.session(), {});
    const { page } = await (await r.browser()).answer(true);
    assert.deepEqual([page.helper, page.allow], ["done", "declined"]);
    const again = rig(t, { ...both, home: r.home });
    assert.equal((await again.asks.ask(again.session(2), {})).allow, "declined");
    const other = rig(t, { ...both, home: r.home, hasHelper: () => true });
    const from = { ...other.session(3), account: "/other" };
    const { allow, helper } = await other.asks.ask(from, {});
    assert.deepEqual([allow, helper], ["asked", "there"]);
  });

  // Fails if one that could not be done takes the other back, or is not said; or if a record of the
  // passkey that cannot be read counts as none, so that a new one could be made.
  it("one fails, the other stays; a record that cannot be read", async (t) => {
    const r = rig(t, { ...both, allow: async () => "disk full" });
    await r.asks.ask(r.session(), {});
    const a = authenticator();
    const { page } = await (await r.browser()).touch(["allow", "helper"], (c, o) => a.make(c, o));
    assert.deepEqual([page.state, page.helper, page.allow], ["answered", "done", "failed"]);

    writeFileSync(join(r.home, SETUP_PASSKEY), "{", { mode: 0o600 });
    const broken = rig(t, { ...both, home: r.home, hasHelper: () => true });
    await broken.asks.ask(broken.session(2), {});
    const person = await broken.browser();
    assert.equal(person.page.passkey, "unreadable");
    const made = await person.touch(["allow"], (c, o) => authenticator().make(c, o));
    assert.deepEqual([made.page.failed, broken.allowed], ["touch", []]);
  });

  // Fails if what was left unticked is kept as a no though nothing that was ticked could be done, so
  // that it is gone from the page; or the wrong one is said to have failed.
  it("nothing of it done: not an answer, and no no is kept", async (t) => {
    const a = authenticator();
    const r = rig(t, { ...both, allow: async () => "disk full" });
    await r.asks.ask(r.session(), {});
    const person = await r.browser();
    const first = (await person.touch(["allow"], (c, o) => a.make(c, o))).page;
    assert.deepEqual([first.state, first.failed, first.registered], ["asked", "allow", true]);
    assert.deepEqual([first.helper, first.allow], ["asked", "asked"]);
    const again = (await person.touch(["allow"], (c, o) => a.sign(c, o), first.shown)).page;
    assert.deepEqual([again.failed, again.registered], ["allow", undefined]);

    const w = rig(t, {
      ...both,
      declare: (_seat, sha256) => {
        if (sha256 !== undefined) throw new Error("disk full");
        return { sha256: "a" };
      },
    });
    await w.asks.ask(w.session(), {});
    const { page } = await (await w.browser()).answer(true);
    assert.deepEqual([page.failed, page.helper, page.allow], ["helper", "asked", "asked"]);
    for (const { home } of [r, w]) assert.ok(!existsSync(join(home, "setup-answers.json")));
  });

  // Fails if the permission can be had by answering in a terminal, or is taken for refused there.
  it("not from a terminal", async (t) => {
    const r = rig(t, both);
    await r.asks.ask(r.session(), {});
    const id = r.asks.waiting()[0]?.request;
    const view = await r.asks.answer(id, true, r.asks.look(id).shown);
    assert.deepEqual([view.helper, view.allow, r.allowed], ["done", "asked", []]);
    const only = rig(t, { ...both, hasHelper: () => true });
    await only.asks.ask(only.session(), {});
    assert.deepEqual(only.asks.waiting(), []);
  });
});
