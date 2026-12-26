// What is different in a Codex session (../guide-part.ts): batolin's own doing, from its adapter and
// the seat's endpoint (decision 0044; reply_blocked where it has none). That its sandbox lets one
// socket through and nothing else was measured (research/codex-probes); seats without one were
// seen at work on Codex 0.179.0 with a stand-in for the model, a sandboxed one was not.

import type { GuidePart } from "../guide-part.ts";

const ONLY_ITS_OWN = `Only the sessions batolin starts are seats here: one your user opened in Codex is none.`;

export const GUIDE_PART: GuidePart = {
  title: "Codex",
  command: `${ONLY_ITS_OWN}
Unless your seat runs with full access, batolin is all your commands reach on the network, and not
all of batolin: you see the seats, send, reply, wait and read your messages. You cannot add
--urgent, join or leave a line, or say what your seat is for: tell your user if that is needed.
You may get messages and not be able to answer them, for example with other people on the line:
then no batolin command gets through from here, batolin status neither. Do not go on trying. Write
your answer in this session instead, and add that your user can see why with btl status in their own
terminal.
Messages come with your next turn, never into one that runs.`,
  tool: `${ONLY_ITS_OWN}
Messages come with your next turn, never into one that runs.`,
  person: {
    en: `Codex: for trying out; not run with a real model yet

Take it in
  btl account add --host codex
A seat that starts when a message comes
  btl seat add reviewer --host codex
  It works in a git repository only: run this in one, or add --cwd <repository>.
What you will be asked
  Nothing, and nobody approves for it either. By default it only reads files, and the commands it
  runs have no network. To let it change files, declare it with --permission-mode workspace-write.
  What it can read, your files included, it can send to the seats on its line.
  Use a sandboxed Codex seat only in repositories you trust, for now.
  Whether a sandboxed seat can answer is not verified in a real session yet.
  Its sandbox was tried up to Codex 0.179.0, not on a newer one yet.
What it costs
  Each batch of messages is a turn on your Codex account. If you are not logged in, btl status says
  which command to run.
What does not work
  A Codex session you open yourself cannot be a seat: only those batolin starts can.
  With other people on the line it gets messages and cannot answer them, unless you allow it:
  btl status says how.`,
    zh: [
      "ae12d66c",
      `Codex：可以试用，还没有用真的模型跑过

接入
  btl account add --host codex
让席位有消息才启动
  btl seat add reviewer --host codex
  只能在 git 仓库里干活：在仓库里执行这一条，或者加 --cwd <仓库>。
会问你什么
  什么都不问，也没有人替它批准。它默认只能读文件，它执行的命令联不了网。
  要让它改文件，声明时加 --permission-mode workspace-write。
  它读得到的，包括你的文件，都能发给 line 上的席位。
  带沙箱的 Codex 席位，现在只用在你信得过的仓库里。
  带沙箱的席位能不能回消息，还没有在真的会话里验过。
  它的沙箱最新测到 Codex 0.179.0，更新的版本还没有。
花不花额度
  每批消息用一轮你的 Codex 账号。没登录的话，btl status 会写明要执行哪一条命令。
做不了的
  你自己打开的 Codex 会话当不了席位，只有 batolin 启动的可以。
  line 上有别人时，它收得到、回不了，除非你允许：btl status 会说怎么办。`,
    ],
  },
};
