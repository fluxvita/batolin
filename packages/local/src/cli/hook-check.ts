// `batolin doctor`'s look at the hooks in a person's Claude Code settings files (4.13), one
// configuration directory at a time: hooks missing, and hooks whose program is gone (its Node.js
// upgraded away, its checkout moved, its entry removed), which would go unnoticed since a hook
// fails silently. Read only.

import { accessSync, constants, lstatSync, readFileSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { HOOK_SUBCOMMAND } from "../adapters/claude-code/hook/command.ts";
import { HOOK_EVENTS } from "../adapters/claude-code/launch.ts";
import { isBatolinHook, planHookInstall } from "../adapters/claude-code/user-settings.ts";

/**
 * The marker line of the entry `pnpm cli:install` writes (scripts/cli-shim.ts MARKER; a test
 * keeps the two the same).
 */
export const SHIM_MARKER = "# batolin-shim: installed from a checkout by scripts/cli-install.ts";

/**
 * The words of a command as sh splits a simple one: unquoted text, '…' (nothing escaped inside)
 * and \x outside quotes. Null for anything else (", $, `, ;, |, &, <, >, (, ), and so on): such a
 * command is not one batolin wrote.
 */
export function shWords(command: string): string[] | null {
  const words: string[] = [];
  let word: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i] as string;
    if (c === " " || c === "\t") {
      if (word !== null) words.push(word);
      word = null;
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return null;
      word = (word ?? "") + command.slice(i + 1, end);
      i = end;
    } else if (c === "\\") {
      if (i + 1 >= command.length) return null;
      word = (word ?? "") + command[i + 1];
      i++;
    } else if (/["$`;|&<>()*?[\]{}~#\n]/.test(c)) {
      return null;
    } else {
      word = (word ?? "") + c;
    }
  }
  if (word !== null) words.push(word);
  return words;
}

/** batolin's hook entries in a settings file's text: each event's commands. */
export function installedHooks(text: string): { event: string; command: string }[] {
  let settings: unknown;
  try {
    settings = JSON.parse(text);
  } catch {
    return [];
  }
  const hooks = (settings as { hooks?: unknown } | null)?.hooks;
  if (typeof hooks !== "object" || hooks === null || Array.isArray(hooks)) return [];
  const found: { event: string; command: string }[] = [];
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      const items = (group as { hooks?: unknown } | null)?.hooks;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const command = (item as { command?: unknown } | null)?.command;
        if (isBatolinHook(command, event)) found.push({ event, command: command as string });
      }
    }
  }
  return found;
}

const runnable = (path: string): boolean => {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const exists = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** What is wrong with one hook command, or null. */
export function commandProblem(command: string, path: string): string | null {
  const words = shWords(command);
  if (words === null) return "its command cannot be read";
  // Variable assignments (BATOLIN_HOME=…) before the program.
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i] as string)) i++;
  const argv = words.slice(i);
  const program = argv[0];
  if (program === undefined) return "its command is empty";
  let file: string | null = program;
  if (!isAbsolute(program)) {
    file = null;
    for (const dir of path.split(delimiter)) {
      if (dir !== "" && isAbsolute(dir) && runnable(join(dir, program))) {
        file = join(dir, program);
        break;
      }
    }
    if (file === null) return `${program} is not found on PATH: run batolin hook install again`;
  }
  if (!runnable(file)) {
    return `${file} is not there or cannot be run: run pnpm cli:install in the checkout, then batolin hook install`;
  }
  // The entry cli:install wrote runs a Node.js and a checkout: both must still be there.
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // A binary or unreadable program: its being there and runnable is all that is seen.
  }
  if (text.split("\n").includes(SHIM_MARKER)) {
    const value = (name: string) => {
      const line = text.split("\n").find((l) => l.startsWith(`${name}=`));
      const w = line === undefined ? null : shWords(line.slice(name.length + 1));
      return w?.length === 1 ? (w[0] as string) : null;
    };
    const node = value("node");
    const main = value("main");
    if (node === null || !runnable(node)) {
      return `${file} runs a Node.js that is gone (${node ?? "?"}): run pnpm cli:install again`;
    }
    if (main === null || !exists(main)) {
      return `${file} runs a checkout that is gone (${main ?? "?"}): install it again from the checkout`;
    }
  }
  return null;
}

/**
 * Whether the command runs a program with a script of a particular checkout under a particular
 * Node.js (the form before !268: `<node> <…/cli/main.ts> hook claude-code <Event>`), rather than
 * the installed entry.
 */
export function boundToNode(command: string): boolean {
  const words = shWords(command);
  if (words === null) return false;
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i] as string)) i++;
  // The program, then the subcommand and the event: anything more is a script given to it.
  return words.length - i > HOOK_SUBCOMMAND.length + 2;
}

export interface HookWarning {
  kind: "hook_missing" | "hook_broken" | "hook_node_bound";
  message: string;
}

/**
 * The warnings about batolin's hooks in the configuration directory `dir` (none when it is not
 * there): the events its settings.json has no batolin hook for, with what fixes it (hook install;
 * hook print for a symbolic link, which install leaves alone; the file first, when install could
 * not read it), then one per distinct problem of those it has, naming their events.
 */
export function hookChecks(dir: string, path: string): HookWarning[] {
  try {
    if (!statSync(dir).isDirectory()) return [];
  } catch {
    return [];
  }
  const file = join(dir, "settings.json");
  let text = "";
  // What hook install would make of the file: it writes it, skips it, or cannot read it.
  let fix = "run batolin hook install";
  try {
    if (lstatSync(file).isSymbolicLink()) {
      fix =
        "it is a symbolic link, which batolin hook install leaves alone: add them yourself (batolin hook print)";
    }
    text = readFileSync(file, "utf8");
    planHookInstall(text, ["batolin"]);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      fix = `batolin hook install cannot read it (${(e as Error).message}): fix the file first, then run batolin hook install`;
    }
  }
  const installed = installedHooks(text);
  const missing = HOOK_EVENTS.filter((e) => !installed.some((h) => h.event === e));
  const found: HookWarning[] = [];
  if (missing.length > 0) {
    found.push({
      kind: "hook_missing",
      message: `batolin's hook for ${missing.join(", ")} is not in ${file}: sessions you open with this account get no hint at their start and take no messages at the start of a turn; ${fix}`,
    });
  }
  const problems = new Map<string, string[]>();
  const bound: string[] = [];
  for (const { event, command } of installed) {
    const problem = commandProblem(command, path);
    if (problem !== null) problems.set(problem, [...(problems.get(problem) ?? []), event]);
    else if (boundToNode(command)) bound.push(event);
  }
  for (const [problem, events] of problems) {
    found.push({
      kind: "hook_broken",
      message: `batolin's hook for ${events.join(", ")} in ${file} cannot run (a hook fails without a word): ${problem}`,
    });
  }
  if (bound.length > 0) {
    found.push({
      kind: "hook_node_bound",
      message: `batolin's hook for ${bound.join(", ")} in ${file} runs a particular Node.js and checkout: it stops working when that Node.js goes; run batolin hook install again`,
    });
  }
  return found;
}
