// Which language a person reads in the terminal (4.13 "终端里的语言", decision 0054): English, or
// Chinese where their system is set to it. Only what a person reads there: what an agent, a pipe or
// --json gets is English, always. It takes the answer to "is this a session" and never gives one.

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { readOwnFile, replaceOwnFile } from "../files.ts";
import type { CommandContext } from "./command.ts";
import { sessionVarsInEnv } from "./session-env.ts";

export type Language = "en" | "zh";
/** What a person may choose; `system`: whatever the system says. */
export const CHOICES = ["zh", "en", "system"] as const;
export type Choice = (typeof CHOICES)[number];

export const LANGUAGE_ENV = "BATOLIN_LANG";
export const LANGUAGE_FILE = "language.json";
/** The system's own language is not waited for any longer. */
const DEFAULTS_MS = 500;

type Env = Readonly<Record<string, string | undefined>>;

/** Where the language came from; `default`: nothing said any. */
export type LanguageFrom =
  | typeof LANGUAGE_ENV
  | typeof LANGUAGE_FILE
  | "LC_ALL"
  | "LC_MESSAGES"
  | "LANG"
  | "AppleLanguages"
  | "charset"
  | "default";

export interface Chosen {
  language: Language;
  from: LanguageFrom;
  /** What was passed over because it is not known, or cannot be read (doctor says so). */
  passedOver: string[];
}

/** The language a locale (`zh_CN.UTF-8`, `zh-Hans-CN`) names; null for none, as C and POSIX. */
function named(locale: string | undefined): Language | null {
  const name = /^[A-Za-z]+/.exec(locale ?? "")?.[0]?.toLowerCase();
  if (name === undefined || name === "c" || name === "posix") return null;
  return name === "zh" ? "zh" : "en";
}

/** Whether the terminal says that it does not take UTF-8, in which Chinese would be unreadable. */
export function notUtf8(env: Env): boolean {
  const locale = env["LC_ALL"] || env["LC_CTYPE"] || env["LANG"] || "";
  const charset = /\.([^@]+)/.exec(locale)?.[1];
  return charset !== undefined && !/^utf-?8$/i.test(charset);
}

/** The first of macOS's languages, as `defaults` prints the list; null when it cannot be had. */
function appleLanguage(): string | null {
  if (process.platform !== "darwin") return null;
  const { status, stdout } = spawnSync("/usr/bin/defaults", ["read", "-g", "AppleLanguages"], {
    encoding: "utf8",
    timeout: DEFAULTS_MS,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return status === 0 ? (/[A-Za-z][\w-]*/.exec(stdout)?.[0] ?? null) : null;
}

/** In place of the system's own language in a test run. */
export const languageForTests: { apple?: () => string | null } = {};

/** What may be passed over (Chosen.passedOver), by the names doctor's catalogue has for them. */
export const PASSED_OVER = {
  env: `${LANGUAGE_ENV} is neither zh nor en`,
  unreadable: `${LANGUAGE_FILE} cannot be read`,
  none: `${LANGUAGE_FILE} says none of ${CHOICES.join(", ")}`,
} as const;

/** What a person chose with `batolin language`; null: nothing, or the system's. */
function kept(home: string): { choice: Language | null; problem: string | null } {
  let doc: unknown;
  try {
    const text = readOwnFile(join(home, LANGUAGE_FILE));
    if (text === null) return { choice: null, problem: null };
    doc = JSON.parse(text);
  } catch {
    return { choice: null, problem: PASSED_OVER.unreadable };
  }
  const choice = (doc as { language?: unknown } | null)?.language;
  if (choice === "system") return { choice: null, problem: null };
  if (choice === "zh" || choice === "en") return { choice, problem: null };
  return { choice: null, problem: PASSED_OVER.none };
}

/** Keeps the choice in the data directory, not in config.json: an older batolin refuses that whole. */
export function keepLanguage(home: string, language: Choice): void {
  replaceOwnFile(home, LANGUAGE_FILE, `${JSON.stringify({ version: 1, language })}\n`);
}

/**
 * The language by the person's and the system's settings, the first that says one. A setting that
 * is not known is passed over: the language is no reason for a command to fail.
 */
export function chosenLanguage(env: Env, home: string): Chosen {
  const passedOver: string[] = [];
  const as = (language: Language, from: LanguageFrom): Chosen => ({ language, from, passedOver });
  // Whatever was chosen: a page to confirm that cannot be read is worse than one in English.
  if (notUtf8(env)) return as("en", "charset");
  const once = env[LANGUAGE_ENV];
  if (once === "zh" || once === "en") return as(once, LANGUAGE_ENV);
  if (once !== undefined && once !== "") passedOver.push(PASSED_OVER.env);
  const { choice, problem } = kept(home);
  if (problem !== null) passedOver.push(problem);
  if (choice !== null) return as(choice, LANGUAGE_FILE);
  for (const name of ["LC_ALL", "LC_MESSAGES"] as const) {
    const language = named(env[name]);
    if (language !== null) return as(language, name);
  }
  // Before LANG, which many set to en_US.UTF-8 for the UTF-8 alone.
  const apple = named((languageForTests.apple ?? appleLanguage)() ?? undefined);
  if (apple !== null) return as(apple, "AppleLanguages");
  const language = named(env["LANG"]);
  return language === null ? as("en", "default") : as(language, "LANG");
}

/** Whether a person reads what is written to `stream`: a terminal, and no session of a host's. */
export async function personReads(
  ctx: Pick<CommandContext, "env" | "json" | "inHostSession">,
  stream: object,
): Promise<boolean> {
  if (ctx.json || (stream as { isTTY?: boolean }).isTTY !== true) return false;
  if (sessionVarsInEnv(ctx.env).length > 0) return false;
  // Not to be told: a session, which reads English.
  return !((await ctx.inHostSession?.().catch(() => true)) ?? true);
}

/**
 * The language for what is written to `stream`. The language first: who reads English is not looked
 * for among the processes.
 */
export async function languageFor(
  ctx: Pick<CommandContext, "env" | "json" | "inHostSession">,
  stream: object,
  home: string,
): Promise<Language> {
  if (ctx.json || (stream as { isTTY?: boolean }).isTTY !== true) return "en";
  if (chosenLanguage(ctx.env, home).language === "en") return "en";
  return (await personReads(ctx, stream)) ? "zh" : "en";
}
