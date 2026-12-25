// What doctor and status say of the wildcard seats (4.8, decision 0031): each one, as an info
// (what any name it matches starts); its prefix refused on the cloud, a warning; a permission
// mode that skips confirmation (4.11), a warning: any seat that may send to its names makes it
// run, and the rules and the configuration are mostly changed by agents.

import { SKIP_PERMISSION_MODES } from "../adapters/claude-code/declaration.ts";
import type { Check } from "../checks.ts";
import type { WildcardStatus } from "../local/wildcard.ts";
import { visible } from "./picker.ts";

type Finding = Check & { host: string };

/** What a wildcard seat starts, in words: its command, directory and permission mode. */
function starts(w: WildcardStatus): string {
  const mode = w.permission_mode === null ? "" : `, permission mode ${visible(w.permission_mode)}`;
  return `${w.argv.map((a) => visible(a)).join(" ")} in ${visible(w.cwd)}${mode}`;
}

/** Its line as status prints it first (text only, 4.8). */
export function wildcardLine(w: WildcardStatus): string {
  const names = w.names.length === 0 ? "" : ` (${w.names.map((n) => visible(n)).join(", ")})`;
  const hold = w.hold === "refused" ? `refused: ${visible(w.hold_problem ?? "unknown")}` : w.hold;
  return (
    `wildcard seat ${visible(w.prefix)}… on line ${visible(w.line)}: ${starts(w)}; ` +
    `running ${w.running}/${w.max_running}, names ${w.names.length}/${w.max_names}${names}; hold ${hold}`
  );
}

/** Another device's wildcard seat as status prints it first (text only, 4.8). */
export function remoteWildcardLine(w: { line: string; prefix: string }): string {
  return `wildcard seat ${visible(w.prefix)}… on line ${visible(w.line)}: on another device (a new name under it is started there)`;
}

/**
 * The permission modes of `kind` that skip confirmation (4.11): its online adapter's declaration,
 * else, for the adapter that comes with batolin, its own; none known otherwise.
 */
function skipModes(
  kind: string,
  adapters: readonly { host: string; skip_permission_modes?: string[] }[],
): readonly string[] {
  const online = adapters.find((a) => a.host === kind)?.skip_permission_modes;
  if (online !== undefined) return online;
  return kind === "claude-code" ? SKIP_PERMISSION_MODES : [];
}

/** doctor's findings for the wildcard seats of local.status (4.8). */
export function wildcardChecks(
  wildcards: readonly WildcardStatus[] | undefined,
  adapters: readonly { host: string; skip_permission_modes?: string[] }[],
): Finding[] {
  const out: Finding[] = [];
  for (const w of wildcards ?? []) {
    const where = `the wildcard seat ${visible(w.prefix)}… on line ${visible(w.line)}`;
    out.push({
      level: "info",
      code: "wildcard_seat",
      host: w.kind,
      message: `${where} starts ${starts(w)} for any name it matches a message is sent to (at most ${w.max_running} running, ${w.max_names} names)`,
    });
    // A prefix that could make source or person (0037, 0042): the name is never made under it.
    for (const name of ["source", "person"]) {
      if (w.prefix.length >= name.length || !name.startsWith(w.prefix)) continue;
      out.push({
        level: "info",
        code: "wildcard_reserved_name",
        host: w.kind,
        message: `${where}: ${name} is reserved, so it is never one of its names (its other names are)`,
      });
    }
    if (w.hold === "refused") {
      out.push({
        level: "warning",
        code: "wildcard_hold_refused",
        host: w.kind,
        message: `${where}: the hub refused its prefix (${visible(w.hold_problem ?? "unknown")}): messages to its names from other devices do not start it`,
      });
    }
    if (w.permission_mode !== null && skipModes(w.kind, adapters).includes(w.permission_mode)) {
      out.push({
        level: "warning",
        code: "wildcard_skips_confirmation",
        host: w.kind,
        message: `${where} runs in permission mode ${visible(w.permission_mode)}, which skips confirmation: any seat that may send to its names makes it run, and the rules and the configuration are mostly changed by agents`,
      });
    }
  }
  return out;
}
