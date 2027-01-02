// Each sentence batolin start says as it goes, and those of several computers, with what it is
// filled with, in both languages (0054): what sessions may do unasked, how that is taken back, a hub
// that is stopped. A Chinese one that comes to mean something else is seen beside its English.

import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { PassThrough, Readable } from "node:stream";
import { describe, it } from "node:test";
import { type CommandContext, UsageError } from "../src/cli/command.ts";
import { tellsLanguage } from "../src/cli/commands/several.ts";
import { startCommand } from "../src/cli/commands/start.ts";
import { type Language, ours } from "../src/cli/words/catalogue.ts";
import * as several from "../src/cli/words/several.ts";
import * as start from "../src/cli/words/start.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

/** What a name in braces is filled with; `{key}`: with another sentence of the same catalogue. */
const USUAL: Record<string, string | { key: string }> = {
  ...{ dir: "~/.claude", given: "a b", name: "web", host: "dsh", hosts: "claude-code, dsh" },
  ...{ path: "/opt/bin/dsh", version: "0.4.0", pid: "4242", was: "0.3.0", why: "EACCES" },
  ...{ command: "batolin line share team", how: "path", list: "/usr/bin/dsh (0.2.0)" },
  ...{
    range: ">=0.3.0",
    hook: { key: "did_added" },
    skill: { key: "did_unchanged" },
    more: "",
    what: "dsh",
    back: "",
  },
  ...{ result: "updated", line: "team", lines: "team", device: "laptop", finding: "…" },
  ...{ all: "a", next: "b" },
};
const OWN: Record<string, Record<string, string | { key: string }>> = {
  version_is: { version: "0.3.0" },
  ...Object.fromEntries(
    ["exe", "exe_none", "exe_none_wants", "exe_not_there", "exe_gone"].map((k) => [
      k,
      { command: "dsh", why: { key: "passed" } },
    ]),
  ),
  hub_restarted: { was: { key: "version_older" } },
  hub_newer: { was: { key: "version_is" } },
  hub_newer_opens: { was: { key: "version_is" }, start: "batolin hub start" },
  hub_busy: { was: { key: "version_is" }, why: { key: "busy_moving" } },
  hub_not_told: { was: { key: "version_is" }, start: "batolin hub start" },
  hub_not_stopped: { start: "batolin hub start" },
  hub_gone: { start: "batolin hub start" },
  account_in: { more: { key: "allowed" } },
  account_taken: { more: { key: "not_allowed" } },
  dsh_no_longer: { back: { key: "dsh_put_back" } },
};

function drawn(language: Language): string {
  const out: string[] = [];
  for (const [title, { en, zh }, words] of [
    ["start", start, start.startWords(language)],
    ["start --several", several, several.severalWords(language)],
  ] as const) {
    assert.deepEqual(Object.keys(zh), Object.keys(en), "in one order");
    out.push(`# ${title}`);
    const say = words as unknown as (key: string, given?: object) => string;
    const text = (key: string): string[] => {
      const its = (en as Record<string, string | { one: string; other: string }>)[key];
      assert.ok(its !== undefined, key);
      const names = [...JSON.stringify(its).matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string);
      const given = (n: number) =>
        Object.fromEntries(
          names.map((name) => {
            if (name === "n") return [name, n];
            const v = OWN[key]?.[name] ?? USUAL[name];
            assert.ok(v !== undefined, `${key}: ${name}`);
            return [name, typeof v === "string" ? v : ours(text(v.key)[0] as string)];
          }),
        );
      if (names.length === 0) return [say(key)];
      return typeof its === "string" ? [say(key, given(3))] : [1, 3].map((n) => say(key, given(n)));
    };
    for (const key of Object.keys(en)) out.push(...text(key).map((t) => `${key}: ${t}`));
    out.push("");
  }
  return out.join("\n");
}

describe("each sentence of batolin start's, in both languages", () => {
  // Fails if one changes in either language: read both, side by side (test/fixtures/
  // start-says.*.txt; BATOLIN_TEST_WRITE=1 writes them anew).
  it("as kept", () => {
    for (const language of ["en", "zh"] as const) {
      const file = new URL(`./fixtures/start-says.${language}.txt`, import.meta.url);
      if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, drawn(language));
      assert.equal(drawn(language), readFileSync(file, "utf8"), language);
    }
  });

  // Fails if how to change the language cannot be counted, and start, all done, fails for that.
  it("how to change the language, where it cannot be counted: said", (t) => {
    const { home } = new Sandbox(t);
    assert.equal(tellsLanguage(home), true);
    chmodSync(home, 0o500);
    const told = [1, 2, 3, 4].map(() => tellsLanguage(home));
    chmodSync(home, 0o700);
    assert.deepEqual(told, [true, true, true, true]);
  });

  // Fails if what is wrong with the command is said in the language of standard output: with that
  // one a terminal and the other a file, or the other way round, one of them is Chinese in a file.
  it("a mistake in the command: in the language of where it is written", async () => {
    const run = (out: Language, err: Language) =>
      startCommand().run(
        {
          ...{ env: {}, json: false, stdin: Readable.from([]) },
          ...{ stdout: new PassThrough(), stderr: new PassThrough() },
          language: async (stream: string) => (stream === "stdout" ? out : err),
        } as unknown as CommandContext,
        { values: {}, positionals: ["x"] },
      ) as Promise<unknown>;
    const says = (message: string) => (e: unknown) =>
      e instanceof UsageError && e.message === message;
    await assert.rejects(run("en", "zh"), says("后面不能再写别的"));
    await assert.rejects(run("zh", "en"), says("takes no arguments"));
  });
});
