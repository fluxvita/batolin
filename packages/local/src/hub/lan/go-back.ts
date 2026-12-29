// Going back to the hub there was before an upgrade (4.13 `batolin local go-back`, decision 0066):
// what it would come to, said before anything is done; then the hub there is now put aside in
// after-upgrade/, and one made from the copy for the version before to restore, with what was
// closed since taken out (tighten.ts). The copy itself stays as it is: undone, or begun again, it
// is what there is. The command asks and stops the processes; this is what is done to the files.

import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import {
  type About,
  AFTER_UPGRADE,
  aboutCopies,
  BEFORE_UPGRADE,
  copyDir,
  recordCopy,
} from "../../before-upgrade.ts";
import { readOwnFile, replaceOwnFile, syncDirectory } from "../../files.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { hubDir } from "./control.ts";
import { readHub } from "./hub-data.ts";
import { type Tightened, tighten } from "./tighten.ts";

/** In before-upgrade/: what the version before restores. */
const RESTORABLE = "hub-to-restore";
/** Beside them: that this computer is going back, which this version does not start in. */
const GOING_BACK = "going-back.json";

export interface Plan {
  /** Which versions, and when the upgrade was. */
  about: About;
  /** What was closed since, and who came. */
  since: Tightened;
  /** The certificate changed since (a new one, or handed over): no device follows by itself. */
  stale: boolean;
  /** How many other devices the copy knows, that are not revoked now. */
  devices: number;
  /** The hub to be restored, and the options its restore needs. */
  restore: { path: string; options: string[] };
}

/** Why there is no going back, or not of the hub: said by the command in its words. */
export class NoWayBack extends Error {
  readonly why: "no_copy" | "no_hub" | "unreadable";
  constructor(why: NoWayBack["why"], message: string) {
    super(message);
    this.why = why;
  }
}

/**
 * What going back comes to, with the hub made ready beside the copy (made anew each time: nothing
 * else is changed). The hub may be running: it is only read. Throws NoWayBack.
 */
export function prepareGoBack(home: string): Plan {
  const about = aboutCopies(home).hub;
  const kept = join(home, BEFORE_UPGRADE, "hub");
  if (about === undefined || !existsSync(kept)) throw new NoWayBack("no_copy", "no copy is kept");
  const now = hubDir(home);
  if (!existsSync(join(now, "control.db"))) throw new NoWayBack("no_hub", "there is no hub here");
  const path = join(home, BEFORE_UPGRADE, RESTORABLE);
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { mode: 0o700 });
  try {
    // For their owner only, as the files they are copied from.
    for (const f of readdirSync(kept)) copyFileSync(join(kept, f), join(path, f));
    const [is, then] = [readHub(now), readHub(path)];
    if (is === null || then === null || is.file.network_id !== then.file.network_id) {
      throw new Error("they are not of one network");
    }
    const [db, copy] = [open(join(now, "control.db"), true), open(join(path, "control.db"), false)];
    try {
      const since = tighten(db, copy);
      const stale = is.file.certificate.fingerprint !== then.file.certificate.fingerprint;
      const options = [
        ...since.revoke.flatMap((d) => [`--revoke=${d.id}`]),
        ...since.removedUsers.flatMap((n) => ["--removed-user", n]),
        ...(stale ? ["--stale"] : []),
      ];
      const { n } = copy
        .prepare("SELECT count(*) AS n FROM devices WHERE revoked_at IS NULL")
        .get() as { n: number };
      return {
        ...{ about, since, stale, restore: { path, options } },
        devices: Math.max(0, Number(n) - since.revoke.length - 1),
      };
    } finally {
      copy.close();
      db.close();
    }
  } catch (err) {
    rmSync(path, { recursive: true, force: true });
    // Not known then who was put out since: restored, they would come in again.
    throw new NoWayBack("unreadable", (err as Error).message);
  }
}

function open(path: string, readOnly: boolean): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly });
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  return db;
}

/** The version before this one: what a computer whose data is as it was goes back to. */
export const BEFORE_THIS = "0.6.1";

/** `word` as a shell takes it. */
const typed = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** What is to be run next, in turn. */
export function commandsAfter(plan: Plan): string[] {
  const { path, options } = plan.restore;
  return [
    `npm install --global @fluxvita/batolin@${plan.about.from ?? BEFORE_THIS}`,
    "batolin start",
    ["batolin hub restore", ...[path, ...options].map(typed)].join(" "),
  ];
}

/** What is on record of a going back that is not over. */
export interface GoingBack {
  from: string | null;
  /** Since when: until 14 days after it can be undone. */
  at: string;
  /** To be run next, in turn. */
  commands: string[];
}

/**
 * The hub there is now put aside, its processes stopped (the caller's). `commands`: what is to be
 * run next. From here on this version does not start, until it is undone or a hub is there again.
 */
export function putBack(home: string, commands: string[], at: Date = new Date()): string {
  const about = aboutCopies(home).hub as About;
  const to = join(copyDir(home, AFTER_UPGRADE), "hub");
  // One put aside before is of a going back that was undone, or is over.
  rmSync(to, { recursive: true, force: true });
  const back: GoingBack = { from: about.from, at: at.toISOString(), commands };
  recordCopy(
    home,
    "hub",
    { from: about.to, to: about.from ?? "", at: at.toISOString() },
    AFTER_UPGRADE,
  );
  // The mark first: cut short after it, what is there is told, and --undo makes it as it was.
  replaceOwnFile(copyDir(home), GOING_BACK, `${JSON.stringify(back, null, 2)}\n`);
  renameSync(hubDir(home), to);
  syncDirectory(home);
  return to;
}

/**
 * The going back that is under way; null: none is. Over as soon as there is a hub again: the
 * version before restored it, or it was undone.
 */
export function goingBack(home: string): GoingBack | null {
  const text = readOwnFile(join(home, BEFORE_UPGRADE, GOING_BACK));
  if (text === null || existsSync(join(hubDir(home), "hub.json"))) return null;
  const v = parseJson(text);
  const g = (v.ok ? v.value : {}) as Partial<GoingBack>;
  return {
    from: typeof g.from === "string" ? g.from : null,
    at: typeof g.at === "string" ? g.at : "",
    commands: Array.isArray(g.commands)
      ? g.commands.filter((c): c is string => typeof c === "string")
      : [],
  };
}

/** This version does not start, nor make a hub, in the middle of going back to the one before. */
export function refuseGoingBack(home: string): void {
  const g = goingBack(home);
  if (g === null) return;
  throw new GoingBackError(
    `going back to ${g.from ?? "the version before"}: this version of batolin does not start meanwhile. Go on with: ${g.commands.join("; ")}. Not going back after all: batolin local go-back --undo`,
  );
}

export class GoingBackError extends Error {}

/** The hub there was before going back, in its place again. False: there is nothing to undo. */
export function undoGoBack(home: string): boolean {
  const [aside, dir] = [join(home, AFTER_UPGRADE, "hub"), hubDir(home)];
  if (goingBack(home) === null) return false;
  if (existsSync(aside)) {
    // Nothing is there but what a command run in between may have left of itself: a log, a lock.
    rmSync(dir, { recursive: true, force: true });
    renameSync(aside, dir);
    syncDirectory(home);
  }
  rmSync(join(home, BEFORE_UPGRADE, GOING_BACK), { force: true });
  rmSync(join(home, BEFORE_UPGRADE, RESTORABLE), { recursive: true, force: true });
  return true;
}
