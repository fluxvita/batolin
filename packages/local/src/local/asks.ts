// Whether a seat's session asks a person before it runs commands (4.14 `asks`, 5.11; decision
// 0065): by the mode its host tells of, or the one it is started in. A guardrail: a host may be
// wrong, and what a person allowed in its settings is not read, so `reported` never means safe. Not
// `skip_permission_modes`, which is about what the host does with a message pushed to it.

import type { AdapterDeclaration } from "../protocol/hello.ts";
import { argvMode } from "./seat-defaults.ts";

export type Asks = "never" | "host_decides" | "reported";

/** `asks` null: not known. */
export interface AsksOf {
  asks: Asks | null;
  mode: string | null;
}

const UNKNOWN: AsksOf = { asks: null, mode: null };

export function asksOf(o: {
  /** Its host's; null for a host whose adapter was never here. */
  declaration: AdapterDeclaration | null;
  /** How config.json starts the seat; null when it is not declared there. */
  start: { kind: string; argv: readonly string[]; permission_mode: string | null } | null;
  /** Its live session; null when it has none, and would be started. */
  live: {
    /** What it last said it is in. */
    reported: string | null;
    /** batolin found that what is pushed to it waits for a person (4.11). */
    skips: boolean;
    /** batolin started it, and so as declared. */
    launched: boolean;
  } | null;
}): AsksOf {
  const { declaration, start, live } = o;
  const as = (mode: string): AsksOf => {
    const its = declaration?.asks;
    if (its === undefined) return { asks: null, mode };
    if (its.never.includes(mode)) return { asks: "never", mode };
    return { asks: its.host_decides.includes(mode) ? "host_decides" : "reported", mode };
  };
  if (live?.reported != null) return as(live.reported);
  if (live?.skips === true) return { asks: "never", mode: null };
  // Opened by a person, and it has said nothing yet. A host that starts a process for each batch
  // starts those of a declared seat as declared, whoever began the conversation.
  if (live !== null && !live.launched && declaration?.instances !== "per_batch") return UNKNOWN;
  if (start === null) return UNKNOWN;
  if (start.permission_mode !== null) return as(start.permission_mode);
  const given = argvMode(start.kind, start.argv);
  if (given === "unknown") return UNKNOWN;
  const mode = given?.mode ?? declaration?.default_permission_mode ?? null;
  return mode === null ? UNKNOWN : as(mode);
}
