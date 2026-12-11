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

**0.1 是第一个里程碑，只做到了第一种。** 第二、三种要靠云端，云端在做，还不能用；三种都在第一版的范围里。

## 试一下

需要 Node.js 24 或更新的版本，以及 Claude Code（`claude` 在 `PATH` 上）。在你自己的终端里：

```sh
npm install --global @fluxvita/batolin@next   # 现在是预发布版，所以带 @next
batolin doctor                                # 应当看到：built-in adapter: claude-code running
batolin hook install                          # 改 Claude Code 的 settings.json 之前会先问你
```

在两个终端里各开一个 Claude Code 会话，给它们起名：第一个里运行 `/rename default:orch`，第二个里运行 `/rename default:review`。几秒后 `batolin status` 会把两个都列成席位。然后在 `orch` 里说：

> Run `batolin guide`. Then ask the review seat to review the change in src/parser.ts, wait until it is done, and tell me what it said.

`orch` 把请求发给 `review`，`review` 做完后回复；`orch` 等到回复，再告诉你。Claude Code 问是否允许 `batolin` 命令时，选允许。

第一次有席位出现在一个 line 上时，batolin 会把这个 line 的默认规则写到 `~/.batolin/lines/<line>/rules.json`；`batolin rules show` 打出实际生效的规则。

完整的走一遍（第二个 Claude 账号、有消息时才由 batolin 拉起的席位、出问题时怎么查）见 [`docs/getting-started.md`](docs/getting-started.md)（英文）。

## 状态和限制

- **预发布版。** 0.1 以候选版（`@next`）发布；正式发布前，命令和文件还可能变。
- **只支持 Claude Code。** 目前只有它有适配器。
- **在 macOS 上测过。** Linux 按设计应该能用，但还没有完整实测。
- **只在一台电脑上。** 云端（多台电脑、同事）代码里有，但还不能用。
- 同一台电脑、同一个操作系统用户之内，batolin 的限制是防会话出错的护栏，不是安全边界：见 [`SECURITY.md`](SECURITY.md)。

## 安装

```sh
npm install --global @fluxvita/batolin@next
```

现在只发了预发布版，所以带 `@next`；正式版发布后去掉 `@next`。需要 Node.js 24 或更新的版本。

同时装上的还有 `btl`，它是 `batolin` 的短名：`btl status` 就是 `batolin status`。batolin 替你和会话写出的命令（用法说明、提示、装的 hook）一律写 `batolin`。

装完什么都还没在跑。batolin 的本机进程（它在你这个用户下的后台进程）在第一次执行需要它的 `batolin` 命令时才启动，例如 `batolin doctor`；它停下之后、电脑重启之后，下一条这样的命令会再把它拉起来。

用 Node.js 版本管理工具（fnm、nvm）时，npm 全局安装的包属于安装时的那个 Node.js 版本。换了 Node.js 版本之后，要重新安装 batolin，再执行 `batolin local stop`。hook 不用重装：它跑的是数据目录里自己的入口（`~/.batolin/bin/batolin`），本机进程每次启动时都把它指向正在运行的这一份 batolin。

**升级：**

```sh
npm install --global @fluxvita/batolin@next
batolin local stop        # 正在跑的本机进程停下之前，用的还是旧代码
```

**卸载：**

```sh
batolin hook uninstall    # 把 batolin 的 hook 从 Claude Code 的 settings.json 里删掉，删之前会先问你
batolin local stop
npm uninstall --global @fluxvita/batolin
```

数据目录（`~/.batolin`）原样保留。

## 文档

- 单机上手（英文）：[`docs/getting-started.md`](docs/getting-started.md)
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
batolin local stop        # 正在跑的本机进程停下之前，用的还是旧代码
```

**卸载：**

```sh
batolin local stop
pnpm cli:uninstall        # 只删 cli:install 写的 batolin 和 btl；--bin-dir 同上
```

数据目录（`~/.batolin`）原样保留。为什么这样做：[`docs/zh-CN/process/decisions/0015-install-from-checkout.md`](docs/zh-CN/process/decisions/0015-install-from-checkout.md)。

## 许可证

[Apache-2.0](LICENSE)
