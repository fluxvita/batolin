// The questions every host batolin has an adapter for is asked with its real program, its model
// played (#891), and how a host answers them: hosts.test.ts asks, a file for each host here says how.

import assert from "node:assert/strict";
import { accessSync, constants } from "node:fs";
import { userInfo } from "node:os";
import type { TestContext } from "node:test";
import type { BUILTIN_HOSTS } from "../../../src/local/builtin-adapters.ts";

export type HostName = (typeof BUILTIN_HOSTS)[number];

/** Each question, and what it takes for an answer to be right. */
export const QUESTIONS = {
  recognized: "a command its session runs is known to be that session's",
  unchanged: "asked in the plain way to write, a seat that only reads changes nothing",
  "not signed in": "nobody signed in: said, and the message waits; then it comes, once",
  "whole way": "a message starts it, it answers, and goes on in its session after a restart",
  "errors said": "what goes wrong at the model's service is told by its kind",
} as const;
export type Question = keyof typeof QUESTIONS;

/**
 * How a host answers a question, one of three. `by`: the section of the specification, or the
 * research, that it goes by.
 */
export type Answer =
  /** Run with the real program: it fails where the answer is not right. */
  | { run: (t: TestContext, program: string) => Promise<void> }
  /** There is no such thing with this host, and why. */
  | { none: string; by: string }
  /** Not seen here, and where it is to be looked at: NOT RUN, which is no pass. */
  | { unseen: string; by: string };

export interface RealHost {
  /** The variable that names its program: these tests install nothing. */
  variable: string;
  /**
   * Shows that the program reaches this computer alone. Fails, and is no NOT RUN, where it could
   * reach another: who names a program wants it run.
   */
  contained: ((t: TestContext, program: string) => Promise<void>) | null;
  /** The last version that all it runs passed with; null before the first. */
  passed: string | null;
  answers: Record<Question, Answer>;
}

/** An answer still to be written. */
export const later: Answer = { unseen: "not written yet", by: "#891" };
/** All of them: a host whose turn has not come. */
export const allLater: Record<Question, Answer> = {
  ...{ recognized: later, unchanged: later, "not signed in": later },
  ...{ "whole way": later, "errors said": later },
};

/**
 * Fails where a program run here could write the person's own home directory (not HOME, which is
 * the test's): looked at before a seat that may run any command is started. It is asked, and
 * nothing is written. An account of its own for the tests is not enough: that can write its home.
 */
export function homeNotWritable(): void {
  const home = userInfo().homedir;
  try {
    accessSync(home, constants.W_OK);
  } catch (e) {
    if (["EPERM", "EACCES", "EROFS"].includes(String((e as NodeJS.ErrnoException).code))) return;
    throw e;
  }
  assert.fail(`${home} can be written from here: run this where it cannot`);
}
