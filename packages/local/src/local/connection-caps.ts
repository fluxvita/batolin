// How many connections the local process keeps at once (4.14 "调用方"), counted by who calls: the
// operator's commands, the sessions (seats, sources, unclaimed ones), the adapters, and those not
// answered yet. Apart, so that a session gone wrong cannot keep a person's commands out. Guardrails
// (8.1): a process that hides that it is a session's is counted as the operator.
//
// A new one over its class's cap is refused (limit_reached); those open are never cut for it. The
// operator's has a few beside, for seeing how it stands and stopping the local process only.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { inARow, type Language } from "../cli/words/catalogue.ts";
import { doctorWords } from "../cli/words/doctor.ts";
import { UNSEEN } from "../cloud/join.ts";
import type { UnknownOrigin } from "./callers.ts";
import type { RecordedStart } from "./process-start.ts";
import type { RecordedSession } from "./store/identities.ts";

/** Initial values. */
export const CONNECTION_CAPS = {
  /** batolin ui holds up to 64 lines and a few more: several of them, and commands beside. */
  operator: 256,
  /**
   * Beside those, used only once they are full, for local.status and local.stop alone: a person
   * sees what holds the others, and stops the local process, without looking for its pid.
   */
  reserved: 4,
  sessions: 256,
  /** Of them, one seat's, one source's, one session's (or one host process's). */
  each: 32,
  adapters: 32,
  /** Not answered yet. Hellos held for a launch have a limit of their own (MAX_HELD). */
  waiting: 64,
} as const;

/**
 * How long a reserved connection is kept after its hello, but for a local.stop under way. It
 * takes one local.status and one local.stop, and gives way to a new one but while it is being
 * answered: a script that asks again and again, or nothing, does not keep the few there are.
 */
export const RESERVED_LIFE_MS = 30_000;
/** How many of those that hold the most are named. */
const TOP = 3;
const COMMAND_MAX = 64;

/** A process's connections, as an operator's. */
export interface TopProcess {
  pid: number;
  /** Its executable's name, no arguments (they may hold credentials); null when not known. */
  command: string | null;
  open: number;
}
/** A seat's, a source's or an unclaimed session's; what is not known null. */
export interface TopSession {
  line: string | null;
  name: string | null;
  host: string | null;
  session_id: string | null;
  open: number;
}
/** One class's: `top` for an operator only (4.14). */
export interface ClassCount<T = never> {
  open: number;
  max: number;
  top?: T[];
}

/** local.status's `connections` (4.14). */
export interface ConnectionCounts {
  operator: ClassCount<TopProcess>;
  sessions: ClassCount<TopSession>;
  adapters: ClassCount;
  waiting: ClassCount;
}

/** An identified connection, as far as the caps look at it. */
export interface Counted {
  caller: Caller;
  /** An unclaimed session's. */
  session?: RecordedSession;
  /** The process its hello gave. */
  pid?: number;
  /** In some session of a host, told by a process's features (4.2): that process. */
  within?: HostProcessRef;
  /** One of the operator's reserved ones. */
  reserved?: boolean;
  /** Its session is only what it says: counted with all the sessions, not as that one's. */
  unknownOrigin?: UnknownOrigin;
}

/** A host's process, as one that has its pid later is told from it. */
export interface HostProcessRef {
  host: string;
  pid: number;
  start: RecordedStart | null;
}

/** A process's name by its pid, or null. */
export type NameOf = (pid: number) => string | null;

export const limitReached = (what: string, max: number): ProtocolError =>
  new ProtocolError("limit_reached", `too many connections: ${what} (at most ${max})`);

/** Whose connection a session's is, or null when it is not known which session's. */
function whose({ caller, session, within, unknownOrigin }: Counted): string | null {
  // First: whose session it is, or which seat's, is then its marker's word at most, and naming
  // another's must not use up that one's room.
  if (within !== undefined) return JSON.stringify([within.pid, within.start]);
  if (caller.kind === "seat" || caller.kind === "source") {
    return JSON.stringify([caller.kind, caller.line, caller.name]);
  }
  if (unknownOrigin !== undefined) return null;
  if (session?.sessionId != null) return JSON.stringify([session.host, session.sessionId]);
  if (session?.hostPid != null) return JSON.stringify([session.hostPid, session.hostStart]);
  return null;
}

const isSession = ({ caller }: Counted) =>
  caller.kind === "seat" || caller.kind === "source" || caller.kind === "unclaimed";

/** `text` with what a terminal would act on, or would not show, as ?; at most COMMAND_MAX. */
function plain(text: string): string {
  return [...text.replace(new RegExp(`[${UNSEEN}]`, "gu"), "?")].slice(0, COMMAND_MAX).join("");
}

/** The TOP that hold the most, most first. */
function most<T>(rows: Map<string, T & { open: number }>): (T & { open: number })[] {
  return [...rows.values()].sort((a, b) => b.open - a.open).slice(0, TOP);
}

/** The processes that hold the most of the operator's connections. */
export function topProcesses(open: Iterable<Counted>, nameOf: NameOf): TopProcess[] {
  const rows = new Map<string, TopProcess>();
  for (const { caller, pid, reserved } of open) {
    if (caller.kind !== "operator" || reserved === true || pid === undefined) continue;
    const row = rows.get(String(pid));
    if (row !== undefined) row.open++;
    else rows.set(String(pid), { pid, command: null, open: 1 });
  }
  return most(rows).map((r) => {
    const name = nameOf(r.pid);
    return { ...r, command: name === null || name === "" ? null : plain(name) };
  });
}

/** The seats, sources and unclaimed sessions that hold the most. */
function topSessions(open: Iterable<Counted>): TopSession[] {
  const rows = new Map<string, TopSession>();
  for (const c of open) {
    const key = isSession(c) ? whose(c) : null;
    if (key === null) continue;
    const row = rows.get(key);
    if (row !== undefined) {
      row.open++;
      continue;
    }
    // By its process: what one connection says of its session is not the row's.
    if (c.within !== undefined) {
      rows.set(key, { line: null, name: null, host: c.within.host, session_id: null, open: 1 });
      continue;
    }
    const { caller, session } = c;
    const named = caller.kind === "seat" || caller.kind === "source";
    rows.set(key, {
      line: named ? caller.line : null,
      name: named ? caller.name : null,
      host: session?.host ?? null,
      session_id: session?.sessionId ?? null,
      open: 1,
    });
  }
  return most(rows);
}

/** The operator's full, and who holds the most (4.14): what a person is told, and doctor says. */
export function operatorFull(top: readonly TopProcess[], language: Language): string {
  const say = doctorWords(language);
  const { operator } = CONNECTION_CAPS;
  const who = top.map((p) => {
    const pid = String(p.pid);
    const process =
      p.command === null
        ? say("a_process", { pid })
        : say("a_process_named", { pid, command: p.command });
    return say("holds", { who: process, open: String(p.open) });
  });
  const more = who.length === 0 ? "" : say("holders", { list: inARow(who, language) });
  return `${say("too_many", { max: String(operator) })}${more}`;
}

/**
 * Throws limit_reached when `next` is one too many beside those `open`; "reserved" when it is an
 * operator's that only one of the reserved ones is left for.
 */
export function checkCap(
  open: Iterable<Counted>,
  next: Counted,
  nameOf: NameOf = () => null,
): "reserved" | null {
  const all = [...open];
  if (next.caller.kind === "operator") {
    const mine = all.filter((c) => c.caller.kind === "operator");
    const reserved = mine.filter((c) => c.reserved === true).length;
    if (mine.length - reserved < CONNECTION_CAPS.operator) return null;
    if (reserved < CONNECTION_CAPS.reserved) return "reserved";
    throw new ProtocolError("limit_reached", operatorFull(topProcesses(all, nameOf), "en"));
  }
  if (!isSession(next)) return null;
  const sessions = all.filter(isSession);
  const key = whose(next);
  const { each } = CONNECTION_CAPS;
  if (key !== null && sessions.filter((c) => whose(c) === key).length >= each) {
    const c = next.caller;
    const whom =
      next.within !== undefined
        ? `those from ${next.within.host}'s process ${next.within.pid}`
        : "name" in c
          ? `${c.kind} ${c.line}:${c.name}'s`
          : "this session's";
    throw limitReached(whom, each);
  }
  if (sessions.length >= CONNECTION_CAPS.sessions) {
    throw limitReached("all sessions' together", CONNECTION_CAPS.sessions);
  }
  return null;
}

/** What a reserved connection has asked (Conn). */
export interface Asked {
  status: "asked" | "answered" | null;
  stop: "asked" | "done" | null;
}

/**
 * The reserved connection that gives way to a new one (4.14), of `reserved`, oldest first: the
 * oldest that has asked nothing yet or has its status. Never one being answered, or stopping the
 * local process. batolin's own commands ask at once, and come again when cut (askAgain).
 */
export function givesWay<T extends Asked>(reserved: readonly T[]): T | undefined {
  return reserved.find((c) => c.stop !== "asked" && c.status !== "asked");
}

/** The identified connections, by class; with `nameOf`, who holds the most too. */
export function countOpen(
  open: Iterable<Counted>,
  nameOf: NameOf | null = null,
): Omit<ConnectionCounts, "waiting"> {
  const all = [...open];
  const n = { operator: 0, sessions: 0, adapters: 0 };
  for (const c of all) {
    if (c.reserved === true) continue;
    if (c.caller.kind === "operator") n.operator++;
    else if (c.caller.kind === "adapter") n.adapters++;
    else n.sessions++;
  }
  const of = (k: keyof typeof n) => ({ open: n[k], max: CONNECTION_CAPS[k] });
  const counts = { operator: of("operator"), sessions: of("sessions"), adapters: of("adapters") };
  if (nameOf === null) return counts;
  return {
    operator: { ...counts.operator, top: topProcesses(all, nameOf) },
    sessions: { ...counts.sessions, top: topSessions(all) },
    adapters: { ...counts.adapters, top: [] },
  };
}
