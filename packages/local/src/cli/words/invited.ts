// What whoever is invited to a line reads: asked right after their computer joined (device join),
// and once they have accepted (invite accept). The page they confirm is in confirm-page.ts.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  not_read:
    "this computer has joined. Whether you are invited to a line could not be read just now: batolin invite ls",
  nobody_to_ask:
    "{who} invites you to the line {line}, until {time}. Not accepted here, as nobody is there to ask: batolin invite accept {line}, in a terminal",
  one: "You are invited to a line. It is not accepted unless you say so.",
  several:
    "You are invited to {count} lines. Each is asked about by itself; nothing is accepted unless you say so.",
  accept: "Accept this invitation? Your passphrase of just now confirms it.",
  left: "not accepted; the invitation is still there until {time}: batolin invite accept {line}, or batolin invite decline {line}",
  interrupted: "not accepted: batolin invite accept {line}, or batolin invite decline {line}",
  not_accepted: "not accepted ({why}); nothing was changed",
  again: "this computer has joined all the same; to try again: batolin invite accept {line}",
  none: "there is no invitation to {line} for you: batolin invite ls shows those there are",
  rules_changed:
    "not accepted: the rules of {line} changed since {who} invited you, and what they chose does not fit them any more. Ask them to invite you again",
  gone: "not accepted: that invitation to {line} is not there any more. batolin invite ls shows what there is",
  joined: "you take part in the line {line}, with this computer.",
  takes_part:
    "you take part in {line}, with this computer. A session joins it with a name that begins with {prefix}: batolin join {line}:{prefix}<name>",
  to_start: "For batolin to start one itself: btl seat add {line}:{prefix}<name>",
  not_here:
    "you take part in the line {line}, but this computer does not yet: it has a line {line} of its own. To have it take part, with the seats on it: batolin device lines add {line}. {user} then sees them, by name and state. What is on it: batolin line show {line}",
  later_not:
    "when this computer takes part, these seats do not go along, as their names do not begin with {prefix}: {names}. They are no seats here either from then on: their sessions go on without one, and messages that wait for them are DROPPED. To keep those, have them dealt with first (batolin queue {line}:<seat>)",
} as const;

export const zh: Chinese<typeof en> = {
  not_read: [
    "0c38d0a4",
    "这台电脑已经加入。有没有人邀请你参加 line，刚才没读到，用 batolin invite ls 看",
  ],
  nobody_to_ask: [
    "e6b722c1",
    "{who} 邀请你参加 line {line}，{time} 之前有效。这里没有人可问，所以没有接受。在终端里执行：batolin invite accept {line}",
  ],
  one: ["fbef3de8", "有人邀请你参加一条 line。你不说接受，就不会接受。"],
  several: ["ac9d2611", "有人邀请你参加 {count} 条 line，会逐条问你。你不说接受，就不会接受。"],
  accept: ["61dd42de", "接受这份邀请吗？用你刚才定的口令来确认。"],
  left: [
    "d40b2504",
    "没有接受，邀请还在，{time} 之前有效。接受用 batolin invite accept {line}，谢绝用 batolin invite decline {line}",
  ],
  interrupted: [
    "65669073",
    "没有接受。接受用 batolin invite accept {line}，谢绝用 batolin invite decline {line}",
  ],
  not_accepted: ["90c97e33", "没有接受（{why}）。什么都没有变"],
  again: ["b67b9a8a", "不过这台电脑已经加入了。要再试一次：batolin invite accept {line}"],
  none: ["d27413ee", "line {line} 没有给你的邀请。有哪些，用 batolin invite ls 看"],
  rules_changed: [
    "7c15267a",
    "没有接受：{who} 邀请你之后，line {line} 的规则变了，当时选的已经不适用。请对方再邀请你一次",
  ],
  gone: ["029216b9", "没有接受：line {line} 的那份邀请已经不在了。有哪些，用 batolin invite ls 看"],
  joined: ["5d875823", "你参加了 line {line}，这台电脑也参加了。"],
  takes_part: [
    "b9e88283",
    "你参加了 line {line}，这台电脑也参加了。会话加入时，名字要以 {prefix} 开头：batolin join {line}:{prefix}<name>",
  ],
  to_start: ["8a416415", "要让 batolin 自己启动一个会话：btl seat add {line}:{prefix}<name>"],
  not_here: [
    "9c5a4737",
    "你参加了 line {line}，但这台电脑还没有：它有一条自己的 line {line}。要让它带着上面的席位参加：batolin device lines add {line}，之后 {user} 看得到这些席位的名字和状态。先看上面有什么：batolin line show {line}",
  ],
  later_not: [
    "add57662",
    "以后让这台电脑参加时，这些席位不会一起参加，因为名字不以 {prefix} 开头：{names}。从那时起，它们在这里也不再是席位，会话照常，等着它们的消息会丢掉。不想丢的，先处理完再参加（看有什么：batolin queue {line}:<席位>）",
  ],
};

export const invitedWords = (language: Language) => speaker(en, zh, language);
