// Whether Claude Code asks before each batolin command a session of an account runs (4.13 "放行
// batolin 的命令", decision record 0041): that one entry of its settings, `Bash(batolin:*)`, put there
// or taken out, and what batolin put there recorded (allowed.json). Whoever does it, the command
// line or the local process, does it with this: the same copy kept, the same record, the same order.
// Whether the caller may is not asked here.

import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ALLOWED_FILE, recordAllowedSoon } from "../../allowed-record.ts";
import { backupName, type SettingsPlan, writeDir } from "./settings-write.ts";
import { ALLOW_RULE, hasAllowRule, planAllowAdd, planAllowRemove } from "./user-settings.ts";

/** Whether the settings of `dir` allow batolin's commands now. */
export function allowsBatolin(dir: string): boolean {
  try {
    return hasAllowRule(readFileSync(join(dir, "settings.json"), "utf8"));
  } catch {
    return false;
  }
}

/** What it did in one account's settings. */
export interface AllowRow {
  config_dir: string;
  settings: string;
  /** kept: there, and not batolin's to take out. */
  result: "allowed" | "taken_back" | "unchanged" | "kept" | "skipped" | "failed" | "declined";
  message: string;
  backup: string | null;
}

/** One account's: what it did, and what is to be written; null, nothing is. */
export interface AllowPlan {
  row: AllowRow;
  plan: (SettingsPlan & { changes: string[] }) | null;
}

/** Who is told of each change before it is made (4.14 setup.record). `before` throws: not made. */
export interface ChangeRecorder {
  before(files: string[]): Promise<void>;
  changed(what: string): void;
  failed(files: string[], message: string): Promise<void>;
}

/** What one account's settings get, read now; nothing is written here. */
export function planAllow(dir: string, undo: boolean, recorded: boolean): AllowPlan {
  const settings = join(dir, "settings.json");
  const end = (result: AllowRow["result"], message: string) => ({
    row: { config_dir: dir, settings, result, message, backup: null },
    plan: null,
  });
  try {
    if (!statSync(dir).isDirectory()) return end("failed", `${dir} is not a directory`);
  } catch {
    return end(undo ? "unchanged" : "skipped", `there is no directory ${dir}`);
  }
  let original: string | null = null;
  let mode = 0o600;
  try {
    const st = lstatSync(settings);
    if (st.isSymbolicLink()) {
      return end(
        "skipped",
        `it is a symbolic link; replacing it would break the link. ${undo ? "Take out" : "Add"} ${ALLOW_RULE} ${undo ? "of" : "in"} permissions.allow yourself`,
      );
    }
    if (!st.isFile()) return end("failed", "it is not a regular file");
    mode = st.mode & 0o777;
    original = readFileSync(settings, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return end("failed", (e as Error).message);
  }
  const there = hasAllowRule(original);
  if (undo && !there) return end("unchanged", "Claude Code asks before batolin's commands here");
  if (undo && !recorded) {
    return end(
      "kept",
      `${ALLOW_RULE} is in its permissions.allow, and batolin did not put it there: take it out yourself if you do not want it`,
    );
  }
  if (!undo && there) return end("unchanged", "batolin's commands run without asking here already");
  let change: { text: string | null; changes: string[] };
  try {
    change = undo ? planAllowRemove(original) : planAllowAdd(original);
  } catch (e) {
    return end("failed", (e as Error).message);
  }
  const row: AllowRow = {
    ...{ config_dir: dir, settings, backup: null },
    result: undo ? "taken_back" : "allowed",
    message: undo
      ? "Claude Code asks before batolin's commands again"
      : "sessions run batolin's commands without asking",
  };
  const out = { config_dir: dir, settings, result: "added", message: "", backup: null };
  return {
    row,
    plan: {
      out,
      changes: change.changes,
      write: { original, mode, text: change.text as string },
      byHand: `Change ${ALLOW_RULE} in permissions.allow yourself`,
    },
  };
}

/**
 * Carries out what was planned, each account on its own: its row says what came of it. `recorded`:
 * the directories allowed.json named when this was planned.
 */
export async function applyAllow(
  home: string,
  all: readonly AllowPlan[],
  how: { undo: boolean; recorded: ReadonlySet<string> },
  recorder: ChangeRecorder,
): Promise<void> {
  const { undo, recorded } = how;
  const allowedFile = join(home, ALLOWED_FILE);
  const remember = async (dir: string, allowed: boolean): Promise<string | null> => {
    await recorder.before([allowedFile]);
    try {
      await recordAllowedSoon(home, dir, allowed);
      recorder.changed(allowedFile);
      return null;
    } catch (e) {
      await recorder.failed([allowedFile], (e as Error).message);
      return (e as Error).message;
    }
  };
  for (const { row, plan } of all) {
    const dir = row.config_dir;
    if (plan === null) {
      // Recorded, and not there any more: taken out by hand, or a run cut short.
      if (undo && row.result === "unchanged" && recorded.has(dir)) await remember(dir, false);
      continue;
    }
    // The record first: an entry nobody recorded would never be taken out (4.13).
    const why = undo ? null : await remember(dir, true);
    if (why !== null) {
      row.result = "failed";
      row.message = `nothing written: ${allowedFile} could not be written first (${why})`;
      continue;
    }
    const w = plan.write as NonNullable<SettingsPlan["write"]>;
    const backup = w.original === null ? null : backupName(row.settings, new Date());
    await recorder.before(backup === null ? [row.settings] : [row.settings, backup]);
    writeDir(plan, backup);
    if (plan.out.result === "failed") {
      row.result = "failed";
      row.message = plan.out.message;
      if (!undo) await remember(dir, false);
      await recorder.failed([row.settings], row.message);
      continue;
    }
    row.backup = plan.out.backup;
    recorder.changed(row.settings);
    if (undo) await remember(dir, false);
  }
}
