// The words of what status says of messages the person wrote that did not get there (#993).

import { type Chinese, type English, type Language, speaker } from "./catalogue.ts";

export const en = {
  head: {
    one: "In the last 24 hours, {n} message you wrote did not get there:",
    other: "In the last 24 hours, {n} messages you wrote did not get there:",
  },
  row: "  written {time} ago to {seat}: {text}: {why}",
  row_only: "  written {time} ago to {seat}: {text}",
  seat_gone: "the seat is no more",
  too_long: "it waited too long",
  not_allowed: "the line's rules do not allow it any more",
  left: "this computer left the line before it was sent",
  refused: "the hub, or the other computer, did not take it",
  more: "  and {n} more: batolin log",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  head: ["96987c00", "最近 24 小时里，你写的 {n} 条消息没有送到："],
  row: ["e11c4c2d", "  你 {time}前写给 {seat} 的：{text}：{why}"],
  row_only: ["4016be15", "  你 {time}前写给 {seat} 的：{text}"],
  seat_gone: ["ce4ca8af", "那个席位没有了"],
  too_long: ["b7cd7f57", "等得太久，过期了"],
  not_allowed: ["c4c34f16", "line 的规则不再允许"],
  left: ["9e93ec96", "还没发出去，这台电脑就退出了那条 line"],
  refused: ["925de9b2", "中枢或者对方的电脑没有收"],
  more: ["ea0cec82", "  还有 {n} 条：batolin log"],
};

export const notDeliveredWords = (language: Language) => speaker(en, zh, language);
