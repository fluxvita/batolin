// batolin's plugin in Antigravity's shared configuration (4.11 "Antigravity", 4.13 `account add
// --host antigravity`): `~/.gemini/config/plugins/batolin/` with a `plugin.json` and a
// `hooks.json` whose hooks run this data directory's fixed entry (`<data directory>/bin/batolin
// hook antigravity <Event>`). The app and the CLI both load a plugin put there, with no step of
// their own (research/antigravity-probes §4). The user's own `hooks.json` is never touched.
//
// Only batolin's own is touched: `plugin.json`'s description carries `(batolin <version> <data
// directory identifier>)`; a plugin.json without it, or another data directory's, or a
// `batolin` directory holding something else, is occupied and left alone. No PreToolUse hook:
// in the app one that does not decide blocks every tool call (research/antigravity-probes §6).
//
// Written as skill.ts writes batolin's skill (4.2): no symbolic link followed (skipped), the
// owner checked, each file through a temporary file in the same directory renamed over it, the
// file checked unchanged and the directory checked the same just before. plugin.json, the mark,
// is written first and taken out last, so a run stopped halfway never leaves batolin's hooks in
// a directory that is not marked as batolin's.

import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { singleQuote } from "../hook-entry.ts";
import { compareVersions } from "../semver.ts";

/** The hook subcommand after the entry; the event name follows. */
export const PLUGIN_HOOK_SUBCOMMAND = ["hook", "antigravity"] as const;
/** The events batolin's plugin hooks (4.11): no PreToolUse, no PostToolUse. */
export const PLUGIN_EVENTS = ["SessionStart", "PreInvocation", "Stop"] as const;
/** Each hook's timeout in the host's settings, in seconds (the hook keeps well under it). */
export const PLUGIN_HOOK_TIMEOUT_SECONDS = 10;

const MANIFEST = "plugin.json";
const HOOKS = "hooks.json";
const FILES = [MANIFEST, HOOKS] as const;

/** Where the plugin goes under Antigravity's shared configuration (`~/.gemini/config`). */
export function pluginPlace(geminiConfig: string) {
  const plugins = join(geminiConfig, "plugins");
  const own = join(plugins, "batolin");
  return { plugins, own, manifest: join(own, MANIFEST), hooks: join(own, HOOKS) };
}

/** plugin.json for this version and data directory: its description carries the mark. */
export function pluginManifest(version: string, dataId: string): string {
  return `${JSON.stringify(
    {
      name: "batolin",
      displayName: "batolin",
      description: `Messages between agent sessions: batolin's hooks for this conversation. Written by batolin (batolin ${version} ${dataId}); batolin account rm --host antigravity takes it out, and changes made here are overwritten.`,
    },
    null,
    2,
  )}\n`;
}

/** hooks.json: each event runs the data directory's fixed entry, quoted for a POSIX shell. */
export function pluginHooks(entry: string): string {
  const handlers: Record<string, unknown> = {};
  for (const event of PLUGIN_EVENTS) {
    handlers[event] = [
      {
        type: "command",
        command: [entry, ...PLUGIN_HOOK_SUBCOMMAND, event].map(singleQuote).join(" "),
        timeout: PLUGIN_HOOK_TIMEOUT_SECONDS,
      },
    ];
  }
  return `${JSON.stringify({ batolin: handlers }, null, 2)}\n`;
}

/** The mark in a plugin.json: version and data directory identifier; null when not batolin's. */
export function pluginOwner(text: string): { version: string; dataId: string } | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return null;
  const o = doc as Record<string, unknown>;
  if (o["name"] !== "batolin" || typeof o["description"] !== "string") return null;
  // A version's characters only: the mark is shown in messages.
  const m = /\(batolin ([0-9A-Za-z.+-]{1,64}) ([0-9a-f]{16})\)/.exec(o["description"]);
  return m === null ? null : { version: m[1] as string, dataId: m[2] as string };
}

export type PluginInstall = "added" | "updated" | "unchanged" | "occupied" | "skipped" | "failed";
export type PluginRemove = "removed" | "unchanged" | "kept" | "failed";

/** One file's change: its text as read (null: none) and the new one (null: taken out). */
interface FileChange {
  file: string;
  original: string | null;
  text: string | null;
  mode: number;
}

/** What is to be done with the plugin, and then what was. */
export interface PluginPlan<R extends string> {
  dir: string;
  result: R;
  message: string;
  /** In the order they are made: plugin.json first when written, last when taken out. */
  changes: FileChange[] | null;
}

const euid = (): number => process.geteuid?.() ?? -1;
const TEMP_RE = /^\.(plugin|hooks)\.json\.batolin-\d+\.tmp$/;
const tempName = (file: string) => `.${file}.batolin-${process.pid}.tmp`;

/** Run in tests between the checks and a write (a directory switched to a link meanwhile). */
export const applyPluginForTests: { beforeWrite?: (dir: string) => void } = {};

/** lstat, or null when not there. */
function entry(path: string) {
  try {
    return lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** A regular file's text, opened without following a link and without blocking. */
function readRegular(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a regular file`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** A file's text, or null when it is not there. */
function readIf(path: string): string | null {
  return entry(path) === null ? null : readRegular(path);
}

/**
 * `~/.gemini` or `~/.gemini/config` when it is a symbolic link (often into a dotfiles
 * repository), else null: batolin's plugin, with this machine's data directory in its hooks,
 * must not end up committed there (4.13).
 */
function linkedAbove(geminiConfig: string): string | null {
  for (const path of [dirname(geminiConfig), geminiConfig]) {
    if (entry(path)?.isSymbolicLink()) return path;
  }
  return null;
}

/** What is in the way at the plugin's place: a link (skipped), another user's, another kind. */
function obstacle(place: ReturnType<typeof pluginPlace>): {
  result: "skipped" | "failed" | "occupied";
  message: string;
} | null {
  for (const [path, want] of [
    [place.plugins, "dir"],
    [place.own, "dir"],
    [place.manifest, "file"],
    [place.hooks, "file"],
  ] as const) {
    const st = entry(path);
    if (st === null) continue;
    if (st.isSymbolicLink()) {
      return {
        result: "skipped",
        message: `${path} is a symbolic link: batolin does not write through it`,
      };
    }
    if (st.uid !== euid()) {
      return { result: "failed", message: `${path} is owned by uid ${st.uid}, not by you` };
    }
    if (want === "dir" ? !st.isDirectory() : !st.isFile()) {
      return { result: "occupied", message: `${path} is something else: left alone` };
    }
  }
  return null;
}

/** The plugin's directory's entries other than its two files and batolin's temporary files. */
function othersIn(dir: string): string[] {
  return readdirSync(dir).filter(
    (n) => !TEMP_RE.test(n) && !(FILES as readonly string[]).includes(n),
  );
}

/**
 * What `account add --host antigravity` is to do with the plugin (nothing written yet).
 * `geminiConfig` not there: Antigravity has not been used here (skipped, nothing created).
 */
export function planPluginInstall(
  geminiConfig: string,
  version: string,
  dataId: string,
  entryPath: string,
): PluginPlan<PluginInstall> {
  const place = pluginPlace(geminiConfig);
  const plan: PluginPlan<PluginInstall> = {
    dir: place.own,
    result: "failed",
    message: "",
    changes: null,
  };
  const end = (result: PluginInstall, message: string) => Object.assign(plan, { result, message });
  try {
    const linked = linkedAbove(geminiConfig);
    if (linked !== null) {
      return end(
        "skipped",
        `${linked} is a symbolic link (often into a repository that is committed): batolin does not put its plugin there`,
      );
    }
    const config = entry(geminiConfig);
    if (config === null || !statSync(geminiConfig).isDirectory()) {
      return end(
        "skipped",
        `${geminiConfig} is not there: open Antigravity (the app or agy) once first, then run this again`,
      );
    }
    const blocked = obstacle(place);
    if (blocked !== null) return end(blocked.result, blocked.message);
    const manifest = pluginManifest(version, dataId);
    const hooks = pluginHooks(entryPath);
    const original = readIf(place.manifest);
    if (original === null) {
      // A directory by that name with something else in it: not batolin's.
      if (
        entry(place.own) !== null &&
        othersIn(place.own).length + (entry(place.hooks) ? 1 : 0) > 0
      ) {
        return end("occupied", `${place.own} holds something else: left alone`);
      }
      plan.changes = [
        { file: place.manifest, original: null, text: manifest, mode: 0o644 },
        { file: place.hooks, original: null, text: hooks, mode: 0o644 },
      ];
      return end("added", "batolin's plugin put there");
    }
    const owner = pluginOwner(original);
    if (owner === null || owner.dataId !== dataId) {
      return end("occupied", `${place.manifest} is not this batolin's: left alone`);
    }
    // Never back to an older one: a newer command line wrote it, and this one leaves it.
    const order = compareVersions(owner.version, version);
    if (order === null || order > 0) {
      return end(
        "unchanged",
        `batolin's plugin of version ${owner.version} is there: left as it is`,
      );
    }
    const hooksNow = readIf(place.hooks);
    if (original === manifest && hooksNow === hooks) {
      return end("unchanged", "batolin's plugin is there already");
    }
    plan.changes = [
      { file: place.manifest, original, text: manifest, mode: 0o644 },
      { file: place.hooks, original: hooksNow, text: hooks, mode: 0o644 },
    ];
    return end("updated", `batolin's plugin updated (was ${owner.version})`);
  } catch (e) {
    return end("failed", `it could not be read: ${(e as Error).message}`);
  }
}

/** What `account rm --host antigravity` is to do with the plugin (nothing removed yet). */
export function planPluginRemove(
  geminiConfig: string,
  dataId: string | null,
): PluginPlan<PluginRemove> {
  const place = pluginPlace(geminiConfig);
  const plan: PluginPlan<PluginRemove> = {
    dir: place.own,
    result: "failed",
    message: "",
    changes: null,
  };
  const end = (result: PluginRemove, message: string) => Object.assign(plan, { result, message });
  try {
    const linked = linkedAbove(geminiConfig);
    if (linked !== null)
      return end("kept", `${linked} is a symbolic link: batolin does not touch it`);
    const blocked = obstacle(place);
    if (blocked !== null) {
      return blocked.result === "failed"
        ? end("failed", blocked.message)
        : end("kept", blocked.message);
    }
    const original = readIf(place.manifest);
    if (original === null) return end("unchanged", "there is no plugin of batolin's");
    const owner = pluginOwner(original);
    if (dataId === null || owner === null || owner.dataId !== dataId) {
      return end("kept", `${place.manifest} is not this batolin's: left alone`);
    }
    const hooks = readIf(place.hooks);
    plan.changes = [
      ...(hooks === null ? [] : [{ file: place.hooks, original: hooks, text: null, mode: 0 }]),
      { file: place.manifest, original, text: null, mode: 0 },
    ];
    return end("removed", "batolin's plugin taken out");
  } catch (e) {
    return end("failed", `it could not be read: ${(e as Error).message}`);
  }
}

/** The file as it is now (null: none), or the reason it may not be touched. */
function current(file: string): { text: string | null } | { why: string } {
  const st = entry(file);
  if (st === null) return { text: null };
  if (st.isSymbolicLink()) return { why: "it became a symbolic link while this ran" };
  try {
    return { text: readRegular(file) };
  } catch (e) {
    return { why: `it is not a regular file now: ${(e as Error).message}` };
  }
}

/** A directory's identity (device and inode), or null when it is not a directory itself. */
function dirId(dir: string): string | null {
  const st = entry(dir);
  return st === null || st.isSymbolicLink() || !st.isDirectory() ? null : `${st.dev}:${st.ino}`;
}

/** Removes temporary files of batolin's left in `dir` (a write killed halfway). */
function clearTemps(dir: string): void {
  for (const n of readdirSync(dir)) {
    if (!TEMP_RE.test(n)) continue;
    try {
      const path = join(dir, n);
      if (lstatSync(path).isFile()) unlinkSync(path);
    } catch {
      // Gone.
    }
  }
}

/**
 * Carries out a plan, one file at a time in the plan's order; the first failure stops it and the
 * plan's result becomes failed (what was done stays: running the command again finishes it).
 */
export function applyPlugin<R extends string>(plan: PluginPlan<R>, geminiConfig: string): void {
  const changes = plan.changes;
  if (changes === null) return;
  const fail = (message: string) => Object.assign(plan, { result: "failed", message });
  const place = pluginPlace(geminiConfig);
  const configSame = (): boolean => {
    try {
      return (
        realpathSync(geminiConfig) === geminiConfig && !lstatSync(geminiConfig).isSymbolicLink()
      );
    } catch {
      return false;
    }
  };
  try {
    if (!configSame()) return void fail(`${geminiConfig} changed while this ran; run it again`);
    if (changes.some((c) => c.text !== null)) {
      const dirMode = statSync(geminiConfig).mode & 0o777;
      for (const dir of [place.plugins, place.own]) {
        if (entry(dir) === null) {
          mkdirSync(dir, { mode: dirMode });
          chmodSync(dir, dirMode);
        }
      }
    }
    // Checked again now they are there; the directory's identity kept from here on.
    const blocked = obstacle(place);
    if (blocked !== null) return void fail(blocked.message);
    const at = dirId(place.own);
    if (at === null) return void fail(`${place.own} is not a directory now`);
    const same = () => dirId(place.own) === at && configSame();
    clearTemps(place.own);
    for (const change of changes) {
      const now = current(change.file);
      if ("why" in now) return void fail(now.why);
      if (now.text !== change.original) return void fail("it changed while this ran; run it again");
      if (change.text === null) {
        if (!same()) return void fail("its directory changed while this ran; run it again");
        unlinkSync(change.file);
        continue;
      }
      applyPluginForTests.beforeWrite?.(place.own);
      const name = change.file === place.manifest ? MANIFEST : HOOKS;
      const temp = join(place.own, tempName(name));
      try {
        if (!same()) return void fail("its directory changed while this ran; run it again");
        const fd = openSync(
          temp,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          change.mode,
        );
        let written: { dev: number; ino: number };
        try {
          writeSync(fd, change.text);
          fchmodSync(fd, change.mode);
          fsyncSync(fd);
          const st = fstatSync(fd);
          written = { dev: st.dev, ino: st.ino };
        } finally {
          closeSync(fd);
        }
        const again = current(change.file);
        if ("why" in again) return void fail(again.why);
        if (again.text !== change.original)
          return void fail("it changed while this ran; run it again");
        if (!same()) return void fail("its directory changed while this ran; run it again");
        renameSync(temp, change.file);
        // Renamed into the directory checked, and nowhere else: else taken back out.
        const placed = entry(change.file);
        if (
          !same() ||
          placed === null ||
          placed.ino !== written.ino ||
          placed.dev !== written.dev
        ) {
          if (placed !== null && placed.ino === written.ino && placed.dev === written.dev) {
            rmSync(change.file, { force: true });
          }
          return void fail("its directory changed while this ran; run it again");
        }
      } finally {
        rmSync(temp, { force: true });
      }
    }
    // Taken out: the directory too, when nothing else is left in it.
    if (changes.every((c) => c.text === null)) {
      try {
        clearTemps(place.own);
        rmdirSync(place.own);
      } catch {
        // Not empty, or gone: left.
      }
    }
  } catch (e) {
    fail(`it could not be written: ${(e as Error).message}`);
  }
}

/** The plugin as account ls and doctor see it (4.13). */
export type PluginState = "current" | "older" | "absent" | "occupied" | "linked";

export function pluginState(
  geminiConfig: string,
  version: string,
  dataId: string | null,
): PluginState | null {
  if (linkedAbove(geminiConfig) !== null) return "linked";
  try {
    if (!statSync(geminiConfig).isDirectory()) return null;
  } catch {
    return null;
  }
  const place = pluginPlace(geminiConfig);
  try {
    const blocked = obstacle(place);
    if (blocked?.result === "skipped") return "linked";
    if (blocked !== null) return "occupied";
    const text = readIf(place.manifest);
    if (text === null) return "absent";
    const owner = pluginOwner(text);
    if (owner === null || dataId === null || owner.dataId !== dataId) return "occupied";
    return (compareVersions(owner.version, version) ?? 0) < 0 ? "older" : "current";
  } catch {
    return "occupied";
  }
}
