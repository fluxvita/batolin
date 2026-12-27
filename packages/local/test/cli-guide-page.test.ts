// What `batolin guide` shows a person in their terminal (4.13 "guide 按宿主给", decisions 0054, 0056).

import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { guidePage } from "../src/cli/guide-page.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { width } from "../src/cli/picker.ts";
import { inWindow, STRAIGHT } from "../src/cli/window-lines.ts";
import { BUILTIN_HOSTS } from "../src/local/builtin-adapters.ts";
import "./helpers.ts";

const PAGES = [null, ...BUILTIN_HOSTS] as const;

/** Each `btl …` in a page: the command, and the options it is given there. */
function named(page: string): { command: string; options: string[] }[] {
  // Two spaces, or a mark of a sentence, end a command.
  return [...page.matchAll(/\bbtl ([a-z][^\n，。、；：]*)/g)].map(([, rest = ""]) => {
    const words = `${(rest.split("  ")[0] ?? "").trim()} `;
    const command = COMMANDS.filter((c) => words.startsWith(`${c.name} `)).sort(
      (a, b) => b.name.length - a.name.length,
    )[0];
    assert.ok(command, `btl ${words}`);
    return {
      command: command.name,
      options: words.split(" ").flatMap((w) => (w.startsWith("--") ? [w.slice(2)] : [])),
    };
  });
}

// Fails if a page names a command or an option there is none of, or one language says less than the
// other; or a line goes past the edge of a common window.
test("the pages: commands that are there, the same in both languages", () => {
  for (const host of PAGES) {
    const [en, zh] = [guidePage("en", host), guidePage("zh", host)];
    for (const page of [en, zh]) {
      // An address stays whole.
      for (const line of inWindow(page, 80, STRAIGHT).split("\n"))
        assert.ok(width(line) <= 80 || /^\s*https:\S+$/.test(line), line);
      for (const { command, options } of named(page)) {
        const { options: has = {} } = COMMANDS.find((c) => c.name === command) ?? {};
        for (const option of options) assert.ok(option in has, `${command} --${option}`);
      }
      // Words of its own for a mode or an option named in a sentence.
      for (const [, option = ""] of page.matchAll(/--([a-z][a-z-]+)/g))
        assert.ok(
          COMMANDS.some((c) => option in (c.options ?? {})),
          option,
        );
    }
    assert.deepEqual(named(zh), named(en), String(host));
    // As many paragraphs or headings, the same lines of commands.
    const shape = (page: string) => page.split("\n").filter((l) => /^\S/.test(l)).length;
    if (host !== null) assert.equal(shape(zh), shape(en), host);
    assert.match(zh, /\p{Script=Han}/u);
    assert.doesNotMatch(en, /\p{Script=Han}/u);
  }
  assert.ok(named(guidePage("en", null)).length >= 7);
});

async function guide(argv: string[], o: { tty?: boolean; session?: boolean; lang?: string } = {}) {
  const home = "/nowhere/of/batolin";
  const stdout = Object.assign(new PassThrough(), { isTTY: o.tty === true });
  let out = "";
  stdout.on("data", (d: Buffer) => (out += d.toString()));
  const code = await main(["guide", ...argv], {
    env: { BATOLIN_HOME: home, BATOLIN_LANG: o.lang ?? "en" },
    ...{ stdin: Readable.from([]), stdout, stderr: new PassThrough() },
    inHostSession: async () => o.session === true,
    hostAbove: async () => (o.session === true ? "dsh" : null),
  });
  assert.equal(code, 0);
  return out;
}

// Fails if a session, a pipe or --json gets the page for a person, whose words no agent was tried
// with; or a person gets the session's.
test("a person at a terminal gets the page, everything else the session's text", async () => {
  const theirs = await guide([]);
  assert.match(theirs, /^batolin: message channels between agent sessions\n/);
  const tty = { tty: true };
  for (const lang of ["en", "zh"] as const) {
    assert.equal(await guide([], { ...tty, lang }), guidePage(lang, null));
    assert.equal(await guide(["--host", "agy"], { ...tty, lang }), guidePage(lang, "antigravity"));
    assert.equal(await guide(["--for-session"], { ...tty, lang }), theirs);
    assert.equal(await guide([], { lang }), theirs, "a pipe");
    assert.match(await guide([], { ...tty, lang, session: true }), /\nIn dsh\n/);
    assert.equal(JSON.parse(await guide(["--json"], { ...tty, lang })).text, theirs);
  }
  assert.match(guidePage("zh", "dsh"), /^给会话读的那份：batolin guide --for-session --host dsh\n/);
  assert.equal(
    await guide(["--for-session", "--host", "dsh"], tty),
    await guide(["--host", "dsh"]),
    "the first line of a page leads to the session's",
  );
});

// Fails if a person whose terminal is Chinese is answered in English after a wrong command line, or
// a session in Chinese.
test("a wrong command line is answered in the language of who reads it", async () => {
  const wrong = async (argv: string[], session: boolean) => {
    const stderr = Object.assign(new PassThrough(), { isTTY: true });
    let said = "";
    stderr.on("data", (d: Buffer) => (said += d.toString()));
    const code = await main(["guide", ...argv], {
      env: { BATOLIN_HOME: "/nowhere/of/batolin", BATOLIN_LANG: "zh" },
      ...{ stdin: Readable.from([]), stdout: new PassThrough(), stderr },
      inHostSession: async () => session,
      hostAbove: async () => null,
    });
    assert.equal(code, 2);
    return said;
  };
  assert.match(
    await wrong(["--host", "nothere"], false),
    /没有宿主 nothere 的说明；有的是：.*codex/,
  );
  assert.match(await wrong(["more"], false), /不带参数/);
  assert.match(await wrong(["--host", "nothere"], true), /no guide for host nothere; there is one/);
});
