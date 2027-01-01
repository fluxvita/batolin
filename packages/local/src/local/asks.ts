// Whether a seat's session asks a person before it runs commands (4.14 `asks`, 5.11; decision
// 0065): by the mode its host tells of, or the one it is started in. A guardrail: a host may be
// wrong, and what a person allowed in its settings is not read, so `reported` never means safe. Not
// `skip_permission_modes`, which is about what the host does with a message pushed to it.

import type { AdapterDeclaration } from "../protocol/hello.ts";
import { argvAsks } from "./seat-defaults.ts";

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
  // Opened by a person, it is not as declared. A host that starts a process for each batch starts
  // those of a declared seat so, whoever began the conversation.
  const asDeclared = live === null || live.launched || declaration?.instances === "per_batch";
  const own = start !== null && asDeclared ? argvAsks(start.kind, start.argv) : null;
  const as = (mode: string): AsksOf => {
    const its = declaration?.asks;
    if (its === undefined) return { asks: null, mode };
    if (its.never.includes(mode)) return { asks: "never", mode };
    if (its.host_decides.includes(mode)) return { asks: "host_decides", mode };
    // A mode that asks, and rules by which some commands go unasked all the same.
    return { asks: own?.allows === true ? null : "reported", mode };
  };
  if (live?.reported != null) return as(live.reported);
  if (live?.skips === true) return { asks: "never", mode: null };
  if (start === null || own === null) return UNKNOWN;
  // Both named, and one does not ask: which the host goes by was not measured, so by that one.
  const unasked = own.mode !== null && declaration?.asks?.never.includes(own.mode) === true;
  const named = unasked ? own.mode : (start.permission_mode ?? own.mode);
  const mode = named ?? declaration?.default_permission_mode ?? null;
  return mode === null ? UNKNOWN : as(mode);
}
