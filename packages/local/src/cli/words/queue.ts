// The words of `batolin queue` and `batolin queue drop` (#951). `is_…`: what a word of the table means,
// said in Chinese only. What is taken out does not come back by itself: which, and that some
// senders do not hear of it, is told as fully in both languages.

import { type Chinese, type English, type Language, speaker } from "./catalogue.ts";

export const en = {
  one_seat: "give one seat",
  two_lines: "{named} is given, and --line {line}",
  target_form: "give [<line>:]<name>: a line name, one colon, then the seat's name",
  no_seat: "there is no seat {name} on line {line}",
  no_seat_see:
    "there is no seat {name} on line {line}: batolin status {line} shows those there are",
  no_seat_but: "there is no seat {name} on line {line}; there is one on {lines}: {commands}",
  or: "{one}, or {two}",
  seat_away: "seat {name} is on another computer: run this there",
  seat_away_on: "seat {name} is on another computer ({device}): run this there",

  empty: "no messages",
  h_stage: "STAGE",
  h_mode: "MODE",
  h_from: "FROM",
  h_subject: "SUBJECT",
  h_time: "TIME",
  from_seat: "seat {name}",
  from_source: "source {name}",
  from_person: "person {name}",
  from_you: "you",
  is_queued: "queued: waiting to go to the session",
  is_hold: "hold: kept until the session takes it itself",
  is_handed: "handed: given to the session, not finished with yet",
  is_unconfirmed: "unconfirmed: given to the session, and whether it got there is not known",
  is_failed: "failed: could not be put into the session, not tried again",
  is_turn: "turn: starts a turn once the seat is free",
  is_passive: "passive: goes along with the next turn",

  limited_sender: {
    one: "{n} message waits because of a limit: {sender} has woken {seat} {max} times within the hour ({limit})",
    other:
      "{n} messages wait because of a limit: {sender} has woken {seat} {max} times within the hour ({limit})",
  },
  limited_you: {
    one: "{n} message waits because of a limit: you have woken {seat} {max} times within the hour ({limit})",
    other:
      "{n} messages wait because of a limit: you have woken {seat} {max} times within the hour ({limit})",
  },
  limited_seat: {
    one: "{n} message waits because of a limit: {seat} has been woken {max} times within the hour ({limit})",
    other:
      "{n} messages wait because of a limit: {seat} has been woken {max} times within the hour ({limit})",
  },
  limited_line: {
    one: "{n} message waits because of a limit: the seats of this line here have been woken {max} times within 24 hours ({limit})",
    other:
      "{n} messages wait because of a limit: the seats of this line here have been woken {max} times within 24 hours ({limit})",
  },
  limited_outside: {
    one: "{n} message waits because of a limit: sources outside have woken the seats of this line here {max} times within 24 hours ({limit})",
    other:
      "{n} messages wait because of a limit: sources outside have woken the seats of this line here {max} times within 24 hours ({limit})",
  },
  limited_to_none: {
    one: "{n} message does not wake {seat}: the rules set {limit} to 0. It goes in with the seat's next turn",
    other:
      "{n} messages do not wake {seat}: the rules set {limit} to 0. They go in with the seat's next turn",
  },
  next_from: "{text}; the next goes in from {time}",
  waits_opening: "the session has just been opened: it goes in a moment",
  waits_first_words:
    "nobody has written in the session since it was opened: it goes in with the first thing written there",

  which: "give the seat, then the ids of the messages (batolin queue <seat> shows them), or --all",
  not_both: "give ids or --all, not both",
  operators: "a session takes nothing out of a queue: run batolin queue drop in your own terminal",
  needs_yes: "queue drop needs --yes when not run in a terminal",
  not_there: "{id} is not in the queue of {seat}",
  many: "{id} is more than one message: give more of its id",
  nothing: "nothing in the queue of {seat} can be taken out",
  going: {
    one: "{n} message is not to go to {seat} any more:",
    other: "{n} messages are not to go to {seat} any more:",
  },
  ago: "{time} ago",
  row: "  {id}  {ago}  {from}  {text}",
  sure: "Take them out?",
  unchanged: "nothing changed",
  done: "taken out: {n}",
  told: "the senders are told",
  not_told: "{sender} is on another computer and is not told",
  is_in: "{id} is in the session already: it cannot be taken out",
  may_be_in:
    "{id} was given to the session, and whether it got there is not known: it cannot be taken out",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  one_seat: ["2955b270", "写一个席位"],
  two_lines: ["a501eec6", "写了 {named}，又写了 --line {line}"],
  target_form: ["b7f8a916", "写成 [<line>:]<name>：line 的名字、一个冒号，再是席位的名字"],
  no_seat: ["ef98ae65", "line {line} 上没有席位 {name}"],
  no_seat_see: ["683e1924", "line {line} 上没有席位 {name}。有哪些，看 batolin status {line}"],
  no_seat_but: ["eed2b830", "line {line} 上没有席位 {name}，{lines} 上有：{commands}"],
  or: ["039b6043", "{one}，或者 {two}"],
  seat_away: ["447ebff6", "席位 {name} 在别的电脑上：到那台上执行"],
  seat_away_on: ["25abfa5b", "席位 {name} 在别的电脑上（{device}）：到那台上执行"],

  empty: ["2173696b", "没有消息"],
  h_stage: ["af90e3e0", "阶段"],
  h_mode: ["ac6c84ed", "方式"],
  h_from: ["f4383c66", "发件方"],
  h_subject: ["5995c807", "主题"],
  h_time: ["5888675d", "时间"],
  from_seat: ["f719db9b", "席位 {name}"],
  from_source: ["400615d8", "来源 {name}"],
  from_person: ["280761a1", "{name}（人）"],
  from_you: ["bb0347a4", "你"],
  is_queued: ["e1948a29", "queued：排着队，还没交给会话"],
  is_hold: ["817c8702", "hold：留着，等会话自己来取"],
  is_handed: ["0dde3481", "handed：交给会话了，还没处理完"],
  is_unconfirmed: ["660b8526", "unconfirmed：交给过会话，到没到不知道"],
  is_failed: ["34b9de5f", "failed：没能送进会话，不再试了"],
  is_turn: ["3ec6ee4d", "turn：席位一空下来就为它开一轮"],
  is_passive: ["57b0b457", "passive：随下一轮一起带上"],

  limited_sender: [
    "f600aff3",
    "有 {n} 条在等次数：{sender} 这一小时里已经叫醒 {seat} {max} 次（{limit}）",
  ],
  limited_you: ["61922c1a", "有 {n} 条在等次数：你这一小时里已经叫醒 {seat} {max} 次（{limit}）"],
  limited_seat: ["f5755b9e", "有 {n} 条在等次数：{seat} 这一小时里已经被叫醒 {max} 次（{limit}）"],
  limited_line: [
    "4f72ad62",
    "有 {n} 条在等次数：这条 line 在这台电脑上的席位，24 小时里已经被叫醒 {max} 次（{limit}）",
  ],
  limited_outside: [
    "6e9c4169",
    "有 {n} 条在等次数：外面的来源 24 小时里已经叫醒这条 line 在这台电脑上的席位 {max} 次（{limit}）",
  ],
  limited_to_none: [
    "1218cc0e",
    "有 {n} 条不会叫醒 {seat}：规则里 {limit} 是 0。它们随席位的下一轮一起带上",
  ],
  next_from: ["68b88d6d", "{text}，{time} 起送下一条"],
  waits_opening: ["7eeeea46", "会话刚打开，马上就送"],
  waits_first_words: ["4999a0a9", "会话打开以后还没有人说过话，跟第一句话一起进去"],

  which: ["a1aadefb", "先写席位，再写消息的 id（看 batolin queue <seat>），或者写 --all"],
  not_both: ["7612b113", "写 id 或者 --all，不要都写"],
  operators: ["cf095f47", "会话不能从队列里去掉消息：在你自己的终端里执行 batolin queue drop"],
  needs_yes: ["ff339c65", "不在终端里执行时，queue drop 要带 --yes"],
  not_there: ["7d48dc11", "{id} 不在 {seat} 的队列里"],
  many: ["264370fd", "{id} 对得上不止一条消息：把 id 写长一点"],
  nothing: ["e9eac5d4", "{seat} 的队列里没有能去掉的"],
  going: ["8d1d742d", "这 {n} 条不再送给 {seat}："],
  ago: ["6401900b", "{time}前"],
  row: ["d6d5933d", "  {id}  {ago}  {from}  {text}"],
  sure: ["49c90a1e", "去掉吗？"],
  unchanged: ["6726a7a7", "什么都没有变"],
  done: ["b66a2884", "去掉了 {n} 条"],
  told: ["d480d7f7", "已告诉发件方"],
  not_told: ["be577222", "{sender} 在别的电脑上，不会知道"],
  is_in: ["1ebf1ed0", "{id} 已经交给会话了，去不掉"],
  may_be_in: ["b9bc3b73", "{id} 交给过会话，到没到不知道，去不掉"],
};

export const queueWords = (language: Language) => speaker(en, zh, language);
export type QueueWords = ReturnType<typeof queueWords>;
