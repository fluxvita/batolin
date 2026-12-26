// The words of `batolin confirm` and of what is said around the page to confirm (confirming.ts),
// the page's own apart (confirm-page.ts).

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  one_id: "takes at most one proposal id",
  bad_id: "a proposal id is 22 base64url characters",
  not_lan:
    "this device has not joined a LAN hub: proposals are confirmed with a confirm key on a LAN hub only (on a public deployment, on its web page)",
  no_key:
    "this device has no confirm key: it is made when the device joins a LAN hub (batolin device join --lan)",
  handover_here:
    "a hand-over of the hub to this device is confirmed by taking it over: {command} (nothing signed)",
  no_content: "the hub's proposal has no content",
  other_content: "the hub gave another proposal's content than {id}'s: nothing sent",
  bad_listed: "the hub listed a proposal id that is not one",
  decided_confirm: "proposal {id} is {state}: nothing to confirm",
  decided_reject: "proposal {id} is {state}: nothing to reject",
  decided_show: "proposal {id} is {state}: nothing to show",
  decided_approve: "proposal {id} is {state}: nothing to approve",

  to_confirm: "To confirm: {summary}",
  to_reject: "To reject: {summary}",
  ask_confirm: "Your batolin passphrase on this computer, to confirm it",
  ask_reject: "Your batolin passphrase on this computer, to reject it",
  ask_confirm_or_not:
    "Your batolin passphrase on this computer, to confirm it (Enter alone: not now)",
  ask_reject_or_not:
    "Your batolin passphrase on this computer, to reject it (Enter alone: not now)",
  not_sent: "{why}: nothing sent",
  cannot_sign: "cannot sign: {why} (cloud.json's network_id, or the hub's nonce): nothing sent",

  which_confirm: "Which proposal do you want to confirm?",
  which_reject: "Which proposal do you want to reject?",
  a_proposal: "A proposal is a change to the network, asked for and not made yet.",
  not_terminal:
    "not in a terminal: give the proposal id (batolin confirm -- <proposal_id>); waiting:\n{list}",
  listed: "{id}  {kind}  expires {time}",
  none_confirm: "nothing to confirm",
  none_reject: "nothing to reject",

  nothing_sent: "nothing sent",
  confirmed: "proposal {id}: confirmed",
  rejected: "proposal {id}: rejected",
  failed: "proposal {id}: failed ({reason})",
  other_state: "proposal {id}: {state}",
  confirmed_here: "proposal {id}: confirmed here, pending",
  who_on: "To be confirmed by {account} on the device {device}, who runs: {command}",
  who: "To be confirmed by {account} on one of its devices, who runs: {command}",
  who_unknown: "To be confirmed by the account that confirms it now, which runs: {command}",
} as const;

export const zh: Chinese<typeof en> = {
  one_id: ["2a8a5f2b", "最多给一个提案编号"],
  bad_id: ["e0ba8ecc", "提案编号是 22 个字符（字母、数字、- 和 _）"],
  not_lan: [
    "6b02d622",
    "这台电脑没有加入局域网中枢。只有局域网中枢上的改动在终端里确认；公网的在它的网页上确认",
  ],
  no_key: ["af15c88f", "这台电脑没有确认密钥。加入局域网中枢时会生成：batolin device join --lan"],
  handover_here: ["9ed8ef88", "中枢移交给这台电脑，要用接手来确认：{command}。这次什么都没有签"],
  no_content: ["957d36f7", "中枢给的提案没有内容"],
  other_content: ["84cf786f", "中枢给的不是提案 {id} 的内容。什么都没有发出去"],
  bad_listed: ["a251d594", "中枢列出的一个提案编号不合格"],
  decided_confirm: ["8cd0e925", "提案 {id} 是 {state}，不能再确认"],
  decided_reject: ["a8c728c2", "提案 {id} 是 {state}，不能再拒绝"],
  decided_show: ["abd934ba", "提案 {id} 是 {state}，不能再查看"],
  decided_approve: ["9abc8077", "提案 {id} 是 {state}，不能再批准"],

  to_confirm: ["7bec26f7", "要确认的是：{summary}"],
  to_reject: ["5e47f895", "要拒绝的是：{summary}"],
  ask_confirm: ["290de9ee", "输入这台电脑的 batolin 口令来确认"],
  ask_reject: ["fbfc171e", "输入这台电脑的 batolin 口令来拒绝"],
  ask_confirm_or_not: ["a87318fa", "输入这台电脑的 batolin 口令来确认（直接回车：先不确认）"],
  ask_reject_or_not: ["f0a2a1cc", "输入这台电脑的 batolin 口令来拒绝（直接回车：先不拒绝）"],
  not_sent: ["5e34d15d", "{why}。什么都没有发出去"],
  cannot_sign: [
    "6666cbb6",
    "没法签名：{why}（cloud.json 里的 network_id，或中枢给的 nonce）。什么都没有发出去",
  ],

  which_confirm: ["9ffbd596", "要确认哪一份？"],
  which_reject: ["bc899cfd", "要拒绝哪一份？"],
  a_proposal: ["d06af59f", "提案是有人提出、还没有生效的改动。"],
  not_terminal: [
    "9576dc8e",
    "不在终端里：写明提案编号（batolin confirm -- <proposal_id>）。在等的有：\n{list}",
  ],
  listed: ["744ff190", "{id}  {kind}  {time} 过期"],
  none_confirm: ["c27b51ae", "没有要确认的"],
  none_reject: ["67a0004c", "没有要拒绝的"],

  nothing_sent: ["32ea96a6", "什么都没有发出去"],
  confirmed: ["04ebca1f", "提案 {id}：confirmed（已确认）"],
  rejected: ["6b8b579d", "提案 {id}：rejected（已拒绝）"],
  failed: ["beea9143", "提案 {id}：failed（没有做成：{reason}）"],
  other_state: ["97cdefb6", "提案 {id}：{state}"],
  confirmed_here: ["1dfb40e0", "提案 {id}：这边已确认，pending（还在等另一边）"],
  who_on: ["12527501", "还要 {account} 在电脑 {device} 上确认，执行：{command}"],
  who: ["b46c4627", "还要 {account} 在自己的一台电脑上确认，执行：{command}"],
  who_unknown: ["51c80cb9", "还要由此刻能确认的那个账号确认，执行：{command}"],
};

export const confirmWords = (language: Language) => speaker(en, zh, language);
