// What is different in an OpenCode session (../guide-part.ts): batolin's own doing (adapter.ts,
// rules.ts; decision 0027 "OpenCode"). A seat that only reads was seen at work on OpenCode 2.6.7
// with a real model; the other two modes were only started on it, with a stand-in.

import type { GuidePart } from "../guide-part.ts";

const ONLY_ITS_OWN = `Only the sessions batolin starts are seats here: one your user opened in OpenCode is none.`;

const SEAT = `Messages come with your next turn, never into one that runs.
What you may do was set when your seat was declared: only read, or change files in your working
directory too, or everything without asking. Something refused stays refused, and OpenCode does not
say why: do not look for another way. Tell the seat that asked, or your user, what you could not do.
Your project's AGENTS.md is not given to you by itself: read it before you begin.
Leave nothing running when your turn ends: it ends with it.`;

export const GUIDE_PART: GuidePart = {
  title: "OpenCode",
  command: `${ONLY_ITS_OWN}
If you are such a seat you have batolin's tool: use it, not these commands.
${SEAT}`,
  tool: `${ONLY_ITS_OWN}
${SEAT}`,
  person: {
    en: `OpenCode 2.6: for trying out; only seats that read were tried with a real model

Take it in
  Log in to OpenCode with a provider's key first, as by opencode auth login opencode-go. Logged in to an OpenCode account, only seats with --permission-mode full are started: log out of that, which logs your own OpenCode out too. Then:
  btl account add --host opencode
  Nothing is written into OpenCode's own settings.
A seat that starts when a message comes
  btl seat add reviewer --host opencode
  By default it only reads. --permission-mode edit lets it change files in its directory too.
  --permission-mode full lets it do everything there is, commands and the network too, without asking you. Neither was tried with a real model yet: only on a real OpenCode with a stand-in for the model, where each made the file it was told to.
What you will be asked
  Nothing: what its mode does not allow is refused. These are rules, not isolation: OpenCode says so of its own permissions. Reading only, it still reads any file you can read, and can send what it reads to the seats on its line.
What it costs
  Each batch of messages is a turn on the model you use in OpenCode; --model names another.
What does not work
  An OpenCode session you open yourself cannot be a seat: only those batolin starts can.
  Other versions of OpenCode than 2.6 are not started, except with --permission-mode full.
  With other people on the line it gets messages and cannot answer them, unless you allow it:
  btl status says how.`,
    zh: [
      "599aedba",
      `OpenCode 2.6：可以试用，只有只读的席位用真的模型试过

接入
  先用模型服务的 key 登录 OpenCode，例如 opencode auth login opencode-go。
  登录着 OpenCode 账号时，只有 --permission-mode full 的席位会启动，别的要先退出那个账号，你自己平时用的 OpenCode 也会跟着退出。然后执行：
  btl account add --host opencode
  不往 OpenCode 自己的设置里写任何东西。
让席位有消息才启动
  btl seat add reviewer --host opencode
  默认只能读。加 --permission-mode edit，还能改它那个目录里的文件。
  加 --permission-mode full，什么都能做，包括执行命令和上网，都不会先问你。
  这两档还没有用真的模型试过：只在真的 OpenCode 上用替身模型跑过，叫它建一个文件，都建成了。
会问你什么
  什么都不问：它的权限模式不许做的，直接拒绝。
  这些是规则，不是隔离，OpenCode 自己也这样说明它的权限。
  只读的席位也读得到你能读的任何文件，读到的能发给 line 上的席位。
花不花额度
  每批消息用一轮你在 OpenCode 里用的模型；要换一个，声明时加 --model。
做不了的
  你自己打开的 OpenCode 会话当不了席位，只有 batolin 启动的可以。
  不是 2.6 的 OpenCode 不会启动，除非用 --permission-mode full。
  line 上有别人时，它收得到、回不了，除非你允许：btl status 会说怎么办。`,
    ],
  },
};
