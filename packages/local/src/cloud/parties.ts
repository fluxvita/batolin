// Whose a name on a cloud line is (6.1, 6.2; 5.10 sync.pull `view`, `owner`, `collaborators`,
// `names[].user`), as this device was told. The cloud says whose each name is; the device takes
// that and never works it out from the collaborators' prefixes (5.10). A name this device holds,
// or one declared here and not in the cache yet, is this device's user's; any other name not in
// the cache is not known (6.2: what a device does not see answers as not there).
//
// A line not on the cloud, one pulled from a cloud before collaborators, and one whose owner's
// device has no collaborators listed are the owner's alone: every name is the owner's, the old
// path (6.2).

import { NO_PARTIES, type Parties } from "@fluxvita/batolin-protocol/rules.ts";
import type { CloudLines } from "../local/store/cloud-lines.ts";

/** What looking a name up needs. */
export interface PartyLookup {
  lines: CloudLines;
  /** Whether this device holds `name` on `line`, or declares it (registered or not). */
  here(line: string, name: string): boolean;
}

/**
 * Whose `name` on `line` is: null the owner's, a stable user identifier a collaborator's, or
 * undefined when this device does not know (not in the cache, not its own): not seen.
 */
export function whose(o: PartyLookup, line: string, name: string): string | null | undefined {
  const cached = o.lines.get(line);
  if (cached === null || !shared(o, line)) return null;
  const owner = cached.owner as string;
  const listed = cached.names.find((n) => n.name === name);
  if (listed?.user !== undefined) return listed.user === owner ? null : listed.user;
  if (o.here(line, name)) {
    const self = o.lines.selfUserOn(line);
    if (self === null) return undefined;
    return self === owner ? null : self;
  }
  return undefined;
}

/**
 * The party (rules.ts partyOf) of `user` on `line`: null for its owner, themselves for one of its
 * collaborators, undefined for one this device knows as neither.
 */
export function partyOfUser(
  o: Pick<PartyLookup, "lines">,
  line: string,
  user: string,
): string | null | undefined {
  const cached = o.lines.get(line);
  // Not shared: every name is the owner's, and this device's user is the owner (6.2).
  if (cached === null || !shared(o, line) || cached.owner === user) return null;
  return cached.collaborators.some((c) => c.user === user) ? user : undefined;
}

/**
 * Whether `line` is shared with collaborators as far as this device knows (6.2): a
 * collaborator's device always; the owner's while its collaborators list is not empty. Not
 * shared, everything goes the old way.
 */
export function shared(o: Pick<PartyLookup, "lines">, line: string): boolean {
  const cached = o.lines.get(line);
  if (cached === null || cached.owner === null) return false;
  return cached.view === "collaborator" || cached.collaborators.length > 0;
}

/** The line's collaborators as the rules code takes them (4.15, 6.1). */
export function partiesOf(o: Pick<PartyLookup, "lines">, line: string): Parties {
  const cached = o.lines.get(line);
  return {
    collaborators: (cached?.collaborators ?? []).map((c) => ({ user: c.user, prefix: c.prefix })),
  };
}

/**
 * What `ownerOf` says of a name this device does not know (6.2): a user of its own, never the
 * owner and never another name's, so no grant and no `open` entry matches it. In a
 * collaborator's view it allows nothing (not a collaborator listed); on the owner's device (a
 * collaborator's name not pulled yet) it is a collaborator without a grant: seats only, no
 * Threads, reaching nobody of another user. Not a stable user identifier, so it cannot be one.
 */
export function unknownUser(name: string): string {
  return `${UNKNOWN}${name}`;
}

const UNKNOWN = "\u0000unknown:";

/** Whether `user` is what unknownUser gives: a name this device does not know. */
export function isUnknownUser(user: string | null): boolean {
  return user?.startsWith(UNKNOWN) === true;
}

/**
 * The parties the rules code judges `line` by (4.15, 6.2; protocol Parties): none on a line not
 * shared (the old path), else the collaborators as `sync.pull` gave them and whose each name is
 * from the cache (`ownerOf`). A name this device does not know is nobody's it knows
 * (unknownUser), never the owner's: the owner's keys give the most.
 */
export function partiesFor(o: PartyLookup, line: string): Parties {
  if (!shared(o, line)) return NO_PARTIES;
  return {
    ...partiesOf(o, line),
    ownerOf: (name) => {
      const user = whose(o, line, name);
      return user === undefined ? unknownUser(name) : user;
    },
  };
}
