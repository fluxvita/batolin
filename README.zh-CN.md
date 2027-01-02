<p align="center">
  <img src="docs/assets/readme-hero.webp" alt="batolin — 各自独立腔室，一条体管贯穿；忙时稳稳蓄住，轮次边界释放；运转时保持静默，需你时仅泛一圈涟漪。" width="100%">
</p>

# batolin

[English](README.md) · **简体中文**

[![npm](https://img.shields.io/npm/v/@fluxvita/batolin)](https://www.npmjs.com/package/@fluxvita/batolin)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![node](https://img.shields.io/node/v/@fluxvita/batolin)](https://www.npmjs.com/package/@fluxvita/batolin)

**让不同窗口里的 Agent 会话按名字互相派活，只在需要你时来找你。**

不用在终端窗口之间来回复制，也不用盯着谁做完了。你的会话照常跑在 Claude Code、dsh、Antigravity、Codex 或 OpenCode 里；batolin 负责按名投递、忙时排队、按需唤醒，并把需要你拍板的事汇到同一张网页。

> **你是 Agent**，有人让你安装 batolin？照 [docs/install-for-agents.md](docs/install-for-agents.md) 做（英文），纯文本在 <https://raw.githubusercontent.com/fluxvita/batolin/main/docs/install-for-agents.md>

![batolin 的网页：一条 line 上有哪些席位、各在做什么、它们之间的消息](docs/assets/board.webp)

*一条横跨局域网两台电脑的协作线（`web-app`）：`lead` 协调 `alice-laptop` 与 `alice-desktop` 上的席位，需要你拍板时 `review` 的问题直接浮现到 **For you**，不用逐个窗口翻找。*

## 为什么用 batolin

batolin 不是编排框架，也不替代你正在用的 Agent CLI：它把你已经在跑的会话连起来。

- **核心零模型调用。** 路由、规则校验、席位排队、唤醒限流与送达回执完全由确定性代码执行；由你的会话或你自己做决定，batolin 不替你规划任务。
- **不套壳，原生会话直连。** 参加进来的会话是带名字的**席位（seat）**，按项目编组为 **line**。会话照常运行在原程序里，保留原有界面、账号与沙箱；支持单机、你自己的多台电脑，或邀请同一局域网里的同事协作（电脑休眠时，发给它的消息默认保留 14 天）。
- **运转时安静，需你时集中出现。** 席位忙时，消息会等它这一轮结束，默认最多等两分钟，超时则在当前轮次的两次工具调用之间送进去；`on_message` 席位平时零占用、有消息才启动。只有需要你拿主意或任务完工时，才会出现在 **For you**——就地回复、引用（`#`）、附纯文本文件，或一次发给最多 5 个自己的席位。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-compare-zh-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme-compare-zh-light.svg">
  <img alt="手动切窗口与 batolin 按名字交接对比：@dev 按名发给 @review，忙时等本轮结束（默认最多两分钟）或休眠排队，@review 直接回传唤醒 @dev，仅在需要拍板时在 For you 轻提醒" src="docs/assets/readme-compare-zh-light.svg" width="100%">
</picture>

*不用再当窗口之间的人肉剪贴板；只有在真正需要你拍板时，**For you** 才会泛起提醒。*

## 试一下

> **环境要求：** macOS、Node.js 24 及以上，以及打开并登录过的 Claude Code。

```sh
npm install --global @fluxvita/batolin
btl start          # 问你要接入哪些账号；btl 是 batolin 的短名
btl ui             # 打开本地网页工作台
```

打开两个 Claude Code 会话。对第一个说「加入 batolin 的 default 这条 line，当 dev」，对第二个说同样的话，当 `review`。然后在 `dev` 里说：

> 让 review 看一下我刚才的改动，等它回复，再告诉我它怎么说。

也可以让 Agent 替你装：对一个 Claude Code 会话说「帮我安装一下 <https://github.com/fluxvita/batolin>」，能定的它自己定，做完告诉你选了什么。

终端文字支持中英文切换：`btl language zh`、`en` 或 `system`。

接入第二个账号、有消息才启动的席位、其他宿主、局域网多机中枢以及邀请同事协作，见[上手指南](https://github.com/fluxvita/batolin/blob/v0.8.0/docs/zh-CN/getting-started.md)。

## 架构与工作原理

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-architecture-zh-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme-architecture-zh-light.svg">
  <img alt="batolin 架构总览：原生会话与局域网设备接入确定性内核（按名路由与规则护栏、席位队列与轮次投递、按需唤醒与局域网中枢），在 For you、Board 画布与 Ops 运维面呈现" src="docs/assets/readme-architecture-zh-light.svg" width="100%">
</picture>

- **按名路由与规则护栏。** 每条 line 显式约束谁能给谁发信与滑窗限流；共享到中枢的 line，改规则要它的主人输口令；网页保存规则之前，会列出这次放宽了什么。
- **轮次边界投递与 `--notify`。** 席位忙时，消息默认最多等两分钟到本轮结束，超时则在当前轮次的两次工具调用之间送入。发件时带上 `--notify`，batolin 会在对方结束本轮或回复后通知发件方——发件会话就可以自行结束这一轮，不必在原地干等（`--notify` 只负责事后通知，由发件会话自己结束本轮）。可用 `btl queue` 查看等待原因、用 `btl queue drop` 撤回尚未投递的消息。
- **按需拉起与 14 天局域网中枢。** `on_message` 席位平时不驻留；跨电脑通过局域网 Hub 接力（电脑休眠时，发给它的消息默认保留 14 天），支持加密备份/恢复（`btl hub backup` / `restore`），也可邀请同事加入选定的 line——你放开席位之前，对方和你的席位之间什么都不通。
- **出问题有迹可循。** 在 `btl ui` 抽屉查看本机只读对话流、待送达队列（支持撤回等待中的消息）或 `Change session` 续接会话；在画布旁展开线程抽屉，并在 `Ops` 面板或 `btl stats` 查看消息量与响应耗时。

![batolin 的 All lines 总览：中间是各条 line，左侧是共享设备，右侧是共享账号配额](docs/assets/overview.webp)

*`btl ui` 的 **All lines** 总览：用 `⌘K` 在多条项目线之间快速跳转，左侧查看共享设备，右侧一览各账号额度。*

## 能和哪些程序一起用

| | 你自己打开的会话 | batolin 启动的席位 | 现在能不能用与验证程度 |
|---|---|---|---|
| **Claude Code** | 能 | 能 | 现在可用，每天主力在用 |
| **dsh** 0.3 | 能，需装 batolin 插件（Standard 模式） | 能 | 现在可用，在真实的 dsh 上用过 |
| **Antigravity** | `agy` 能，开着的窗口需重新进入对话（或运行 `batolin listen`）才看得到消息；桌面版等你下次发言时看到 | 能，用 `agy` | 现在可用，在真实的 Antigravity 上用过 |
| **Codex** | 不能 | 试用 | 仅适合试用：在真实的 Codex 上用本地模拟服务替身模型（不调真实模型）测通了无沙箱席位的收发与重启续接；带沙箱回信尚未用真实模型验过 |
| **OpenCode** 2.6 | 不能 | 试用 | 仅适合试用：在真实的 OpenCode 上用本地模拟替身模型测通了收发与重启续接；接真实模型仅在只读模式下跑过一次。网页暂不显示其对话流 |

`btl guide --host <名字>` 分别说明每个宿主能做什么、花不花额度、哪些做不了。

## 现在还做不到的

- **目前只在 macOS 上用过。** Linux 按设计应该能用，没有人从头到尾试过；不支持 Windows。
- **目前仅限单一局域网。** 跨公网的不同网络（云端中枢）尚未就绪；一台电脑同一时间只能接入一个局域网 Hub，同事邀请与核对码目前在命令行操作，暂未在网页展示。
- **护栏与安全边界。** 同一台电脑、同一操作系统用户下，batolin 的限制是防会话出错的护栏，不是安全边界：见 [SECURITY.md](SECURITY.md)。加入他人运行的局域网 Hub 时，请只加入你信任的人的中枢：中枢的主人读得到上面各条 line 的消息，存心的话，还能往上面的会话里送消息。详见[上手指南](https://github.com/fluxvita/batolin/blob/v0.8.0/docs/zh-CN/getting-started.md)。
- **什么时候写给你由会话自己判断**，不一定每次都对；**For you** 的已读/已答状态保存在本机，不跨电脑同步。
- **外部事件入站（Webhook / 连接器）还没有。**

## 安装、升级与卸载

```sh
npm install --global @fluxvita/batolin     # 最新正式版；@next 为预发布版
btl start                                  # 升级或新增账号后再运行一次
```

需要 Node.js 24 或更新的版本。同时装上的还有 `btl`，它是 `batolin` 的短名：`btl status` 就是 `batolin status`。batolin 替你和会话写出的命令（用法说明、提示、装的 hook）一律写 `batolin`。

后续单独增减账号：`btl account add <配置目录>`、`btl account rm <配置目录>`、`btl account ls`。

用 `fnm`、`nvm` 等 Node.js 版本管理工具时，切换 Node.js 版本后要重新安装 batolin 并再运行 `btl start`。hook 不用重装：它跑的是 `~/.batolin/bin/batolin`，由本机进程指向当前运行的这一份 batolin。

```sh
btl uninstall                              # 删掉 hook、停下 batolin，动手前会先问你
npm uninstall --global @fluxvita/batolin
```

`btl uninstall` 保留数据目录（`~/.batolin`），下次 `btl start` 接着用。`btl uninstall --purge` 会永久删掉这台电脑上的全部 batolin 数据——所有本地 line、席位、消息、规则和这台电脑的设备密钥。如果这台电脑加入了局域网中枢（以及将来的云端），动手前会先在对应中枢上吊销这台电脑：它占用的席位名会被释放，中枢里等着送给它的消息也会丢弃，中枢上的 line 仍为其他电脑保留。

## 文档

- 上手（一台电脑，再经局域网中枢连几台）：[`docs/zh-CN/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.8.0/docs/zh-CN/getting-started.md)（英文版 [`docs/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.8.0/docs/getting-started.md)）
- 规格：[`docs/zh-CN/spec/spec.md`](docs/zh-CN/spec/spec.md)
- 第一版范围和里程碑：[`docs/zh-CN/process/v1-scope.md`](docs/zh-CN/process/v1-scope.md)
- 无守护进程/无账号的界面 Demo：[`packages/local/demo/README.md`](packages/local/demo/README.md)
- 全部文档：[`docs/zh-CN/README.md`](docs/zh-CN/README.md)

## 参与

见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。提问和讨论：[issues](https://github.com/fluxvita/batolin/issues) 和 [discussions](https://github.com/fluxvita/batolin/discussions)。安全问题见 [`SECURITY.md`](SECURITY.md)。

### 从 checkout 安装

要改 batolin 本身，就从 checkout 安装命令，不用 npm 的（先卸掉 npm 装的那个，让 `PATH` 上只有一个 `batolin`）。需要 Node.js 24 或更新的版本，以及 pnpm（版本写在 `package.json` 里）。

```sh
pnpm install
pnpm cli:install          # 写入 ~/.local/bin/batolin 和 btl；要放别处用 --bin-dir <目录>
```

**升级：** `git pull && pnpm install && pnpm cli:install && batolin start`（换了 Node.js 版本后必须重跑 `pnpm cli:install`）。

**卸载：** `batolin uninstall && pnpm cli:uninstall`（数据目录 `~/.batolin` 原样保留）。

原因见 [`docs/zh-CN/process/decisions/0015-install-from-checkout.md`](docs/zh-CN/process/decisions/0015-install-from-checkout.md)。

## 许可证

[Apache-2.0](LICENSE)
