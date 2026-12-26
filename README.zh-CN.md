# batolin

[English](README.md) · 简体中文

batolin 让你的 Agent 会话按名字互相派活、互相等结果，不用你在会话之间来回复制，也不用你盯着谁做完了。

它是 Agent 基础设施里负责**信息通道与资源调度**的部件：

- **信息通道**：会话之间、外部事件与会话之间，按名字和主题传递消息。
- **资源调度**：把会话当作资源：有名字、看得到状态、能启动和停止、能被一条消息唤醒。

batolin 不调用模型，也不决定谁做什么：由调度方（一个担任中枢的会话、一段脚本，或者你）决定，batolin 负责落实。会话照常跑在 Claude Code 里，用它自己的界面；batolin 不取代它。

名字取自 baton 加 line：工作像接力棒一样沿着一条线传下去。

## 给谁用

1. **一个人，多个账号，一台电脑。** 你的机器上开着几个 Claude Code 会话，可能用的是不同的 Claude 账号。
2. **一个人，多台电脑、多个账号。** 同上，会话分布在你的几台机器上。
3. **一个组织，多台电脑、多个账号。** 同事把各自的会话带进同一条 line。

**第一种现在就能用；第二种在同一个局域网里能用，** 经其中一台电脑开的局域网中枢。第三种，和不在同一网络的几台电脑，还不能用；三种都在第一版的范围里。

## 试一下

最省事的办法：对你的 Claude Code 会话说「帮我安装一下 https://github.com/fluxvita/batolin」。它会照英文 README 开头写给 Agent 的步骤做，需要你决定的（line 叫什么、接入哪些别的账号）会先问你。

自己装的话，需要 Node.js 24 或更新的版本，以及 Claude Code（`claude` 在 `PATH` 上）。在你自己的终端里：

```sh
npm install --global @fluxvita/batolin
btl start          # btl 是 batolin 的短名
```

`btl start` 启动 batolin 的本机进程，找出你的 Claude 账号、问一次要接入哪些（给每个装上 batolin 的 hook），问这个项目在哪个 line 上（这里用 `default`），最后整体检查一遍。它还在每个账号里放一份 batolin 的 skill，会话遇到派活、等别的会话这类任务时会自己去读用法。然后在两个终端里各开一个 Claude Code 会话，对第一个说「加入 batolin 的 default 这条 line，当 orch」，对第二个说同样的话，当 `review`。`btl status` 就会把两个都列成席位。然后在 `orch` 里说：

> Run `batolin guide`. Then ask the review seat to review the change in src/parser.ts, wait until it is done, and tell me what it said.

`orch` 把请求发给 `review`，`review` 做完后回复；`orch` 等到回复，再告诉你。Claude Code 问是否允许 `batolin` 命令时，选允许。

这个 line 的规则（默认值）在 `~/.batolin/lines/<line>/rules.json`；`btl rules show` 打出实际生效的规则。

完整的走一遍（第二个 Claude 账号、有消息时才由 batolin 拉起的席位、出问题时怎么查）见 [`docs/zh-CN/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.3.0/docs/zh-CN/getting-started.md)（英文版 [`docs/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.3.0/docs/getting-started.md)）。

## 状态和限制

- **目前支持 Claude Code、Antigravity 和 dsh。** Codex 在 0.4.0。
- **在 macOS 上测过。** Linux 按设计应该能用，但还没有完整实测。
- **一个局域网。** 几台电脑经其中一台开的局域网中枢连起来（0.2）。公网云端（同事、不在同一网络的电脑）代码里有，但还不能用。
- 同一台电脑、同一个操作系统用户之内，batolin 的限制是防会话出错的护栏，不是安全边界：见 [`SECURITY.md`](SECURITY.md)。

## 安装

```sh
npm install --global @fluxvita/batolin
```

装的是最新的正式版；`@fluxvita/batolin@next` 装的是最新的预发布版。需要 Node.js 24 或更新的版本。

同时装上的还有 `btl`，它是 `batolin` 的短名：`btl status` 就是 `batolin status`。batolin 替你和会话写出的命令（用法说明、提示、装的 hook）一律写 `batolin`。

装好之后运行 `btl start`：上手只要这一条，再运行一次结果也一样。升级之后（它会替换掉旧版本的本机进程）、加了 Claude 账号之后，再运行一次。以后单独加、减账号：`btl account add <配置目录>`、`btl account rm <配置目录>`、`btl account ls`。

用 Node.js 版本管理工具（fnm、nvm）时，npm 全局安装的包属于安装时的那个 Node.js 版本。换了 Node.js 版本之后，要重新安装 batolin，再运行 `btl start`。hook 不用重装：它跑的是数据目录里自己的入口（`~/.batolin/bin/batolin`），本机进程把它指向正在运行的这一份 batolin。

**升级：**

```sh
npm install --global @fluxvita/batolin
btl start
```

**卸载：**

```sh
btl uninstall             # 删掉 hook、停下 batolin，动手前会先问你
npm uninstall --global @fluxvita/batolin
```

`btl uninstall` 保留数据目录（`~/.batolin`），下次 `btl start` 接着用。`btl uninstall --purge` 连它一起删（加入了云端的设备会先吊销）。

## 文档

- 上手（一台电脑，再经局域网中枢连几台）：[`docs/zh-CN/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.3.0/docs/zh-CN/getting-started.md)（英文版 [`docs/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.3.0/docs/getting-started.md)）
- 规格：[`docs/zh-CN/spec/spec.md`](docs/zh-CN/spec/spec.md)
- 第一版范围和里程碑：[`docs/zh-CN/process/v1-scope.md`](docs/zh-CN/process/v1-scope.md)
- 全部文档：[`docs/zh-CN/README.md`](docs/zh-CN/README.md)

## 参与

见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。提问和讨论：[issues](https://github.com/fluxvita/batolin/issues) 和 [discussions](https://github.com/fluxvita/batolin/discussions)。安全问题见 [`SECURITY.md`](SECURITY.md)。

### 从 checkout 安装

要改 batolin 本身，就从 checkout 安装命令，不用 npm 的（先卸掉 npm 装的那个，让 `PATH` 上只有一个 `batolin`）。

需要 Node.js 24 或更新的版本，以及 pnpm（版本写在 `package.json` 里）。

```sh
pnpm install
pnpm cli:install          # 写入 ~/.local/bin/batolin 和 btl；要放别处用 --bin-dir <目录>
```

装出来的 `batolin` 是一个小脚本，用你安装时的那个 Node.js 跑这个 checkout 里的命令行。在终端里和在 Claude Code 会话里都能用。这个目录不在你的 `PATH` 上时，安装会告诉你在 shell 配置里加哪一行；它不会自己改你的配置。

**升级：**

```sh
git pull
pnpm install
pnpm cli:install          # 再跑一次；换了 Node.js 版本之后必须重跑
batolin start             # 替换掉还在跑旧代码的本机进程
```

**卸载：**

```sh
batolin uninstall         # 删掉 hook、停下 batolin，动手前会先问你
pnpm cli:uninstall        # 只删 cli:install 写的 batolin 和 btl；--bin-dir 同上
```

数据目录（`~/.batolin`）原样保留。为什么这样做：[`docs/zh-CN/process/decisions/0015-install-from-checkout.md`](docs/zh-CN/process/decisions/0015-install-from-checkout.md)。

## 许可证

[Apache-2.0](LICENSE)
