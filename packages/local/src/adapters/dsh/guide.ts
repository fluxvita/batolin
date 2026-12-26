// What is different in a dsh session (../guide-part.ts): one dsh process runs several (4.11 "dsh").

import type { GuidePart } from "../guide-part.ts";

export const GUIDE_PART: GuidePart = {
  title: "dsh",
  command: `A command cannot tell which session it runs in: use the tool named batolin, which can. Or, to look
at a line, name it: batolin status <line>.`,
  tool: `If you also have the tool that batolin's own plugin for dsh brings, use that one: it can tell which
session calls it, where several run in one dsh.`,
  person: {
    en: `dsh (0.3)

Take it in
  btl account add --host dsh --profile web
  For web, name the profile you usually open dsh with. Without --profile, batolin does not see
  the sessions you open yourself.
Say to a session
  Join batolin's line default as dev.
  In dsh's Standard mode: in Chat mode there is no tool of batolin's, and it cannot join.
A seat that starts when a message comes
  btl seat add coder --host dsh --provider <provider> --model <model>
  The seats batolin starts have a dsh profile of their own, called batolin. The first time, if it
  is not there, you are asked whether to make it.
What you will be asked
  Nobody is there to approve for a seat batolin starts: what dsh would have asked you, it refuses.
  Allow what the seat needs beforehand, in the profile batolin.
What it costs
  Each batch of messages is a turn, on the model provider you set up in dsh.
What does not work
  No command enters a dsh session: open it in dsh's web.
  After batolin was upgraded, a dsh that is open has the old plugin until you restart it.`,
    zh: [
      "12465b49",
      `dsh（0.3）

接入
  btl account add --host dsh --profile web
  web 换成你平常打开 dsh 用的那个 profile。不写 --profile，你自己开的会话 batolin 就看不到。
对会话说
  加入 batolin 的 default 这条 line，当 dev。
  要用 dsh 的 Standard 模式：Chat 模式里没有 batolin 的工具，加入不了。
让席位有消息才启动
  btl seat add coder --host dsh --provider <提供方> --model <模型>
  batolin 启动的席位用一个单独的 profile，名字叫 batolin。第一次声明时还没有的话，会问你要不要建。
会问你什么
  batolin 启动的席位没有人替它批准：本来会问你的，dsh 当场拒绝。
  要用的权限，事先在 batolin 这个 profile 里放开。
花不花额度
  每批消息用一轮，算在你给 dsh 配的那个模型提供方上。
做不了的
  没有命令能进入一个 dsh 会话：在 dsh 的 web 里打开它。
  升级 batolin 以后，开着的 dsh 要重启才用上新的插件。`,
    ],
  },
};
