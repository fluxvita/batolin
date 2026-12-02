// Which host versions the adapter trusts with which capabilities (specification 4.11).
//
// The inbox socket's line format and its `priority` field are not documented, and whether
// `"priority":"later"` took effect cannot be seen from outside the session. So `turn` is offered
// only on versions where it was probed; on any other version the seat falls back as 4.6 item 4
// says (turn → passive, by dropping `turn` from `push`).

import type { Capabilities } from "./types.ts";

/**
 * Host versions on which `"priority":"later"` was probed to wait for the end of the turn
 * (research/claude-code-probes §10.4). `batolin doctor --probe` adds versions to a table in the
 * data directory; those are passed in as `extra`.
 */
export const PROBED_LATER_VERSIONS: readonly string[] = ["2.1.330"];

/** The version number in the output of `claude --version`, e.g. "2.1.330 (Claude Code)". */
export function parseHostVersion(output: string): string | null {
  const match = /^\s*(\d+\.\d+\.\d+)\b/.exec(output);
  return match?.[1] ?? null;
}

/** Whether `turn` may be written to the inbox socket on this host version. */
export function supportsTurn(version: string | null, extra: readonly string[] = []): boolean {
  if (version === null) return false;
  return PROBED_LATER_VERSIONS.includes(version) || extra.includes(version);
}

/**
 * The capabilities of a Claude Code instance on this host version: `now` and (on probed
 * versions) `turn` pushed through the inbox socket, `passive` taken by the hook at turn start.
 */
export function capabilitiesFor(
  version: string | null,
  extra: readonly string[] = [],
): Capabilities {
  return {
    push: supportsTurn(version, extra) ? ["now", "turn"] : ["now"],
    take: ["passive"],
    confirms: false,
  };
}
