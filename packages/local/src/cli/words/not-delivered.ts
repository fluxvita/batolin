// The words of what status says of messages the person wrote that did not get there (#993).

import { type Chinese, type English, type Language, speaker } from "./catalogue.ts";

export const en = {
  head: {
    one: "{n} message you wrote did not get there (last 24 hours):",
    other: "{n} messages you wrote did not get there (last 24 hours):",
  },
  row: "  to {seat}, {time} ago: {text}: {why}",
  row_only: "  to {seat}, {time} ago: {text}",
  seat_gone: "the seat is no more",
  too_long: "it waited too long",
  not_allowed: "the line's rules do not allow it any more",
  left: "this computer left the line before it was sent",
  refused: "the hub did not take it",
  more: "  and {n} more: batolin log",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  head: ["a9ae8724", "你写的 {n} 条消息没有送到（最近 24 小时）："],
  row: ["3455a998", "  给 {seat}，{time}前：{text}：{why}"],
  row_only: ["7c7afa30", "  给 {seat}，{time}前：{text}"],
  seat_gone: ["ce4ca8af", "那个席位没有了"],
  too_long: ["b7cd7f57", "等得太久，过期了"],
  not_allowed: ["c4c34f16", "line 的规则不再允许"],
  left: ["9e93ec96", "还没发出去，这台电脑就退出了那条 line"],
  refused: ["3ea6c3ec", "中枢没有收"],
  more: ["ea0cec82", "  还有 {n} 条：batolin log"],
};

export const notDeliveredWords = (language: Language) => speaker(en, zh, language);
