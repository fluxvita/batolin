// `batolin doctor`'s look at this data directory's hooks in a person's Claude Code settings files
// (4.13), one configuration directory at a time: events without the hook, and hooks still written
// the older way (not running the fixed entry). A hook fails silently, so either would go
// unnoticed. Whether the fixed entry itself is there and sound is hook-entry.ts's
// hookEntryProblems. Read only.

import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { HOOK_EVENTS } from "../adapters/claude-code/launch.ts";
import { type HookOwner, ownHook, planHookInstall } from "../adapters/claude-code/user-settings.ts";

/** This data directory's hook entries in a settings file's text: each event's, and its form. */
export function installedHooks(
  text: string,
  own: HookOwner,
): { event: string; command: string; form: "entry" | "older" }[] {
  let settings: unknown;
  try {
    settings = JSON.parse(text);
  } catch {
    return [];
  }
  const hooks = (settings as { hooks?: unknown } | null)?.hooks;
  if (typeof hooks !== "object" || hooks === null || Array.isArray(hooks)) return [];
  const found: { event: string; command: string; form: "entry" | "older" }[] = [];
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      const items = (group as { hooks?: unknown } | null)?.hooks;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const command = (item as { command?: unknown } | null)?.command;
        const form = ownHook(command, event, own);
        if (form !== null) found.push({ event, command: command as string, form });
      }
    }
  }
  return found;
}

export interface HookWarning {
  kind: "hook_missing" | "hook_older";
  message: string;
}

/**
 * The warnings about this data directory's hooks in the configuration directory `dir` (none when
 * it is not there): the events its settings.json has no hook for, with what fixes it (batolin
 * start; hook print for a symbolic link, which install leaves alone; the file first, when install
 * could not read it); then the events whose hook is still written the older way.
 */
export function hookChecks(dir: string, own: HookOwner): HookWarning[] {
  try {
    if (!statSync(dir).isDirectory()) return [];
  } catch {
    return [];
  }
  const file = join(dir, "settings.json");
  let text = "";
  // What batolin start (through hook install) would make of the file.
  let fix = "run batolin start";
  try {
    if (lstatSync(file).isSymbolicLink()) {
      fix =
        "it is a symbolic link, which batolin start and hook install leave alone: add them yourself (batolin hook print)";
    }
    text = readFileSync(file, "utf8");
    planHookInstall(text, own);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      fix = `batolin hook install cannot read it (${(e as Error).message}): fix the file first, then run batolin start`;
    }
  }
  const installed = installedHooks(text, own);
  const missing = HOOK_EVENTS.filter((e) => !installed.some((h) => h.event === e));
  const found: HookWarning[] = [];
  if (missing.length > 0) {
    found.push({
      kind: "hook_missing",
      message: `batolin's hook for ${missing.join(", ")} is not in ${file}: sessions you open with this account get no hint at their start and take no messages at the start of a turn; ${fix}`,
    });
  }
  const older = [...new Set(installed.filter((h) => h.form === "older").map((h) => h.event))];
  if (older.length > 0) {
    found.push({
      kind: "hook_older",
      message: `batolin's hook for ${older.join(", ")} in ${file} is written the older way (it does not run the data directory's fixed entry, and breaks when its program goes): run batolin start`,
    });
  }
  return found;
}
