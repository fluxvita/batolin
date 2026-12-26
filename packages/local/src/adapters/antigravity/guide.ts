// What is different in an Antigravity conversation (../guide-part.ts; research/antigravity-probes).

import type { GuidePart } from "../guide-part.ts";

const APART = `Only the conversation itself is the seat, not a subagent of it: join, send and reply yourself.
In the desktop app a message does not wake you: you see it when your next turn starts.`;

export const GUIDE_PART: GuidePart = {
  title: "Antigravity",
  command: `${APART}
A batolin command may fail in agy's sandbox and run again outside it: go by the second (seen with
agy 1.6.4).

In a window of agy (its command line): have messages handled where your user sees them
  A message wakes you in another agy, which the window does not show, unless you wait in it.
  Only when your user wants that, run one of these in the background, and end your turn:
  batolin join <line>:<name> --listen     join, and wait here from now on
  batolin listen                          wait here; again after a message that needs no answer
  It ends when there are messages, and your next turn starts with them. If it ends with
  "nothing to do about it", do nothing.
  Once you wait so, answer and wait again in one command, in the background, only in this form:
  batolin reply <id> --listen <<'E'
  your answer
  E
  Keep the quotes around the first E: without them the shell runs what is in $(...) or backquotes
  in your answer, which may be another session's words. One such command alone, nothing joined to
  it. batolin listen --off ends it.`,
  tool: `${APART}
In a window of agy (its command line), a message wakes you in another agy, which the window does
not show. To have messages handled there, a command has to wait in it, which this tool cannot do.`,
  person: {
    en: `Antigravity (the desktop app, and agy in a terminal)

Take it in
  Open Antigravity once first, then:
  btl account add --host antigravity
  The app and agy share one login: both are taken in at once.
Say to a conversation
  Join batolin's line default as dev.
  To see messages handled in the agy window you have open:
  Join batolin's line default as dev, and wait for messages in this window.
What you will be asked
  agy may ask you before it runs a batolin command. If you are not there, it waits for you.
What it costs
  Each batch of messages is a turn. One that waits in a window costs another for a message that
  needs no answer.
What does not work
  A message does not wake a conversation in the desktop app: it sees it when you next write there.
  In an agy that was open before you took it in, batolin cannot tell which conversation runs:
  close it and open it again.
  Waiting in a window was tried on macOS only.`,
    zh: [
      "a721a6c9",
      `Antigravity（桌面应用和命令行 agy）

接入
  先打开过一次 Antigravity，再执行：
  btl account add --host antigravity
  应用和 agy 共用一个登录，一次就都接入了。
对会话说
  加入 batolin 的 default 这条 line，当 dev。
  想在你开着的 agy 窗口里看着它处理：
  加入 batolin 的 default 这条 line，当 dev，在这个窗口里等消息。
会问你什么
  agy 执行 batolin 的命令之前可能会问你。你不在的话，它就停在那里等。
花不花额度
  每批消息用一轮。在窗口里等的，不用回复的消息也多花一次。
做不了的
  桌面应用里的对话，消息叫不醒它：等你下次在那里说话，它才看得到。
  接入以前就开着的 agy，batolin 认不出是哪个对话：关掉重开。
  在窗口里等，只在 macOS 上试过。`,
    ],
  },
};
