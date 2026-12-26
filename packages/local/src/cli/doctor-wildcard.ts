// What doctor and status say of the wildcard seats (4.8, decision 0031): each one, as an info
// (what any name it matches starts); its prefix refused on the cloud, a warning; a permission
// mode that skips confirmation (4.11), a warning: any seat that may send to its names makes it
// run, and the rules and the configuration are mostly changed by agents.

import { SKIP_PERMISSION_MODES } from "../adapters/claude-code/declaration.ts";
import type { Check } from "../checks.ts";
import type { WildcardStatus } from "../local/wildcard.ts";
import { visible } from "./picker.ts";
import { inARow, type Language } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";

type Finding = Check & { host: string };

/** What a wildcard seat starts, in words: its command, directory and permission mode. */
function starts(w: WildcardStatus, language: Language): string {
  const its = { command: w.argv.map((a) => visible(a)).join(" "), dir: visible(w.cwd) };
  return w.permission_mode === null
    ? sharedWords(language)("starts", its)
    : sharedWords(language)("starts_mode", { ...its, mode: visible(w.permission_mode) });
}

/** Its line as status prints it first (text only, 4.8). */
export function wildcardLine(w: WildcardStatus, language: Language = "en"): string {
  const say = sharedWords(language);
  const why = visible(w.hold_problem ?? "unknown");
  const list = inARow(
    w.names.map((n) => visible(n)),
    language,
  );
  const count = `${w.names.length}/${w.max_names}`;
  return say("wildcard", {
    prefix: visible(w.prefix),
    line: visible(w.line),
    starts: starts(w, language),
    running: String(w.running),
    most: String(w.max_running),
    names: list === "" ? count : language === "zh" ? `${count}（${list}）` : `${count} (${list})`,
    hold: w.hold === "refused" ? say("hold_refused", { why }) : String(w.hold),
  });
}

/** Another device's wildcard seat as status prints it first (text only, 4.8). */
export function remoteWildcardLine(
  w: { line: string; prefix: string },
  language: Language = "en",
): string {
  const its = { prefix: visible(w.prefix), line: visible(w.line) };
  return sharedWords(language)("wildcard_elsewhere", its);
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
  language: Language = "en",
): Finding[] {
  const say = sharedWords(language);
  const out: Finding[] = [];
  for (const w of wildcards ?? []) {
    const its = { prefix: visible(w.prefix), line: visible(w.line) };
    out.push({
      level: "info",
      code: "wildcard_seat",
      host: w.kind,
      message: say("wildcard_info", {
        ...its,
        starts: starts(w, language),
        most: String(w.max_running),
        names: String(w.max_names),
      }),
    });
    // A prefix that could make source or person (0037, 0042): the name is never made under it.
    for (const name of ["source", "person"]) {
      if (w.prefix.length >= name.length || !name.startsWith(w.prefix)) continue;
      out.push({
        level: "info",
        code: "wildcard_reserved_name",
        host: w.kind,
        message: say("wildcard_reserved", { ...its, name }),
      });
    }
    if (w.hold === "refused") {
      out.push({
        level: "warning",
        code: "wildcard_hold_refused",
        host: w.kind,
        message: say("wildcard_refused", { ...its, why: visible(w.hold_problem ?? "unknown") }),
      });
    }
    if (w.permission_mode !== null && skipModes(w.kind, adapters).includes(w.permission_mode)) {
      out.push({
        level: "warning",
        code: "wildcard_skips_confirmation",
        host: w.kind,
        message: say("wildcard_skips", { ...its, mode: visible(w.permission_mode) }),
      });
    }
  }
  return out;
}
