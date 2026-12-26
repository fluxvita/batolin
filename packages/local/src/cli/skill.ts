// batolin's skill in an account's configuration directory (4.13 "会话怎么知道 batolin"): a
// plain file (never a symbolic link: an installation that moves would leave a broken one)
// that points the agent at `batolin guide`. start, account add and hook install put or update
// it; account rm, hook uninstall and uninstall remove it. Only batolin's own is touched: its
// frontmatter's `batolin` field names the version and this data directory's identifier; one
// without the field, or another data directory's, is occupied and left alone.
//
// Written as 4.2 says for the data directory's files and the settings files: no symbolic link
// followed (SKILL.md, skills/batolin/ or skills/ being one: skipped), the owner checked, a
// temporary file in the same directory renamed over it, the file checked unchanged first.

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
import { join } from "node:path";
import { compareVersions } from "../semver.ts";

/** Where each host's skill goes in an account's configuration directory; none: no skill. */
export const SKILL_PLACES: Readonly<Record<string, readonly string[]>> = {
  "claude-code": ["skills", "batolin", "SKILL.md"],
};

/**
 * The skill's text (4.13: what to read, nothing more), the same whether the session has batolin's
 * tool or runs commands (0056). `owner`: the version and data directory whose file it is; null for
 * a copy a person puts in place, which batolin neither updates nor removes.
 */
export function skillText(owner: { version: string; dataId: string } | null): string {
  const field = owner === null ? "" : `\nbatolin: ${owner.version} ${owner.dataId}`;
  const whose =
    owner === null
      ? ""
      : `
This file is batolin's: batolin start, batolin account add and batolin hook install write it,
and changes made to it are overwritten.
`;
  return `---
name: batolin
description: How to work with other agent sessions, and to reach your user when they are away, through batolin. Read it when the user asks this session to join a line or to be a seat, or wants to hand work to another session or seat, or to wait for another session to finish; when messages from batolin (a batch starting with "[batolin]") arrive in this session; and, if this session is a seat, before your turn ends when the work is done or stuck and your user is away. Not needed otherwise.${field}
---

batolin passes messages between agent sessions, and from a session to its user: sessions take part
as seats, send each other work, wait for each other, and get the messages sent to them.

First read how to use it, and follow that. If you have a tool named batolin, call it with
action: guide. If not, run \`batolin guide\`. It says how to see the seats, hand work over, read
what is sent to you and reply, and take part as a seat.
${whose}`;
}

/** The `batolin` field of a skill's frontmatter: version and data directory identifier. */
export function skillOwner(text: string): { version: string; dataId: string } | null {
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("\n---\n", 3);
  if (end < 0) return null;
  // A version's characters only: the field is shown in messages.
  const m = /^batolin: ([0-9A-Za-z.+-]{1,64}) ([0-9a-f]{16})$/m.exec(text.slice(4, end + 1));
  return m === null ? null : { version: m[1] as string, dataId: m[2] as string };
}

export type SkillInstall = "added" | "updated" | "unchanged" | "occupied" | "skipped" | "failed";
export type SkillRemove = "removed" | "unchanged" | "kept" | "failed";

/** What is to be done with one directory's skill, and then what was. */
export interface SkillPlan<R extends string> {
  /** The skill file, or null when the host has none. */
  file: string | null;
  result: R;
  message: string;
  /** The change to make: null for none. `original` is the file as read (null: none). */
  change: { original: string | null; text: string | null; mode: number } | null;
}

const euid = (): number => process.geteuid?.() ?? -1;

/** The temporary file a write of the skill uses in its directory (one per process). */
const TEMP_RE = /^\.SKILL\.md\.batolin-\d+\.tmp$/;
const tempName = () => `.SKILL.md.batolin-${process.pid}.tmp`;

/** Run in tests between the checks and the write (a directory switched to a link meanwhile). */
export const applySkillForTests: { beforeWrite?: (dir: string) => void } = {};

/**
 * A regular file's text, opened without following a link and without blocking (a FIFO put
 * there meanwhile would otherwise hang the command); anything else is refused.
 */
function readRegular(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a regular file`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** The entries of the skill's own directory other than batolin's temporary files. */
function othersIn(dir: string): string[] {
  return readdirSync(dir).filter((n) => !TEMP_RE.test(n) && n !== "SKILL.md");
}

/** Removes temporary files of batolin's left in `dir` (a write killed halfway). */
function clearTemps(dir: string): void {
  for (const n of readdirSync(dir)) {
    if (!TEMP_RE.test(n)) continue;
    const path = join(dir, n);
    try {
      if (lstatSync(path).isFile()) unlinkSync(path);
    } catch {
      // Gone.
    }
  }
}

/** lstat, or null when not there. */
function entry(path: string) {
  try {
    return lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** The skill's place under `configDir` for `host`: its skills/, its own directory, its file. */
function placeOf(configDir: string, host: string) {
  const parts = SKILL_PLACES[host];
  if (parts === undefined) return null;
  const skills = join(configDir, parts[0] as string);
  const own = join(skills, parts[1] as string);
  return { skills, own, file: join(own, parts[2] as string) };
}

/**
 * What is in the way of writing or removing the skill at `place`: a symbolic link (skipped),
 * something owned by another user or not a directory/file (failed), or null.
 */
function obstacle(place: { skills: string; own: string; file: string }): {
  result: "skipped" | "failed" | "occupied";
  message: string;
} | null {
  for (const [path, want] of [
    [place.skills, "dir"],
    [place.own, "dir"],
    [place.file, "file"],
  ] as const) {
    const st = entry(path);
    if (st === null) return null;
    if (st.isSymbolicLink()) {
      return {
        result: "skipped",
        message:
          path === place.skills
            ? `${path} is a symbolic link (often into a repository that is committed): batolin does not write through it; put the skill there yourself if you want it (batolin guide works without it)`
            : `${path} is a symbolic link: batolin does not write through it`,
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

/** What `hook install`'s step for the skill is to do in `configDir` (nothing written yet). */
export function planSkillInstall(
  configDir: string,
  host: string,
  version: string,
  dataId: string,
): SkillPlan<SkillInstall> {
  const place = placeOf(configDir, host);
  if (place === null) {
    return { file: null, result: "skipped", message: `${host} has no skills`, change: null };
  }
  const plan: SkillPlan<SkillInstall> = {
    file: place.file,
    result: "failed",
    message: "",
    change: null,
  };
  const end = (result: SkillInstall, message: string) => Object.assign(plan, { result, message });
  try {
    const blocked = obstacle(place);
    if (blocked !== null) return end(blocked.result, blocked.message);
    const text = skillText({ version, dataId });
    const st = entry(place.file);
    if (st === null) {
      // Its own directory holding something else (another skill named batolin): not ours.
      if (entry(place.own) !== null && othersIn(place.own).length > 0) {
        return end("occupied", `${place.own} holds something else: left alone`);
      }
      plan.change = { original: null, text, mode: 0o644 };
      return end("added", "batolin's skill put there");
    }
    const original = readRegular(place.file);
    const owner = skillOwner(original);
    if (owner === null || owner.dataId !== dataId) {
      return end("occupied", `${place.file} is not this batolin's: left alone`);
    }
    // Never back to an older one: a newer command line wrote it (or the versions cannot be
    // compared), and this one leaves it.
    const order = compareVersions(owner.version, version);
    if (order === null || order > 0) {
      return end(
        "unchanged",
        `batolin's skill of version ${owner.version} is there: left as it is`,
      );
    }
    if (original === text) return end("unchanged", "batolin's skill is there already");
    plan.change = { original, text, mode: st.mode & 0o777 };
    return end("updated", `batolin's skill updated (was ${owner.version})`);
  } catch (e) {
    return end("failed", `it could not be read: ${(e as Error).message}`);
  }
}

/** What `hook uninstall`'s step for the skill is to do in `configDir` (nothing removed yet). */
export function planSkillRemove(
  configDir: string,
  host: string,
  dataId: string | null,
): SkillPlan<SkillRemove> {
  const place = placeOf(configDir, host);
  if (place === null) {
    return { file: null, result: "unchanged", message: `${host} has no skills`, change: null };
  }
  const plan: SkillPlan<SkillRemove> = {
    file: place.file,
    result: "failed",
    message: "",
    change: null,
  };
  const end = (result: SkillRemove, message: string) => Object.assign(plan, { result, message });
  try {
    const blocked = obstacle(place);
    if (blocked !== null) {
      return blocked.result === "failed"
        ? end("failed", blocked.message)
        : end("kept", blocked.message);
    }
    if (entry(place.file) === null) return end("unchanged", "there is no skill of batolin's");
    const original = readRegular(place.file);
    const owner = skillOwner(original);
    if (dataId === null || owner === null || owner.dataId !== dataId) {
      return end("kept", `${place.file} is not this batolin's: left alone`);
    }
    plan.change = { original, text: null, mode: 0 };
    return end("removed", "batolin's skill taken out");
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

/**
 * Carries out a plan: the skill written (a temporary file in its directory renamed over it, the
 * file checked unchanged and its directories checked again just before) or removed. A failure
 * is this directory's alone: the plan's result becomes failed.
 */
export function applySkill<R extends string>(plan: SkillPlan<R>, configDir: string): void {
  const change = plan.change;
  const file = plan.file;
  if (change === null || file === null) return;
  const fail = (message: string) => Object.assign(plan, { result: "failed", message });
  const own = join(file, "..");
  const skills = join(own, "..");
  // The configuration directory itself is still the real path the plan was made on (the
  // command works on real paths): none of its parts replaced by a link meanwhile.
  const configSame = (): boolean => {
    try {
      return realpathSync(configDir) === configDir && !lstatSync(configDir).isSymbolicLink();
    } catch {
      return false;
    }
  };
  try {
    if (!configSame()) {
      return void fail("the configuration directory changed while this ran; run it again");
    }
    if (change.text === null) {
      const now = current(file);
      if ("why" in now) return void fail(now.why);
      if (now.text !== change.original) return void fail("it changed while this ran; run it again");
      unlinkSync(file);
      try {
        clearTemps(own);
        rmdirSync(own);
      } catch {
        // Not empty, or gone: left.
      }
      return;
    }
    const dirMode = statSync(configDir).mode & 0o777;
    if (!configSame()) {
      return void fail("the configuration directory changed while this ran; run it again");
    }
    for (const dir of [skills, own]) {
      if (entry(dir) === null) {
        mkdirSync(dir, { mode: dirMode });
        chmodSync(dir, dirMode);
      }
    }
    // Checked again now they are there: none of them a link, none another user's. The
    // directory's identity is kept: whatever replaces it later (a link to elsewhere) is told.
    const blocked = obstacle({ skills, own, file });
    if (blocked !== null) return void fail(blocked.message);
    const at = dirId(own);
    if (at === null) return void fail(`${own} is not a directory now`);
    clearTemps(own);
    applySkillForTests.beforeWrite?.(own);
    const temp = join(own, tempName());
    const same = () => dirId(own) === at;
    let written: { dev: number; ino: number } | null = null;
    try {
      if (!same()) return void fail("its directory changed while this ran; run it again");
      const fd = openSync(
        temp,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        change.mode,
      );
      try {
        writeSync(fd, change.text);
        fchmodSync(fd, change.mode);
        fsyncSync(fd);
        const st = fstatSync(fd);
        written = { dev: st.dev, ino: st.ino };
      } finally {
        closeSync(fd);
      }
      const now = current(file);
      if ("why" in now) return void fail(now.why);
      if (now.text !== change.original) return void fail("it changed while this ran; run it again");
      if (!same()) return void fail("its directory changed while this ran; run it again");
      renameSync(temp, file);
      // Renamed into the directory checked, and nowhere else: else taken back out.
      const placed = entry(file);
      if (!same() || placed === null || placed.ino !== written.ino || placed.dev !== written.dev) {
        if (placed !== null && placed.ino === written.ino && placed.dev === written.dev) {
          rmSync(file, { force: true });
        }
        return void fail("its directory changed while this ran; run it again");
      }
    } finally {
      // The temporary file never stays (gone already once renamed).
      rmSync(temp, { force: true });
    }
  } catch (e) {
    fail(`it could not be written: ${(e as Error).message}`);
  }
}

/** A skill as doctor sees it in an account (4.13): batolin's and current, older, or not. */
export type SkillState = "current" | "older" | "absent" | "occupied" | "linked";

export function skillState(
  configDir: string,
  host: string,
  version: string,
  dataId: string | null,
): SkillState | null {
  const place = placeOf(configDir, host);
  if (place === null) return null;
  try {
    if (!statSync(configDir).isDirectory()) return null;
  } catch {
    return null;
  }
  try {
    const blocked = obstacle(place);
    if (blocked?.result === "skipped") return "linked";
    if (blocked !== null) return "occupied";
    if (entry(place.file) === null) return "absent";
    const owner = skillOwner(readFileSync(place.file, "utf8"));
    if (owner === null || dataId === null || owner.dataId !== dataId) return "occupied";
    // Older than this command line: start updates it. The same or newer (an older command line
    // run meanwhile) is left as it is.
    return (compareVersions(owner.version, version) ?? 0) < 0 ? "older" : "current";
  } catch {
    return "occupied";
  }
}
