// doctor's findings on the local process's connections (4.13, 4.14 "调用方"): a class near its cap,
// and doctor's own connection refused at one.

import type { RequestError } from "../client.ts";
import { type ConnectionCounts, operatorFull } from "../local/connection-caps.ts";
import { inARow, type Language, ours } from "./words/catalogue.ts";
import { doctorWords } from "./words/doctor.ts";

/** From this share of a cap on, a warning. */
const NEAR = 0.8;

const KINDS = ["operator", "sessions", "adapters", "waiting"] as const;

/** The classes near their caps; none from a local process that does not say (an older one). */
export function connectionChecks(
  language: Language,
  connections: Partial<ConnectionCounts> | undefined,
) {
  const say = doctorWords(language);
  return KINDS.flatMap((k) => {
    const c = connections?.[k];
    if (c === undefined || c.open < c.max * NEAR) return [];
    return [
      {
        level: "warning" as const,
        code: "connections",
        message: say("connections", {
          ...{ open: String(c.open), max: String(c.max) },
          ...{ who: say(`${k}_who`), past: say(`${k}_then`) },
          holders: k === "sessions" ? holders(language, c as ConnectionCounts["sessions"]) : "",
        }),
      },
    ];
  });
}

/** doctor on a reserved connection: the operator's are full, nothing else can be asked. */
export function reservedCheck(
  language: Language,
  connections: Partial<ConnectionCounts> | undefined,
) {
  return {
    level: "error" as const,
    code: "connections",
    message: doctorWords(language)("reserved", {
      why: operatorFull(connections?.operator?.top ?? [], language),
    }),
  };
}

/** The sessions that hold the most, for the warning. */
function holders(language: Language, c: ConnectionCounts["sessions"]): string {
  const say = doctorWords(language);
  const who = (c.top ?? []).map((s) => {
    const name = s.name === null ? null : `${s.line}:${s.name}`;
    const session = {
      host: s.host ?? ours(say("a_host")),
      id: s.session_id ?? ours(say("id_unknown")),
    };
    return say("holds", { who: name ?? say("a_session", session), open: String(s.open) });
  });
  return who.length === 0 ? "" : say("holders", { list: inARow(who, language) });
}

/** doctor itself refused at a cap: that is what it finds, nothing else could be looked at. */
export function refusedCheck(language: Language, err: RequestError) {
  return {
    level: "error" as const,
    code: "connections",
    message: doctorWords(language)("refused", { why: err.message }),
  };
}
