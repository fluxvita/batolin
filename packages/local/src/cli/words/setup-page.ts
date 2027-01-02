// The page on which a person decides what is left to them once batolin is set up (4.13 "装好以后的
// 一页", decision record 0067), and the same in their terminal. A session had it opened and chose the
// helper's name and directory: what it wrote is shown as somebody else's.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  title: {
    one: "batolin is set up. {n} thing is for you to decide",
    other: "batolin is set up. {n} things are for you to decide",
  },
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
  allow: "Let sessions of this account run batolin's commands without asking you: {account}",
  allow_every:
    "Every session of this account does so from then on, not only the one that asked for this page",
  allow_can:
    "They can write to other sessions and set them to work before you see it, and have more helpers",
  allow_only: "batolin's commands alone: for any other they ask you as before",
  allow_undo: "To take it back, in your own terminal: {command}",
  allow_touch:
    'Ticked, this computer asks for your fingerprint or its password once you click "Turn on what is ticked". The first time registers it, and it is the same one from then on',
  allow_unreadable:
    "This cannot be done here: batolin cannot read which fingerprint was registered. In your own terminal: {command}",
  no_passkey:
    "This browser cannot ask for a fingerprint, so this cannot be done here. In your own terminal: {command}",
  failed_touch: "The fingerprint was not given, and nothing was changed. You can click again",
  failed_touch_both:
    "The fingerprint was not given, and nothing was changed: you do not have the helper either. You can click again",
  other_passkey:
    "It takes the fingerprint registered on {time}. If you cannot use that one any more, run batolin setup passkey rm in your own terminal first, and have that session ask you again",
  answer_yes: "Turn on what is ticked",
  answer_no: "None of it",
  then_no:
    'What you leave unticked counts as a no, and so does "None of it": sessions cannot open this page for it again',
  title_answered: "Done",
  allow_done:
    "Sessions of this account run batolin's commands without asking you now. To take it back: {command}",
  allow_declined: "Sessions of this account ask you before batolin's commands, as before",
  helper_failed: "The helper could not be set up",
  allow_failed:
    "The permission could not be written, and sessions ask you as before. In your own terminal: {command}",
  title_added: "The helper is ready",
  added: "{name} starts when the first message comes. Go back to the session that asked",
  title_declined: "No helper",
  declined: "Nothing was changed. To have one later, in your own terminal: {command}",
  failed_helper: "The helper could not be set up, and nothing was changed. You can try again",
  registered_now: "Your fingerprint is registered. ",
  failed_allow:
    "The permission could not be written, and sessions ask you as before. You can try again",
  failed_both: "Neither the helper nor the permission could be set up. You can try again",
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
  // The permission is not given by answering here.
  allow_there:
    "To let sessions of this account run batolin's commands without asking you as well: {command}",
  // batolin setup passkey rm.
  passkey_none: "No fingerprint is registered here, and nothing was changed",
  passkey_made: "The fingerprint registered here on {time}",
  passkey_unread: "A fingerprint is registered here, and its record cannot be read",
  passkey_stays:
    "What was allowed with it stays allowed. To take that back: batolin account allow-batolin --undo",
  passkey_question: "Forget it?",
  passkey_kept: "Nothing was changed",
  passkey_gone:
    "Forgotten. The next time you allow an account on that page, a new one is registered",
  passkey_system:
    "batolin cannot delete it from your computer's own passwords: look there for localhost, under the name batolin",
} as const;

export const zh: Chinese<typeof en> = {
  title: ["4e22a319", "batolin 装好了，还有 {n} 件事由你定"],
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
  then_no: ["53b58722", "没勾上的就算不要，点「都不要」也一样：会话不能再为它打开这一页"],
  title_added: ["d007fbb8", "帮手配好了"],
  added: ["17ba3b13", "第一条消息来的时候，{name} 就会启动。回到刚才那个会话就行"],
  title_declined: ["0e61def9", "没有配帮手"],
  declined: ["a35903e1", "什么都没有改。以后想要，在你自己的终端里执行：{command}"],
  failed_helper: ["0e31ba66", "帮手没有配成，什么都没有改。可以再试一次"],
  registered_now: ["038f4c18", "指纹登记好了。"],
  failed_allow: ["753e6c99", "放行没有做成，会话照旧先问你。可以再试一次"],
  failed_both: ["d8bb3841", "帮手和放行都没有做成。可以再试一次"],
  changed: ["3d894eb9", "这一页开着的时候内容变了，请重新看一遍"],
  title_expired: ["c5cbf2d0", "这一页已经过期"],
  expired: ["0bcb8630", "没有人在时限内回答，什么都没有改。那个会话可以再请你一次"],
  which: ["2fe5e4ff", "答哪个会话的请求？"],
  then_n: ["6953a811", "答了 n，会话就不能再为它请你"],
  question: ["3cc845c0", "要这个帮手吗？输入 y 或 n："],
  unanswered: ["05fb15d0", "没有回答，什么都没有改。{time} 之前可以再执行一次"],
  none: ["06179a16", "最近 {n} 分钟里没有会话提过请求。想要一个帮手：{command}"],
  answered: ["22ba23aa", "这一份已经答过了"],
  allow: ["140b22c8", "让这个账号的会话执行 batolin 的命令时不再问你：{account}"],
  allow_every: ["5d53db4e", "这个账号的每一个会话都这样，不只是请你看这一页的那个"],
  allow_can: ["98c5cb83", "它们能不经你看就给别的会话发消息、派活，也能再配帮手"],
  allow_only: ["d6d050b0", "只有 batolin 的命令，别的命令照旧问你"],
  allow_undo: ["50fb2ee7", "收回：在你自己的终端里执行 {command}"],
  allow_touch: [
    "19eb1706",
    "勾了它，点「打开勾上的」之后，这台电脑会要你按指纹或输电脑密码（第一次是登记，以后都用这一把）",
  ],
  allow_unreadable: [
    "53c59772",
    "这一件在这里做不了：batolin 读不出登记过哪一把指纹。在你自己的终端里执行：{command}",
  ],
  no_passkey: [
    "d9eca7d0",
    "这个浏览器用不了指纹，这一件在这里做不了。在你自己的终端里执行：{command}",
  ],
  failed_touch: ["dc17074c", "没有按成，什么都没有改。可以再点一次"],
  failed_touch_both: ["34de568c", "没有按成，什么都没有改，勾着的帮手也没有配。可以再点一次"],
  other_passkey: [
    "0e5e2659",
    "要用 {time} 登记的那把指纹。用不了它了，先在你自己的终端里执行 batolin setup passkey rm，再让那个会话请你一次",
  ],
  title_answered: ["11a6767d", "好了"],
  allow_done: ["8b966bad", "这个账号的会话执行 batolin 的命令不再问你了。收回：{command}"],
  allow_declined: ["4c20f0e4", "这个账号的会话执行 batolin 的命令，照旧先问你"],
  helper_failed: ["34ed6b66", "帮手没有配成"],
  allow_failed: ["f7641c02", "放行没有写成，会话照旧先问你。在你自己的终端里执行：{command}"],
  allow_there: ["9af916dc", "想让这个账号的会话执行 batolin 的命令时也不再问你，执行：{command}"],
  passkey_none: ["2a9c1755", "这里没有登记过指纹，什么都没有改"],
  passkey_made: ["a28ec14a", "{time} 在这里登记的那把指纹"],
  passkey_unread: ["7fec6f8e", "这里登记过一把指纹，但是记录读不出来"],
  passkey_stays: ["eaeb46a1", "用它放行过的照旧有效。要收回：batolin account allow-batolin --undo"],
  passkey_question: ["e853b2aa", "去掉它吗？"],
  passkey_kept: ["23c6ae11", "什么都没有改"],
  passkey_gone: ["efcaa7ae", "去掉了。下次在那一页上放行，会重新登记一把"],
  passkey_system: [
    "446eb9a0",
    "电脑自己的密码管理里那一项，batolin 删不了：到那里找 localhost，名字是 batolin",
  ],
};

export const setupPageWords = (language: Language) => speaker(en, zh, language);
export type SetupPageWords = ReturnType<typeof setupPageWords>;
