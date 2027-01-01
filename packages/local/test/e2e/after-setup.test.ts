import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { declaration } from "../../src/adapters/claude-code/declaration.ts";
import type { SetupPage } from "../../src/cli/setup-page-text.ts";
import { browser, page } from "./browser.ts";
import { devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { host } from "./host.ts";

// What a person decides once batolin is set up (4.13 "装好以后的一页", 0067), from a session's command to
// the helper's answer: every part a process of its own, the host a stand-in for Claude Code.

// Fails if the session cannot go from the page to the helper's answer, if the person has to do more
// than click once, or if a session gets to answer for them.
it("a session asks, its person clicks once, and the helper answers", {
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
  const seats = () =>
    (JSON.parse(readFileSync(join(box.home, "config.json"), "utf8")).seats ?? []) as unknown[];
  await all.step("one click", async () => {
    assert.deepEqual(seats(), [], "nothing before it");
    await person.look();
    // Not in the page's first second.
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal((await person.choose(/Turn on/)).page.title, "The helper is ready");
    const said = await asked;
    assert.equal(said.code, 0, said.all);
    assert.match(said.all, /"state": ?"added"/);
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
    await shop.ok(words.split(" "), "Read the README: what is hard to follow?");
    const launch = await all.wait("the helper started", async () => h.launches[0] ?? null);
    assert.deepEqual(launch.start.argv, ["claude", "--allowedTools", "Bash(batolin:*)"]);
    assert.deepEqual([launch.start.cwd, launch.start.permission_mode], [cwd, "manual"]);
    const helper = await h.start(launch, "s-helper");
    const [work] = await box.json<{ message: { id: string } }[]>(["queue", "helper"]);
    await helper.ok(["reply", work?.message.id ?? "", "-"], "The second step.");
    const answers = await box.json<{ message: { body: string } }[]>(["queue", "shop"]);
    assert.ok(answers.some((a) => a.message.body.trim() === "The second step."));
  });

  await all.step("asked for again: nothing to ask", async () => {
    assert.match(
      await shop.ok(["setup", "ask", "--name", "other"]),
      /nothing to ask: default has a seat/,
    );
  });
  all.done();
});
