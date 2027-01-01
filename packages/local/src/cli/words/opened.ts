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
  opened:
    "{user} takes part in the line {line}. Your seats are open to them already: there is nothing left to do",
  opened_on:
    "{user} takes part in the line {line}, on the computer {devices}. Your seats are open to them already: there is nothing left to do",
  opened_on_several:
    "{user} takes part in the line {line}, on the computers {devices}. Your seats are open to them already: there is nothing left to do",
  lapsed:
    "{user} takes part in the line {line}, but the time for your check is over, and the seats you chose are not all open to them. To open them, change the rules of the line: batolin rules pull {line}",
  gone: "{user} had accepted your invitation to the line {line}, and is not on it any more",
  if_not_done: "If you have not done this on another computer of yours: ",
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
  opened: ["073304b0", "{user} 参加了 line {line}。你的席位已经对 TA 放开，不用再做什么"],
  opened_on: [
    "869d2445",
    "{user} 参加了 line {line}，电脑是 {devices}。你的席位已经对 TA 放开，不用再做什么",
  ],
  opened_on_several: [
    "a2d19e31",
    "{user} 参加了 line {line}，电脑是 {devices}。你的席位已经对 TA 放开，不用再做什么",
  ],
  lapsed: [
    "938512a5",
    "{user} 参加了 line {line}，但等你核对的时间过了，这次选的席位没有都放开。要放开，改这条 line 的规则：batolin rules pull {line}",
  ],
  gone: ["5ad9e00d", "{user} 接受过 line {line} 的邀请，现在已经不在这条 line 上了"],
  if_not_done: ["3aab7a79", "要是还没有在你别的电脑上做过："],
};

export const openedWords = (language: Language) => speaker(en, zh, language);
