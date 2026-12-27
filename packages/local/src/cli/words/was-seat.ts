// What a person reads when they open again a session that is named for a seat and is not that seat
// (4.13, #866): Claude Code shows it under the conversation, with `SessionStart:resume says: ` before
// it. It stays in the conversation once a message is sent there (research/claude-code-probes §17), and
// is read again when it holds no more: so it says when it was said, and never "now". Every value is of a fixed syntax: a line, a seat, a date, a number.

import type { Language } from "../language.ts";
import { type Chinese, type English, speaker } from "./catalogue.ts";

export const en = {
  named:
    "batolin, {when}: this session is named {seat}, but it is no seat, so it gets no messages and can send none. {why} {how} If not, tell it so, and later openings do not say this again.",
  // Antigravity's window, which shows what the session is told: this first, for the person (4.11).
  in_window:
    "batolin, {when}: this session is named {seat}, but it is no seat. {why} The session gets no messages and can send none.",
  on: " on {date}",
  left: "It left the seat{on}; the seat is still there.",
  left_waiting: {
    one: "It left the seat{on}; the seat is still there, and {n} message waits for it.",
    other: "It left the seat{on}; the seat is still there, and {n} messages wait for it.",
  },
  left_held: "It left the seat{on}, and another session is that seat.",
  removed: "The seat was removed{on}.",
  removed_held: "The seat was removed{on}, and another session is that seat.",
  given: "Another session was given the seat{on}.",
  given_free: "Another session had the seat, and the seat is free.",
  take_again: "To take it again, tell the session: {join}",
  make_anew:
    "To make it anew, tell the session: {join} The messages that waited for it do not come back.",
  wait_for: "To have it wait for the seat, tell it: {join}",
  join: "Join batolin's line {line} as {name}.",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  named: [
    "6e79f37c",
    "batolin（{when}）：这个会话叫 {seat}，但它不是席位，收不到消息，也发不出。{why}{how}不用的话，对它说「不用」，以后再打开就不再说。",
  ],
  in_window: [
    "9dc8a106",
    "batolin（{when}）：这个会话叫 {seat}，但它不是席位。{why}这个会话收不到消息，也发不出。",
  ],
  on: ["e8a6241b", "在 {date}"],
  left: ["a0b9b03e", "它{on}离开了，席位还在。"],
  left_waiting: ["bb7a700e", "它{on}离开了，席位还在，有 {n} 条消息在等。"],
  left_held: ["a2aa28a6", "它{on}离开了，席位是别的会话的。"],
  removed: ["2097c1e3", "席位{on}删掉了。"],
  removed_held: ["51c4aa55", "席位{on}删掉了，这个席位是别的会话的。"],
  given: ["0ae422dd", "席位{on}给了别的会话。"],
  given_free: ["bf0872b0", "席位给过别的会话，席位空着。"],
  take_again: ["cfb33ca7", "要坐回去，对它说：{join}"],
  make_anew: ["b7b656e6", "要重新建一个，对它说：{join}以前排队的消息不会回来。"],
  wait_for: ["63e06223", "要它等着接，对它说：{join}"],
  join: ["dc6f46d2", "加入 batolin 的 {line} 这条 line，当 {name}。"],
};

export const wasSeatWords = (language: Language) => speaker(en, zh, language);
