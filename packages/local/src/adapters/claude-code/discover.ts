// Which sessions of the host's list the adapter may claim, and which instances it is responsible
// for are still there (specification 4.2, 4.14 "适配器").
//
// By name, only `<line>:<seat>` is recognized: both parts are names in the sense of 4.3 and 4.14
// (`[a-z0-9_-]+`, at most 64 bytes). A name without a colon is never claimed; people give sessions
// ordinary names all the time. Sessions that declare their seat through `BATOLIN_LINE` and
// `BATOLIN_SEAT` are not found here: the host's list does not carry environment variables, so the
// hook registers those sessions when they start (4.14, `seat.register`).
//
// Instances batolin started are named `<line>:<seat>` too, so after the adapter restarts they are
// found the same way; the local process binds them to the credential by session id (4.2).
// Whether a name may be claimed at all (rules, names with management rights, a seat that already
// has a live instance) is decided by the local process when it answers `adapter.claim`.

import { isReservedSeatName } from "@fluxvita/batolin-protocol/names.ts";
import type { HostSession } from "./sessions.ts";
import type { InstanceRef } from "./types.ts";

const NAME = /^[a-z0-9_-]+$/;
const MAX_NAME_BYTES = 64;

function validName(name: string): boolean {
  return NAME.test(name) && Buffer.byteLength(name, "utf8") <= MAX_NAME_BYTES;
}

/** The line and seat a session name claims, or null when it does not follow the convention. */
export function parseSeatName(name: string | null): { line: string; seat: string } | null {
  if (name === null) return null;
  const parts = name.split(":");
  if (parts.length !== 2) return null;
  const [line, seat] = parts as [string, string];
  // A seat named system is not the convention (4.3: reserved), whatever the line.
  if (!validName(line) || !validName(seat) || isReservedSeatName(seat)) return null;
  return { line, seat };
}

export interface ClaimCandidate {
  line: string;
  seat: string;
  session_id: string;
  pid: number;
}

export interface Reconciliation {
  /** Instances the adapter is responsible for that are still running as the same process. */
  alive: InstanceRef[];
  /**
   * Instances whose process is no longer in the list: report `adapter.exited`. Two runs of one
   * session are two instances told apart by pid (4.2), so a session that came back under a new pid
   * (resumed by someone else) ends the old instance here.
   */
  exited: InstanceRef[];
  /** Sessions the adapter is not responsible for whose name follows the convention. */
  candidates: ClaimCandidate[];
}

/**
 * Compares the instances the adapter is responsible for (the `instances` event plus every
 * `assigned`, `started` and `claim` since) with the host's session list. Candidates are retried on
 * every scan: a claim answered `taken` succeeds once the seat's current instance exits (4.14).
 */
export function reconcile(
  instances: readonly InstanceRef[],
  sessions: readonly HostSession[],
): Reconciliation {
  const running = new Set(sessions.map((s) => `${s.sessionId} ${s.pid}`));
  const alive: InstanceRef[] = [];
  const exited: InstanceRef[] = [];
  for (const instance of instances) {
    (running.has(`${instance.session_id} ${instance.pid}`) ? alive : exited).push(instance);
  }
  const owned = new Set(alive.map((i) => `${i.session_id} ${i.pid}`));
  const candidates: ClaimCandidate[] = [];
  for (const s of sessions) {
    if (owned.has(`${s.sessionId} ${s.pid}`)) continue;
    const parsed = parseSeatName(s.name);
    if (parsed) candidates.push({ ...parsed, session_id: s.sessionId, pid: s.pid });
  }
  return { alive, exited, candidates };
}
