// The words of `batolin invite admit` and of its page to confirm (admit-page.ts): who is let in, on
// which computer, and what they can reach. Reviewed in both languages, as every page a person
// confirms (decision 0054, 3).

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  title: "Let {name} in?",
  account:
    "{name} gets an account on your hub, and takes part in {line} with the computer {device}",
  opens: "Their {desk} and your {seats} can write to each other, and wake each other",
  opens_quiet:
    "Their {desk} and your {seats} can write to each other without waking a session: messages come with its next turn",
  note: "What they write wakes the sessions of {seats}, which uses your usage. The sessions may do what it says: read files, run commands, whatever they can do on that computer",
  note_quiet:
    "The sessions of {seats} may do what they write: read files, run commands, whatever they can do on that computer",
  not_theirs: "They see none of your other seats and lines, and can confirm nothing in your name",
  by_session: "The session {session} asked for this invitation",
  others:
    "{n} computers were asking with this invitation when you opened this. It may have been passed on. Let in only the one whose check code {name} can read to you",
  other: "{device}, from {address}, check code {code}",
  compare:
    "Have {name} read you the check code on their page, in person or by phone, and compare it with this one, all of it: {code}. Do not read yours out first",
  same: "The same, and it is them",
  not_same: "It is not the same, or I have not asked yet",
  change: "Change whom they can write to",
  waiting: "{name} on {line}: {device}, from {address}, check code {code}",

  left: "Not let in. If you have not asked yet, ask and run this again. If it is not them: batolin invite cancel {name}",
  done: "{name} is in. Their {desk} and {seats} can write to each other as soon as it is there",
  failed:
    "{name} was not let in: {reason}. They are still waiting, with the same check code: run this again",
  bad_as: '--as takes the name of an account: 1 to 32 of a-z, 0-9, ".", "_", "-"',
  one_name: "takes the name of whom you invited, or nothing",
  not_terminal:
    "not in a terminal: letting somebody in is comparing their check code, which a person does",
  none: "nobody is asking to join with an invitation",
  none_named: "{name} is not asking to join: batolin invite ls",
  gone: "that computer is no longer waiting: run this again",
  which: "Which computer do you want to let in?",
} as const;

export const zh: Chinese<typeof en> = {
  title: ["26bb4a7e", "让 {name} 进来？"],
  account: ["6ec07934", "{name} 会在你的中枢上有一个账号，用电脑 {device} 参加 {line}"],
  opens: ["1ec90906", "TA 的 {desk} 和你的 {seats} 能互发消息，互相叫醒"],
  opens_quiet: [
    "7b57e59f",
    "TA 的 {desk} 和你的 {seats} 能互发消息，不叫醒会话：消息等会话下一轮时送到",
  ],
  note: [
    "4dac0cac",
    "TA 写来的话会叫醒 {seats} 的会话，花你的额度。会话可能照着做：读文件、执行命令，它在那台电脑上能做的都算",
  ],
  note_quiet: [
    "2598e4a1",
    "TA 写来的话，{seats} 的会话可能照着做：读文件、执行命令，它在那台电脑上能做的都算",
  ],
  not_theirs: ["10e70127", "TA 看不到你别的席位和别的 line，不能替你确认任何事"],
  by_session: ["75a01396", "这份邀请是会话 {session} 要的"],
  others: [
    "aa49451d",
    "你打开这一页时，有 {n} 台电脑在用这份邀请申请。邀请可能转给了别人。只放行 {name} 念得出核对码的那一台",
  ],
  other: ["3a98626f", "{device}，来自 {address}，核对码 {code}"],
  compare: [
    "b7a09c1b",
    "当面或打电话，请 {name} 把页上的核对码念给你，和这个一位一位对：{code}。别先念给 TA 听",
  ],
  same: ["4490929e", "一样，是 TA 本人"],
  not_same: ["016104b4", "不一样，或者我还没有问"],
  change: ["4229f318", "改一改 TA 能和谁通"],
  waiting: ["7180c4c7", "{name}（{line}）：{device}，来自 {address}，核对码 {code}"],

  left: [
    "b0d469a7",
    "没有放行。还没问的，问过再执行一次；不是 TA 的，执行 batolin invite cancel {name}",
  ],
  done: ["c3077380", "{name} 进来了。TA 的 {desk} 一上来就能和 {seats} 互发"],
  failed: ["f130dd36", "没有放行成：{reason}。{name} 还在等，核对码不变，再执行一次就行"],
  bad_as: ["cad1f54f", '--as 后面写账号名：1 到 32 个字符，只用 a-z、0-9、"."、"_"、"-"'],
  one_name: ["cf6e31c5", "写你邀请的那个人的名字，或者什么都不写"],
  not_terminal: ["9da8802e", "不在终端里：放行要由人来比对核对码"],
  none: ["7de776fa", "没有人在用邀请申请加入"],
  none_named: ["bc636dc1", "{name} 没有在申请加入：batolin invite ls"],
  gone: ["c9a0d6f4", "那台电脑已经不在等了。再执行一次这条命令"],
  which: ["a39a3ab8", "放行哪台电脑？"],
};

export const admitWords = (language: Language) => speaker(en, zh, language);
