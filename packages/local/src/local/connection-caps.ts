// How many connections the local process keeps at once (4.14 "调用方"), counted by who calls: the
// operator's commands, the sessions (seats, sources, unclaimed ones), the adapters, and those not
// answered yet. Apart, so that a session gone wrong cannot keep a person's commands out. Guardrails
// (8.1): a process that hides that it is a session's is counted as the operator.
//
// A new one over its class's cap is refused (limit_reached); those open are never cut for it.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import type { RecordedSession } from "./store/identities.ts";

/** Initial values. */
export const CONNECTION_CAPS = {
  /** batolin ui holds up to 64 lines and a few more: several of them, and commands beside. */
  operator: 256,
  sessions: 256,
  /** Of them, one seat's, one source's, one session's (or one host process's). */
  each: 32,
  adapters: 32,
  /** Not answered yet. Hellos held for a launch have a limit of their own (MAX_HELD). */
  waiting: 64,
} as const;

/** local.status's `connections` (4.14). */
export interface ConnectionCounts {
  operator: { open: number; max: number };
  sessions: { open: number; max: number };
  adapters: { open: number; max: number };
  waiting: { open: number; max: number };
}

/** An identified connection, as far as the caps look at it. */
export interface Counted {
  caller: Caller;
  /** An unclaimed session's. */
  session?: RecordedSession;
}

export const limitReached = (what: string, max: number): ProtocolError =>
  new ProtocolError("limit_reached", `too many connections: ${what} (at most ${max})`);

/** Whose connection a session's is, or null when it is not known which session's. */
function whose({ caller, session }: Counted): string | null {
  if (caller.kind === "seat" || caller.kind === "source") {
    return JSON.stringify([caller.kind, caller.line, caller.name]);
  }
  if (session?.sessionId != null) return JSON.stringify([session.host, session.sessionId]);
  if (session?.hostPid != null) return JSON.stringify([session.hostPid, session.hostStart]);
  return null;
}

const isSession = ({ caller }: Counted) =>
  caller.kind === "seat" || caller.kind === "source" || caller.kind === "unclaimed";

/** Throws limit_reached when `next` is one too many beside those `open`. */
export function checkCap(open: Iterable<Counted>, next: Counted): void {
  const all = [...open];
  if (next.caller.kind === "operator") {
    const { operator } = CONNECTION_CAPS;
    if (all.filter((c) => c.caller.kind === "operator").length >= operator) {
      throw limitReached("yours outside sessions", operator);
    }
    return;
  }
  if (!isSession(next)) return;
  const sessions = all.filter(isSession);
  const key = whose(next);
  const { each } = CONNECTION_CAPS;
  if (key !== null && sessions.filter((c) => whose(c) === key).length >= each) {
    const c = next.caller;
    throw limitReached("name" in c ? `${c.kind} ${c.line}:${c.name}'s` : "this session's", each);
  }
  if (sessions.length >= CONNECTION_CAPS.sessions) {
    throw limitReached("all sessions' together", CONNECTION_CAPS.sessions);
  }
}

/** The identified connections, by class. */
export function countOpen(open: Iterable<Counted>): Omit<ConnectionCounts, "waiting"> {
  const n = { operator: 0, sessions: 0, adapters: 0 };
  for (const c of open) {
    if (c.caller.kind === "operator") n.operator++;
    else if (c.caller.kind === "adapter") n.adapters++;
    else n.sessions++;
  }
  const of = (k: keyof typeof n) => ({ open: n[k], max: CONNECTION_CAPS[k] });
  return { operator: of("operator"), sessions: of("sessions"), adapters: of("adapters") };
}
