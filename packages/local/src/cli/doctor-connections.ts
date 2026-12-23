// doctor's findings on the local process's connections (4.13, 4.14 "调用方"): a class near its cap,
// and doctor's own connection refused at one.

import type { RequestError } from "../client.ts";
import { type ConnectionCounts, operatorFull } from "../local/connection-caps.ts";

/** From this share of a cap on, a warning. */
const NEAR = 0.8;

const WHOSE: Record<keyof ConnectionCounts, [string, string]> = {
  operator: [
    "your own commands outside sessions",
    "past it they are refused: look for a script or batolin ui left running many times",
  ],
  sessions: [
    "the sessions together",
    "past it theirs are refused, not yours: look for a session waiting many times over (batolin wait, inbox take)",
  ],
  adapters: ["the adapters", "past it another host's is refused"],
  waiting: [
    "connections that have not been answered yet",
    "past it the oldest silent one is closed: look for a program that connects and says nothing",
  ],
};

/** The classes near their caps; none from a local process that does not say (an older one). */
export function connectionChecks(connections: Partial<ConnectionCounts> | undefined) {
  return (Object.keys(WHOSE) as (keyof ConnectionCounts)[]).flatMap((k) => {
    const c = connections?.[k];
    if (c === undefined || c.open < c.max * NEAR) return [];
    const [who, then] = WHOSE[k];
    return [
      {
        level: "warning" as const,
        code: "connections",
        message: `${c.open} of at most ${c.max} connections to the local process: ${who}; ${then}${k === "sessions" ? holders(c as ConnectionCounts["sessions"]) : ""}`,
      },
    ];
  });
}

/** doctor on a reserved connection: the operator's are full, nothing else can be asked. */
export function reservedCheck(connections: Partial<ConnectionCounts> | undefined) {
  return {
    level: "error" as const,
    code: "connections",
    message: `${operatorFull(connections?.operator?.top ?? [])}; only how the local process stands could be looked at. Close what holds them, or run batolin local stop, then run this again`,
  };
}

/** The sessions that hold the most, for the warning. */
function holders(c: ConnectionCounts["sessions"]): string {
  const who = (c.top ?? []).map((s) => {
    const name = s.name === null ? null : `${s.line}:${s.name}`;
    return `${name ?? `${s.host ?? "a host"} session ${s.session_id ?? "not known"}`} has ${s.open}`;
  });
  return who.length === 0 ? "" : `; ${who.join(", ")}`;
}

/** doctor itself refused at a cap: that is what it finds, nothing else could be looked at. */
export function refusedCheck(err: RequestError) {
  return {
    level: "error" as const,
    code: "connections",
    message: `the local process is running and refused doctor's connection: ${err.message}; nothing else could be checked. Close what holds them (a script, batolin ui left running many times), then run this again`,
  };
}
