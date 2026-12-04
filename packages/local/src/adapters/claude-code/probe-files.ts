// The files of `batolin doctor --probe` (specification 4.11) in `<data dir>/probe/`: what the test
// session's hooks and the command it is asked to run record, and the session's settings file.
// One probe's files share its id. Each record is an empty file whose name says what happened and
// when (`<id>.<kind>.<ms>.<random>[.<token>]`), created exclusively: no file is ever appended to
// by two processes. The directory is checked as 4.2 checks a directory inside the data
// directory.

import { randomBytes } from "node:crypto";
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { checkOwnDir, createOwnFile, readOwnFile } from "../../files.ts";
import { checkHome } from "../../home.ts";
import type { ProbeEvent } from "./probe.ts";

/** A probe id or token: lowercase hex, as probeId() makes them. */
const ID = /^[0-9a-f]{8,64}$/;

const KINDS = ["turn_start", "turn_end", "hold_start", "hold_end", "command"] as const;
export type ProbeKind = (typeof KINDS)[number];

export function isProbeKind(value: string): value is ProbeKind {
  return (KINDS as readonly string[]).includes(value);
}

/** A fresh probe id or token. */
export function probeId(): string {
  return randomBytes(8).toString("hex");
}

/** `<home>/probe`, created (0700) if missing, and checked. */
export function probeDir(home: string): string {
  const dir = join(checkHome(home).path, "probe");
  if (!checkOwnDir(dir)) {
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    checkOwnDir(dir);
  }
  return dir;
}

/** The test session's settings file. */
export function probeSettingsPath(home: string, id: string): string {
  if (!ID.test(id)) throw new Error(`not a probe id: ${id}`);
  return join(probeDir(home), `${id}.settings.json`);
}

/** Records one event of probe `id` at `at` (ms). */
export function recordProbeEvent(
  home: string,
  id: string,
  kind: ProbeKind,
  token: string | null,
  at: number,
): void {
  if (!ID.test(id)) throw new Error(`not a probe id: ${id}`);
  if (token !== null && !ID.test(token)) throw new Error(`not a probe token: ${token}`);
  const name = [id, kind, String(Math.floor(at)), probeId(), ...(token === null ? [] : [token])];
  createOwnFile(join(probeDir(home), name.join(".")), "");
}

/** The events probe `id` recorded so far. */
export function readProbeEvents(home: string, id: string): ProbeEvent[] {
  const out: ProbeEvent[] = [];
  for (const entry of readdirSync(probeDir(home))) {
    const parts = entry.split(".");
    if (parts[0] !== id || parts.length < 4 || parts.length > 5) continue;
    const [, kind, at, , token] = parts;
    if (kind === undefined || !isProbeKind(kind) || !/^\d+$/.test(at ?? "")) continue;
    const time = Number(at);
    if (kind === "command") {
      if (token !== undefined) out.push({ kind, at: time, token });
    } else if (token === undefined) {
      out.push({ kind, at: time });
    }
  }
  return out;
}

/**
 * Removes probe `id`'s files (its records and its settings file), or every probe's when `id` is
 * null (never the lock): only this user's regular files in the checked directory. Returns how
 * many went.
 */
export function removeProbeFiles(home: string, id: string | null): number {
  const dir = probeDir(home);
  const euid = process.geteuid?.() ?? -1;
  let removed = 0;
  for (const entry of readdirSync(dir)) {
    // The lock, held by the probe running now, and the files taking or breaking it.
    if (entry === "lock" || entry.startsWith(".lock.")) continue;
    if (id !== null && !entry.startsWith(`${id}.`)) continue;
    const path = join(dir, entry);
    try {
      const st = lstatSync(path);
      if (!st.isFile() || st.uid !== euid) continue;
      unlinkSync(path);
      removed++;
    } catch {
      // Gone meanwhile.
    }
  }
  return removed;
}

/** A lock with no readable pid this old is taken for an abandoned one (it is never written so). */
export const LOCK_UNREADABLE_STALE_MS = 60_000;

/**
 * Takes `<data dir>/probe/lock` for this process, so two probes never run at once (the second
 * would remove the first one's session and files). The lock appears with its pid already in it
 * (written to a temporary file, then linked into place), so a reader never sees it empty. A
 * lock whose process is gone is taken over: renamed aside, and dropped only if what was renamed
 * still names that process (else it was a newer lock, put back). An empty or unreadable lock
 * counts as held unless it is older than LOCK_UNREADABLE_STALE_MS. Release removes the lock only
 * while it still names this process.
 */
export function takeProbeLock(
  home: string,
): { ok: true; release: () => void } | { ok: false; detail: string } {
  const dir = probeDir(home);
  const path = join(dir, "lock");
  const mine = String(process.pid);
  const held = (detail: string) => ({ ok: false as const, detail: `${detail} (lock ${path})` });
  for (let attempt = 0; attempt < 3; attempt++) {
    const tmp = join(dir, `.lock.${process.pid}.${probeId()}`);
    createOwnFile(tmp, `${mine}\n`);
    let linked = false;
    try {
      linkSync(tmp, path);
      linked = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    } finally {
      unlinkSync(tmp);
    }
    if (linked) {
      if (readOwnFile(path)?.trim() !== mine) return held("the probe's lock changed hands");
      return {
        ok: true,
        release: () => {
          try {
            if (readOwnFile(path)?.trim() === mine) unlinkSync(path);
          } catch {
            // Gone, or not ours any more.
          }
        },
      };
    }
    const text = readOwnFile(path)?.trim() ?? "";
    const pid = /^[1-9]\d*$/.test(text) ? Number(text) : null;
    if (pid === null) {
      let age = 0;
      try {
        age = Date.now() - statSync(path).mtimeMs;
      } catch {
        continue; // Gone meanwhile: try again.
      }
      if (age < LOCK_UNREADABLE_STALE_MS) return held("another doctor --probe holds the lock");
    } else if (alive(pid)) {
      return held(`another doctor --probe is running (pid ${pid})`);
    }
    // Abandoned: set aside, and dropped only if it is still the one judged abandoned.
    const aside = join(dir, `.lock.stale.${process.pid}.${probeId()}`);
    try {
      renameSync(path, aside);
    } catch {
      continue; // Taken over or released meanwhile.
    }
    if ((readOwnFile(aside)?.trim() ?? "") === text) {
      unlinkSync(aside);
    } else {
      // A newer lock was set aside: put it back, unless yet another took its place.
      try {
        linkSync(aside, path);
      } catch {
        // Someone holds the lock now; the next attempt says so.
      }
      unlinkSync(aside);
    }
  }
  return held("cannot take the probe's lock");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
