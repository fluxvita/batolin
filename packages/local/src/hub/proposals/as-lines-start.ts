// Whether a line's rules are those every line starts with (decision 0064): judged by the hub, and
// by the command only to know what to ask.

import { defaultRulesText } from "@fluxvita/batolin-protocol/default-rules.ts";
import { canonicalize } from "./jcs.ts";

/**
 * Whether `rules` is what a line starts with, whole (0064): a key more, or another word in a
 * comment, and it is a person's, whoever takes part goes by it, and it is confirmed.
 */
export function isAsLinesStart(rules: string): boolean {
  try {
    return canonicalize(JSON.parse(rules)) === canonicalize(JSON.parse(defaultRulesText()));
  } catch {
    return false;
  }
}
