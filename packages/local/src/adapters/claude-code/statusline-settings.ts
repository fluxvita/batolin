// `batolin statusline install` and `uninstall` (4.13; decision 0033): batolin's status line put
// into a person's Claude Code settings, and taken out again. What a settings file becomes is
// planned here, nothing written; the person's own `statusLine` is recorded in
// `<data directory>/statusline.json` (by the account's real path) when batolin's goes in, and put
// back from there when it comes out. A `statusLine` the person changed since (no longer batolin's)
// is left alone.

import { hookEntryPath, singleQuote } from "../../hook-entry.ts";
import { isBatolinStatusLine, STATUSLINE_SUBCOMMAND } from "./statusline.ts";
import { SettingsShapeError } from "./user-settings.ts";

/**
 * A batolin's fixed entry running `statusline run`, any data directory's (`'…/bin/batolin'
 * statusline run`, as statusline install writes it): another data directory's is not replaced.
 */
const ANY_ENTRY = /\/bin\/batolin'?\s+statusline\s+run($|[\s'"])/;

/** The record's file in the data directory. */
export const STATUSLINE_RECORD = "statusline.json";

/** The status line command a person's settings get: the data directory's fixed entry. */
export function entryStatusLineCommand(home: string): string {
  return `${singleQuote(hookEntryPath(home))} ${STATUSLINE_SUBCOMMAND.join(" ")}`;
}

type JsonObject = Record<string, unknown>;

const isObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parse(original: string | null): JsonObject {
  if (original === null) return {};
  let settings: unknown;
  try {
    settings = JSON.parse(original);
  } catch (e) {
    throw new SettingsShapeError(`it is not JSON: ${(e as Error).message}`);
  }
  if (!isObject(settings)) throw new SettingsShapeError("it is not a JSON object");
  return settings;
}

export type StatusLinePlan =
  /** `previous`: the person's own to record; `keep`: theirs is recorded already, kept. */
  | { kind: "write"; text: string; change: string; previous: unknown | null | "keep" }
  | { kind: "unchanged"; message: string }
  | { kind: "occupied"; message: string };

/**
 * What `original` becomes with batolin's status line for data directory `home`: the person's
 * `statusLine` replaced (and given back as `previous`, to record), its `padding` kept. Already
 * this data directory's: unchanged. Another batolin's (another data directory): occupied, left
 * alone. Throws SettingsShapeError when the file is not a JSON object.
 */
export function planStatusLineInstall(original: string | null, home: string): StatusLinePlan {
  const settings = parse(original);
  const want = entryStatusLineCommand(home);
  const current = settings["statusLine"];
  const command = isObject(current) ? current["command"] : undefined;
  if (command === want) return { kind: "unchanged", message: "batolin's status line is there" };
  // This data directory's, wrapped by hand: replaced by the plain one, and never recorded as the
  // person's own (it would run itself); what was recorded before stays.
  const wrapped = isBatolinStatusLine(command, [hookEntryPath(home)]);
  if (!wrapped && typeof command === "string" && ANY_ENTRY.test(command)) {
    return {
      kind: "occupied",
      message: `another batolin's status line is there (${command}): left alone`,
    };
  }
  const padding = isObject(current) ? current["padding"] : undefined;
  settings["statusLine"] = {
    type: "command",
    command: want,
    ...(typeof padding === "number" ? { padding } : {}),
  };
  return {
    kind: "write",
    text: `${JSON.stringify(settings, null, 2)}\n`,
    change:
      current === undefined
        ? `add statusLine: ${want}`
        : `replace statusLine: ${typeof command === "string" ? command : JSON.stringify(current)}`,
    previous: wrapped ? "keep" : current === undefined ? null : current,
  };
}

/**
 * What `original` becomes without batolin's status line: the recorded one put back (`recorded`
 * found: its `statusLine`, or none), or, with nothing recorded, no `statusLine`. One that is not
 * this data directory's (the person changed it since, or none is there) is left alone.
 */
export function planStatusLineUninstall(
  original: string | null,
  home: string,
  recorded: { found: boolean; statusLine: unknown | null },
): StatusLinePlan {
  if (original === null) return { kind: "unchanged", message: "there is no settings file" };
  const settings = parse(original);
  const current = settings["statusLine"];
  const command = isObject(current) ? current["command"] : undefined;
  if (command !== entryStatusLineCommand(home)) {
    return {
      kind: "unchanged",
      message:
        current === undefined
          ? "there is no status line"
          : "its status line is not this batolin's (changed since): left alone",
    };
  }
  if (recorded.found && recorded.statusLine !== null) {
    settings["statusLine"] = recorded.statusLine;
  } else {
    delete settings["statusLine"];
  }
  const back = recorded.found
    ? recorded.statusLine === null
      ? "none was there before"
      : "the one there before put back"
    : "nothing was recorded";
  return {
    kind: "write",
    text: `${JSON.stringify(settings, null, 2)}\n`,
    change: `remove batolin's statusLine (${back})`,
    previous: null,
  };
}

/** statusline.json: the person's `statusLine` before batolin's, by the account's real path. */
export type StatusLineRecord = Map<string, unknown | null>;

/** The record from the file's text (null: no file); an unreadable one is empty. */
export function parseRecord(text: string | null): StatusLineRecord {
  const out: StatusLineRecord = new Map();
  if (text === null) return out;
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return out;
  }
  if (!isObject(doc) || doc["version"] !== 1 || !Array.isArray(doc["accounts"])) return out;
  for (const a of doc["accounts"]) {
    if (!isObject(a) || typeof a["config_dir"] !== "string") continue;
    out.set(a["config_dir"], a["status_line"] ?? null);
  }
  return out;
}

export function renderRecord(record: StatusLineRecord): string {
  const accounts = [...record.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([config_dir, status_line]) => ({ config_dir, status_line }));
  return `${JSON.stringify({ version: 1, accounts }, null, 2)}\n`;
}

/**
 * The recorded command of an account, for `statusline run`: a command, or null. Never one that
 * runs a batolin's status line (`programs` are this batolin's, ANY_ENTRY any data directory's):
 * it would run itself.
 */
export function recordedCommand(
  record: StatusLineRecord,
  configDir: string,
  programs: readonly string[],
): string | null {
  const line = record.get(configDir);
  if (!isObject(line) || line["type"] !== "command") return null;
  const command = line["command"];
  if (typeof command !== "string" || command.trim() === "") return null;
  return isBatolinStatusLine(command, programs) || ANY_ENTRY.test(command) ? null : command;
}

/** statusline.json as read: none there, read, or there and not readable (refused, never redone). */
export type RecordRead =
  | { state: "none"; record: StatusLineRecord }
  | { state: "read"; record: StatusLineRecord }
  | { state: "unreadable"; why: string };

/** The record from the file's text: `text` null when there is no file. */
export function readRecord(text: string | null): RecordRead {
  if (text === null) return { state: "none", record: new Map() };
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return { state: "unreadable", why: `it is not JSON: ${(e as Error).message}` };
  }
  if (!isObject(doc) || doc["version"] !== 1 || !Array.isArray(doc["accounts"])) {
    return { state: "unreadable", why: "it is not a version 1 record" };
  }
  return { state: "read", record: parseRecord(text) };
}
