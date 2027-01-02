import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { declaration } from "../../src/adapters/claude-code/declaration.ts";
import type { SetupPage } from "../../src/cli/setup-page-text.ts";
import { createOwnFile } from "../../src/files.ts";
import { authenticator } from "../authenticator.ts";
import { browser, page } from "./browser.ts";
import { devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { type HostSession, host } from "./host.ts";
import { LATEST, released, withoutTag } from "./release.ts";

// What a person decides once batolin is set up (4.13 "装好以后的一页", 0067), from a session's command to
// the helper's answer: every part a process of its own, the host a stand-in for Claude Code.

// Fails if the session cannot go from the page to the helper's answer, if the person has to do more
// than click once and touch, or if a session gets to answer for them; or if the local process answers
// nobody while another process holds what the permission is recorded under.
it("a session asks, its person clicks and touches once, and the helper answers", {
  skip: NOT_AMONG_FEW,
  timeout: 180_000,
}, async (t) => {
  const all = devices(t);
  const box = all.device("box");
  const cwd = join(box.userHome, "shop");
  for (const dir of [cwd, join(box.userHome, ".claude")]) mkdirSync(dir);
  const projects = { [cwd]: { hasTrustDialogAccepted: true } };
  writeFileSync(join(box.userHome, ".claude.json"), JSON.stringify({ projects }));
  const opened = browser(box);
  box.configure({ adapters: { "claude-code": { builtin: false, claim: undefined } } });
  await box.cli(["start", "--yes"]);
  const h = await host(t, box, { as: declaration(null), cwd });
  const shop = await h.open("s-shop", "the shop");
  await shop.ok(["join", "shop"]);

  const asked = shop.cli(["setup", "ask", "--json"]);
  const person = await page<SetupPage>(all, opened);
  // Run as a person would in a terminal: a session's command all the same, which waits as the other.
  const plain = shop.cli(["setup", "ask"]);
  let given = "";
  let helper: HostSession | null = null;
  /** Work for it from `from`: batolin has it started, and its answer gets there. */
  const work = async (from: HostSession, seat: string, argv: string[], text: string) => {
    const before = h.launches.length;
    await from.ok(argv, text);
    const launch = await all.wait("the helper started", async () => h.launches[before] ?? null);
    // Once it has run, it goes on in the session it had.
    assert.equal(launch.resume ?? null, before === 0 ? null : "s-helper");
    helper = await h.start(launch, "s-helper");
    const queue = await box.json<{ message: { id: string; body: string } }[]>(["queue", "helper"]);
    const mine = queue.find((m) => m.message.body.trim() === text);
    await helper.ok(["reply", mine?.message.id ?? ""], `done: ${text}`);
    const got = await box.json<{ message: { body: string } }[]>(["queue", seat]);
    assert.ok(got.some((a) => a.message.body.trim() === `done: ${text}`));
    return launch;
  };
  const seats = () =>
    (JSON.parse(readFileSync(join(box.home, "config.json"), "utf8")).seats ?? []) as unknown[];
  await all.step("one click", async () => {
    assert.deepEqual(seats(), [], "nothing before it");
    await person.look();
    // Not in the page's first second.
    await new Promise((r) => setTimeout(r, 1100));
    // Held as by a command that is at it: let go of once the page was answered in between.
    const lock = join(box.home, "allowed.lock");
    createOwnFile(lock, "");
    const held = new DatabaseSync(lock);
    held.exec("BEGIN IMMEDIATE");
    const answer = person.choose(/Turn on/, authenticator());
    try {
      const registered = join(box.home, "setup-passkey.json");
      await all.wait("the touch counted", async () => existsSync(registered) || null);
      assert.equal((await person.look()).buttons.length, 2, "looked at while it waits");
    } finally {
      held.close();
    }
    const { page: after } = await answer;
    assert.equal(after.title, "Done");
    assert.match(after.first.join("\n"), /without asking you now/);
    const settings = readFileSync(join(box.userHome, ".claude", "settings.json"), "utf8");
    assert.match(settings, /"Bash\(batolin:\*\)"/);
    const said = await asked;
    assert.equal(said.code, 0, said.all);
    assert.match(said.all, /"helper": ?"done"/);
    assert.match(said.all, /"allow": ?"done"/);
    const other = await plain;
    given = other.all;
    assert.match(other.all, /helper is a helper on default[\s\S]*Do not click for them/);
    assert.doesNotMatch(other.all, /Type y or n/);
    assert.equal(seats().length, 1);
  });

  await all.step("work for it: started, and answered", async () => {
    assert.deepEqual(h.launches, [], "not before there is a message");
    // By the command it was given, word for word.
    const [, words = ""] = /batolin (send .*)$/m.exec(given) ?? [];
    const launch = await work(shop, "shop", words.split(" "), "What is hard to follow?");
    assert.deepEqual(launch.start.argv, ["claude", "--allowedTools", "Bash(batolin:*)"]);
    assert.deepEqual([launch.start.cwd, launch.start.permission_mode], [cwd, "manual"]);
  });

  // The release before reads what was written here, and this version again what that one leaves.
  for (const [what, src] of withoutTag(LATEST)
    ? []
    : ([
        [LATEST, released(all.root, LATEST)],
        ["this version", null],
      ] as const)) {
    await all.step(`${what} installed: the helper is there, and answers`, async () => {
      await helper?.close();
      await box.ok(["local", "stop"]);
      box.runs(src);
      await box.cli(["start", "--yes"]);
      await h.attach();
      const name = src === null ? "again" : "before";
      const session = await h.open(`s-${name}`, "another");
      await session.ok(["join", name]);
      await work(session, name, ["send", "helper", "-"], `Still there, under ${what}?`);
      assert.equal(seats().length, 1);
    });
  }

  // Fails if a session on a line of its own gets its helper anywhere else, or the line, removed, leaves
  // the helper declared: it would be started again for nobody.
  await all.step("on a line made for it, and gone with the line", async () => {
    const away = await h.open("s-away", "somewhere else");
    await away.ok(["join", "trial:me", "--new-line"]);
    const last = opened();
    const asking = away.cli(["setup", "ask"]);
    const other = await page<SetupPage>(all, () => (opened() === last ? null : opened()));
    await other.look();
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal((await other.choose(/Turn on/)).page.title, "The helper is ready");
    assert.match((await asking).all, /helper is a helper on trial/);
    assert.equal(seats().length, 2);
    await box.ok(["line", "remove", "trial", "--yes"]);
    assert.deepEqual(
      (seats() as { line: string }[]).map((x) => x.line),
      ["default"],
    );
  });

  await all.step("asked for again: nothing to ask", async () => {
    assert.match(
      await shop.ok(["setup", "ask", "--name", "other"]),
      /a helper already: default has a seat/,
    );
  });
  all.done();
});
