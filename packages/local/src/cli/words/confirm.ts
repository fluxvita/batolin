// The words of `batolin confirm` and of what is said around the page to confirm (confirming.ts),
// the page's own apart (confirm-page.ts).

import { visible } from "../picker.ts";
import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  one_id: "takes at most one proposal id",
  bad_id: "a proposal id is 22 base64url characters",
  not_lan:
    "this device has not joined a LAN hub: proposals are confirmed with a confirm key on a LAN hub only (on a public deployment, on its web page)",
  no_key:
    "this device has no confirm key: it is made when the device joins a LAN hub (batolin device join --lan)",
  handover_here: "The hub is to move to this computer. Run here: {command}",
  unknown_kind:
    "Not confirmed, and nothing was signed: this version of batolin cannot say what it does ({kind}). Upgrade batolin on this computer, then run batolin confirm again. To refuse it: batolin confirm --reject {id}",
  no_content: "the hub's proposal has no content",
  other_content: "the hub gave another proposal's content than {id}'s: nothing sent",
  bad_listed: "the hub listed a proposal id that is not one",
  decided_confirm: "proposal {id} is {state}: nothing to confirm",
  decided_reject: "proposal {id} is {state}: nothing to reject",
  decided_show: "proposal {id} is {state}: nothing to show",
  decided_approve: "proposal {id} is {state}: nothing to approve",

  to_confirm: "To confirm: {summary}",
  to_reject: "To drop: {summary}",
  ask_confirm: "Your batolin passphrase on this computer, to confirm it",
  ask_reject: "Your batolin passphrase on this computer, to reject it",
  ask_confirm_or_not:
    "Your batolin passphrase on this computer, to confirm it (Enter alone: not now)",
  ask_reject_or_not:
    "Your batolin passphrase on this computer, to reject it (Enter alone: not now)",
  not_sent: "{why}: nothing sent",
  cannot_sign: "cannot sign: {why} (cloud.json's network_id, or the hub's nonce): nothing sent",

  which_confirm: "{n} things wait for you to confirm. Which one do you want to see?",
  which_reject: "{n} things are not confirmed yet. Which one do you want to drop?",
  a_proposal: "Nothing changes until you do.",
  not_terminal:
    "not in a terminal: give the proposal id (batolin confirm -- <proposal_id>); waiting:\n{list}",
  listed: "{id}  {kind}  expires {time}",
  none_confirm: "nothing to confirm",
  none_reject: "nothing to reject",

  not_confirmed: "Not confirmed: nothing has changed. To confirm it, by {time}: batolin confirm",
  not_dropped: "Left as it is: it still waits for you to confirm it (open until {time})",
  confirmed: "proposal {id}: confirmed",
  rejected: "proposal {id}: rejected",
  failed: "proposal {id}: failed ({reason}); nothing was changed",
  // Why one could not be carried out, by the hub's code (whyFailed); any other code as it is.
  why_invite_invalid:
    "the invitation does not hold any more: it was used or taken back, or its time is over",
  why_not_found: "what it is about is not there any more",
  why_changed: "something else was changed meanwhile: run the command again",
  why_line_taken: "there is a line of that name already",
  why_not_allowed: "you may not do this any more",
  done_by_another: "this was done already, by another proposal",
  // Not what was asked for here: another's choices, or a code that was shown there alone.
  invited_by_another:
    "{user} was invited by another proposal meanwhile, and this one was not carried out. What holds: batolin invite ls",
  code_by_another:
    "this was done by another proposal, and the code was shown there. For a new one: {command}",
  accepted_elsewhere:
    "the invitation was accepted on another computer of yours; this one does not take part yet. To have it take part: batolin device lines add {line}",
  not_there_now: "they are on that line no more; nothing was changed",
  other_state: "proposal {id}: {state}",
  confirmed_here: "proposal {id}: confirmed here, pending",
  who_on: "To be confirmed by {account} on the device {device}, who runs: {command}",
  who: "To be confirmed by {account} on one of its devices, who runs: {command}",
  who_unknown: "To be confirmed by the account that confirms it now, which runs: {command}",

  no_terminal_left:
    "Not in a terminal and no --passphrase-file: submitted, not confirmed. {who} (it expires at about {time}; nothing changes until it is confirmed)",
  waiting_for_it: "Waiting for it… (nothing changes until then)",
  confirm_now: "Confirm it now with this device's confirm key?",
  pick_confirm: "Confirm it",
  pick_reject: "Reject it",
  pick_leave: "Not now: leave it pending",
  typed_choice: "{question} y: confirm, r: reject, anything else: leave it pending [y/r/N] ",
  left_until:
    "Left pending: confirm it later with: {command} (it expires at {time}; nothing changes until it is confirmed), or reject it with: {reject}",
  left: "Left pending: confirm it later with: {command} (nothing changes until it is confirmed), or reject it with: {reject}",
  still_pending: "{why}. It is still pending: {command}",
  sent_lost: "Sent; its answer was lost with the connection: waiting for the result",
  confirmed_then: "Confirmed here. {who}",
  on_a_device: "batolin confirm {id} (on one of your devices)",
  wait_confirmation: "Waiting for the confirmation… (nothing changes until then)",
  ended: "{what} is {state}; nothing changed, {unchanged}",
  ended_why: "{what} is {state} ({reason}); nothing changed, {unchanged}",
  not_yet:
    "{what} is not confirmed yet; nothing changed, {unchanged} (the proposal can still be confirmed)",
  not_known:
    "{at} cannot be reached, so it is not known whether {what} was confirmed; nothing changed on this computer. That shows once connected",
  too_late:
    "{at} cannot be reached, and the time to confirm {what} is over; nothing changed on this computer. If it was confirmed elsewhere in time, that shows once connected",
  answer_not_shown: "the local process's answer to cloud.propose cannot be shown",
  at_hub: "the hub",
  at_cloud: "the cloud",

  code_added:
    "added {account}. This is their pairing code. It is shown only now, works once, and for 24 hours:",
  code_give:
    "Give it to {name} yourself, by a way you trust: whoever uses it first is {account}. On their computer:",
  code_address: "<this hub's address>",
  code_asks: "It asks for the code there, so that the code does not stay in the shell's history.",
  code_told:
    "You are told when it is used. Lost, or not used in time: run batolin hub user add {name} again for a new one.",

  reset_done:
    "{account}'s confirm keys are void. This is their reset code. It is shown only now, works once, and for an hour:",
  reset_give: "Give it to {name} yourself, by a way you trust. On one of their computers:",
  reset_told:
    "You are told when it is used. Lost, or not used in time: run batolin hub user reset {name} again for a new one.",
} as const;

export const zh: Chinese<typeof en> = {
  one_id: ["2a8a5f2b", "最多给一个提案编号"],
  bad_id: ["e0ba8ecc", "提案编号是 22 个字符（字母、数字、- 和 _）"],
  not_lan: [
    "6b02d622",
    "这台电脑没有加入局域网中枢。只有局域网中枢上的改动在终端里确认；公网的在它的网页上确认",
  ],
  no_key: ["af15c88f", "这台电脑没有确认密钥。加入局域网中枢时会生成：batolin device join --lan"],
  handover_here: ["7f9ea5d5", "中枢移交到这台电脑，要在这里执行：{command}"],
  unknown_kind: [
    "b739f0c8",
    "没有确认，也没有签：这个版本的 batolin 说不出它要做什么（{kind}）。先把这台电脑上的 batolin 升级，再执行 batolin confirm。不想要它的：batolin confirm --reject {id}",
  ],
  no_content: ["957d36f7", "中枢给的提案没有内容"],
  other_content: ["84cf786f", "中枢给的不是提案 {id} 的内容。什么都没有发出去"],
  bad_listed: ["a251d594", "中枢列出的一个提案编号不合格"],
  decided_confirm: ["8cd0e925", "提案 {id} 是 {state}，不能再确认"],
  decided_reject: ["a8c728c2", "提案 {id} 是 {state}，不能再拒绝"],
  decided_show: ["abd934ba", "提案 {id} 是 {state}，不能再查看"],
  decided_approve: ["9abc8077", "提案 {id} 是 {state}，不能再批准"],

  to_confirm: ["7bec26f7", "要确认的是：{summary}"],
  to_reject: ["b1b4733c", "要去掉的是：{summary}"],
  ask_confirm: ["290de9ee", "输入这台电脑的 batolin 口令来确认"],
  ask_reject: ["fbfc171e", "输入这台电脑的 batolin 口令来拒绝"],
  ask_confirm_or_not: ["a87318fa", "输入这台电脑的 batolin 口令来确认（直接回车：先不确认）"],
  ask_reject_or_not: ["f0a2a1cc", "输入这台电脑的 batolin 口令来拒绝（直接回车：先不拒绝）"],
  not_sent: ["5e34d15d", "{why}。什么都没有发出去"],
  cannot_sign: [
    "6666cbb6",
    "没法签名：{why}（cloud.json 里的 network_id，或中枢给的 nonce）。什么都没有发出去",
  ],

  which_confirm: ["47a22d21", "有 {n} 件事等你确认，要看哪一件？"],
  which_reject: ["335604d1", "有 {n} 件事还没有确认，要去掉哪一件？"],
  a_proposal: ["32afd38b", "确认之前什么都不会变。"],
  not_terminal: [
    "9576dc8e",
    "不在终端里：写明提案编号（batolin confirm -- <proposal_id>）。在等的有：\n{list}",
  ],
  listed: ["744ff190", "{id}  {kind}  {time} 过期"],
  none_confirm: ["c27b51ae", "没有要确认的"],
  none_reject: ["67a0004c", "没有要拒绝的"],

  not_confirmed: [
    "c7ac3394",
    "还没有确认，什么都没有变。要接着确认，{time} 之前执行：batolin confirm",
  ],
  not_dropped: ["8122d150", "没有动，它还在等你确认（{time} 前有效）"],
  confirmed: ["04ebca1f", "提案 {id}：confirmed（已确认）"],
  rejected: ["6b8b579d", "提案 {id}：rejected（已拒绝）"],
  failed: ["0f8fa8a3", "提案 {id}：failed（没有做成：{reason}）。什么都没有变"],
  why_invite_invalid: ["36bed1bf", "邀请已经无效：用过了、收回了，或者过期了"],
  why_not_found: ["b735da6e", "它说的人、电脑或 line 已经不在了"],
  why_changed: ["7fa63363", "期间有别的改动：请重新执行那条命令"],
  why_line_taken: ["20382093", "已经有同名的 line"],
  why_not_allowed: ["6305c0b7", "你现在不能做这件事"],
  invited_by_another: [
    "392a527a",
    "期间另一份提案已经邀请了 {user}，这一份没有执行。现在生效的是哪份，看 batolin invite ls",
  ],
  code_by_another: [
    "1aba38d0",
    "这件事已经由另一份提案做完了，码在那边显示过。要新的码：{command}",
  ],
  accepted_elsewhere: [
    "03f546e8",
    "邀请已经在你的另一台电脑上接受了，这台电脑还没有参加。要让它也参加：batolin device lines add {line}",
  ],
  not_there_now: ["a680cb16", "对方已经不在这条 line 上了，什么都没有变"],
  done_by_another: ["844ef5c9", "这件事已经由另一份提案做完了"],
  other_state: ["97cdefb6", "提案 {id}：{state}"],
  confirmed_here: ["1dfb40e0", "提案 {id}：这边已确认，pending（还在等另一边）"],
  who_on: ["12527501", "还要 {account} 在电脑 {device} 上确认，执行：{command}"],
  who: ["b46c4627", "还要 {account} 在自己的一台电脑上确认，执行：{command}"],
  who_unknown: ["51c80cb9", "还要由此刻能确认的那个账号确认，执行：{command}"],

  no_terminal_left: [
    "8b35b582",
    "不在终端里，也没有给 --passphrase-file：已提交，还没有确认。{who}（大约 {time} 过期；确认之前什么都不变）",
  ],
  waiting_for_it: ["31334e26", "在等……（确认之前什么都不变）"],
  confirm_now: ["fcd6f36f", "现在用这台电脑的确认密钥确认吗？"],
  pick_confirm: ["3f587de3", "确认"],
  pick_reject: ["8e44049b", "拒绝"],
  pick_leave: ["b0040165", "先放着，以后再定"],
  typed_choice: ["349bbf87", "{question} y 确认，r 拒绝，其他：先放着 [y/r/N] "],
  left_until: [
    "279f1545",
    "先放着。{time} 之前可以确认：{command}；要拒绝：{reject}。确认之前什么都不变",
  ],
  left: ["96171940", "先放着，以后可以确认：{command}；要拒绝：{reject}。确认之前什么都不变"],
  still_pending: ["e40955fa", "{why}。提案还在，可以再确认：{command}"],
  sent_lost: ["b65e141b", "已经发出去了，但连接断了，没收到答复：正在等结果"],
  confirmed_then: ["be0c2b9d", "这边已确认。{who}"],
  on_a_device: ["a82fad1e", "batolin confirm {id}（在你的一台电脑上）"],
  wait_confirmation: ["ff038815", "在等确认……（确认之前什么都不变）"],
  ended: ["4bfd4af9", "{what}：{state}。什么都没有变。{unchanged}"],
  ended_why: ["141423f8", "{what}：{state}（{reason}）。什么都没有变。{unchanged}"],
  not_yet: ["85de152e", "{what} 还没有确认。什么都没有变。{unchanged}（之后仍可以确认）"],
  not_known: [
    "fb1e61d2",
    "连不上{at}，不知道 {what} 有没有确认。这台电脑上什么都没有变，连上之后会看到结果",
  ],
  too_late: [
    "ffa0600b",
    "连不上{at}，{what} 的确认时限也过了。这台电脑上什么都没有变。如果过期之前在别处确认过，连上之后会看到",
  ],
  answer_not_shown: ["67b564a5", "后台进程对 cloud.propose 的回复没法显示"],
  at_hub: ["03cd90c9", "局域网中枢"],
  at_cloud: ["51c1d66e", "云端"],

  code_added: [
    "5c545326",
    "已添加账号 {account}。下面是给对方的配对码，只在这里显示一次，24 小时内有效，只能用一次：",
  ],
  code_give: [
    "6f76442c",
    "用你信得过的办法亲自交给 {name}：谁先用它，谁就是 {account}。在对方的电脑上执行：",
  ],
  code_address: ["cfd05ca5", "<这个中枢的地址>"],
  code_asks: ["c4da6b40", "配对码在那边会另外问，这样不会留在 shell 的历史里。"],
  code_told: [
    "2c7f79c4",
    "用掉时会通知你。丢了，或者过期没用：再执行一次 batolin hub user add {name}，会给一个新的。",
  ],

  reset_done: [
    "a069c8ef",
    "{account} 的确认密钥全都作废了。下面是给对方的重设码，只在这里显示一次，一小时内有效，只能用一次：",
  ],
  reset_give: ["37e01d96", "用你信得过的办法亲自交给 {name}。在对方的一台电脑上执行："],
  reset_told: [
    "e45cfa23",
    "用掉时会通知你。丢了，或者过期没用：再执行一次 batolin hub user reset {name}，会给一个新的。",
  ],
};

export const confirmWords = (language: Language) => speaker(en, zh, language);

const WHY = {
  invite_invalid: "why_invite_invalid",
  not_found: "why_not_found",
  rules_changed: "why_changed",
  lines_changed: "why_changed",
  line_taken: "why_line_taken",
  not_allowed: "why_not_allowed",
} as const;

/** Why a proposal could not be carried out, in words where there are any; else the hub's code. */
export const whyFailed = (reason: unknown, language: Language): string => {
  const code = String(reason);
  return Object.hasOwn(WHY, code)
    ? confirmWords(language)(WHY[code as keyof typeof WHY])
    : visible(code);
};
