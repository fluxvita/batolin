# batolin

[English](README.md) · 简体中文

**你的 Agent 会话按名字互相派活，需要你的时候来找你。** 不用在窗口之间来回复制，也不用盯着谁做完了。

> **你是 Agent**，有人让你安装 batolin？照 [docs/install-for-agents.md](docs/install-for-agents.md) 做（英文），纯文本在 <https://raw.githubusercontent.com/fluxvita/batolin/main/docs/install-for-agents.md>

![batolin 的网页：一条 line 上有哪些席位、各在做什么、它们之间的消息](docs/assets/board.png)

## 用来做什么

**把活交出去，做完了告诉你。** 对一个会话说「让 review 看一下这个改动，它回了再接着做」。它把消息发过去，去做别的，或者结束自己这一轮，对方一回就被叫醒。也可以让一个席位平时不开，有消息来才启动。

**会话来找你。** 要你拿主意，或者活做完了，它就写给你。所有会话写来的都在一个网页上，你就地回答，不用去找是哪个窗口。在那里也能给你的任何一个席位写消息，引用一条消息，附上文本文件。

**几台电脑一起用。** 笔记本和桌下那台上的会话在同一条 line 上，走你的局域网。一台合着盖子时发给它的，打开之后会补到（默认 14 天之内）。

参加进来的会话叫**席位**，有自己的名字。一组席位叫一条 **line**，比如一个项目一条。batolin 不调用模型，也不决定谁做什么：由你的会话决定，或者由你决定。会话照常在它们自己的程序里跑。

## 试一下

需要 macOS、Node.js 24 或更新的版本，以及 Claude Code（打开过一次、登录好了）。

```sh
npm install --global @fluxvita/batolin
btl start          # 问你要接入哪些账号；btl 是 batolin 的短名
btl ui             # 网页
```

打开两个会话，对第一个说「加入 batolin 的 default 这条 line，当 dev」，对第二个说同样的话，当 `review`。然后在 `dev` 里说：

> 让 review 看一下我刚才的改动，等它回复，再告诉我它怎么说。

也可以让 Agent 替你装：对一个 Claude Code 会话说「帮我安装一下 <https://github.com/fluxvita/batolin>」，要你决定的它会问你。

接入第二个账号、有消息才启动的席位、几台电脑怎么连，见[上手指南](https://github.com/fluxvita/batolin/blob/v0.6.0/docs/zh-CN/getting-started.md)。

## 能和哪些程序一起用

| | 你自己打开的会话 | batolin 启动的席位 | 试到哪一步 |
|---|---|---|---|
| **Claude Code** | 能 | 能 | 每天在用 |
| **dsh** 0.3 | 能，要装 batolin 的插件 | 能 | 在真的 dsh 上用过 |
| **Antigravity** | `agy` 能，开着的窗口要重新进入对话才看得到消息；桌面版要等你下次在里面说话，才看得到消息 | 能，用 `agy` | 在真的 Antigravity 上用过 |
| **Codex** | 不能 | 试用 | 在真的 Codex 上跑过，模型是替身：不带沙箱的席位收消息、回消息、重启以后接着干。带沙箱的席位能不能回消息还没验过 |
| **OpenCode** 2.6 | 不能 | 试用 | 在真的 OpenCode 上跑过同样的几样，模型是替身。用真的模型只跑过一次，是只读的席位 |

`btl guide --host <名字>` 分别说明它能做什么、花不花额度、哪些做不了。

## 现在还做不到的

- **目前只在 macOS 上用过。** Linux 按设计应该能用，没有人从头到尾试过。
- **一个局域网。** 不在同一网络的几台电脑、同事进到你的 line 上，都还不能用。
- 同一台电脑上，同一个用户的程序之间，batolin 的限制是防会话出错的护栏，不是安全边界：见 [SECURITY.md](SECURITY.md)。
- 什么时候写给你，由会话自己判断，不一定每次都对。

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

- 上手（一台电脑，再经局域网中枢连几台）：[`docs/zh-CN/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.6.0/docs/zh-CN/getting-started.md)（英文版 [`docs/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.6.0/docs/getting-started.md)）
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
