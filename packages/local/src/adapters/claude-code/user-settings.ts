// batolin's hooks in a person's own Claude Code settings file (4.13 `batolin hook install`,
// `hook uninstall`): what to change so the file has this data directory's hooks, or has them no
// more, keeping everything else in it as it was. Pure: the commands (cli/commands/hook-setup.ts)
// read and write the file.
//
// The hooks run the data directory's fixed entry (`<data directory>/bin/batolin`, 4.13), quoted
// for a POSIX shell. An entry is this data directory's when its command ends with
// ` hook claude-code <Event>` and it runs this data directory's entry; or, written the older way,
// it runs a batolin entry (a `batolin` program, or a Node.js given batolin's cli/main script)
// with BATOLIN_HOME this data directory, or without BATOLIN_HOME when this data directory is the
// default one. Another data directory's hooks are never touched.

import { basename, join, resolve } from "node:path";
import { hookEntryPath, singleQuote } from "../../hook-entry.ts";
import { HOOK_SUBCOMMAND } from "./hook/command.ts";
import {
  HOOK_EVENTS,
  HOOK_MATCHERS,
  HOOK_TIMEOUT_SECONDS,
  type HookGroup,
  MARKED_EVENTS,
  QUESTION_MARKER,
} from "./launch.ts";

/** The file cannot be changed safely: not JSON, or not shaped as the host's settings are. */
export class SettingsShapeError extends Error {}

export interface HookPlan {
  /** The file's new text, or null when there is nothing to change. */
  text: string | null;
  /** What changes, one line each, for the person to read before it is written. */
  changes: string[];
}

/** Whose hooks: a data directory, the default one, and which paths are fixed entries. */
export interface HookOwner {
  home: string;
  /** The default data directory: older hooks without BATOLIN_HOME are its. */
  defaultHome: string;
  /** Whether `path` is a fixed entry (of any data directory): such a program is no older form. */
  isFixedEntry?: (path: string) => boolean;
}

type JsonObject = Record<string, unknown>;

const isObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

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

/** A command split into its leading variable assignments and its argv; null if unreadable. */
export function splitCommand(
  command: string,
): { assignments: Map<string, string>; argv: string[] } | null {
  const words = shWords(command);
  if (words === null) return null;
  const assignments = new Map<string, string>();
  let i = 0;
  for (; i < words.length; i++) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(words[i] as string);
    if (m === null) break;
    assignments.set(m[1] as string, m[2] as string);
  }
  return { assignments, argv: words.slice(i) };
}

/** Whether `command` is batolin's hook for `event` at all (of any data directory), by its end. */
export function isBatolinHook(command: unknown, event: string): boolean {
  return (
    typeof command === "string" && command.endsWith(` ${[...HOOK_SUBCOMMAND, event].join(" ")}`)
  );
}

/**
 * The command after a marker guard (`[ -e '<marker>' ] || exit 0; exec …`, launch.ts markerGuard)
 * and the marker it names; the command itself, and null, when it has none.
 */
export function unguarded(command: string): { command: string; marker: string | null } {
  const m = /^\[ -e '((?:[^']|'\\'')*)' \] \|\| exit 0; exec (.*)$/s.exec(command);
  if (m === null) return { command, marker: null };
  return { command: m[2] as string, marker: (m[1] as string).replaceAll(`'\\''`, "'") };
}

/** How `command` is this data directory's hook for `event`: the fixed entry, an older form. */
export function ownHook(command: unknown, event: string, own: HookOwner): "entry" | "older" | null {
  if (!isBatolinHook(command, event)) return null;
  // A marked event's guard is judged apart: the command it runs is what tells whose hook it is.
  const guarded = unguarded(command as string);
  if (guarded.marker !== null && !MARKED_EVENTS.includes(event)) return null;
  command = guarded.command;
  const split = splitCommand(command as string);
  if (split === null) return null;
  const program = split.argv[0];
  if (program === undefined) return null;
  if (program === hookEntryPath(own.home)) return "entry";
  // Another data directory's fixed entry is not this one's older form: known by the form batolin
  // writes it in (the program alone, in single quotes, `…/bin/batolin`, nothing before or after
  // it), whether or not that entry is there to read now (a data directory whose local process
  // never ran, removed, on a volume not mounted); or by the entry file itself.
  if (fixedEntryForm(command as string, split, event)) return null;
  if (own.isFixedEntry?.(program) === true) return null;
  const batolin =
    basename(program) === "batolin" || split.argv.some((a) => /[\\/]cli[\\/]main\.[jt]s$/.test(a));
  if (!batolin) return null;
  const home = split.assignments.get("BATOLIN_HOME");
  const mine =
    home === undefined
      ? resolve(own.home) === resolve(own.defaultHome)
      : resolve(home) === resolve(own.home);
  return mine ? "older" : null;
}

/**
 * Whether `command` is written as batolin writes a fixed entry's hook: `'<…>/bin/batolin' hook
 * claude-code <Event>`, the program in single quotes and alone. Older hooks were written with
 * the program quoted only when it needed it, so an absolute `/usr/local/bin/batolin` stays theirs.
 */
function fixedEntryForm(
  command: string,
  split: { assignments: Map<string, string>; argv: string[] },
  event: string,
): boolean {
  const program = split.argv[0] ?? "";
  return (
    command.startsWith("'") &&
    split.assignments.size === 0 &&
    split.argv.length === HOOK_SUBCOMMAND.length + 2 &&
    split.argv.at(-1) === event &&
    program.endsWith("/bin/batolin")
  );
}

/**
 * The hook command for `event`: this data directory's fixed entry, in single quotes (4.13); for
 * an event on every tool call, behind the guard of this data directory's question marker (4.11).
 */
export function entryHookCommand(home: string, event: string): string {
  const command = `${singleQuote(hookEntryPath(home))} ${[...HOOK_SUBCOMMAND, event].join(" ")}`;
  if (!MARKED_EVENTS.includes(event)) return command;
  return `[ -e ${singleQuote(join(home, QUESTION_MARKER))} ] || exit 0; exec ${command}`;
}

/** The `hooks` a person's settings get for data directory `home` (and `hook print` shows). */
export function entryHookSettings(home: string): Record<string, HookGroup[]> {
  const hooks: Record<string, HookGroup[]> = {};
  for (const event of HOOK_EVENTS) {
    const matcher = HOOK_MATCHERS[event];
    hooks[event] = [
      {
        ...(matcher === undefined ? {} : { matcher }),
        hooks: [
          {
            type: "command",
            command: entryHookCommand(home, event),
            timeout: HOOK_TIMEOUT_SECONDS,
          },
        ],
      },
    ];
  }
  return hooks;
}

/** The settings object and its `hooks`, read from `original` (null: no file); or throws. */
function parse(original: string | null): { settings: JsonObject; hooks: JsonObject | null } {
  let settings: unknown = {};
  if (original !== null) {
    try {
      settings = JSON.parse(original);
    } catch (e) {
      throw new SettingsShapeError(`it is not JSON: ${(e as Error).message}`);
    }
  }
  if (!isObject(settings)) throw new SettingsShapeError("it is not a JSON object");
  const hooks = settings["hooks"];
  if (hooks === undefined) return { settings, hooks: null };
  if (!isObject(hooks)) throw new SettingsShapeError("its hooks are not an object");
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) throw new SettingsShapeError(`its hooks.${event} is not a list`);
    for (const [i, group] of groups.entries()) {
      if (!isObject(group) || !Array.isArray(group["hooks"])) {
        throw new SettingsShapeError(`its hooks.${event}[${i}] has no list of hooks`);
      }
    }
  }
  return { settings, hooks };
}

/**
 * What `original` (the file's text, or null when there is none) becomes with this data
 * directory's hooks: the same ones left alone, older ones replaced in place, missing events added
 * at their end. Throws SettingsShapeError when the file is not a JSON object or its `hooks` are
 * not shaped as the host's are, so nothing is written over what this cannot read.
 */
export function planHookInstall(original: string | null, own: HookOwner): HookPlan {
  const { settings, hooks: read } = parse(original);
  const hooks = read ?? {};
  if (read === null) settings["hooks"] = hooks;
  const changes: string[] = [];
  for (const event of HOOK_EVENTS) {
    const want = {
      type: "command",
      command: entryHookCommand(own.home, event),
      timeout: HOOK_TIMEOUT_SECONDS,
    };
    if (hooks[event] === undefined) hooks[event] = [];
    const groups = hooks[event] as JsonObject[];
    let found = false;
    for (const group of groups) {
      for (const item of group["hooks"] as unknown[]) {
        if (!isObject(item) || ownHook(item["command"], event, own) === null) continue;
        found = true;
        if (item["command"] === want.command && item["timeout"] === want.timeout) continue;
        changes.push(`replace ${event}: ${String(item["command"])}`);
        changes.push(`     with ${event}: ${want.command}`);
        item["type"] = want.type;
        item["command"] = want.command;
        item["timeout"] = want.timeout;
      }
    }
    if (!found) {
      const matcher = HOOK_MATCHERS[event];
      groups.push({ ...(matcher === undefined ? {} : { matcher }), hooks: [{ ...want }] });
      changes.push(`add ${event}: ${want.command}`);
    }
  }
  if (changes.length === 0) return { text: null, changes };
  return { text: `${JSON.stringify(settings, null, 2)}\n`, changes };
}

/**
 * What `original` becomes without this data directory's hooks (4.13 `hook uninstall`): each of
 * them removed; a group left with no hooks removed, and an event left with no groups removed.
 * Everything else as it was. Same errors as planHookInstall.
 */
export function planHookUninstall(original: string | null, own: HookOwner): HookPlan {
  if (original === null) return { text: null, changes: [] };
  const { settings, hooks } = parse(original);
  if (hooks === null) return { text: null, changes: [] };
  const changes: string[] = [];
  for (const [event, value] of Object.entries(hooks)) {
    const groups = value as JsonObject[];
    const keep: JsonObject[] = [];
    for (const group of groups) {
      const items = group["hooks"] as unknown[];
      const left = items.filter((item) => {
        const ours = isObject(item) && ownHook(item["command"], event, own) !== null;
        if (ours) changes.push(`remove ${event}: ${String((item as JsonObject)["command"])}`);
        return !ours;
      });
      if (left.length === items.length) keep.push(group);
      else if (left.length > 0) keep.push({ ...group, hooks: left });
    }
    if (keep.length === groups.length && keep.every((g, i) => g === groups[i])) continue;
    if (keep.length === 0) delete hooks[event];
    else hooks[event] = keep;
  }
  if (changes.length === 0) return { text: null, changes };
  return { text: `${JSON.stringify(settings, null, 2)}\n`, changes };
}

/** The permission rule that lets an account's sessions run batolin without asking (4.13). */
export const ALLOW_RULE = "Bash(batolin:*)";

/** The settings and their `permissions.allow` (null: none); or throws. */
function parseAllow(original: string | null): { settings: JsonObject; allow: unknown[] | null } {
  const { settings } = parse(original);
  const permissions = settings["permissions"];
  if (permissions === undefined) return { settings, allow: null };
  if (!isObject(permissions)) throw new SettingsShapeError("its permissions are not an object");
  const allow = permissions["allow"];
  if (allow === undefined) return { settings, allow: null };
  if (!Array.isArray(allow)) throw new SettingsShapeError("its permissions.allow is not a list");
  return { settings, allow };
}

/** Whether these settings have the rule, exactly as batolin writes it; false if unreadable. */
export function hasAllowRule(original: string | null): boolean {
  try {
    return parseAllow(original).allow?.includes(ALLOW_RULE) === true;
  } catch {
    return false;
  }
}

/** `original` with the rule added at the end of `permissions.allow`; the same errors. */
export function planAllowAdd(original: string | null): HookPlan {
  const { settings, allow } = parseAllow(original);
  if (allow?.includes(ALLOW_RULE) === true) return { text: null, changes: [] };
  settings["permissions"] = {
    ...(settings["permissions"] as JsonObject | undefined),
    allow: [...(allow ?? []), ALLOW_RULE],
  };
  return {
    text: `${JSON.stringify(settings, null, 2)}\n`,
    changes: [`add permissions.allow: ${ALLOW_RULE}`],
  };
}

/** `original` without the rule, and without a list or `permissions` left empty by that. */
export function planAllowRemove(original: string | null): HookPlan {
  if (!hasAllowRule(original)) return { text: null, changes: [] };
  const { settings, allow } = parseAllow(original);
  const permissions = settings["permissions"] as JsonObject;
  const left = (allow as unknown[]).filter((r) => r !== ALLOW_RULE);
  if (left.length > 0) permissions["allow"] = left;
  else delete permissions["allow"];
  if (Object.keys(permissions).length === 0) delete settings["permissions"];
  return {
    text: `${JSON.stringify(settings, null, 2)}\n`,
    changes: [`remove permissions.allow: ${ALLOW_RULE}`],
  };
}
