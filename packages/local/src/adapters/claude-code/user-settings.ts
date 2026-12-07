// batolin's hooks in a person's own Claude Code settings file (4.13 `batolin hook install`): what
// to change so the file has them, keeping everything else in it as it was. Pure: the command
// (cli/commands/hook-setup.ts) reads and writes the file.
//
// batolin's entries are known by their command's end, ` hook claude-code <Event>` (whatever
// Node.js and checkout run it): the same command is left alone, another one (batolin moved, or
// another Node.js) is replaced in place, an event without one gets a new group at its end.

import { HOOK_SUBCOMMAND } from "./hook/command.ts";
import { HOOK_EVENTS, hookSettings } from "./launch.ts";

/** The file cannot be changed safely: not JSON, or not shaped as the host's settings are. */
export class SettingsShapeError extends Error {}

export interface HookPlan {
  /** The file's new text, or null when batolin's hooks are all there as they should be. */
  text: string | null;
  /** What changes, one line each, for the person to read before it is written. */
  changes: string[];
}

type JsonObject = Record<string, unknown>;

const isObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether `command` is batolin's hook for `event`, by its end. */
export function isBatolinHook(command: unknown, event: string): boolean {
  return (
    typeof command === "string" && command.endsWith(` ${[...HOOK_SUBCOMMAND, event].join(" ")}`)
  );
}

/**
 * What `original` (the file's text, or null when there is none) becomes with batolin's hooks for
 * `hookCommand` (the hook program's argv, `hook claude-code` included) after the assignments of
 * `env`. Throws
 * SettingsShapeError when the file is not a JSON object or its `hooks` are not shaped as the
 * host's are, so nothing is written over what this cannot read.
 */
export function planHookInstall(
  original: string | null,
  hookCommand: readonly string[],
  env: Readonly<Record<string, string>> = {},
): HookPlan {
  let settings: unknown = {};
  if (original !== null) {
    try {
      settings = JSON.parse(original);
    } catch (e) {
      throw new SettingsShapeError(`it is not JSON: ${(e as Error).message}`);
    }
  }
  if (!isObject(settings)) throw new SettingsShapeError("it is not a JSON object");
  if (settings["hooks"] === undefined) settings["hooks"] = {};
  const hooks = settings["hooks"];
  if (!isObject(hooks)) throw new SettingsShapeError("its hooks are not an object");
  const wanted = hookSettings(hookCommand, undefined, env);
  const changes: string[] = [];
  for (const event of HOOK_EVENTS) {
    const want = wanted[event]?.[0]?.hooks[0];
    if (want === undefined) continue;
    if (hooks[event] === undefined) hooks[event] = [];
    const groups = hooks[event];
    if (!Array.isArray(groups)) throw new SettingsShapeError(`its hooks.${event} is not a list`);
    let found = false;
    for (const [i, group] of groups.entries()) {
      if (!isObject(group) || !Array.isArray(group["hooks"])) {
        throw new SettingsShapeError(`its hooks.${event}[${i}] has no list of hooks`);
      }
      for (const item of group["hooks"] as unknown[]) {
        if (!isObject(item) || !isBatolinHook(item["command"], event)) continue;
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
      groups.push({ hooks: [{ ...want }] });
      changes.push(`add ${event}: ${want.command}`);
    }
  }
  if (changes.length === 0) return { text: null, changes };
  return { text: `${JSON.stringify(settings, null, 2)}\n`, changes };
}
