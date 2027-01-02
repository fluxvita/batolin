// The words of `batolin hub handover` and `batolin hub accept` (5.11 "移交中枢"): a LAN hub moved to
// another computer. What the proposal does is on the page that is confirmed (confirm-page.ts).

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  // hub handover
  target:
    "give the target: a computer of your account by its name, or any computer by --id=<device id>",
  bad_device: "a device id is 43 base64url characters",
  withdraw: "until it is confirmed there, withdraw it with: batolin confirm --reject {id}",
  rejected: "the hand-over {id}: rejected",
  failed: "the hand-over {id}: failed",
  submitted: "submitted: {id}",

  // hub accept
  one_id: "takes at most one proposal id",
  bad_id: "a proposal id is 22 base64url characters",
  abandon_takes_no: "--abandon takes no --{option}",
  goes_with_abandon: "--old-hub-gone goes with --abandon",
  not_joined: "this computer has not joined a LAN hub",
  address_needed:
    "the new hub needs an address other computers reach and a port (not 0): --listen <address>[:<port>]",
  busy: "{address} port {port} cannot be listened on ({why}): give another with --listen",
  under_way:
    "a hand-over is under way here ({stage}): waiting for the connection to the old hub, up to {seconds} s",
  none: "no hand-over of the hub to this computer to accept",
  bad_listed: "the hub listed a proposal id that is not one",
  not_one: "not a hand-over of the hub: nothing sent",
  not_to_here: "a hand-over to another computer than this one: nothing sent",
  nothing_sent: "nothing sent",
  ended: "the hand-over is {state}: not taken over",
  left_behind:
    "off since before the hub first came back here: {names}. Once it is here again they have to join again (batolin device rejoin). To spare them that, have them on and connected first",
  taking: "Taking the hub over from the other computer",
  goes_on: "the local process goes on with the hand-over; batolin hub status shows where it stands",
  here: "this computer is the hub now (pid {pid}), at {address}",
  fingerprint: "certificate fingerprint: {print}, epoch {epoch}",
  others_follow: "the other computers follow it on their own (hub.moved)",
  backup:
    "Your computers would not follow a hub restored from an earlier backup. Make a new one now: batolin hub backup <file>",
  not_seen:
    "not seen since the hub went from here: {names}. They follow by themselves when they are next on, within 7 days; one with a batolin before 0.2.4 joins again (batolin device rejoin)",

  // hub accept --abandon
  gone: "the old hub cannot be reached. Give the hand-over up only if the old hub is gone and the hand-over did not complete: if it did take the commit, the computers follow its hub.moved to a hub that no longer exists (this one, given up), and each has to join again.",
  gone_option: "{why} To give it up anyway, give --old-hub-gone.",
  give_up: "Give it up?",
  nothing_changed: "nothing changed",
  given_up: "the hand-over {id} ({stage}) is given up: what it made here is removed",
  still_paused:
    "the hub you have may still be paused for this hand-over: it goes on by itself within 10 minutes of when you confirmed it here. Messages between computers wait until then, and go out after it",
} as const;

export const zh: Chinese<typeof en> = {
  target: ["960d7e9f", "写明移交给哪台电脑：你账号里的写名字，别的用 --id=<device id>"],
  bad_device: ["3e7895f6", "电脑的 id 是 43 个字符（字母、数字、- 和 _）"],
  withdraw: ["45d7980c", "在那边确认之前可以撤回：batolin confirm --reject {id}"],
  rejected: ["3e519ec9", "移交 {id}：rejected（已拒绝）"],
  failed: ["3071b2b0", "移交 {id}：failed（没有做成）"],
  submitted: ["b5de9e7b", "已提交：{id}"],

  one_id: ["2a8a5f2b", "最多写一个提案编号"],
  bad_id: ["e0ba8ecc", "提案编号是 22 个字符（字母、数字、- 和 _）"],
  abandon_takes_no: ["e89bf5e4", "--abandon 不能和 --{option} 一起用"],
  goes_with_abandon: ["f79a2244", "--old-hub-gone 要和 --abandon 一起用"],
  not_joined: ["1cc97cf1", "这台电脑没有加入局域网中枢"],
  address_needed: [
    "67c7a2e1",
    "新的中枢要有别的电脑连得到的地址，端口不能是 0：--listen <address>[:<port>]",
  ],
  busy: ["ec172aa4", "{address} 的端口 {port} 监听不了（{why}）。用 --listen 换一个"],
  under_way: [
    "92f2ecd4",
    "这里有一次移交正在进行（{stage}）：在等连上原来的中枢，最多 {seconds} 秒",
  ],
  none: ["0070b13e", "没有要移交给这台电脑的中枢"],
  bad_listed: ["a251d594", "中枢列出的一个提案编号不合格"],
  not_one: ["991e579c", "这份提案不是移交中枢。什么都没有发出去"],
  not_to_here: ["448becb9", "这份提案是移交给另一台电脑的。什么都没有发出去"],
  nothing_sent: ["32ea96a6", "什么都没有发出去"],
  ended: ["dd0f0d64", "这次移交是 {state}，没有接手"],
  left_behind: [
    "fe166efe",
    "这几台电脑要重新加入：{names}。它们从中枢上次搬回这里之前就没有开过，中枢再搬回来之后，要重新加入（batolin device rejoin）。想省掉这一步，先把它们打开、连上，再接手",
  ],
  taking: ["15949ecd", "从另一台电脑接手中枢"],
  goes_on: ["d81d3c69", "移交还在后台继续，进行到哪里看 batolin hub status"],
  here: ["bb04b529", "这台电脑现在是中枢了（pid {pid}），地址 {address}"],
  fingerprint: ["83a839f6", "证书指纹：{print}，纪元号 {epoch}"],
  others_follow: ["fbabb823", "别的电脑会自己跟过来（hub.moved）"],
  backup: [
    "0adce89f",
    "从以前的备份恢复出来的中枢，你的电脑都不认了。现在重做一份：batolin hub backup <file>",
  ],
  not_seen: [
    "324c1c73",
    "中枢从这里搬走之后，这几台还没有出现过：{names}。7 天之内打开，它们会自己跟过来；batolin 比 0.2.4 旧的那些要重新加入（batolin device rejoin）",
  ],

  gone: [
    "9ef8c672",
    "放弃错了，每台电脑都要重新加入。现在连不上原来的中枢：只有确定它已经不在了、移交也没有完成，才放弃。要是它其实已经交出来了，各台电脑会跟着它的 hub.moved 来找这台电脑，而这里的中枢已经被放弃，不存在了。",
  ],
  gone_option: ["d7bb49eb", "{why}仍要放弃，加上 --old-hub-gone。"],
  give_up: ["f323c0af", "要放弃吗？"],
  nothing_changed: ["6726a7a7", "什么都没有变"],
  given_up: ["7543f105", "已放弃移交 {id}（{stage}）：它在这里建的东西都删掉了"],
  still_paused: [
    "a1f92975",
    "现在的中枢可能还为这次移交停着：从你在这里确认算起，最多 10 分钟，它会自己恢复。在那之前，电脑之间的消息先等着，恢复之后再送出",
  ],
};

export const hubMoveWords = (language: Language) => speaker(en, zh, language);
