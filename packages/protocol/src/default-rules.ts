// The rules file a line starts with (4.15 "默认规则文件"): one text, for the computer that writes it and
// for the hub, which takes a line with exactly these without a confirm key (decision 0064).

import { INITIAL_LIMITS } from "./rules.ts";

/**
 * The default rules file (4.15): the version and the limits at their initial values written out;
 * what only leaving a key out can say, in `$comment` keys. In effect it is the same as no file. Of
 * version 1, which every batolin reads, so the limit that needs version 4 (0042) is only told of.
 */
export function defaultRulesText(): string {
  const { person_seat_hour, ...limits } = INITIAL_LIMITS;
  const doc = {
    version: 1,
    "$comment-names": "No names key: any seat name may register or be claimed on this line.",
    "$comment-seats":
      "No seats key: every seat may publish to seat.* and t.>, may answer the person who writes to it (person.*), and may subscribe to t.> and $sys.seat.*.",
    "$comment-sources": "No sources key: no source may publish.",
    "$comment-other": "No star, subscriptions, manage or devices keys: none of them apply.",
    "$comment-limits": `Not in this list: person_seat_hour (your own messages to each seat an hour), ${person_seat_hour} unless set, which needs version 4.`,
    limits,
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}
