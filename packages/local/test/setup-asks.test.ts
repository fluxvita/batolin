// setup.ask (4.13 "装好以后的一页", decision record 0067): a session has its person asked, on a page
// good for nothing else. The page's requests go over real HTTP; config.json's writer is a stand-in
// here (setup-helper.test.ts has the real one). Each test says what makes it fail.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import {
  SETUP_AGAIN_MS,
  SETUP_ASK_MS,
  SETUP_EARLY_MS,
  SetupAsks,
  type SetupAsksOptions,
  type SetupSession,
  type SetupView,
} from "../src/local/setup-asks.ts";
import type { RunEvent } from "../src/local/store/store.ts";
import { SETUP_ANSWERS } from "../src/setup-answers.ts";
import { CHANGES, INBOX, READ_ONLY } from "../src/ui/server.ts";

const T0 = 1_800_000_000_000;

function rig(t: TestContext, o: Partial<SetupAsksOptions> = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-setup-")));
  const world = { now: T0, line: "default", config: "a", events: [] as RunEvent[] };
  const opened: string[] = [];
  const declared: unknown[] = [];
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
        ...((await r.json()) as { page: SetupView; credential?: string }),
      };
    };
    const { credential } = await post("session", { token: url.hash.slice("#token=".length) });
    const api = (value: object) => post("api", value, credential);
    const { page } = await api({ op: "look" });
    world.now += SETUP_EARLY_MS;
    return {
      api,
      page,
      answer: (answer: boolean) => api({ op: "answer", answer, shown: page.shown }),
    };
  };
  return { asks, world, opened, declared, session, browser, home };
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
      opened: true,
      page: false,
    };
    assert.deepEqual(await r.asks.ask(r.session(), {}), asked);
    assert.deepEqual(r.declared, []);
    const person = await r.browser();
    assert.deepEqual(await r.asks.ask(r.session(), {}), { ...asked, page: true });
    assert.equal(r.opened.length, 1);
    const { page } = await person.answer(true);
    assert.equal(page.state, "added");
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
    assert.equal((await r.asks.ask(r.session(), {})).state, "added");
  });

  // Fails if the page's credential is good for a request of batolin ui's, or for another request.
  it("the page can look and answer, and nothing else", async (t) => {
    const r = rig(t);
    await r.asks.ask(r.session(), {});
    const person = await r.browser();
    for (const op of [...READ_ONLY, ...CHANGES, ...INBOX, "seat.add", "setup.ask", "again", ""]) {
      const said = await person.api({ op, answer: true, shown: person.page.shown });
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
    assert.equal((await (await r.browser()).answer(false)).page.state, "declined");
    assert.deepEqual(r.declared, []);
    const again = rig(t, { home: r.home, lineOf: () => "other" });
    const { state, why } = await again.asks.ask(r.session(2), {});
    assert.deepEqual([state, why, again.opened.length], ["nothing", "declined", 0]);
    writeFileSync(join(r.home, SETUP_ANSWERS), "{");
    const broken = await again.asks.ask(r.session(2), {});
    assert.deepEqual([broken.state, broken.why], ["nothing", "unreadable"]);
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
    assert.equal((await r.asks.ask(r.session(), {})).why, "there");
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
      const again = await person.api({ op: "answer", answer: true, shown: page.shown });
      assert.equal(again.page.state, "added");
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
    assert.deepEqual([first.page.state, first.page.failed, r.declared], ["asked", true, []]);
    full = false;
    assert.equal((await person.answer(true)).page.state, "added");

    const events: RunEvent[] = [];
    const w = rig(t, {
      append: (e) => void events.push(e),
      declare: (_seat, sha256) => {
        if (sha256 !== undefined) throw new Error("it changed");
        return { sha256: "a" };
      },
    });
    await w.asks.ask(w.session(), {});
    assert.equal((await (await w.browser()).answer(true)).page.failed, true);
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
    assert.equal(r.asks.answer(id, true, r.asks.look(id).shown, "terminal").state, "added");
    assert.equal(r.world.events[0]?.answered, "terminal");
    assert.equal((await person.answer(false)).page.state, "added");
    r.world.now += SETUP_ASK_MS;
    assert.deepEqual(r.asks.waiting(), []);
    const first = waiting[0]?.request;
    const late = r.asks.answer(first, true, r.asks.look(first).shown, "terminal");
    assert.deepEqual([late.state, r.declared.length], ["expired", 1]);
    assert.equal((await r.asks.ask(r.session(), {})).state, "expired");
  });
});
