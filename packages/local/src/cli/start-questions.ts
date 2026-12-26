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

const ACCOUNTS: Question = {
  title: "Which Claude Code accounts should batolin work with?",
  before: [
    "batolin lets sessions message each other. In each account you mark, it adds a hook and a skill, so that its sessions know how. Enter alone takes those marked.",
  ],
  after: [
    "Later: batolin account add <directory>, or batolin account rm <directory> to take one out.",
  ],
};
const ADD_PATH = "Add a path…";

/** What a line is, said where the word first comes up. */
export const A_LINE =
  "A line is a group of sessions that message each other, for example one per project.";

const LINE: Question = {
  title: "Pick a default line",
  before: [`${A_LINE} Commands you type use this one when you don't name another.`],
  after: [
    'Enter keeps "default". It applies to this whole computer, whatever directory you are in. Change it later: batolin line use <line>',
  ],
};

/** A host other than Claude Code, as its step names it. */
interface HostWords {
  name: string;
  /** Where it is, for the question whether to take it in. */
  here: (s: SingleHost) => string;
  /** What it cannot do when it is not taken in. */
  without: string;
  /** Several accounts may be taken in: how to add one later. */
  several: boolean;
}
const HOSTS: Record<string, HostWords> = {
  antigravity: {
    name: "Antigravity",
    here: () => "Antigravity is on this computer (one login: the app and agy).",
    without: "its conversations cannot take part",
    several: false,
  },
  dsh: {
    name: "dsh",
    here: (s) => `dsh is on this computer (${s.config_dir ?? "~/.dsh"}).`,
    without: "the sessions you open in dsh cannot take part",
    several: true,
  },
  codex: {
    name: "Codex",
    here: (s) => `Codex is on this computer (${s.config_dir ?? "~/.codex"}).`,
    without: "batolin cannot start Codex sessions",
    several: true,
  },
  opencode: {
    name: "OpenCode",
    here: () => "OpenCode is on this computer (one login).",
    without: "batolin cannot start OpenCode sessions",
    several: false,
  },
};

/** How an account was found, in words for the list. */
export const FOUND_BY: Record<FoundBy, string> = {
  default: "the default, always in",
  scan: "taken in",
  resident: "a running session uses it",
  env: "set in this environment",
  home: "found in your home directory",
  given: "added by you",
};

const NO: Choice = { label: "No, not now", hint: "default" };

const yes = (text: string | null) => /^y(es)?$/i.test(text?.trim() ?? "");

/** Asks all there is to ask. Throws GaveUp, or AbortedError for a signal. */
export async function askAll(q: Questions): Promise<Answers> {
  const declined = await askAccounts(q);
  const dsh: Answers["dsh"] = new Map();
  declined.push(...(await askHosts(q, dsh)));
  const allow = q.allows === null ? null : await askAllow(q.steps, q.allows(), q.ask);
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
async function askYes(q: Questions, question: Question, label = "Yes"): Promise<boolean> {
  const at = answered(q, await q.steps.one(question, [NO, { label }]));
  if (at !== "no_raw") return at === 1;
  for (const line of question.before ?? []) q.steps.say(line);
  const what = label === "Yes" ? "" : ` (${label})`;
  return yes(await askText(q, `${visible(`${question.title}${what}`)} [y/N] `));
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** A host with nothing new: how many are in, how many were not wanted, and how to add one. */
function inAlready(taken: number, declined: number, add: string): string {
  const said = [
    ...(taken > 0 ? [`${count(taken, "account")} taken in`] : declined > 0 ? [] : ["not used yet"]),
    ...(declined > 0 ? [`${declined} found and not taken in`] : []),
  ];
  return `${said.join(", ")}; ${add} adds ${taken > 0 && declined === 0 ? "another" : "one"}`;
}

/**
 * Claude Code's step: the accounts, those in already and the default one not to be unmarked (that
 * would not take them out), and a last entry to add one by its path. Not asked again when start was
 * gone through here and nothing new was found; those not wanted then are listed with what is new.
 * The accounts not wanted now.
 */
async function askAccounts(q: Questions): Promise<Found[]> {
  const isIn = (a: Account) => a.found_by === "default" || a.found_by === "scan";
  const found = (a: Account): Found => ({ host: a.host, dir: a.config_dir });
  const others = q.accounts.filter((a) => !isIn(a));
  // One named now (--account) is wanted, whatever was answered before.
  const unwanted = (a: Account) => a.found_by !== "given" && q.declined(found(a));
  if (q.before && others.every(unwanted)) {
    // The default one is always in, but there is none before Claude Code was opened once.
    const used = q.accounts.filter((a) => isIn(a) && q.isDir(a.config_dir)).length;
    q.steps.step("Claude Code", [
      inAlready(used, others.length, "batolin account add <directory>"),
    ]);
    return [];
  }
  let cursor: number | undefined;
  for (;;) {
    const choices = q.accounts.map((a) => ({
      label: a.config_dir,
      hint: `${FOUND_BY[a.found_by]}${q.isDir(a.config_dir) ? "" : ", not used yet"}`,
      selected: a.selected,
      locked: isIn(a),
    }));
    const o = { extra: ADD_PATH, none: "none", ...(cursor === undefined ? {} : { cursor }) };
    const r = await q.steps.some(ACCOUNTS, choices, o);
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
  for (const line of ACCOUNTS.before ?? []) q.steps.say(line);
  for (const a of q.accounts) {
    const what = `${a.config_dir} (${FOUND_BY[a.found_by]})`;
    if (isIn(a)) {
      q.steps.say(what);
      continue;
    }
    const text = await askText(q, `Take in ${visible(what)}? ${a.selected ? "[Y/n]" : "[y/N]"} `);
    if (text.trim() !== "") a.selected = yes(text);
  }
}

/** A path typed. Ctrl-C or Ctrl-D here go back to the list; the input's end gives up. */
async function addPath(q: Questions): Promise<void> {
  const typed = await q.steps.type(
    {
      title: "The account's configuration directory",
      after: ["Ctrl-C goes back to the list."],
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
        title: "Take it in anyway?",
        before: [
          `${is.dir} does not look like a Claude Code account directory (no projects/ or .claude.json).`,
        ],
      },
      [NO, { label: "Yes" }],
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
  const declined: Found[] = [];
  const found = (s: SingleHost): Found => ({ host: s.host, dir: s.config_dir ?? null });
  for (const [host, words] of Object.entries(HOSTS)) {
    const all = q.singles.filter((s) => s.host === host);
    if (all.length === 0) continue;
    const blocked = all.filter((s) => s.blocked !== undefined);
    const open = all.filter((s) => !s.enabled && s.blocked === undefined);
    const add = `batolin account add --host ${host}`;
    if (open.every((s) => q.declined(found(s)))) {
      const taken = all.length - blocked.length - open.length;
      const said = blocked.map((s) => s.blocked as string);
      if (words.several) said.unshift(inAlready(taken, open.length, add));
      else if (taken > 0) said.unshift("taken in");
      else if (open.length > 0) said.unshift(`found and not taken in; ${add} takes it in`);
      q.steps.step(words.name, said);
      await askProfiles(q, all, dsh);
      continue;
    }
    if (all.length === 1) {
      const s = open[0] as SingleHost;
      // One profile to put the plugin into: it comes with the Yes.
      const offer = host === "dsh" ? q.dsh(s) : null;
      if (offer?.profiles.length === 1) {
        const name = offer.profiles[0] as string;
        const label = `Yes, with batolin's plugin in the profile ${name}`;
        s.selected = await askYes(q, hostQuestion(words, s, add), label);
        if (s.selected) dsh.set(offer.dshHome, { profiles: [name], declined: [] });
        else declined.push(found(s));
        continue;
      }
      s.selected = await askYes(q, hostQuestion(words, s, add));
    } else await askSeveral(q, words, all, `Later: ${add}`);
    await askProfiles(q, all, dsh);
    declined.push(...open.filter((s) => !s.selected).map(found));
  }
  return declined;
}

const hostQuestion = (words: HostWords, s: SingleHost, add: string): Question => ({
  title: `Should batolin work with ${words.name} too?`,
  before: [`${words.here(s)} With No, ${words.without}.`],
  after: [`Later: ${add}`],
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
  words: HostWords,
  all: SingleHost[],
  later: string,
): Promise<void> {
  const choices = all.map((s) => ({
    label: s.config_dir ?? s.label,
    hint: s.enabled ? FOUND_BY.scan : FOUND_BY[s.found_by ?? "home"].replace(", always in", ""),
    selected: s.selected,
    locked: s.enabled,
  }));
  const title = `Which ${words.name} accounts should batolin work with?`;
  const before = [`In those not marked, ${words.without}.`];
  const r = await q.steps.some({ title, before, after: [later] }, choices, { none: "none" });
  if (answered(q, r.ending) !== "no_raw") {
    choices.forEach((c, i) => {
      (all[i] as SingleHost).selected = c.selected;
    });
    return;
  }
  for (const s of all) {
    const what = `${words.name}, ${s.config_dir ?? s.label}`;
    if (s.enabled) q.steps.say(`${what} (${FOUND_BY.scan})`);
    else s.selected = yes(await askText(q, `Take in ${visible(what)}? [y/N] `));
  }
}

const PROFILE = "A profile is a set of dsh settings";

/** The profiles batolin's plugin goes into; none unless chosen. */
async function askDsh(q: Questions, o: DshOffer): Promise<DshAnswer> {
  let profiles: string[] = [];
  const asks = o.profiles.some((n) => !o.declined.includes(n));
  const why = `${PROFILE}. The sessions you open with one can take part once it has batolin's plugin.`;
  const after = ["Later: batolin account add --host dsh --profile <name>"];
  if (asks && o.profiles.length === 1) {
    const name = o.profiles[0] as string;
    const title = `Put batolin's plugin into the dsh profile ${name}?`;
    if (await askYes(q, { title, before: [why], after })) profiles = [name];
  } else if (asks) {
    const choices = o.profiles.map((label) => ({ label, selected: false }));
    const question = { title: "Which dsh profiles get batolin's plugin?", before: [why], after };
    const r = await q.steps.some(question, choices, { none: "none" });
    if (answered(q, r.ending) === "no_raw") {
      for (const name of o.profiles) {
        const text = `Put batolin's plugin into the dsh profile ${visible(name)}? [y/N] `;
        if (yes(await askText(q, text))) profiles.push(name);
      }
    } else profiles = choices.filter((c) => c.selected).map((c) => c.label);
  }
  return { profiles, declined: asks ? o.profiles.filter((n) => !profiles.includes(n)) : null };
}

/** The line that commands a person types use when they name none (4.13 step 3). */
async function askLine(q: Questions): Promise<string> {
  const wrong = (text: string) =>
    isName(text) ? null : "a line name is [a-z0-9_-]+, at most 64 bytes";
  const r = answered(q, await q.steps.type(LINE, "default", wrong));
  if (r !== "no_raw") return r.text;
  for (const line of [...(LINE.before ?? []), ...(LINE.after ?? [])]) q.steps.say(line);
  for (;;) {
    const text = (await askText(q, `${LINE.title} [default]: `)).trim();
    if (text === "") return "default";
    const why = wrong(text);
    if (why === null) return text;
    q.steps.say(why);
  }
}
