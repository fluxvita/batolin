// What is different in a Claude Code session (../guide-part.ts).

import { type GuidePart, NOTHING_DIFFERENT } from "../guide-part.ts";

export const GUIDE_PART: GuidePart = {
  title: "Claude Code",
  command: NOTHING_DIFFERENT,
  tool: NOTHING_DIFFERENT,
  person: {
    en: `Claude Code

Take it in
  btl start                     lists your accounts, the default one already ticked
  btl account add <its configuration directory>
                                another account
Say to a session
  Join batolin's line default as dev.
  From then on messages reach it by themselves, and closed and opened again it is still that seat.
What you will be asked
  Claude Code asks you before a session runs a batolin command. To be asked no more:
  btl account allow-batolin
  Every session of that account can then send messages and declare new seats without asking you.
  Before batolin starts a seat in a new directory, run claude there once and accept its trust
  prompt.
What it costs
  Each batch of messages a session works on is a turn on that account, as if you had typed.`,
    zh: `Claude Code

接入
  btl start                     列出你的账号，默认账号已经勾上
  btl account add <它的配置目录>
                                接入另一个账号
对会话说
  加入 batolin 的 default 这条 line，当 dev。
  之后发给它的消息会自己送到，关掉再打开还是这个席位。
会问你什么
  会话执行 batolin 的命令之前，Claude Code 会问你。不想每次都问：
  btl account allow-batolin
  放开以后，那个账号的每个会话都能不问你就发消息、声明新席位。
  batolin 要在一个新目录里启动席位之前，你先在那里执行一次 claude，接受信任的提示。
花不花额度
  会话每处理一批消息，就用一轮那个账号的额度，和你自己打字一样。`,
  },
};
