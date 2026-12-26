// The words of what every command shares: the questions drawn with the keys (look.ts), what is
// waited for, and how a command line that is wrong is answered (main.ts).

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  move: "move",
  letters_move: "or {letters} move",
  choose: "enter choose",
  mark: "space choose",
  go_on: "enter go on",
  given_up: "given up",
  yes: "Yes",
  no: "No",

  check_code:
    "A check code proves that the two computers are talking to each other, with nobody in between. Compare it on both screens; say yes only when all of it is the same.",

  connecting: "Connecting to batolin",
  waiting_hub: "Waiting for the hub, {seconds} s at most",
  waiting_link: "not connected now: waiting for the connection, up to {seconds} s",

  disabled:
    "batolin is disabled (batolin uninstall left it so): run batolin start to enable it again",
  not_reached: "{why}",
  home_refused: "{why}",
  sandboxed:
    "the system does not let this command reach batolin (EPERM). It seems to run in a sandbox, from which batolin cannot be reached.",
  interrupted: "interrupted",

  failed: "{code}: {why}",
  usage_wrong: "usage: {why}",
  usage: "usage: {usage}",
  dash_value:
    '{option}\'s value starts with "-" (a device id may): write it as {option}=<value>, as in {option}=-abc',
} as const;

export const zh: Chinese<typeof en> = {
  move: ["683a62ce", "移动"],
  letters_move: ["ccae4647", "或 {letters} 移动"],
  choose: ["4e63fd0b", "回车 选定"],
  mark: ["42fc8793", "空格 勾选"],
  go_on: ["376f1b71", "回车 继续"],
  yes: ["85a39ab3", "是"],
  no: ["1ea442a1", "否"],
  check_code: [
    "da16fba5",
    "核对码用来证明两台电脑是直接在和对方通信，中间没有别人。在两边屏幕上比对，每一位都一样，才选「是」。",
  ],
  given_up: ["62344824", "已放弃"],

  connecting: ["095ec022", "连接 batolin"],
  waiting_hub: ["bdf3cdb9", "在等中枢，最多 {seconds} 秒"],
  waiting_link: ["756e365e", "现在没有连上：在等连接，最多 {seconds} 秒"],

  disabled: ["11ba35f7", "batolin 停用着（执行过 batolin uninstall）。重新启用：batolin start"],
  // What is wrong is told in English after it: seldom seen, and looked for as it is.
  not_reached: ["1ab9c2eb", "连不上后台进程：{why}"],
  home_refused: ["1ab9c2eb", "数据目录用不了：{why}"],
  sandboxed: [
    "f87a1c3f",
    "系统不让这条命令连到 batolin（EPERM）。它像是在沙箱里运行，从那里连不到 batolin。",
  ],
  interrupted: ["d512d96e", "已中断"],

  failed: ["5204e227", "{why}\n错误码：{code}"],
  usage_wrong: ["18e3316b", "用法不对：{why}"],
  usage: ["821cda10", "用法：{usage}"],
  dash_value: [
    "45095264",
    "{option} 的值以「-」开头（电脑的 id 可能这样）：写成 {option}=<value>，例如 {option}=-abc",
  ],
};

export const menuWords = (language: Language) => speaker(en, zh, language);
