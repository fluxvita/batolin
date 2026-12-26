// What a person reads when they open again a session that is named for a seat and is not that seat
// (4.13, #866): Claude Code shows it under the conversation, with `SessionStart:resume says: ` before
// it. Every value is of a fixed syntax: a line, a seat, a date, a number.

import type { Language } from "../language.ts";
import { type Chinese, type English, speaker } from "./catalogue.ts";

export const en = {
  named:
    "batolin: this session is named {seat}, but it is no seat now, so it gets no messages and can send none. {why} {how} If not, tell it so, and this is not said again.",
  on: " on {date}",
  left: "It left the seat{on}; the seat is still there.",
  left_waiting: {
    one: "It left the seat{on}; the seat is still there, and {n} message waits for it.",
    other: "It left the seat{on}; the seat is still there, and {n} messages wait for it.",
  },
  left_held: "It left the seat{on}, and another session is that seat now.",
  removed: "The seat was removed{on}.",
  removed_held: "The seat was removed{on}, and another session is that seat now.",
  given: "Another session was given the seat{on}.",
  given_free: "Another session had the seat, and it is free now.",
  take_again: "To take it again, tell the session: {join}",
  make_anew:
    "To make it anew, tell the session: {join} The messages that waited for it do not come back.",
  wait_for: "To have it wait for the seat, tell it: {join}",
  join: "Join batolin's line {line} as {name}.",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  named: [
    "1a813e45",
    "batolin：这个会话叫 {seat}，但它现在不是席位，收不到消息，也发不出。{why}{how}不用的话，对它说「不用」，以后就不再说。",
  ],
  on: ["e8a6241b", "在 {date}"],
  left: ["a0b9b03e", "它{on}离开了，席位还在。"],
  left_waiting: ["bb7a700e", "它{on}离开了，席位还在，有 {n} 条消息在等。"],
  left_held: ["96b711ec", "它{on}离开了，席位现在是别的会话的。"],
  removed: ["2097c1e3", "席位{on}删掉了。"],
  removed_held: ["fc8e24a0", "席位{on}删掉了，现在这个席位是别的会话的。"],
  given: ["0ae422dd", "席位{on}给了别的会话。"],
  given_free: ["ec30dc3e", "席位给过别的会话，现在空着。"],
  take_again: ["cfb33ca7", "要坐回去，对它说：{join}"],
  make_anew: ["b7b656e6", "要重新建一个，对它说：{join}以前排队的消息不会回来。"],
  wait_for: ["63e06223", "要它等着接，对它说：{join}"],
  join: ["dc6f46d2", "加入 batolin 的 {line} 这条 line，当 {name}。"],
};

export const wasSeatWords = (language: Language) => speaker(en, zh, language);
