// What batolin start asks a person in a terminal (4.13, decision record 0049): a step for each host,
// batolin's commands, dsh's profiles, the default line. All of it before anything is written: giving
// up at any of them gives up the whole start. How it looks is look.ts's.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { AbortedError } from "../client.ts";
import type { AllowAnswer } from "./allow-question.ts";
import { askAllow } from "./allow-question.ts";
import type { Found } from "./commands/several.ts";
import type { Account, FoundBy, SingleHost } from "./commands/start.ts";
import type { Choice, Question, Steps, Unanswered } from "./look.ts";
import { type Terminal, visible } from "./picker.ts";
import type { Language } from "./words/catalogue.ts";
import { type QuestionWords, questionWords } from "./words/start-questions.ts";

/** One line of an answer, for a terminal without raw mode; null once the input has ended. */
export type AskText = (question: string) => Promise<string | null>;

/** The person gave up: nothing is written. */
export class GaveUp extends Error {}

/** The dsh profiles batolin's plugin may be put into. */
export interface DshOffer {
  dshHome: string;
  /** Those without it; asked about when one of them is new. */
  profiles: string[];
  /** Those of them it was not wanted in at an earlier start. */
  declined: string[];
}

export interface Questions {
  /** The command's: English until it is said in Chinese whole (decision 0054). */
  language: Language;
  steps: Steps;
  term: Terminal;
  ask: AskText;
  accounts: Account[];
  singles: SingleHost[];
  /** Whether batolin start was gone through here before: then only what is new is asked about. */
  before: boolean;
  /** Whether a person did not want this one at an earlier start. */
  declined: (f: Found) => boolean;
  add: (dir: string, found_by: FoundBy, selected: boolean) => void;
  /** What a typed path is, or why it is none. */
  look: (typed: string) => { dir: string; like: boolean } | { wrong: string };
  isDir: (dir: string) => boolean;
  /** Null: not asked (--allow-batolin). */
  allows: (() => Parameters<typeof askAllow>[1]) | null;
  /** What dsh offers for an account chosen. */
  dsh: (s: SingleHost) => DshOffer | null;
  /** Whether the default line is asked for: never set yet. */
  line: boolean;
}

/** Of a dsh account: the profiles chosen, and those not (null: not asked). */
export interface DshAnswer {
  profiles: string[];
  declined: string[] | null;
}

export interface Answers {
  /** Asked about and not wanted. */
  declined: Found[];
  allow: Exclude<AllowAnswer, "aborted" | "interrupted"> | null;
  /** By dsh account. */
  dsh: Map<string, DshAnswer>;
  line: string | null;
}

const say = (q: Questions) => questionWords(q.language);

const accountsQuestion = (words: QuestionWords): Question => ({
  title: words("accounts"),
  before: [words("accounts_why")],
  after: [words("accounts_later")],
});

const lineQuestion = (words: QuestionWords): Question => ({
  title: words("line"),
  before: [words("line_why")],
  after: [words("line_later")],
});

/** A host other than Claude Code, as its step names it. */
interface HostWords {
  name: string;
  /** What its config directory is when none is given. */
  dir: string;
  /** Several accounts of it can be taken in. */
  several: boolean;
}

/** The hosts beside Claude Code, in the order they are asked about. */
const HOSTS = {
  antigravity: { name: "Antigravity", dir: "", several: false },
  dsh: { name: "dsh", dir: "~/.dsh", several: true },
  codex: { name: "Codex", dir: "~/.codex", several: true },
  opencode: { name: "OpenCode", dir: "", several: false },
} as const satisfies Record<string, HostWords>;
type Host = keyof typeof HOSTS;

/** How an account was found, for a person. */
export const foundBy = (how: FoundBy, language: Language): string =>
  questionWords(language)(`by_${how}`);

const no = (words: QuestionWords): Choice => ({ label: words("not_now"), hint: words("default") });

const yes = (text: string | null) => /^y(es)?$/i.test(text?.trim() ?? "");

/** Asks all there is to ask. Throws GaveUp, or AbortedError for a signal. */
export async function askAll(q: Questions): Promise<Answers> {
  const declined = await askAccounts(q);
  const dsh: Answers["dsh"] = new Map();
  declined.push(...(await askHosts(q, dsh)));
  const allow = q.allows === null ? null : await askAllow(q.steps, q.allows(), q.ask, q.language);
  if (allow === "interrupted") throw interrupted(q);
  if (allow === "aborted") throw new GaveUp();
  return { declined, allow, dsh, line: q.line ? await askLine(q) : null };
}

const interrupted = (q: Questions) => new AbortedError("batolin start", q.term.signal.reason);

/** `r` when it is an answer, or no raw mode; anything else ends the asking. */
function answered<T>(q: Questions, r: T | Unanswered): T | "no_raw" {
  if (r === "interrupted") throw interrupted(q);
  if (r === "aborted" || r === "eof") throw new GaveUp();
  return r;
}

/** A question of one line without raw mode; the input's end gives up. */
async function askText(q: Questions, question: string): Promise<string> {
  const r = await q.ask(question);
  if (q.term.signal.aborted) throw interrupted(q);
  if (r === null) throw new GaveUp();
  return r;
}

/** Yes or No, No by default; the same without raw mode. */
async function askYes(
  q: Questions,
  question: Question,
  more: string | null = null,
): Promise<boolean> {
  const words = say(q);
  const label = more ?? words("yes");
  const at = answered(q, await q.steps.one(question, [no(words), { label }]));
  if (at !== "no_raw") return at === 1;
  for (const line of question.before ?? []) q.steps.say(line);
  return yes(
    await askText(
      q,
      `${visible(more === null ? question.title : words("what_how", { what: question.title, how: more }))} [y/N] `,
    ),
  );
}

/** A host with nothing new: how many are in, how many were not wanted, and how to add one. */
function inAlready(taken: number, declined: number, command: string, words: QuestionWords): string {
  const others = String(declined);
  if (taken === 0) {
    return declined === 0
      ? words("in_none", { command })
      : words("in_none_found", { others, command });
  }
  return declined === 0
    ? words("in_all", { n: taken, command })
    : words("in_some", { n: taken, others, command });
}

/**
 * Claude Code's step: the accounts, those in already and the default one not to be unmarked (that
 * would not take them out), and a last entry to add one by its path. Not asked again when start was
 * gone through here and nothing new was found; those not wanted then are listed with what is new.
 * The accounts not wanted now.
 */
async function askAccounts(q: Questions): Promise<Found[]> {
  const words = say(q);
  const isIn = (a: Account) => a.found_by === "default" || a.found_by === "scan";
  const found = (a: Account): Found => ({ host: a.host, dir: a.config_dir });
  const others = q.accounts.filter((a) => !isIn(a));
  // One named now (--account) is wanted, whatever was answered before.
  const unwanted = (a: Account) => a.found_by !== "given" && q.declined(found(a));
  if (q.before && others.every(unwanted)) {
    // The default one is always in, but there is none before Claude Code was opened once.
    const used = q.accounts.filter((a) => isIn(a) && q.isDir(a.config_dir)).length;
    q.steps.step("Claude Code", [
      inAlready(used, others.length, "batolin account add <directory>", words),
    ]);
    return [];
  }
  let cursor: number | undefined;
  for (;;) {
    const choices = q.accounts.map((a) => ({
      label: a.config_dir,
      hint: q.isDir(a.config_dir)
        ? words(`by_${a.found_by}`)
        : words("not_used", { how: words(`by_${a.found_by}`) }),
      selected: a.selected,
      locked: isIn(a),
    }));
    const o = {
      extra: words("add_path"),
      none: words("none"),
      ...(cursor === undefined ? {} : { cursor }),
    };
    const r = await q.steps.some(accountsQuestion(words), choices, o);
    choices.forEach((c, i) => {
      (q.accounts[i] as Account).selected = c.selected;
    });
    cursor = r.cursor;
    const ending = answered(q, r.ending);
    if (ending === "extra") {
      await addPath(q);
      continue;
    }
    if (ending === "no_raw") await askEachAccount(q, isIn);
    return q.accounts.filter((a) => !isIn(a) && !a.selected).map(found);
  }
}

async function askEachAccount(q: Questions, isIn: (a: Account) => boolean): Promise<void> {
  const words = say(q);
  q.steps.say(words("accounts_why"));
  for (const a of q.accounts) {
    const what = words("what_how", { what: a.config_dir, how: words(`by_${a.found_by}`) });
    if (isIn(a)) {
      q.steps.say(what);
      continue;
    }
    const text = await askText(
      q,
      `${words("take_in", { what: visible(what) })} ${a.selected ? "[Y/n]" : "[y/N]"} `,
    );
    if (text.trim() !== "") a.selected = yes(text);
  }
}

/** A path typed. Ctrl-C or Ctrl-D here go back to the list; the input's end gives up. */
async function addPath(q: Questions): Promise<void> {
  const words = say(q);
  const typed = await q.steps.type(
    {
      title: words("directory"),
      after: [words("back")],
    },
    "",
    (text) => {
      if (text === "") return null;
      const is = q.look(text);
      return "wrong" in is ? is.wrong : null;
    },
    { fleeting: true },
  );
  if (typed === "aborted" || typed === "no_raw") return;
  const given = answered(q, typed);
  if (given === "no_raw" || given.text === "") return;
  const is = q.look(given.text);
  if ("wrong" in is) return;
  if (!is.like) {
    const sure = await q.steps.one(
      {
        title: words("anyway"),
        before: [words("not_like", { dir: is.dir })],
      },
      [no(words), { label: words("yes") }],
      { fleeting: true },
    );
    if (sure === "aborted") return;
    if (answered(q, sure) !== 1) return;
  }
  q.add(is.dir, "given", true);
}

/**
 * A step for each other host that has something to be asked, or said, of; dsh's profiles right after
 * dsh. Those not wanted now.
 */
async function askHosts(q: Questions, dsh: Answers["dsh"]): Promise<Found[]> {
  const words = say(q);
  const declined: Found[] = [];
  const found = (s: SingleHost): Found => ({ host: s.host, dir: s.config_dir ?? null });
  for (const host of Object.keys(HOSTS) as Host[]) {
    const its = HOSTS[host];
    const all = q.singles.filter((s) => s.host === host);
    if (all.length === 0) continue;
    const blocked = all.filter((s) => s.blocked !== undefined);
    const open = all.filter((s) => !s.enabled && s.blocked === undefined);
    const add = `batolin account add --host ${host}`;
    if (open.every((s) => q.declined(found(s)))) {
      const taken = all.length - blocked.length - open.length;
      const said = blocked.map((s) => s.blocked as string);
      if (its.several) said.unshift(inAlready(taken, open.length, add, words));
      else if (taken > 0) said.unshift(words("by_scan"));
      else if (open.length > 0) said.unshift(words("host_found", { command: add }));
      q.steps.step(its.name, said);
      await askProfiles(q, all, dsh);
      continue;
    }
    if (all.length === 1) {
      const s = open[0] as SingleHost;
      // One profile to put the plugin into: it comes with the Yes.
      const offer = host === "dsh" ? q.dsh(s) : null;
      if (offer?.profiles.length === 1) {
        const name = offer.profiles[0] as string;
        const label = words("yes_plugin", { name });
        s.selected = await askYes(q, hostQuestion(words, host, s, add), label);
        if (s.selected) dsh.set(offer.dshHome, { profiles: [name], declined: [] });
        else declined.push(found(s));
        continue;
      }
      s.selected = await askYes(q, hostQuestion(words, host, s, add));
    } else await askSeveral(q, host, all, words("later", { command: add }));
    await askProfiles(q, all, dsh);
    declined.push(...open.filter((s) => !s.selected).map(found));
  }
  return declined;
}

const hostQuestion = (words: QuestionWords, host: Host, s: SingleHost, add: string): Question => ({
  title: words("host", { host: HOSTS[host].name }),
  before: [
    host === "antigravity"
      ? words("antigravity_here")
      : words(`${host}_here`, { dir: s.config_dir ?? HOSTS[host].dir }),
  ],
  after: [words("later", { command: add })],
});

/** For each dsh account that is in, or chosen now: the profiles without batolin's plugin. */
async function askProfiles(q: Questions, all: SingleHost[], dsh: Answers["dsh"]): Promise<void> {
  for (const s of all.filter((x) => x.host === "dsh" && x.selected)) {
    const offer = q.dsh(s);
    if (offer !== null) dsh.set(offer.dshHome, await askDsh(q, offer));
  }
}

/** A host with several accounts: those in already not to be unmarked, none marked otherwise. */
async function askSeveral(
  q: Questions,
  host: Host,
  all: SingleHost[],
  later: string,
): Promise<void> {
  const words = say(q);
  const { name } = HOSTS[host];
  const choices = all.map((s) => ({
    label: s.config_dir ?? s.label,
    hint: s.enabled
      ? words("by_scan")
      : s.found_by === "default"
        ? words("by_default_short")
        : words(`by_${s.found_by ?? "home"}`),
    selected: s.selected,
    locked: s.enabled,
  }));
  const title = words("host_accounts", { host: name });
  // One with a single login has one entry, asked as a yes or no.
  const before = host === "dsh" || host === "codex" ? [words(`${host}_unmarked`)] : [];
  const r = await q.steps.some({ title, before, after: [later] }, choices, { none: words("none") });
  if (answered(q, r.ending) !== "no_raw") {
    choices.forEach((c, i) => {
      (all[i] as SingleHost).selected = c.selected;
    });
    return;
  }
  for (const s of all) {
    const its = { host: name, dir: s.config_dir ?? s.label };
    if (s.enabled) {
      q.steps.say(words("what_how", { what: words("host_account", its), how: words("by_scan") }));
      continue;
    }
    const question = words("take_in_host", { ...its, dir: visible(its.dir) });
    s.selected = yes(await askText(q, `${question} [y/N] `));
  }
}

/** The profiles batolin's plugin goes into; none unless chosen. */
async function askDsh(q: Questions, o: DshOffer): Promise<DshAnswer> {
  const words = say(q);
  let profiles: string[] = [];
  const asks = o.profiles.some((n) => !o.declined.includes(n));
  const why = words("a_profile");
  const after = [words("profiles_later")];
  if (asks && o.profiles.length === 1) {
    const name = o.profiles[0] as string;
    const title = words("put_plugin", { name });
    if (await askYes(q, { title, before: [why], after })) profiles = [name];
  } else if (asks) {
    const choices = o.profiles.map((label) => ({ label, selected: false }));
    const question = { title: words("which_profiles"), before: [why], after };
    const r = await q.steps.some(question, choices, { none: words("none") });
    if (answered(q, r.ending) === "no_raw") {
      for (const name of o.profiles) {
        const text = `${words("put_plugin", { name: visible(name) })} [y/N] `;
        if (yes(await askText(q, text))) profiles.push(name);
      }
    } else profiles = choices.filter((c) => c.selected).map((c) => c.label);
  }
  return { profiles, declined: asks ? o.profiles.filter((n) => !profiles.includes(n)) : null };
}

/** The line that commands a person types use when they name none (4.13 step 3). */
async function askLine(q: Questions): Promise<string> {
  const words = say(q);
  const question = lineQuestion(words);
  const wrong = (text: string) => (isName(text) ? null : words("line_form"));
  const r = answered(q, await q.steps.type(question, "default", wrong));
  if (r !== "no_raw") return r.text;
  for (const line of [...(question.before ?? []), ...(question.after ?? [])]) q.steps.say(line);
  for (;;) {
    const text = (await askText(q, `${question.title} [default]: `)).trim();
    if (text === "") return "default";
    const why = wrong(text);
    if (why === null) return text;
    q.steps.say(why);
  }
}
