// The words of `batolin rules push`: openings are given and taken back by it. What is wrong with a
// draft stays in English, as in `rules check`, and so do the other rules commands.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  confirm_at: "To change the rules of {line}, confirm at:",
  waiting: "Waiting for the confirmation… (the rules in effect stay until then)",
  the_change: "the rule change",
  stay: "the rules in effect stay",
  not_yet:
    "the rule change is not confirmed yet; the rules in effect stay (the proposal can still be confirmed: once it is, the draft can be changed again without a pull)",
  changed: "the rules of {line} are changed (confirmed); they take effect here once pulled",
  nothing_in_effect:
    "This line has no valid rules now: nothing can be sent on it. Once saved, these rules take effect.",
} as const;

export const zh: Chinese<typeof en> = {
  confirm_at: ["f6df1e30", "要修改 line {line} 的规则，到这里确认："],
  waiting: ["1921ec19", "在等确认……（在那之前，现在的规则照旧有效）"],
  the_change: ["8d0ec8e6", "这次规则改动"],
  stay: ["1da9d22c", "现在的规则照旧有效。"],
  not_yet: [
    "4c64b73e",
    "还没有确认，现在的规则照旧有效（这份提案之后仍能确认；确认以后，不用再 pull 就能接着改草稿）",
  ],
  changed: ["f3cac025", "line {line} 的规则改好了（已确认）；这台电脑取到新规则后生效"],
  nothing_in_effect: [
    "efafc945",
    "这条 line 现在没有可用的规则，消息都发不出去。保存后，这份规则就会生效。",
  ],
};

export const rulesWords = (language: Language) => speaker(en, zh, language);
