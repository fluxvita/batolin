// Host sessions as the adapters report them (4.14 adapter.sessions, adapter.claim). Caller
// identification (4.2) asks through this interface which processes are host session processes
// and which of those are claimed. The adapter interface implements it; until then no host
// session is known (NO_HOST_SESSIONS), and sessions are recognised only by their session_hint.

import type { ProcessStart, RecordedStart } from "./process-start.ts";

/** A host session process, as an adapter listed it. */
export interface HostSession {
  /** The host kind (4.8 `kind`, e.g. `claude-code`). */
  host: string;
  /** The host's session id, if it has one. */
  sessionId: string | null;
  /** Null for a per_batch host's conversation with no process of its own now (4.14). */
  pid: number | null;
  /** The instance it is claimed as, or null if no seat claimed it. */
  claimed: { line: string; seat: string; instance: string } | null;
}

export interface HostSessions {
  /** The host session whose process has this pid, if an adapter listed one. */
  byPid(pid: number): HostSession | null;
  /** The host session with this id, if an adapter listed one. */
  bySessionId(host: string, sessionId: string): HostSession | null;
  /** The host session with this id listed by any adapter (seat rebind by id), if one is. */
  bySessionAnyHost?(sessionId: string): HostSession | null;
  /** Whether an adapter of this host kind has listed its sessions (since it came online). */
  hasList?(host: string): boolean;
  /** The host whose adapter reported this process as running its sessions (4.14), or null. */
  hostRunning?(pid: number, start: ProcessStart | null): string | null;
  /** The line of the seats among that process's sessions now, when they are all on one. */
  lineOfProcess?(pid: number, start: RecordedStart | null): string | null;
}

export const NO_HOST_SESSIONS: HostSessions = {
  byPid: () => null,
  bySessionId: () => null,
};
