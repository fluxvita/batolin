// The words of `batolin stats` (#897): how fast messages go, told apart from what they wait for on
// purpose. Seats, lines and subjects are of a fixed syntax.

import { type Chinese, type English, type Language, speaker } from "./catalogue.ts";

export const en = {
  one_line: "give at most one line",
  two_lines: "{named} is given, and --line {line}",
  since_form: "--since is a number and m, h or d: 30m, 24h, 7d",
  operators: "batolin stats is for people: run it in your own terminal",

  head: "line {line}, the last {span}, seats on this computer",
  kept: "The log goes back to {time} only: no more is counted.",
  nothing: "line {line}, the last {span}: no messages to or from seats on this computer",

  seat: "seat",
  received: "received",
  sent: "sent",
  free: "while free",
  turn: "waited for a turn",
  answered: "answered in",
  half: "half within",
  most: "9 in 10",

  speed: "while free: how fast batolin is; {time} of it is kept on purpose, for more to go along",
  few: "-: too few messages to say",
  not_timed: {
    one: "{seat}: {n} more was not timed: {why}",
    other: "{seat}: {n} more were not timed: {why}",
  },
  not_open: "{n} waited for its session to be open",
  failed: "{n} could not be put into its session at first",
  limited: "{n} waited for a usage limit",
  urgent: "{n} urgent",
  along: "{n} went along with others",
  unclear: "{n} no longer known",

  lost: "not delivered: {n} ({why}); which: batolin log",
  lost_rejected: "{n} refused",
  lost_expired: "{n} expired",
  lost_not_sent: "{n} not sent to the hub",
  lost_failed: "{n} could not be put into the session",
  lost_dropped: "{n} taken out by you",

  pairs: "who wrote to whom: {list}",
  pairs_more: "who wrote to whom: {list}, and {n} more",
  others: "other people's seats",
  person: "you",
  source: "{name} (a source)",

  ms: "{n} s",
  s: "{n} s",
  min: "{n} min",
  h: "{n} h",
  d: "{n} d",
  minutes: { one: "{n} minute", other: "{n} minutes" },
  hours: { one: "{n} hour", other: "{n} hours" },
  days: { one: "{n} day", other: "{n} days" },
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  one_line: ["a06e095e", "最多写一条 line"],
  two_lines: ["a501eec6", "写了 {named}，又写了 --line {line}"],
  since_form: ["9e5b8079", "--since 写一个数字加 m、h 或 d：30m、24h、7d"],
  operators: ["42c75882", "batolin stats 是给人看的：在你自己的终端里执行"],

  head: ["a62ab49e", "line {line}，最近 {span}，这台电脑上的席位"],
  kept: ["fac19706", "记录最早只到 {time}，更早的没有算进来。"],
  nothing: ["5a9ce300", "line {line}，最近 {span}：这台电脑上的席位没有收发消息"],

  seat: ["5d2c13d6", "席位"],
  received: ["318c5ad5", "收到"],
  sent: ["7afbb334", "发出"],
  free: ["6d573db5", "空着时送到"],
  turn: ["83d0e22e", "等一轮结束"],
  answered: ["850d7acc", "多久答复"],
  half: ["25637016", "一半在"],
  most: ["2f9f3bf9", "九成在"],

  speed: ["701ea5a7", "空着时送到：batolin 有多快，其中 {time}是有意等的，看有没有别的一起送"],
  few: ["2e2ef3d7", "-：条数太少，说不准"],
  not_timed: ["e86198dc", "{seat}：另有 {n} 条没有计时：{why}"],
  not_open: ["429ce3c5", "{n} 条等会话打开"],
  failed: ["5d29ed73", "{n} 条第一次没送进会话"],
  limited: ["07074e14", "{n} 条等用量上限"],
  urgent: ["e34b4b82", "{n} 条加急"],
  along: ["f35e5a82", "{n} 条随别的一起送"],
  unclear: ["041bcfd5", "{n} 条已经查不到"],

  lost: ["af872c74", "没送到：{n} 条（{why}）；是哪几条：batolin log"],
  lost_rejected: ["15ab681e", "被拒绝 {n}"],
  lost_expired: ["754bcc24", "过期 {n}"],
  lost_not_sent: ["46dc0116", "没发到中枢 {n}"],
  lost_failed: ["b2564bb2", "送不进会话 {n}"],
  lost_dropped: ["d0db23dd", "你去掉的 {n}"],

  pairs: ["f69f9714", "谁写给谁：{list}"],
  pairs_more: ["48395a26", "谁写给谁：{list}，另外还有 {n} 条"],
  others: ["dd3a3473", "别人的席位"],
  person: ["bb0347a4", "你"],
  source: ["17e5571f", "{name}（来源）"],

  ms: ["8e6df4a0", "{n} 秒"],
  s: ["8e6df4a0", "{n} 秒"],
  min: ["913185ba", "{n} 分钟"],
  h: ["068deca4", "{n} 小时"],
  d: ["3f2e9c59", "{n} 天"],
  minutes: ["383375e3", "{n} 分钟"],
  hours: ["35c1de3c", "{n} 小时"],
  days: ["f21ee6e7", "{n} 天"],
};

export const statsWords = (language: Language) => speaker(en, zh, language);
export type StatsWords = ReturnType<typeof statsWords>;
