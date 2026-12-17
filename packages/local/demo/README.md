# batolin ui 预览（模拟数据）

用模拟数据跑起协作室界面，不需要本机进程、Claude Code 或任何账号。页面走的是真实的 `UiServer`（一次性令牌、CSP、转发清单），只是后端换成了 `ui-demo.ts` 里的假数据。

## 在 Mac 上跑（第一次）

```sh
git clone https://github.com/fluxvita/batolin.git
cd batolin
git checkout ui/collab-room
npm install --global pnpm@12.14.0   # 已经有 pnpm 12 可以跳过
pnpm install
node packages/local/demo/ui-demo.ts
```

打开 http://127.0.0.1:4700/ 。每次打开这个地址都会新起一个界面并跳到它的一次性链接，可以反复打开。需要 Node.js 24 或更新版本。

## 里面有什么

四条 line，对应三种用法和一个对照：

| line | 场景 |
|---|---|
| `solo-desk` | 一个人、一台设备、多个 Agent，有总控 `lead` |
| `my-fleet` | 一个人、三台设备，总控 `orch` 在 mac-studio 上（默认打开这条） |
| `team-line` | 三个人、四台设备，全队一个总控 `pm` |
| `default` | 没配总控，用来对照 |

可以试的：

- 默认的「总览」：每件大事一条泳道（分段进度、谁在做、等你的事），点标题展开任务图（拆分树 + 时间轴）；右边是按设备分组的 Agent 小蜂巢，颜色是它在做的那件大事，点一格进它手上的任务；
- 在线程底部的输入框里回复 `ios` 的提问（bundle id），它会继续做完并回报，总控最后汇总；
- 点「＋ 新任务」，发给总控一件事：总控回复、拆成两件分给空闲的 Agent，做完后汇总给你；
- 在 `solo-desk` 里，`review` 卡在等批准命令：点「我已处理（演示）」模拟你在它的会话里批准了；
- 右栏「关联」：一个任务的上级、拆出的子任务、和它共用同一个 Agent 的任务；
- 顶部「拓扑」是 人 → 设备 → Agent 的图，「开发者」是运行记录、规则和 `doctor`。

## 和真实 batolin 的差别

- 人发消息（`msg.publish` 由操作者以「人」的身份发）是草稿 [0033](../../../docs/zh-CN/process/decisions/0033-collab-room.md) 提出的协议改动，本机进程还不支持：对着真实的 batolin，界面能打开、能看，发送会显示 `not_allowed`。
- 席位的 `user`（团队里这个席位属于谁）和 `signals.context.used`（上下文用量，#279）也是先定下的字段，协议里还没有。

## 对着真实的 batolin 看（Mac）

```sh
pnpm cli:install
batolin start
batolin ui
```
