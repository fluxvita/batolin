// What a check finds (4.13 `batolin doctor`), in one shape for the command line and whatever
// else shows it: `{level, code, message, …}`. `level` is error (something does not work),
// warning (a person should act, or it will go wrong) or info (good to know, usually nothing to
// do); `code` names the check, a fixed English word; the other fields depend on the check. Only
// errors change an exit code. rules.check's severity (error or warning) is taken as the level.

import { UNSEEN } from "./cloud/join.ts";

/**
 * Text that may come from elsewhere (a directory's name, which a session can choose, 4.13 `seat
 * add`; what a host answered), as it may go to a terminal on a line of ours: a character that is
 * not seen as it is (an escape sequence's start, a line break, a direction mark) as "?", so it
 * can neither forge a line nor change the terminal.
 */
export function seen(text: string): string {
  return text.replace(new RegExp(`[${UNSEEN}]`, "gu"), "?");
}

/** Whether `text` has none of them: a command holding it can be given to copy. */
export const allSeen = (text: string) => seen(text) === text;

/** How much a finding matters (4.13). */
export type CheckLevel = "error" | "warning" | "info";

/** The levels, from the most to the least. */
export const CHECK_LEVELS: readonly CheckLevel[] = ["error", "warning", "info"];

/** One finding. */
export interface Check {
  level: CheckLevel;
  /** Which check: a fixed English word. */
  code: string;
  message: string;
  [extra: string]: unknown;
}

/** A rules.check problem (4.14), as far as it is shown. */
interface RulesProblem {
  severity: "error" | "warning";
  file: string;
  path: string;
  message: string;
  line?: number;
  column?: number;
}

/** rules.check's problems as findings: code `rules`, its severity the level, where it is. */
export function rulesChecks(result: { problems: readonly RulesProblem[] }): Check[] {
  return result.problems.map((p) => ({
    level: p.severity,
    code: "rules",
    message: p.message,
    file: p.file,
    path: p.path,
    ...(p.line === undefined ? {} : { line: p.line }),
    ...(p.column === undefined ? {} : { column: p.column }),
  }));
}

/** How many findings of each level. */
export function countLevels(checks: readonly Check[]): Record<CheckLevel, number> {
  const out: Record<CheckLevel, number> = { error: 0, warning: 0, info: 0 };
  for (const c of checks) out[c.level]++;
  return out;
}

/** Whether any finding is an error (what changes an exit code). */
export function hasErrors(checks: readonly Check[]): boolean {
  return checks.some((c) => c.level === "error");
}

/**
 * A finding in one line: `<level>: [<file>: ]<message>`, the file when it has one (a rules file's
 * problem: several files may have them).
 */
export function checkText(c: Check): string {
  const file = c["file"];
  return seen(`${c.level}: ${typeof file === "string" ? `${file}: ` : ""}${c.message}`);
}
