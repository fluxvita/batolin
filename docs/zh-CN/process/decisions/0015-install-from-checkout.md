# 0015 从 checkout 装出 `batolin` 命令

> 实现类的决定：人从仓库的 checkout 出发，怎样得到 PATH 上一个能直接执行的 `batolin`，怎样升级、卸载。不改规格里的任何行为。接着 0002。

## 结论

- **`pnpm install` 之后跑 `pnpm cli:install`**：根目录 `scripts/cli-install.ts` 往一个 bin 目录写一个小的 sh 脚本 `batolin`（下面叫 shim）。shim 用安装时那个 Node.js 的绝对路径，直接跑 checkout 里的命令行源码 `packages/local/src/cli/main.ts`，参数原样传过去。
- **bin 目录默认 `~/.local/bin`**，`--bin-dir` 可以改；目录不存在就建。**不改任何 shell 配置文件**：bin 目录不在 PATH 上时，只打印要加的那一行。
- **升级**：`git pull`、`pnpm install`，然后再跑一次 `pnpm cli:install`（幂等，换了 Node.js 版本时必须重跑），最后 `batolin local stop`。常驻的本机进程一直跑着它启动时的代码，停下之后，下一个客户端会用新代码把它拉起来（4.13）。
- **卸载**：`pnpm cli:uninstall`，只删这个脚本自己写的 shim。数据目录不动。
- 不构建 `dist`，不用 `pnpm link --global`。0002 定的发布路径（`tsc` 编出 `dist`）不变；发布前要处理的问题（`dist` 里还引用着 `@batolin/protocol` 的 `.ts`）也留着，不在这里解决。

## 为什么跑源码

- **Node.js 会剥离 checkout 里的 TypeScript。** 0002 说 Node 不剥离 `node_modules` 里的 TypeScript，这条只管装进 `node_modules` 的包。checkout 里的 `@batolin/protocol` 是工作区软链，Node 按真实路径（`packages/protocol/src/…`）判断，不在 `node_modules` 下，所以照样剥离。测试一直就是这么跑的。Node 24.22.3 和 26.13.1 上，直接跑 `main.ts` 都没有实验性提示。
- **hook 和本机进程本来就跑源码。** 会话设置文件里写的 hook 命令是 `[process.execPath, <命令行入口>]` 这样的绝对 argv（不经 PATH，见 `hook/command.ts`），本机进程也是由 `process.execPath` 加入口拉起的。PATH 上的 `batolin` 也跑源码，三者就是同一份代码；要是它跑的是 `dist`，升级时漏了构建，人手上的命令和会话、本机进程就不是同一个版本，这种错很难查。
- **代价很小。** 冷启动（`batolin help`，十次的平均）：Node 26 上源码约 90 毫秒、`dist` 约 79 毫秒；Node 24 上约 96 毫秒、约 85 毫秒。`dist` 里 protocol 那部分同样要剥离，所以差得不多。

## 为什么用 shim，不用别的

| 做法 | 为什么不选 |
|---|---|
| shell 的 alias 或函数 | Claude Code 会话的 Bash 工具用的是非交互 shell，读不到 alias，会话调不到 `batolin`。 |
| 构建 `dist` 再 `pnpm link --global` | 要先 `pnpm setup` 配好 pnpm 的全局 bin 目录（改 shell 配置），每次升级都要重新构建，漏了就出现上面说的版本不一致；`link` 和 `unlink` 还和 pnpm 的全局状态绑在一起。 |
| `npm install -g ./packages/local` | 包会被复制进 `node_modules`：Node 不剥离那里的 TypeScript，`workspace:*` 的依赖也解析不了。 |
| shim 里写 `#!/usr/bin/env node` | fnm、nvm 这类工具会按目录切换 Node.js 版本，在某个项目目录里可能切到 24 以下；从图形界面或 launchd 起的进程，PATH 里可能根本没有 `node`。改成写入安装时那个 Node.js 的真实路径（`process.execPath`，fnm 下也是不随 shell 变化的路径），和 hook 的做法一致。 |

## shim 和两个脚本

- shim 是 `/bin/sh` 脚本，里面有一行标记（`# batolin-shim: …`），Node.js 路径和入口路径都按 sh 的单引号规则转义。它先检查这两样还在不在：Node.js 不在了（那个版本被卸载），提示到 checkout 里重跑 `pnpm cli:install`；入口不在了（checkout 挪走或删了），提示从 checkout 重新安装。这两种情况退出码是 `127`，和 shell 找不到命令时一样。4.13 的退出码约定管的是命令行跑起来以后的结果，这里命令行根本没跑起来。两样都在时 `exec`，参数原样传过去。`exec` 之前把 shim 自己的绝对路径放进环境变量 `BATOLIN_ENTRY`（用相对路径调用时补成绝对路径）：`exec` 之后进程里就看不到 shim 本身了，hook 要靠这个变量才能在会话开始时的提示里写出会话该用的命令（4.13，!268）。
- `cli-install`：
  - 先核对 Node.js 的主版本不低于 24；
  - 目标位置已有文件、但没有标记的（包括指向别处的符号链接），拒绝覆盖，原样留着；
  - 写到同目录的临时文件，再改名过去，shell 不会读到写了一半的文件；
  - 写完用 shim 跑一次 `batolin help` 自检；
  - 然后看 PATH：bin 目录不在上面时，打印要加的 `export PATH=…` 那一行；在上面、但更前面有别的 `batolin` 时，指出会先跑到那一个。
- `cli-uninstall`：
  - 没有 shim 时说「没有可删的」，按成功退出；
  - 有标记的才删，别的文件、符号链接一律不动；
  - 不停本机进程（要停先 `batolin local stop`），不动数据目录。
- 两个脚本都在根目录的 `scripts/`。根目录的 `typecheck` 和 `test` 把它们也算进去，测试在 `scripts/test/` 下，用临时的 HOME 和 bin 目录，不碰真实的 `~/.local/bin` 和 `~/.batolin`。

## 不在这里定的

- 发布到 npm 的包怎么装（`dist`，以及其中对 protocol `.ts` 的引用）。
