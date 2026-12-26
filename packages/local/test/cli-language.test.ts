// The language a person reads in the terminal (4.13 "终端里的语言", decision 0054).

import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { type TestContext, test } from "node:test";
import type { Command } from "../src/cli/command.ts";
import { EXIT } from "../src/cli/command.ts";
import { chosenLanguage, languageFor, languageForTests, personReads } from "../src/cli/language.ts";
import { main } from "../src/cli/main.ts";
import { Sandbox, writeFileSync } from "./helpers.ts";

/** This computer's interface is in that language, for this test; how often it was asked. */
function apple(t: TestContext, language: string | null) {
  const before = languageForTests.apple as () => string | null;
  let asked = 0;
  languageForTests.apple = () => {
    asked += 1;
    return language;
  };
  t.after(() => {
    languageForTests.apple = before;
  });
  return () => asked;
}

async function cli(argv: string[], env: NodeJS.ProcessEnv, inSession = false) {
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  const text = { out: "", err: "" };
  stdout.on("data", (d: Buffer) => (text.out += d.toString()));
  stderr.on("data", (d: Buffer) => (text.err += d.toString()));
  const inHostSession = async () => inSession;
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr, inHostSession });
  return { code, ...text };
}

// Fails if one of the settings is taken before one that goes first, or one that says no language
// stops the rest.
test("the first setting that says a language", (t) => {
  const { home } = new Sandbox(t);
  const asked = apple(t, "zh-Hans-SG");
  const of = (env: Record<string, string>) => {
    const { language, from } = chosenLanguage(env, home);
    return `${language} ${from}`;
  };
  // The interface's language before LANG, which many set for its UTF-8.
  assert.equal(of({ LANG: "en_US.UTF-8" }), "zh AppleLanguages");
  assert.equal(of({ LC_MESSAGES: "en_US.UTF-8", LANG: "zh_CN.UTF-8" }), "en LC_MESSAGES");
  assert.equal(of({ LC_ALL: "zh_TW.UTF-8", LC_MESSAGES: "en_US.UTF-8" }), "zh LC_ALL");
  assert.equal(of({ LC_ALL: "C", LC_MESSAGES: "POSIX" }), "zh AppleLanguages", "they name none");
  assert.equal(of({ LC_ALL: "C.UTF-8" }), "zh AppleLanguages");
  const before = asked();
  assert.equal(of({ BATOLIN_LANG: "en", LC_ALL: "zh_CN.UTF-8" }), "en BATOLIN_LANG");
  writeFileSync(join(home, "language.json"), '{"version":1,"language":"zh"}', { mode: 0o600 });
  assert.equal(of({ LC_ALL: "en_US.UTF-8" }), "zh language.json");
  assert.equal(of({ BATOLIN_LANG: "en" }), "en BATOLIN_LANG");
  assert.equal(asked(), before, "the system is asked only when it comes to that");
  // Whatever was chosen, where Chinese could not be read.
  assert.equal(of({ LC_ALL: "zh_CN.GB18030" }), "en charset");
  assert.equal(of({ LANG: "zh_CN.GBK", BATOLIN_LANG: "zh" }), "en charset");
  writeFileSync(join(home, "language.json"), '{"version":1,"language":"system"}', { mode: 0o600 });
  apple(t, null);
  assert.equal(of({ LANG: "zh_CN.UTF-8" }), "zh LANG");
  assert.equal(of({ LANG: "fr_FR.UTF-8" }), "en LANG");
  assert.equal(of({}), "en default");
});

// Fails if a setting that is not known makes a command fail, or is not told of.
test("what is not known is passed over, and doctor could say it", (t) => {
  const { home } = new Sandbox(t);
  apple(t, "zh");
  for (const text of ["{", '"zh"', "null", '{"version":1,"language":"klingon"}']) {
    writeFileSync(join(home, "language.json"), text, { mode: 0o600 });
    const { language, passedOver } = chosenLanguage({ BATOLIN_LANG: "xx" }, home);
    assert.equal(language, "zh");
    assert.deepEqual(passedOver.length, 2, text);
    assert.match(passedOver.join(), /^BATOLIN_LANG is neither zh nor en,language\.json /);
  }
});

// Fails if anything but a person at a terminal is given Chinese: an agent goes by the English
// words, which are tried as they are; or if one who reads English is looked for among processes.
test("Chinese for a person at a terminal alone", async (t) => {
  const { home } = new Sandbox(t);
  apple(t, "zh");
  let looked = 0;
  const at = { isTTY: true };
  const ctx = (over: object = {}) => ({
    ...{ env: {}, json: false },
    inHostSession: async () => {
      looked += 1;
      return false;
    },
    ...over,
  });
  assert.equal(await languageFor(ctx(), at, home), "zh");
  for (const [who, stream] of [
    [ctx(), {}],
    [ctx({ json: true }), at],
    [ctx({ env: { CLAUDE_CODE_SESSION_ID: "x" } }), at],
    [ctx({ inHostSession: async () => true }), at],
    [ctx({ inHostSession: () => Promise.reject(new Error("ps")) }), at],
    [ctx({ inHostSession: undefined }), at],
  ] as const) {
    assert.equal(await languageFor(who, stream, home), "en");
    assert.equal(await personReads(who, stream), false);
  }
  const before = looked;
  assert.equal(await languageFor(ctx({ env: { BATOLIN_LANG: "en" } }), at, home), "en");
  assert.equal(looked, before);
  assert.equal(await personReads(ctx({ env: { BATOLIN_LANG: "en" } }), at), true);
});

// Fails if a command is told another language than the stream it writes to has, or the processes are
// read again for each thing it says.
test("a command asks for the language of the stream it writes to, found out once", async (t) => {
  apple(t, "zh");
  const { home } = new Sandbox(t);
  let looked = 0;
  const said: string[] = [];
  const probe: Command = {
    ...{ name: "probe", summary: "", usage: "" },
    async run(ctx) {
      for (const stream of ["stdout", "stderr", "stderr"] as const)
        said.push(await ctx.language(stream));
      return 0;
    },
  };
  const stderr = Object.assign(new PassThrough(), { isTTY: true });
  await main(
    ["probe"],
    {
      ...{
        env: { BATOLIN_HOME: home },
        stdin: Readable.from([]),
        stdout: new PassThrough(),
        stderr,
      },
      inHostSession: async () => {
        looked += 1;
        return false;
      },
    },
    [probe],
  );
  assert.deepEqual([said, looked], [["en", "zh", "zh"], 1]);
});

// Fails if a choice is not kept, is open to others, or can be a session's.
test("batolin language: kept for the commands after, and a person's to choose", async (t) => {
  apple(t, "zh-Hans");
  const home = join(new Sandbox(t).home, "data");
  const env = { BATOLIN_HOME: home };
  assert.equal((await cli(["language"], env)).out, "Chinese (zh, from AppleLanguages)\n");
  const chosen = await cli(["language", "en"], env);
  assert.deepEqual([chosen.code, chosen.out], [0, "English (en, from language.json)\n"]);
  assert.deepEqual(JSON.parse((await cli(["language", "--json"], env)).out), {
    ...{ language: "en", from: "language.json" },
  });
  const file = join(home, "language.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  await cli(["language", "system"], env);
  assert.match((await cli(["language"], env)).out, /^Chinese/);
  const kept = readFileSync(file, "utf8");
  for (const [vars, inSession] of [
    [{ CLAUDE_CODE_SESSION_ID: "x" }, false],
    [{}, true],
  ] as const) {
    const refused = await cli(["language", "en"], { ...env, ...vars }, inSession);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /not_allowed: batolin language is for operators/);
  }
  assert.equal((await cli(["language", "de"], env)).code, 2);
  assert.equal((await cli(["language", "zh", "en"], env)).code, 2);
  assert.equal(readFileSync(file, "utf8"), kept);
});

// Fails if the answer to a choice is in the language there was before it, or one a person reads
// who chose the other; or a wrong choice changes what was kept.
test("batolin language answers in the language just chosen", async (t) => {
  const { home } = new Sandbox(t);
  apple(t, null);
  const at = async (...argv: string[]) => {
    const text = { out: "", err: "" };
    const stream = (to: "out" | "err") => {
      const s = Object.assign(new PassThrough(), { isTTY: true });
      s.on("data", (d: Buffer) => {
        text[to] += d.toString();
      });
      return s;
    };
    const code = await main(["language", ...argv], {
      env: { BATOLIN_HOME: home, NO_COLOR: "1" },
      stdin: Readable.from([]),
      stdout: stream("out"),
      stderr: stream("err"),
      inHostSession: async () => false,
    });
    return { code, ...text };
  };
  assert.equal((await at()).out, "English (en, from default)\n");
  assert.equal((await at("zh")).out, "中文（zh，依据 language.json）\n");
  assert.equal((await at()).out, "中文（zh，依据 language.json）\n");
  const wrong = await at("fr");
  assert.equal(wrong.code, EXIT.usage);
  assert.match(
    wrong.err,
    /^batolin: 用法不对：语言只能写这几个之一：zh, en, system\n用法：batolin language /,
  );
  assert.equal((await at("en")).out, "English (en, from language.json)\n");
});
