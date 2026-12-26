// What batolin start asks, in both languages (0054): every question as it is drawn, and as it is put
// where no menu can be drawn; and what Enter, the input's end and Ctrl-C come to there.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import type { AllowAccount } from "../src/cli/allow-question.ts";
import type { Account, SingleHost } from "../src/cli/commands/start.ts";
import { type Choice, type Question, Steps } from "../src/cli/look.ts";
import { askAll, GaveUp, type Questions } from "../src/cli/start-questions.ts";
import type { Language } from "../src/cli/words/catalogue.ts";

const ENTER = "\r";
const DOWN = "\x1b[B";
const HOME = "/home/alice";

/** The run's questions, kept as they are put; `keys` are typed one question after another. */
class Kept extends Steps {
  readonly pages: string[] = [];
  readonly titles: string[] = [];
  private readonly stdin: PassThrough;
  private readonly keys: string[];
  private readonly drawn: boolean;

  constructor(language: Language, stdin: PassThrough, keys: string[]) {
    const output = Object.assign(new PassThrough(), { isTTY: true, columns: 100 });
    output.resume();
    const signal = new AbortController().signal;
    super({ input: stdin, output, signal }, { NO_COLOR: "1", LANG: "en_US.UTF-8" }, language);
    this.stdin = stdin;
    this.keys = keys;
    this.drawn = "setRawMode" in stdin;
  }
  private page(q: Question, choices: readonly Choice[], more: string[] = []): void {
    this.titles.push(q.title);
    // Without raw mode nothing of it is drawn.
    if (!this.drawn) return;
    const rows = choices.map((c) => {
      const mark = c.locked ? "[x]" : c.selected === undefined ? " - " : c.selected ? "[x]" : "[ ]";
      return `  ${mark} ${c.label}${c.hint === undefined ? "" : `  | ${c.hint}`}`;
    });
    const own = more.map((m) => `   -  ${m}`);
    this.pages.push([q.title, ...(q.before ?? []), ...rows, ...own, ...(q.after ?? [])].join("\n"));
    this.stdin.write(this.keys.shift() ?? ENTER);
  }
  override one(...[q, choices, o]: Parameters<Steps["one"]>): ReturnType<Steps["one"]> {
    this.page(q, choices);
    return super.one(q, choices, o);
  }
  override some(...[q, choices, o]: Parameters<Steps["some"]>): ReturnType<Steps["some"]> {
    this.page(q, choices, [...(o.extra === undefined ? [] : [o.extra]), `(${o.none})`]);
    return super.some(q, choices, o);
  }
  override type(...[q, initial, wrong, o]: Parameters<Steps["type"]>): ReturnType<Steps["type"]> {
    this.page(q, [], [initial]);
    return super.type(q, initial, wrong, o);
  }
  override step(title: string, answers: readonly string[] = [], ...rest: []): void {
    if (answers.length > 0) this.pages.push(`${title}: ${answers.join(" / ")}`);
    super.step(title, answers, ...rest);
  }
  override say(text: string): void {
    this.pages.push(text);
    super.say(text);
  }
}

const account = (dir: string, found_by: Account["found_by"], selected = false): Account =>
  ({ host: "claude-code", config_dir: `${HOME}/${dir}`, found_by, selected }) as Account;
const single = (host: string, dir: string | null, found_by: string, enabled = false): SingleHost =>
  ({ host, label: host, config_dir: dir, found_by, enabled, selected: enabled }) as SingleHost;
const allowed = (dir: string, o: Partial<AllowAccount> = {}): AllowAccount => ({
  dir: `${HOME}/${dir}`,
  allowed: false,
  answered: false,
  ...o,
});

interface Rig {
  /** Keys, one string for each question; or the lines typed where no menu can be drawn. */
  keys?: string[];
  typed?: (string | null)[];
  over?: Partial<Questions>;
}

function rig(language: Language, r: Rig = {}) {
  const raw = r.typed === undefined;
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    ...(raw ? { setRawMode: () => {} } : {}),
  });
  const steps = new Kept(language, stdin, [...(r.keys ?? [])]);
  const lines = [...(r.typed ?? [])];
  const asked: string[] = [];
  const q: Questions = {
    language,
    steps,
    term: { input: stdin, output: new PassThrough(), signal: new AbortController().signal },
    ask: async (question) => {
      asked.push(question);
      return lines.length === 0 ? "" : (lines.shift() as string | null);
    },
    accounts: [
      account(".claude", "default", true),
      account("scan", "scan", true),
      account("run", "resident", true),
      account("env", "env"),
      account("other", "home"),
      account("mine", "given", true),
    ],
    singles: [
      single("antigravity", null, "home"),
      single("dsh", `${HOME}/.dsh`, "default"),
      single("codex", `${HOME}/.codex`, "default"),
      single("codex", `${HOME}/codex-2`, "scan", true),
      single("codex", `${HOME}/codex-3`, "env"),
      single("opencode", null, "home"),
    ],
    before: false,
    declined: () => false,
    add: () => {},
    look: (dir) => ({ dir, like: false }),
    isDir: (dir) => !dir.endsWith("/env"),
    allows: () => [allowed(".claude"), allowed("scan")],
    dsh: () => ({ dshHome: `${HOME}/.dsh`, profiles: ["sdk", "work"], declined: [] }),
    line: true,
    ...r.over,
  };
  return { q, steps, asked };
}

describe("what batolin start asks, in both languages", () => {
  // Fails if a question changes in either language: read both, side by side
  // (test/fixtures/start-questions.*.txt; BATOLIN_TEST_WRITE=1 writes them anew).
  it("every question, as kept", async () => {
    const drawn: string[][] = [];
    for (const language of ["en", "zh"] as const) {
      const out: string[] = [];
      const part = (title: string, r: ReturnType<typeof rig>) => {
        out.push(`# ${title}`, ...r.steps.pages, ...r.asked, "");
      };
      const menus = rig(language, { keys: [ENTER, ENTER, `${DOWN}${ENTER}`] });
      await askAll(menus.q);
      part("a new computer, with menus", menus);
      const typed = rig(language, { typed: ["", "", "", "", "y"] });
      await askAll(typed.q);
      part("the same where no menu can be drawn", typed);
      const allows: [string, AllowAccount[]][] = [
        ["one account", [allowed("a")]],
        ["one more since", [allowed("a", { answered: true }), allowed("b"), allowed("c")]],
        ["one allowed", [allowed("a", { allowed: true }), allowed("b"), allowed("c")]],
      ];
      const none = { accounts: [], singles: [], before: true, line: false };
      for (const [what, all] of allows) {
        // The third choice, where there is one: the accounts by name.
        const keys = [`${DOWN}${DOWN}${ENTER}`];
        const m = rig(language, { keys, over: { ...none, allows: () => all } });
        await askAll(m.q);
        part(`not asking any more: ${what}`, m);
        const t = rig(language, { typed: [], over: { ...none, allows: () => all } });
        await askAll(t.q);
        part(`not asking any more: ${what}, no menu`, t);
      }
      const one = { profiles: ["sdk"], declined: [], dshHome: `${HOME}/.dsh` };
      const dsh = { ...none, allows: null, singles: [single("dsh", null, "default")] };
      const plugin = rig(language, { over: { ...dsh, dsh: () => one } });
      await askAll(plugin.q);
      part("dsh with one profile", plugin);
      const taken = [single("dsh", null, "default", true)];
      const later = rig(language, { over: { ...dsh, singles: taken, dsh: () => one } });
      await askAll(later.q);
      part("a profile more", later);
      // The path's list is the last entry; what is typed there does not look like an account.
      const end = `${DOWN.repeat(9)}${ENTER}`;
      const path = rig(language, {
        keys: [end, `/srv/x${ENTER}`, ENTER, ENTER],
        over: { singles: [], allows: null, line: false },
      });
      await askAll(path.q);
      part("a path", path);
      const again = (accounts: Account[]) =>
        rig(language, {
          over: { ...none, allows: null, declined: () => true, accounts, singles: [] },
        });
      for (const accounts of [
        [account("a", "default")],
        [account("a", "default"), account("b", "scan"), account("c", "home")],
        [account("env", "default")],
        [account("env", "default"), account("c", "home")],
      ]) {
        const r = again(accounts);
        await askAll(r.q);
        part("nothing new", r);
      }
      const known = ["antigravity", "dsh"].map((h) => single(h, null, "home"));
      const hosts = rig(language, {
        over: { ...none, allows: null, declined: () => true, dsh: () => null, singles: known },
      });
      await askAll(hosts.q);
      part("nothing new of another host", hosts);
      const text = `${out.join("\n")}\n`;
      const file = new URL(`./fixtures/start-questions.${language}.txt`, import.meta.url);
      if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, text);
      assert.equal(text, readFileSync(file, "utf8"), language);
      drawn.push(text.split("\n"));
    }
    assert.equal(drawn[0]?.length, drawn[1]?.length, "line for line");
  });

  // Fails if Enter alone, or a word that is no answer, lets sessions act without asking, or takes
  // in a host nobody chose. A yes is the same letter in both languages.
  it("Enter is never a yes; only y is, in both languages", async () => {
    for (const language of ["en", "zh"] as const) {
      const over = { accounts: [], before: true, line: false, singles: [] };
      const only = { ...over, allows: () => [allowed("a")] };
      const menu = async (key: string) =>
        (await askAll(rig(language, { keys: [key], over: only }).q)).allow;
      const typed = async (text: string) =>
        (await askAll(rig(language, { typed: [text], over: only }).q)).allow;
      const no = { yes: [], no: [`${HOME}/a`] };
      const yes = { yes: [`${HOME}/a`], no: [] };
      assert.deepEqual(await menu(ENTER), no, language);
      assert.deepEqual(await menu(`${DOWN}${ENTER}`), yes, language);
      for (const text of ["", "n", "是", "确认", "好", "yep"]) {
        assert.deepEqual(await typed(text), no, `${language}: ${text}`);
      }
      for (const text of ["y", "Y", " yes "]) {
        assert.deepEqual(await typed(text), yes, `${language}: ${text}`);
      }
      const singles = [single("antigravity", null, "home")];
      const host = rig(language, { typed: [""], over: { ...over, allows: null, singles } });
      assert.deepEqual((await askAll(host.q)).declined, [{ host: "antigravity", dir: null }]);
      assert.equal(singles[0]?.selected, false, language);
    }
  });

  // Fails if a word that is no answer takes in an account or a host, or puts batolin's plugin into a
  // profile, where no menu can be drawn: each question there that a y would have done something at.
  it("no other word is a yes at any question, in both languages", async () => {
    const dshHome = `${HOME}/.dsh`;
    const offers: [string, string[]][] = [
      ["one profile, with the host's Yes", ["web"]],
      ["several, one by one", ["web", "tui"]],
    ];
    for (const language of ["en", "zh"] as const) {
      for (const [what, profiles] of offers) {
        for (const dshIn of [false, true]) {
          const go = async (word: string) => {
            const typed = Array<string>(20).fill(word);
            const singles = [
              single("antigravity", null, "home"),
              single("dsh", dshHome, "default", dshIn),
              single("codex", `${HOME}/.codex`, "default"),
              single("codex", `${HOME}/codex-3`, "env"),
            ];
            const dsh = () => ({ dshHome, profiles, declined: [] });
            const r = rig(language, { typed, over: { singles, dsh, line: false } });
            const answers = await askAll(r.q);
            return {
              asked: r.asked.length,
              accounts: r.q.accounts.filter((a) => a.selected).map((a) => a.config_dir),
              hosts: singles.filter((s) => s.selected && !s.enabled).map((s) => s.host),
              profiles: answers.dsh.get(dshHome)?.profiles ?? [],
              allow: answers.allow?.yes.length,
            };
          };
          const label = `${language}: ${what}, dsh ${dshIn ? "in" : "not in"}`;
          const y = await go("y");
          // A y does something at each of them: else a word that did nothing would show nothing.
          assert.equal(y.accounts.length, 6, label);
          const hosts = ["antigravity", ...(dshIn ? [] : ["dsh"]), "codex", "codex"];
          assert.deepEqual(y.hosts, hosts, label);
          assert.deepEqual(y.profiles, profiles, label);
          assert.equal(y.allow, 2, label);
          for (const word of ["n", "是", "确认", "好", "yep"]) {
            const r = await go(word);
            assert.deepEqual(r.accounts, [`${HOME}/.claude`, `${HOME}/scan`], `${label}: ${word}`);
            assert.deepEqual([r.hosts, r.profiles, r.allow], [[], [], 0], `${label}: ${word}`);
          }
        }
      }
    }
  });

  // Fails if giving up at a question is taken for an answer to it: something would be written.
  it("the input's end, Ctrl-C and Ctrl-D give up, at every question", async () => {
    const language = "zh";
    const whole = rig(language);
    await askAll(whole.q);
    const count = whole.steps.titles.length;
    assert.ok(count >= 6, String(count));
    for (let at = 0; at < count; at++) {
      for (const key of ["\x03", "\x04"]) {
        const r = rig(language, { keys: [...Array<string>(at).fill(ENTER), key] });
        await assert.rejects(askAll(r.q), GaveUp, `${JSON.stringify(key)} at ${at}`);
        assert.equal(r.steps.titles.length, at + 1, "nothing asked after it");
      }
    }
    const lines = rig(language, { typed: [] });
    await askAll(lines.q);
    for (let at = 0; at < lines.asked.length; at++) {
      const r = rig(language, { typed: [...Array<string>(at).fill(""), null] });
      await assert.rejects(askAll(r.q), GaveUp, `the end at ${at}`);
      assert.equal(r.asked.length, at + 1, "nothing asked after it");
    }
  });
});
