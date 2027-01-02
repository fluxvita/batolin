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
  COPY_KEPT_MS,
  copyDir,
  recordCopy,
} from "../../before-upgrade.ts";
import { checkOwnDir, readOwnFile, replaceOwnFile, syncDirectory } from "../../files.ts";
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
  readonly why: "no_copy" | "no_hub" | "too_old" | "unreadable";
  constructor(why: NoWayBack["why"], message: string) {
    super(message);
    this.why = why;
  }
}

/**
 * What going back comes to, with the hub made ready beside the copy (made anew each time: nothing
 * else is changed). The hub may be running: it is only read. `now`: where it is. Throws NoWayBack.
 */
export function prepareGoBack(home: string, now: string = hubDir(home)): Plan {
  const about = aboutCopies(home).hub;
  const kept = join(home, BEFORE_UPGRADE, "hub");
  if (about === undefined || !existsSync(kept)) throw new NoWayBack("no_copy", "no copy is kept");
  if (!existsSync(join(now, "control.db"))) throw new NoWayBack("no_hub", "there is no hub here");
  if (!restores(about.from)) throw new NoWayBack("too_old", `${about.from} restores no hub`);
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

/** The last release whose data this version changes: where a copy does not say of which it is. */
export const OLDER_DATA = "0.7.3";

/** Whether `from` can restore a hub it is given: `hub restore` came with 0.5.0. */
export function restores(from: string | null): boolean {
  const [major = 0, minor = 0] = (from ?? OLDER_DATA).split(".").map(Number);
  return major > 0 || minor >= 5;
}

/** `word` as a shell takes it. */
export const typed = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** What is to be run next, in turn. */
export function commandsAfter(plan: Plan): string[] {
  const { path, options } = plan.restore;
  return [
    `npm install --global @fluxvita/batolin@${plan.about.from ?? OLDER_DATA}`,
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
  /** The hub this computer was registered with then: a restore gives it a later epoch. */
  hub: Known | null;
}

interface Known {
  network_id: string;
  epoch: number;
  fingerprint: string;
}

/**
 * This computer's registration; null: there is none, or it cannot be read. Read here, not through
 * cloud-file.ts: the hub's core stays apart from the device's (0028).
 */
function registration(home: string): Partial<Known> | null {
  const v = parseJson(readOwnFile(join(home, "cloud.json")) ?? "");
  return v.ok && typeof v.value === "object" ? (v.value as Partial<Known> | null) : null;
}

/** The hub this computer is registered with; null: with none. */
function hubKnown(home: string): Known | null {
  const { network_id, epoch, fingerprint } = registration(home) ?? {};
  return typeof network_id === "string" &&
    typeof epoch === "number" &&
    typeof fingerprint === "string"
    ? { network_id, epoch, fingerprint }
    : null;
}

/** Replaced by tests: what another process does just then. */
export const putBackHooks = { beforeMove: () => {} };

/**
 * The hub there is now put aside, its processes stopped (the caller's). `commands`: what is to be
 * run next. From here on this version does not start, until it is undone or a hub is there again.
 */
export function putBack(home: string, commands: string[], at: Date = new Date()): string {
  const about = aboutCopies(home).hub as About;
  const to = join(copyDir(home, AFTER_UPGRADE), "hub");
  // One put aside before is of a going back that was undone, or is over.
  rmSync(to, { recursive: true, force: true });
  const back: GoingBack = { from: about.from, at: at.toISOString(), commands, hub: hubKnown(home) };
  const mark = () =>
    replaceOwnFile(copyDir(home), GOING_BACK, `${JSON.stringify(back, null, 2)}\n`);
  recordCopy(
    home,
    "hub",
    { from: about.to, to: about.from ?? "", at: at.toISOString() },
    AFTER_UPGRADE,
  );
  // The mark first: cut short after it, what is there is told, and --undo makes it as it was.
  mark();
  putBackHooks.beforeMove();
  renameSync(hubDir(home), to);
  // Whatever looked in between saw a hub there, took it for over, and took both out (clearOver).
  mark();
  const [kept, ready] = ["hub", RESTORABLE].map((d) => join(home, BEFORE_UPGRADE, d));
  if (readdirSync(kept as string).some((f) => !existsSync(join(ready as string, f)))) {
    prepareGoBack(home, to);
  }
  syncDirectory(home);
  return to;
}

/** How a going back stands: under way, or over, and what became of its hub. */
type Standing = "under_way" | "restored" | NonNullable<About["left"]>;

/**
 * By this computer's registration once there is no hub here: a restore always gives it a later epoch
 * of the same network, and it keeps that when the hub is removed after. As it was, nothing was
 * restored: over by its time alone, as --undo is offered for that long. Else it cannot be told.
 */
function standing(home: string, g: GoingBack, now: number): Standing {
  if (existsSync(join(hubDir(home), "hub.json"))) return "restored";
  const [then, is] = [g.hub, hubKnown(home)];
  const same = JSON.stringify(then) === JSON.stringify(is);
  const at = Date.parse(g.at);
  if (same && Number.isFinite(at) && now - at < COPY_KEPT_MS) return "under_way";
  if (then !== null && is !== null) {
    if (same) return "unfinished";
    if (then.network_id === is.network_id && is.epoch > then.epoch) return "restored";
  }
  const registered = registration(home);
  return registered !== null && registered.network_id !== asideNetwork(home)
    ? "elsewhere"
    : "unclear";
}

/** The network of the hub that was put aside; null: there is none, or it is not to be read. */
function asideNetwork(home: string): string | null {
  try {
    return readHub(join(home, AFTER_UPGRADE, "hub"))?.file.network_id ?? null;
  } catch {
    return null;
  }
}

function marked(home: string): GoingBack | null {
  if (!checkOwnDir(join(home, BEFORE_UPGRADE))) return null;
  const text = readOwnFile(join(home, BEFORE_UPGRADE, GOING_BACK));
  if (text === null) return null;
  const v = parseJson(text);
  const g = (v.ok ? v.value : {}) as Partial<GoingBack>;
  return {
    from: typeof g.from === "string" ? g.from : null,
    at: typeof g.at === "string" ? g.at : "",
    commands: Array.isArray(g.commands)
      ? g.commands.filter((c): c is string => typeof c === "string")
      : [],
    hub: typeof g.hub === "object" ? g.hub : null,
  };
}

/** The going back that is under way; null: none is, or it is over. */
export function goingBack(home: string, now: number = Date.now()): GoingBack | null {
  const g = marked(home);
  return g !== null && standing(home, g, now) === "under_way" ? g : null;
}

/**
 * What a going back that is over left of itself is taken out: it would count again once there is no
 * hub here any more, and undoing it bring in who was put out since. What it put aside stays, and
 * past its time too where it may be all there is of that hub; until that one is here again.
 */
export function clearOver(home: string, now: number = Date.now()): void {
  const g = marked(home);
  const its = aboutCopies(home, AFTER_UPGRADE).hub;
  const there = existsSync(join(home, AFTER_UPGRADE, "hub"));
  if (g !== null) {
    const is = standing(home, g, now);
    if (is === "under_way") return;
    // First that it stays: cut short after it, this is done again.
    if (is !== "restored" && its !== undefined && there) {
      recordCopy(home, "hub", { ...its, left: is }, AFTER_UPGRADE);
    }
    rmSync(join(home, BEFORE_UPGRADE, RESTORABLE), { recursive: true, force: true });
    rmSync(join(home, BEFORE_UPGRADE, GOING_BACK), { force: true });
    return;
  }
  if (its?.left === undefined || !existsSync(join(hubDir(home), "hub.json"))) return;
  if (readHub(hubDir(home))?.file.network_id !== asideNetwork(home)) return;
  const { left: _, ...rest } = its;
  recordCopy(home, "hub", rest, AFTER_UPGRADE);
}

/** This version does not start, nor make a hub, in the middle of going back to the one before. */
export function refuseGoingBack(home: string): void {
  const g = goingBack(home);
  if (g === null) {
    clearOver(home);
    return;
  }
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
