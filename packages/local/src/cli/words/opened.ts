// Seats to be opened between two people, once it is known whose computer it is (opened.ts): what
// status, doctor and the notice say of it. The page to confirm it has its own (confirm-page.ts).

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  theirs_to_confirm:
    "{line}: {user} still has to confirm which computer is yours; until then your seats and theirs cannot write to each other",
  with_code: "{device} (check code {code})",
  not_after: "; after {time} it is not opened",
  accepted:
    "{user} accepted {line}: confirm whose computer it is: batolin invite open {line} --to {name}. Until then, no message passes{end}",
  accepted_on:
    "{user} accepted {line}, on {devices}: ask them whether it is theirs, then: batolin invite open {line} --to {name}. Until then, no message passes{end}",
  accepted_on_several:
    "{user} accepted {line}, on {devices}: ask them whether they are theirs, then: batolin invite open {line} --to {name}. Until then, no message passes{end}",
  opened: "{user} takes part in the line {line}. Checked and opened already: nothing is left to do",
  opened_on:
    "{user} takes part in the line {line}, from {devices}. Checked and opened already: nothing is left to do",
  over: "{user} accepted {line}; nothing waits for you there any more",
  or_done: ". If you have done so on another computer of yours, nothing is left to do",
} as const;

export const zh: Chinese<typeof en> = {
  theirs_to_confirm: [
    "366f78eb",
    "line {line}：还要 {user} 确认哪台电脑是你的；在那之前，你的席位和对方的不能互相发消息",
  ],
  with_code: ["452eab76", "{device}（核对码 {code}）"],
  not_after: ["552a00dd", "；过了 {time} 就不放开了"],
  accepted: [
    "75cb60b1",
    "{user} 接受了邀请，参加了 line {line}。先确认那台电脑是谁的：batolin invite open {line} --to {name}。在那之前，一条消息都过不去{end}",
  ],
  accepted_on: [
    "d3421032",
    "{user} 接受了邀请，参加了 line {line}，电脑是 {devices}。先问对方这台是不是自己的，再执行：batolin invite open {line} --to {name}。在那之前，一条消息都过不去{end}",
  ],
  accepted_on_several: [
    "2a842ef1",
    "{user} 接受了邀请，参加了 line {line}，电脑是 {devices}。先问对方这几台是不是都是自己的，再执行：batolin invite open {line} --to {name}。在那之前，一条消息都过不去{end}",
  ],
  opened: ["668ec3b9", "{user} 参加了 line {line}。电脑核对过，也放开了，不用再做什么"],
  opened_on: [
    "fe3b2259",
    "{user} 参加了 line {line}，电脑是 {devices}。核对过，也放开了，不用再做什么",
  ],
  over: ["d0e65285", "{user} 接受了邀请，参加了 line {line}；现在没有在等你做的了"],
  or_done: ["ea0939e0", "。在你的另一台电脑上做过了的话，就不用再做"],
};

export const openedWords = (language: Language) => speaker(en, zh, language);
