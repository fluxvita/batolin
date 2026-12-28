// What is left once a person takes part in another's line: a session of theirs is to join, which is
// done in a conversation, not in the terminal (#1114). Said on both sides, in the same words.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  no_seat_yet:
    "{user} takes part, with no seat yet: a session of theirs is still to join, under a name that begins with {prefix}",
  no_seat_there:
    "They have no seat there yet. In a new session of Claude Code on their computer, they tell it: join batolin's line {line} as {prefix}desk",
  check_first:
    "You take part in the line {line}, with this computer. First tell {user} this computer's check code, in person or by phone: {code}. Once they have checked it, open a new session of Claude Code and tell it: join batolin's line {line} as {prefix}desk",
  check_first_any:
    "You take part in the line {line}, with this computer. First tell {user} this computer's check code, in person or by phone: {code}. Once they have checked it, open a new session and tell it: join batolin's line {line} as {prefix}desk",
  one_left:
    "You take part in the line {line}, with this computer. One step is left, in a conversation and not in the terminal: open a new session of Claude Code and tell it: join batolin's line {line} as {prefix}desk (any name that begins with {prefix})",
  one_left_any:
    "You take part in the line {line}, with this computer. One step is left, in a conversation and not in the terminal: open a new session and tell it: join batolin's line {line} as {prefix}desk (any name that begins with {prefix})",
  once_checked:
    "Once {user} has checked this computer, open a new session of Claude Code and tell it: join batolin's line {line} as {prefix}<name>",
  once_checked_any:
    "Once {user} has checked this computer, open a new session and tell it: join batolin's line {line} as {prefix}<name>",
  not_on_line:
    "This computer does not take part in the line {line}. If you were invited: batolin invite ls",
  in_conversation:
    'This is done in a conversation, not in the terminal: tell a session of Claude Code "join batolin\'s line {line} as {name}", or type /rename {line}:{name} in it',
  in_conversation_any:
    'This is done in a conversation, not in the terminal: tell a session "join batolin\'s line {line} as {name}"',
} as const;

export const zh: Chinese<typeof en> = {
  no_seat_yet: [
    "3157acfc",
    "{user} 已经参加，还没有席位：要等 TA 让一个会话加入，名字以 {prefix} 开头",
  ],
  no_seat_there: [
    "15b049d2",
    "对方还没有席位。TA 要在自己的 Claude Code 里开一个新会话，对它说：加入 batolin 的 {line} 这条 line，当 {prefix}desk",
  ],
  check_first: [
    "0887aefe",
    "你参加了 line {line}，这台电脑也参加了。先把这台电脑的核对码当面或打电话报给 {user}：{code}。TA 核对完，再开一个新的 Claude Code 会话，对它说：加入 batolin 的 {line} 这条 line，当 {prefix}desk",
  ],
  check_first_any: [
    "688a3d64",
    "你参加了 line {line}，这台电脑也参加了。先把这台电脑的核对码当面或打电话报给 {user}：{code}。TA 核对完，再开一个新的会话，对它说：加入 batolin 的 {line} 这条 line，当 {prefix}desk",
  ],
  one_left: [
    "87387cd6",
    "你参加了 line {line}，这台电脑也参加了。还差一步，在对话里做，不是在终端里：开一个新的 Claude Code 会话，对它说：加入 batolin 的 {line} 这条 line，当 {prefix}desk（名字以 {prefix} 开头就行）",
  ],
  one_left_any: [
    "6acbbbbf",
    "你参加了 line {line}，这台电脑也参加了。还差一步，在对话里做，不是在终端里：开一个新的会话，对它说：加入 batolin 的 {line} 这条 line，当 {prefix}desk（名字以 {prefix} 开头就行）",
  ],
  once_checked: [
    "6d599219",
    "等 {user} 核对完这台电脑，开一个新的 Claude Code 会话，对它说：加入 batolin 的 {line} 这条 line，当 {prefix}<名字>",
  ],
  once_checked_any: [
    "36f04a33",
    "等 {user} 核对完这台电脑，开一个新的会话，对它说：加入 batolin 的 {line} 这条 line，当 {prefix}<名字>",
  ],
  not_on_line: ["024f653c", "这台电脑没有参加 line {line}。有邀请的话：batolin invite ls"],
  in_conversation: [
    "f73692b4",
    "这一步在对话里做，不是在终端里：在 Claude Code 的会话里说「加入 batolin 的 {line} 这条 line，当 {name}」，或者在对话框里输入 /rename {line}:{name}",
  ],
  in_conversation_any: [
    "c2cdf099",
    "这一步在对话里做，不是在终端里：在会话里说「加入 batolin 的 {line} 这条 line，当 {name}」",
  ],
};

export const nextWords = (language: Language) => speaker(en, zh, language);
