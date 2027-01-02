// The page on which a person decides what is left to them once batolin is set up (4.13 "装好以后的
// 一页", decision record 0067), and the same in their terminal. A session had it opened and chose the
// helper's name and directory: what it wrote is shown as somebody else's.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  title: "batolin is set up. One thing is for you to decide",
  who: "A session asked for this page: {session}, in {directory}. It chose the name and the directory below. Nothing is done unless you say so here",
  helper: "Have a helper: {name}",
  what: "A second Claude Code session. batolin starts it when there is a message for it, and not before",
  where:
    "It works in {directory}, takes part in {line}, and uses your account {account} and its quota",
  unasked:
    "It runs batolin's commands without asking you, so it can write to the other sessions on {line} and set them to work. Before it runs any other command or changes a file, it stops and waits for you",
  others:
    "{line} has other people on it, or is somebody else's. They may be able to wake the helper too, which uses your quota",
  others_unknown:
    "batolin does not know yet whether {line} has other people on it. If it does, they may be able to wake the helper too, which uses your quota",
  trust:
    "batolin cannot tell whether Claude Code trusts that directory. If the helper does not start, open Claude Code there once and choose to trust it",
  undo: "To take it away again: btl seat rm {seat}",
  answer_yes: "Turn on what is ticked",
  answer_no: "None of it",
  then_no:
    "If you choose none of it, or take the tick away, sessions cannot open this page for it again",
  title_added: "The helper is ready",
  added: "{name} starts when the first message comes. Go back to the session that asked",
  title_declined: "No helper",
  declined: "Nothing was changed. To have one later, in your own terminal: {command}",
  failed: "The helper could not be set up, and nothing was changed. You can try again",
  changed: "Something changed while this page was open. Please read it again",
  title_expired: "This page is no longer good",
  expired: "Nobody answered in time, and nothing was changed. That session can ask again",
  // In a terminal only.
  which: "Which session's request?",
  then_n: "If you answer n, sessions cannot ask you for it again",
  question: "Have this helper? Type y or n: ",
  unanswered: "Not answered, and nothing was changed. You can run this again until {time}",
  none: "No session has asked for anything in the last {n} minutes. To have a helper: {command}",
  answered: "This was answered already",
} as const;

export const zh: Chinese<typeof en> = {
  title: ["cc36e8bc", "batolin 装好了，还有一件事由你定"],
  who: [
    "0ddce7e6",
    "这一页是一个会话请你看的：{session}，在 {directory}。下面的名字和目录是它填的。你点了才会做",
  ],
  helper: ["a260cece", "配一个帮手：{name}"],
  what: ["e14e9a14", "它是另一个 Claude Code 会话。有消息找它，batolin 才启动它，平时不开"],
  where: [
    "6b6e8dab",
    "它在 {directory} 里干活，参加 {line} 这条 line，用你的账号 {account}，花的是这个账号的额度",
  ],
  unasked: [
    "29700878",
    "它执行 batolin 的命令不会问你，所以能给 {line} 上的别的会话发消息、派活。执行别的命令、改文件之前，它会停下来等你",
  ],
  others: [
    "5cc2ebc0",
    "{line} 上还有别人，或者这条 line 是别人的。他们也可能把帮手叫起来，花的是你的额度",
  ],
  others_unknown: [
    "7c63c666",
    "batolin 还不知道 {line} 上有没有别人。有的话，他们也可能把帮手叫起来，花的是你的额度",
  ],
  trust: [
    "4cf49468",
    "batolin 看不出 Claude Code 信不信任这个目录。帮手要是起不来，先在那里开一次 Claude Code，选信任",
  ],
  undo: ["5a5a4bec", "不想要了：btl seat rm {seat}"],
  answer_yes: ["b72fa442", "打开勾上的"],
  answer_no: ["0c5d5de7", "都不要"],
  then_no: ["f6c2eee2", "点了「都不要」或者去掉了勾，会话就不能再为它打开这一页"],
  title_added: ["d007fbb8", "帮手配好了"],
  added: ["17ba3b13", "第一条消息来的时候，{name} 就会启动。回到刚才那个会话就行"],
  title_declined: ["0e61def9", "没有配帮手"],
  declined: ["a35903e1", "什么都没有改。以后想要，在你自己的终端里执行：{command}"],
  failed: ["0e31ba66", "帮手没有配成，什么都没有改。可以再试一次"],
  changed: ["3d894eb9", "这一页开着的时候内容变了，请重新看一遍"],
  title_expired: ["c5cbf2d0", "这一页已经过期"],
  expired: ["0bcb8630", "没有人在时限内回答，什么都没有改。那个会话可以再请你一次"],
  which: ["2fe5e4ff", "答哪个会话的请求？"],
  then_n: ["6953a811", "答了 n，会话就不能再为它请你"],
  question: ["3cc845c0", "要这个帮手吗？输入 y 或 n："],
  unanswered: ["05fb15d0", "没有回答，什么都没有改。{time} 之前可以再执行一次"],
  none: ["06179a16", "最近 {n} 分钟里没有会话提过请求。想要一个帮手：{command}"],
  answered: ["22ba23aa", "这一份已经答过了"],
};

export const setupPageWords = (language: Language) => speaker(en, zh, language);
export type SetupPageWords = ReturnType<typeof setupPageWords>;
