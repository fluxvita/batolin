# batolin

[English](README.md) · 简体中文

batolin 是 Agent 基础设施里负责**信息通道与资源调度**的部件。

- **信息通道**：会话之间、外部事件与会话之间，按名字和主题传递消息。
- **资源调度**：把运行在各台机器上的 Agent 会话当作可以被调度的资源：有名字、看得到状态、能启动和停止、能被一条消息唤醒。

batolin 不调用模型，也不决定谁做什么；它给调度方（一个担任中枢的会话、一段脚本，或者人）提供做这件事的手段。它不取代你用的宿主：会话照常跑在 Claude Code 或别的 harness 里，用宿主自己的界面。

名字取自 baton 加 line：工作像接力棒一样沿着一条线传下去。

## 状态

第一个里程碑（M1）：**单人、单机、多个 Agent。** 在一台机器上，Claude Code 会话可以命名成席位，互相派活、等对方做完；有消息时也能拉起一个席位。多台电脑的部分（云端）代码里有，但还不能用。

宿主：只有 Claude Code。在 macOS 上测过；Linux 按设计应该能用，但还没实测。

- 单机上手（英文）：[`docs/getting-started.md`](docs/getting-started.md)
- 规格：[`docs/zh-CN/spec/spec.md`](docs/zh-CN/spec/spec.md)
- 第一版范围和里程碑：[`docs/zh-CN/process/v1-scope.md`](docs/zh-CN/process/v1-scope.md)
- 全部文档：[`docs/zh-CN/README.md`](docs/zh-CN/README.md)

## 安装

需要 Node.js 24 或更新的版本。

```sh
npm install --global @fluxvita/batolin@next
batolin doctor
```

现在只发了预发布版，所以带 `@next`；正式版发布后去掉 `@next`。接下来照 [`docs/getting-started.md`](docs/getting-started.md) 做。

用 Node.js 版本管理工具（fnm、nvm）时，npm 全局安装的包属于安装时的那个 Node.js 版本。换了 Node.js 版本之后，要重新安装 batolin，再跑一次 `batolin hook install`。

**升级：**

```sh
npm install --global @fluxvita/batolin@next
batolin local stop        # 正在跑的本机进程停下之前，用的还是旧代码
```

**卸载：**

```sh
batolin local stop
npm uninstall --global @fluxvita/batolin
```

数据目录（`~/.batolin`）原样保留；`batolin hook install` 加进 Claude Code `settings.json` 的 hook 也还在，要手动删掉（安装时留了这个文件的备份）。

## 参与

见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。安全问题见 [`SECURITY.md`](SECURITY.md)。

### 从 checkout 安装

要改 batolin 本身，就从 checkout 安装命令，不用 npm 的（先卸掉 npm 装的那个，让 `PATH` 上只有一个 `batolin`）。

需要 Node.js 24 或更新的版本，以及 pnpm（版本写在 `package.json` 里）。

```sh
pnpm install
pnpm cli:install          # 写入 ~/.local/bin/batolin；要放别处用 --bin-dir <目录>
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
pnpm cli:uninstall        # 只删 cli:install 写的那个 batolin；--bin-dir 同上
```

数据目录（`~/.batolin`）原样保留。为什么这样做：[`docs/zh-CN/process/decisions/0015-install-from-checkout.md`](docs/zh-CN/process/decisions/0015-install-from-checkout.md)。

## 许可证

[Apache-2.0](LICENSE)
