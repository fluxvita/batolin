// A line's collaborators (6.1, 6.2, 5.10, decision 0019): the list the control plane keeps (a
// user and the name prefix that is theirs), the stable user identifier rules and invitations
// name people by (`<provider id>:<account>`), the checks of rules that depend on the list, and
// prefixes not overlapping. Reads the control store; changes are the control plane's.

import type { DatabaseSync } from "node:sqlite";
import {
  byPrefix,
  entriesOverlap,
  type NameEntry,
  type Parties,
  type Rules,
} from "@fluxvita/batolin-protocol/rules.ts";
import { ControlError } from "./errors.ts";

/** A collaborator of a line, as the control plane keeps them. */
export interface Collaborator {
  /** The cloud's own user id. */
  userId: string;
  /** The stable identifier rules name them by: `<provider id>:<account>`. */
  user: string;
  /** Their display name, as their provider last gave it; null when none was. */
  name: string | null;
  prefix: string;
}

/** The stable identifier of a user (4.15 `grants`), or null for one with no identity on record. */
export function stableIdOf(db: DatabaseSync, userId: string): string | null {
  const r = db.prepare("SELECT stable FROM user_ids WHERE user_id = ?").get(userId) as
    | { stable: string }
    | undefined;
  return r?.stable ?? null;
}

/**
 * The user a stable identifier names, with the name their provider last gave, or null. The
 * provider id is split at the first colon: an account may hold one (feishu's).
 */
export function userOfStableId(
  db: DatabaseSync,
  stable: string,
): { userId: string; name: string | null } | null {
  if (stable.indexOf(":") <= 0) return null;
  const r = db.prepare("SELECT user_id, name FROM user_ids WHERE stable = ?").get(stable) as
    | { user_id: string; name: string | null }
    | undefined;
  return r === undefined ? null : { userId: r.user_id, name: r.name };
}

/** A line's collaborators, ordered by when they joined. */
export function collaboratorsOf(db: DatabaseSync, line: string): Collaborator[] {
  return (
    db
      .prepare(
        `SELECT c.user_id, c.prefix, i.stable, i.name
         FROM collaborators c JOIN user_ids i ON i.user_id = c.user_id
         WHERE c.line = ? ORDER BY c.added, c.rowid`,
      )
      .all(line) as {
      user_id: string;
      prefix: string;
      stable: string;
      name: string | null;
    }[]
  ).map((r) => ({
    userId: r.user_id,
    user: r.stable,
    name: r.name,
    prefix: r.prefix,
  }));
}

/** How many of `userId`'s devices take part in `line`: all the owner is told of them (6.2). */
export function devicesOn(db: DatabaseSync, line: string, userId: string): number {
  const r = db
    .prepare(
      `SELECT count(*) AS n FROM device_lines dl JOIN devices d ON d.id = dl.device
       WHERE dl.line = ? AND d.user = ?`,
    )
    .get(line, userId) as { n: number };
  return Number(r.n);
}

/** Who a line's names belong to, as the rules code takes it (6.1). */
export function partiesOf(db: DatabaseSync, line: string): Parties {
  const collaborators = collaboratorsOf(db, line).map((c) => ({
    user: c.user,
    prefix: c.prefix,
  }));
  // Whose a name is, from the one source the cloud has: its list, by prefix (6.1).
  return { collaborators, ownerOf: byPrefix(collaborators) };
}

/** The collaborator a cloud user is on a line, or null. */
export function collaboratorOn(
  db: DatabaseSync,
  line: string,
  userId: string,
): Collaborator | null {
  return collaboratorsOf(db, line).find((c) => c.userId === userId) ?? null;
}

/** A literal seat name a subject or pattern names: `seat.X`, `$sys.seat.X`, `$sys.notice.X`. */
function seatInSubject(subject: string): string | null {
  const s = subject.split(".");
  const name =
    s[0] === "seat" && s.length === 2
      ? s[1]
      : s[0] === "$sys" && (s[1] === "seat" || s[1] === "notice") && s.length === 3
        ? s[2]
        : undefined;
  return name === undefined || name === "*" || name === ">" ? null : name;
}

/**
 * Every name and prefix the owner's keys refer to (5.10 "交给控制面的规则"), each with where it
 * is: names, sources, the hub, seats' match, static subscriptions' seat, devices' match, the
 * owner's side of open, and the literal seat names in the subjects of these keys.
 */
export function ownerReferences(rules: Rules): { entry: NameEntry; path: string }[] {
  const out: { entry: NameEntry; path: string }[] = [];
  const add = (entry: NameEntry, path: string): void => {
    out.push({ entry, path });
  };
  const subjects = (list: readonly string[], path: string) =>
    list.forEach((s, i) => {
      const name = seatInSubject(s);
      if (name !== null) add({ exact: name }, `${path}/${i}`);
    });
  (rules.names ?? []).forEach((e, i) => {
    add(e, `/names/${i}`);
  });
  for (const [name, publish] of rules.sources) {
    add({ exact: name }, `/sources/${name}`);
    subjects(publish, `/sources/${name}/publish`);
  }
  if (rules.star !== null) add({ exact: rules.star.hub }, "/star/hub");
  rules.seats.forEach((r, i) => {
    r.match.forEach((e, j) => {
      add(e, `/seats/${i}/match/${j}`);
    });
    for (const which of ["publish", "subscribe"] as const) {
      subjects(r[which].allow ?? [], `/seats/${i}/${which}/allow`);
      subjects(r[which].deny, `/seats/${i}/${which}/deny`);
    }
    r.caps.forEach((c) => {
      const name = seatInSubject(c.pattern);
      if (name !== null) add({ exact: name }, `/seats/${i}/caps/${c.pattern}`);
    });
  });
  rules.subscriptions.forEach((s, i) => {
    add({ exact: s.seat }, `/subscriptions/${i}/seat`);
    subjects([s.subject], `/subscriptions/${i}/subject`);
  });
  rules.devices.forEach((d, i) => {
    d.match.forEach((e, j) => {
      add(e, `/devices/${i}/match/${j}`);
    });
  });
  rules.open.forEach((o, i) => {
    for (const side of ["from", "to"] as const) {
      if (o[side].user === null) {
        o[side].match.forEach((e, j) => {
          add(e, `/open/${i}/${side}/match/${j}`);
        });
      }
    }
  });
  return out;
}

/** Whether a name entry is within a collaborator's prefix: a name or a prefix starting with it. */
function within(entry: NameEntry, prefix: string): boolean {
  return "exact" in entry ? entry.exact.startsWith(prefix) : entry.prefix.startsWith(prefix);
}

/**
 * The checks of rules that depend on the collaborator list (5.10 "交给控制面的规则", 4.15):
 * the owner's keys refer to no collaborator's names; each `grants` and `open` user is a
 * collaborator now; a collaborator's names in them are within their prefix. Throws ControlError
 * bad_request naming the place by JSON Pointer.
 */
export function checkPartiesRules(rules: Rules, collaborators: readonly Collaborator[]): void {
  const bad = (path: string, why: string): never => {
    throw new ControlError("bad_request", `${path}: ${why}`);
  };
  for (const { entry, path } of ownerReferences(rules)) {
    const clash = collaborators.find((c) => entriesOverlap(entry, { prefix: c.prefix }));
    if (clash !== undefined) {
      bad(
        path,
        `the owner's keys must not refer to the names of a collaborator (prefix ${clash.prefix})`,
      );
    }
  }
  const prefixOf = (user: string, path: string): string => {
    const c = collaborators.find((x) => x.user === user);
    return c === undefined ? bad(path, `${user} is not a collaborator of this line`) : c.prefix;
  };
  rules.grants.forEach((g, i) => {
    const prefix = prefixOf(g.user, `/grants/${i}/user`);
    for (const name of g.sources.keys()) {
      if (!name.startsWith(prefix))
        bad(`/grants/${i}/sources/${name}`, `not in the prefix ${prefix}`);
    }
  });
  rules.open.forEach((o, i) => {
    for (const side of ["from", "to"] as const) {
      const user = o[side].user;
      if (user === null) continue;
      const prefix = prefixOf(user, `/open/${i}/${side}/user`);
      o[side].match.forEach((e, j) => {
        if (!within(e, prefix)) bad(`/open/${i}/${side}/match/${j}`, `not in the prefix ${prefix}`);
      });
    }
  });
}

/**
 * Why a collaborator's prefix would overlap (5.10 "前缀不重叠"), or null: a name registered on
 * the line, another collaborator's prefix, an open invitation's prefix (but `exceptInvite`), the
 * owner's keys' names. Overlap is as 4.15 `devices` judges it.
 */
export function prefixClash(
  db: DatabaseSync,
  line: string,
  prefix: string,
  rules: Rules,
  now: number,
  exceptInvite: string | null = null,
): string | null {
  const mine = { prefix };
  const names = db.prepare("SELECT name FROM names WHERE line = ?").all(line) as { name: string }[];
  if (names.some((n) => n.name.startsWith(prefix))) return "a registered name is in it";
  // A prefix a device holds (5.10 name.hold, a wildcard seat's) overlapping it: its names would
  // be that device's to register.
  const holds = db.prepare("SELECT prefix FROM name_holds WHERE line = ?").all(line) as {
    prefix: string;
  }[];
  if (holds.some((h) => entriesOverlap(mine, { prefix: h.prefix }))) {
    return "it overlaps a prefix a device holds";
  }
  if (collaboratorsOf(db, line).some((c) => entriesOverlap(mine, { prefix: c.prefix }))) {
    return "it overlaps a collaborator's prefix";
  }
  const invites = db
    .prepare("SELECT id, prefix FROM invites WHERE line = ? AND state = 'open' AND expires > ?")
    .all(line, now) as { id: string; prefix: string }[];
  if (invites.some((x) => x.id !== exceptInvite && entriesOverlap(mine, { prefix: x.prefix }))) {
    return "it overlaps an open invitation's prefix";
  }
  if (ownerReferences(rules).some((r) => entriesOverlap(mine, r.entry))) {
    return "the owner's rules refer to a name in it";
  }
  return null;
}
