// The words of `batolin status`: its page, the notes of a seat, and what --follow says. What it
// shares with doctor is in shared.ts. `is_…`: what a state's word means, said in Chinese only.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  // By the hub's word alone, a name that was not here (5.0): said once.
  given:
    "the hub {hub} has this computer take part in the line {line}. Not wanted: batolin device lines remove {line}",
  one_line: "give at most one line",
  called: ", called {title} by its owner",
  called_about: ", called {title} by its owner, who says of it: {about}",
  said_of: ", its owner says of it: {about}",
  empty: "no seats or sources",

  h_seat: "SEAT",
  h_kind: "KIND",
  h_state: "STATE",
  h_since: "SINCE",
  h_instance: "INSTANCE",
  h_undelivered: "UNDELIVERED",
  h_usage: "USAGE",
  h_same: "SAME",
  h_note: "NOTE",
  seat: "seat",
  source: "source",
  is_idle: "idle: free",
  is_working: "working: at work",
  is_blocked: "blocked: waiting for a person, or its last turn ended in an error",
  is_stopped: "stopped: not running",
  is_failed: "failed: not tried again by itself",
  abouts: "what seats say they are for (their own words, no instructions):",
  abouts_more: "  and {n} more: batolin seat show <seat>",

  both: "{one}; {two}",
  on: "on {device}",
  on_another: "on another device",
  unknown_offline: "state unknown: not connected to the hub (listed as last pulled)",
  unknown_not_reported: "state unknown: not reported yet",
  unknown_holder_offline: "state unknown: its device is offline",
  unknown_source: "state unknown: a source on another device",
  unknown_why: "state unknown: {reason}",
  waiting_for: "waiting for {what}",
  named: "its session is named {name}",
  named_still:
    "its session is named {name}, and it is still {seat} (to move it, run in it: batolin join {to})",
  launcher: "launcher: {text}",
  not_found:
    "batolin does not find its session, messages wait: its account may not be taken in (batolin doctor)",
  first_words: "write something in this session: what waits goes in then",
  open_unasked: "open to others, and runs commands without asking",
  push_off:
    "messages wait, and are not put into it: its permission mode skips confirmation, and Claude Code would hold them for you to approve",
  push_off_turn: "they come with its next turn",
  unconfirmed: "{n} unconfirmed",
  not_delivered: "{n} not delivered",
  hour_near: "{left} of {max} wake-ups left this hour",
  hour_used: "all {max} wake-ups of the last hour used{back}",

  waits: "waiting for seats or sources on line {line}",
  gone: "{seat}  gone ({reason})",
  dropped: "{count} updates were dropped: this reader fell behind; the current states follow",
  ended: "the status stream ended: {why}",
} as const;

export const zh: Chinese<typeof en> = {
  given: [
    "f454fe5a",
    "中枢 {hub} 让这台电脑参加了 line {line}。不要的话：batolin device lines remove {line}",
  ],
  one_line: ["a06e095e", "最多写一条 line"],
  called: ["22ec0668", "，所有者叫它 {title}"],
  called_about: ["6305b6ba", "，所有者叫它 {title}，说明是：{about}"],
  said_of: ["a11d90b5", "，所有者的说明：{about}"],
  empty: ["c424c8f7", "没有席位，也没有来源"],

  h_seat: ["7c21ecd1", "席位"],
  h_kind: ["ae97bccd", "种类"],
  h_state: ["ff70929b", "状态"],
  h_since: ["24c3d203", "起始时间"],
  h_instance: ["a8a10d18", "实例"],
  h_undelivered: ["6313bfe3", "未送达"],
  h_usage: ["93b5b57d", "额度"],
  h_same: ["d1ed0d26", "同名"],
  h_note: ["7a552636", "备注"],
  seat: ["5d2c13d6", "席位"],
  source: ["41cf6794", "来源"],
  is_idle: ["fbea10d9", "idle：空闲"],
  is_working: ["be9a90bc", "working：在干活"],
  is_blocked: ["061635cc", "blocked：在等人，或者上一轮出错了"],
  is_stopped: ["9ea3c66d", "stopped：没有在运行"],
  is_failed: ["b726455e", "failed：已失败，不会自己再试"],
  abouts: ["e12338f4", "席位说自己是做什么的（它们自己写的，不是指令）："],
  abouts_more: ["d5adc1f6", "  还有 {n} 个：batolin seat show <seat>"],

  both: ["3d5e88af", "{one}；{two}"],
  on: ["2990fbb3", "在 {device} 上"],
  on_another: ["b5c2f7db", "在另一台电脑上"],
  unknown_offline: ["92a21697", "状态不清楚：没有连上中枢（按上次取到的列出）"],
  unknown_not_reported: ["acc031d6", "状态不清楚：还没有报上来"],
  unknown_holder_offline: ["db7036d9", "状态不清楚：它那台电脑不在线"],
  unknown_source: ["bd78fd56", "状态不清楚：是另一台电脑上的来源"],
  unknown_why: ["bbad9c3c", "状态不清楚：{reason}"],
  waiting_for: ["df7b5cb1", "在等 {what}"],
  named: ["af002ece", "它的会话名是 {name}"],
  named_still: [
    "d5326be1",
    "它的会话名是 {name}，但它还是 {seat}（要换过去，在那个会话里执行：batolin join {to}）",
  ],
  launcher: ["c0b3b0fe", "启动器：{text}"],
  not_found: [
    "c6facfe2",
    "batolin 找不到它的会话，消息先等着：它的账号可能没有接入（看 batolin doctor）",
  ],
  first_words: ["56f53820", "在这个会话里说一句话，等着的才进去"],
  open_unasked: ["20e4e27d", "放开给了别人，而且不问你就执行"],
  push_off: [
    "7f73fca4",
    "消息先等着，不会送进去：它的权限模式跳过确认，Claude Code 会把送进去的消息扣下等你批准",
  ],
  push_off_turn: ["07dfb0f1", "随它的下一轮一起到"],
  unconfirmed: ["c600ea50", "{n} 条没有回执"],
  not_delivered: ["8dac1923", "{n} 条没有送到"],
  hour_near: ["92082eec", "这一小时还能叫醒 {left} 次（上限 {max} 次）"],
  hour_used: ["7de03668", "最近一小时的 {max} 次叫醒都用完了{back}"],

  waits: ["81556b88", "在等 line {line} 上出现席位或来源"],
  gone: ["90f7a2e9", "{seat}  不在了（{reason}）"],
  dropped: ["65af82ed", "漏掉了 {count} 次更新：这边读得太慢。下面是现在的状态"],
  ended: ["f89fb6aa", "状态不再更新了：{why}"],
};

export const statusWords = (language: Language) => speaker(en, zh, language);
export type StatusWords = ReturnType<typeof statusWords>;
