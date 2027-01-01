// Writing a person's own Claude Code settings file (4.13): a copy of it kept first, then a new file
// renamed over it, only while it is still what was read. For the commands that change it and for
// the local process: what to write is planned elsewhere (user-settings.ts), and who is told of it
// before it is done is the caller's.

import {
  closeSync,
  constants,
  copyFileSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

/** One configuration directory's settings file, and what is to be written there. */
export interface SettingsPlan {
  /** `config_dir` is a real path. writeDir sets `result` to failed, with why, or `backup`. */
  out: {
    config_dir: string;
    settings: string;
    result: string;
    message: string;
    backup: string | null;
  };
  write: { original: string | null; mode: number; text: string } | null;
  /** What to do by hand when the file turned into a link meanwhile (the hooks' by default). */
  byHand?: string;
}

/** `2026-12-07T15:05:05.123Z` as `20261207T150505Z`. */
function stamp(now: Date): string {
  return now
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(/[-:]/g, "");
}

/**
 * The name the copy of `file` is to take: the first free one, known before anything is written
 * so the setup record names it (4.13). writeDir copies to exactly it.
 */
export function backupName(file: string, now: Date): string {
  const base = `${file}.batolin-backup-${stamp(now)}`;
  for (let n = 1; n <= 100; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    try {
      lstatSync(name);
    } catch {
      return name;
    }
  }
  throw new Error(`no free name for a copy of ${file}`);
}

/** Copies `file` to `name`, which must not exist (EEXIST: someone took it meanwhile). */
function backUp(file: string, name: string): string {
  copyFileSync(file, name, constants.COPYFILE_EXCL);
  return name;
}

/** Run in tests between the checks and the write (a directory switched to a link meanwhile). */
export const writeDirForTests: { beforeWrite?: (dir: string) => void } = {};

/**
 * Writes one planned directory: a temporary file renamed over the settings file, after checking
 * the file is as it was read (the host may have written it meanwhile: nothing of that is
 * overwritten) and is still not a symbolic link, and keeping a copy of it. A failure is this
 * directory's alone.
 */
export function writeDir(plan: SettingsPlan, backup: string | null): void {
  const { out } = plan;
  writeDirForTests.beforeWrite?.(out.config_dir);
  const w = plan.write as NonNullable<SettingsPlan["write"]>;
  const temp = join(out.config_dir, `.settings.json.batolin-${process.pid}.tmp`);
  try {
    rmSync(temp, { force: true });
    const fd = openSync(
      temp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      w.mode,
    );
    try {
      writeSync(fd, w.text);
      // The file's own permissions (the umask would narrow what open gave).
      fchmodSync(fd, w.mode);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    let now: string | null = null;
    try {
      now = readFileSync(out.settings, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (now !== w.original) {
      rmSync(temp, { force: true });
      out.result = "failed";
      out.message = "it changed while this ran; run it again";
      return;
    }
    // Nor is a symbolic link put there meanwhile replaced (the read above followed it).
    let link = false;
    try {
      link = lstatSync(out.settings).isSymbolicLink();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (link) {
      rmSync(temp, { force: true });
      out.result = "failed";
      out.message = `it became a symbolic link while this ran; replacing it would break the link. ${plan.byHand ?? "Add the hooks yourself: `batolin hook print`"}`;
      return;
    }
    // The directory still the one checked: none of its parts replaced by a link meanwhile (a
    // session's checks were on this real path, 4.13).
    let real: string | null = null;
    try {
      real = realpathSync.native(out.config_dir);
    } catch {
      // Gone.
    }
    if (real !== out.config_dir) {
      rmSync(temp, { force: true });
      out.result = "failed";
      out.message = "the directory changed while this ran; run it again";
      return;
    }
    if (w.original !== null && backup !== null) out.backup = backUp(out.settings, backup);
    renameSync(temp, out.settings);
  } catch (e) {
    rmSync(temp, { force: true });
    out.result = "failed";
    out.message = `it could not be written: ${(e as Error).message}`;
  }
}

/** `dir`'s real path, or `dir` itself when it has none (not there). */
export function realOrSame(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}
