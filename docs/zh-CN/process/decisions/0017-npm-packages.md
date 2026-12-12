# 0017 发布到 npm

> 实现类的决定：batolin 怎样作为 npm 包发布、用户怎样装上、由谁在哪里发布。不改变规格里的任何行为。细化 0002「发布时用 `tsc` 编出 `dist`」那一句；和 0015（从 checkout 安装）并存；流水线见 0016。发布的流程照 saveslot（`fluxvita/saveslot` 的 `RELEASING.md` 和它的 release 工作流），规模更小，差别写在最后一节。

## 结论

- **发两个包**，都在 npm 组织 `fluxvita` 下，版本号始终相同：
  - `@fluxvita/batolin`：命令行、本机进程、自带的适配器，`bin` 是 `batolin`。用户装这一个，也只有它的接口是承诺的。
  - `@fluxvita/batolin-protocol`：纯协议模块，带类型声明。`@fluxvita/batolin` 依赖它；第三方的适配器、客户端也可以只依赖它。
- **仓库里的包名一并改成 `@fluxvita/*`**（`@fluxvita/batolin`、`@fluxvita/batolin-protocol`、`@fluxvita/batolin-cloud`），所有 import 跟着换。这是一次机械替换，单独一个提交。不用 npm 的别名依赖：那样源码里的名字和装出来的名字对不上。
- **云端首次公开不发包**：它现在还不能用。`@fluxvita/batolin-cloud` 保持 `private`，以后再定是发包还是出容器镜像。局域网中枢不在此列，它编进 `@fluxvita/batolin` 发布，见 0028。
- **用户的安装方式**：`npm install --global @fluxvita/batolin`。从 checkout 安装（0015）仍然是贡献者的做法。
- **版本由 Changesets 管**；发布从 `release/0.<minor>` 分支出；正式版由 release 工作流经 npm 的 trusted publishing 自动发布；预发布（rc）由维护者在本机发。这些都照 saveslot，细节在下面。

## 包里装什么，怎样装得上

### protocol 的 `.ts` 引用和 `workspace:*`

0002 记下的问题实测是这样的：把现在的两个包用 `pnpm pack` 打出来，再用 `npm install --global --offline` 装进一个临时 prefix，`batolin` 一跑就报 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`。原因是 `@fluxvita/batolin` 的 `dist` 里写的是 `import … from "@batolin/protocol/frame.ts"`，这个说明符解析到 `node_modules` 下 protocol 的 `src/frame.ts`，而 Node 不剥离 `node_modules` 里的 TypeScript。

做法：

- **protocol 也编译**：`tsc` 输出 `dist/*.js` 和 `dist/*.d.ts`。
- **只在发布出去的包里改 `exports`**：
  - 仓库里的 `exports` 保持 `"./*": "./src/*"`，开发和测试照旧直接跑源码（0002）。
  - 另外写一份 `publishConfig.exports`：`{"./*.ts": {"types": "./dist/*.d.ts", "default": "./dist/*.js"}}`。`pnpm pack` 和 `pnpm publish` 会用它替换掉 `exports`。这一点已经用 `pnpm pack` 核实过：打出来的 `package.json` 里 `exports` 就是这一份，`publishConfig` 里只剩 `access`。
  - 这样 `@fluxvita/batolin` 的 `dist` 里一个字都不用改：`"…/frame.ts"` 这个说明符在装好的包里解析到 `dist/frame.js`。在上面那个临时 prefix 里手工套上这份 `exports` 后实测过，`help`、`seat register`、`status`、`guide`、`hook print`、`doctor` 都正常。
- **`workspace:*`** 由 pnpm 在打包和发布时改写成确切的版本号，已经核实过。两个包的版本始终相同，钉确切版本没有问题。
- **`files` 白名单**：只发 `dist`、`LICENSE`、`NOTICE`、`README.md`。现在没有白名单，`src`、`test`、`tsconfig` 都会被打进去。构建用的 tsconfig 关掉 source map（`sourceMap: false`）：map 指向没打进包的源码，留着没用，JS 末尾的 `sourceMappingURL` 也会指向不存在的文件。
- **发布前的静态检查**（照 saveslot 的 `releaseProblems`，放进 `pnpm check`）：
  - 两个包都在 Changesets 的同一个固定组（fixed group）里；
  - `files`、`publishConfig.access: public`、`repository`、`homepage`、`bugs`、Node 版本范围都写齐；
  - `VERSION`（`packages/local/src/version.ts`）等于 `package.json` 的版本（已有测试）；
  - 云端是 `private`；
  - 除了彼此之间的 `workspace:*`，两个包没有任何运行时依赖（包括可选依赖和 peer 依赖），也没有安装或发布时会跑的脚本（`prepare`、`postinstall` 一类）；
  - `publishConfig` 里只有该有的键（不许指向别的 registry）；`@fluxvita/batolin` 的 `bin` 就是 `batolin`；
  - Changesets 没有 `ignore`，也没有 `linked` 组；
  - `VERSION` 按整行匹配，不会被一行注释骗过。

### `bin` 和各处的入口路径

- `bin` 指向 `dist/cli/main.js`，靠文件头的 `#!/usr/bin/env node` 运行；npm 在它的 bin 目录里放一个软链接。
- 以下几处路径都是按 `import.meta.url` 相对算出来的，`.ts` 和 `.js` 都认，所以装进 `node_modules` 后照样正确，在临时 prefix 里实测过：
  - 本机进程怎样拉起（`client.ts` 的 `LOCAL_MAIN`）；
  - 自带的适配器怎样拉起（`builtin-adapters.ts`）；
  - 实例的 hook 跑什么命令（`claude-code/main.ts` 的 `CLI_MAIN`）；
  - `doctor --probe` 用到的路径。
- 实例的 hook 是「这个 Node.js 加上 `node_modules` 里 `main.js` 的绝对路径」。它和全局装的包一样，绑定在当时那个 Node.js 版本上：换了 Node.js 版本就要重装全局的包，这是 npm 全局安装本来的性质。失效的 hook 会被 `batolin doctor` 指出来（4.13）。
- 人自己装的 hook（`hook print`、`hook install`）指向 `PATH` 上的入口；npm 安装下，就是 npm 放的那个软链接。按 4.13（!286）：
  - 入口所在的**目录**解析成真实路径，入口文件本身不跟着软链接走。这样用 fnm 时，PATH 上那个随 shell 存在的临时目录 `~/.local/state/fnm_multishells/<编号>/bin`，会被换成稳定的 `…/node-versions/<版本>/installation/bin`。
  - 解析出来的路径如果落在某个 Node.js 版本自己的目录下，照样写，但要提示：Node.js 换了版本，这个 hook 就会失效，建议换一种不随 Node.js 版本变的安装方式。
  - 这部分代码单独一个 MR，不等这一批。
- **0015 的 shim 和 `BATOLIN_ENTRY` 只在从 checkout 安装时才有。** npm 的 bin 是软链接，中间不经过 shim，所以 npm 安装下 hook 进程里没有 `BATOLIN_ENTRY`。会话开始时的提示要写出会话该用的命令（4.13），这种情况下要退回「`PATH` 上的入口」，或者「Node.js 加 `main.js`」。这一点由 adapter 处理。

## 版本号

- 1.0 之前版本号是 0.x。
- **Changesets**（开发依赖 `@changesets/cli`）：
  - `.changeset/config.json` 里，两个包放在一个固定组，云端是 `private`，不参加版本管理（`privatePackages.version: false`），`access: public`，`baseBranch: main`；
  - 用户看得到的改动，在同一个 pull request 里附一个 changeset（`pnpm changeset`）；
  - `CHANGELOG.md` 只由 `changeset version` 生成，不手写；
  - `VERSION` 跟着改：版本提交里的一个脚本步骤，有测试守着。
- 一次发布的 git 标签打在被发布的那个提交上（发布分支上的提交）。每个包一个，按 `changeset tag` 的写法（`@fluxvita/batolin@<版本>`、`@fluxvita/batolin-protocol@<版本>`）；整次发布再打一个 `v<版本>`。

## 分支和一次发布

- `main` 是下一个版本的开发线，所有 pull request 都指向 `main`。
- `release/0.<minor>`：某个 minor 版本进入发布前的最后阶段时从 `main` 切出来，此后只收修复，以及这次发布需要的文档和 CI 改动。改动先合进 `main`，再由维护者 `git cherry-pick -x` 挑到发布分支，不对发布分支开 pull request。发布分支受保护：不能强推，不能删除。
- **正式版**：
  1. 在发布分支上，`pnpm exec changeset status --verbose` 必须从上一个已发布的版本算出下一个版本号。然后维护者加一个提交 `chore(release): <版本>`：执行 `changeset version`（第一个正式版之前还要先 `changeset pre exit`），同时改 `VERSION`。
  2. 推到发布分支后，`check`（0016）在这次推送上跑一遍。
  3. release 工作流在 `check` 通过之后才跑（`workflow_run`，只认发布分支上推送触发的那次、而且结论是成功）。它先判断要不要发（`scripts/release-due.ts`，有测试）：
     - 以下几种情况拒绝，这次运行失败：
       - 分支名不是 `release/0.<数字>`；
       - 版本不属于这个分支的版本线（`release/0.2` 只发 `0.2.x`）；
       - 这个版本比 npm 上已有的某个版本低（从较老的发布分支发补丁版），更高版本的预发布也算，因为 `next` 指着它；这会把 `latest`、`next` 和 GitHub 上的「Latest」往回挪，所以只有最新的发布分支发版；
       - 问不到 npm（连不上、超时）：只有 `E404` 才算「npm 上没有」，别的失败一律当作失败，不当作「什么都没发过」。
     - 预发布模式下（有 `.changeset/pre.json`）、版本还是 0.0.0（发布分支刚切出、还没做版本提交）、或者**两个包**都已经有这个版本，就不发。只查 `@fluxvita/batolin` 不够：两个包是并行发的，如果一个发上去了、另一个失败了，用户装第一个时会因为依赖缺失而装不上；再跑一次时只要另一个还缺，就会接着发它。
     
     要发的话依次：构建，`pnpm smoke:install`（下一节），`pnpm changeset publish`（发成 `latest`，带 provenance，经 trusted publishing），补齐各包的标签（`changeset tag`，包括上一次运行已经发出、但没来得及打标签的包）和 `v<版本>`，再在单独的一步里推上去（只有这一步拿 GitHub 令牌，它只跑 git；`changeset tag` 是 `node_modules` 里的代码，不给它令牌），把每个包的 `next` 指到这个版本，建 GitHub Release（已经有了就不再建）。Release 的正文取两个包 changelog 里这个版本的条目，去掉固定组自己生成的那些行（只是依赖升了版本、「No changes in this release.」），每条只出现一次（`scripts/release-notes.ts`，照 saveslot 的过滤）。
     
     手动重跑（`workflow_dispatch`）时，工作流先向 GitHub 查这个提交上的 `check` 有没有通过，没通过就拒绝。
  4. 维护者读回：每个包 `npm dist-tag ls` 的 `latest` 和 `next` 都在这个版本上；在一个空目录里 `npm install --global --prefix <临时目录> @fluxvita/batolin@<版本>`，跑一次 `batolin help` 和 `batolin guide`；Release 页在。工作流没做成的，维护者照 `RELEASING.md` 手工补上。
  5. 用一个 pull request 把定版提交（版本号、changelog、用掉的 changeset）带回 `main`，下一个版本才能从已发布的版本往下算。这个 pull request 合进去，这次发布才算完。
- **预发布（rc）**：
  - `changeset pre enter rc`，再做版本提交。预发布模式下 release 工作流什么都不发。
  - 由维护者在本机的交互终端里发（npm 要二次验证）：`pnpm install --frozen-lockfile && pnpm build && pnpm smoke:install && pnpm -r publish --tag next --no-git-checks`。不用 `changeset publish`：预发布模式下它拒绝 `--tag`，不带 `--tag` 又会挂到 `rc` 上。中途断了重跑即可，已经发过的版本会跳过。
  - 发完 `pnpm changeset tag`，打 `v<版本>` 并推标签，建 GitHub 的预发布页，读回各包的 `next` 和 `latest`。
  - 预发布从本机发，不带 provenance（provenance 需要公开仓库和 GitHub 托管的 runner），用 `--tag next` 发。一个包在 npm 上的第一个版本，不管带什么 dist-tag，`latest` 可能也会被设上（没有确认过）：第一次预发布之后读回 dist-tags，如果 `latest` 也指向了这个 rc，就如实写在它的 Release 页上，等第一个正式版把它挪走。
- **补丁版**：修复先进 `main`，再挑到发布分支，版本提交，流程同正式版。

## `pnpm smoke:install`

照 saveslot 的做法，从一份干净的环境装一次，跑装好的命令，用临时的 `HOME` 和 npm prefix，不碰任何真实目录。差别在于不起本地 registry，而是直接装 tarball：

- 打出两个 tarball（`pnpm pack`，用的就是要发布的内容），检查内容：没有 `.ts` 源文件，没有 `test/`，有 `dist/cli/main.js`、`LICENSE`、`NOTICE`。
- `npm install --global --offline --prefix <临时目录>` 装这两个 tarball。`--offline` 保证不碰任何 registry；如果 `@fluxvita/batolin` 依赖的 protocol 版本和这个 tarball 对不上，安装就会失败，正好把它抓出来。环境变量是从零拼起来的：npm 的用户配置、全局配置（不然会去读 Node 安装目录下的 `etc/npmrc`）、cache 和 prefix 都指到临时目录；`pnpm pack` 也在这份环境里跑。
- 用临时 `HOME` 和一个短路径的数据目录（macOS 的 socket 路径不能超过 104 字节），按上手说明走一遍：
  - `help`、`guide`；
  - `seat register` 两个席位，一个给另一个 `send`，再从收件那边取到；
  - `status`、`doctor`（CI 上没有 Claude Code，自带的适配器是 `unavailable`，只当 warning）；
  - `hook print`：检查命令指向 npm 的 bin；
  - `hook install --config-dir <临时目录> --yes`：只写那个临时目录；
  - `local stop`；`local stop` 被拒时（在 Claude Code 会话里跑的命令，可能不被认作操作者），按核对过命令行的 pid 结束自己起的本机进程；最后还有自己的进程留着，就把它们结束掉，并判这次失败。
- 在 release 工作流里跑（ubuntu），维护者发 rc 之前也在本机跑（macOS）。check 工作流的 pull request 上不跑，避免每个 PR 都要构建打包。

注意：在 Claude Code 会话里执行的命令，本机进程可能把调用方认作会话而不是操作者（4.2），这时 `local stop` 这类只有操作者能用的命令会被拒绝；`smoke:install` 对此有上面那条兜底，在会话里跑也会清理干净。

## 凭据

- release 工作流用 npm 的 trusted publishing 发布：每个要发布的包在 npm 那边把 `fluxvita/batolin` 的 `release.yml`、environment `npm` 登记为可信的发布者，并打开「Allow npm publish」和「Allow npm dist-tag」。pnpm（12.12.1 及以后；本仓库是 12.14.0）拿这个 job 的 OIDC 令牌（`id-token: write`）换一个短期的 npm 令牌，用于 `pnpm publish` 和 `pnpm dist-tag`。仓库里不存任何 npm 令牌，`setup-node` 也不配 `registry-url`，否则它会往 `.npmrc` 里写令牌。
- 发布 job 运行在 GitHub environment `npm` 里，它的部署分支只允许 `main` 和 `release/**`：`workflow_run` 触发的那次运行在 `main` 上，手工重试在发布分支上。别的分支上改过的工作流副本拿不到 npm 认可的令牌。
- 但是，`workflow_run` 那次运行不管发的是哪个分支，ref 都是 `main`，所以 environment 的分支规则对它总是满足的。真正挡住发布的，是「谁能新建和推送 `release/**`」：`release/**` 的规则集必须限制新建（ruleset 的「Restrict creations」，或者经典分支保护的「Restrict pushes that create matching branches」）和推送，只给维护者。工作流自己再检查一遍分支名必须是 `release/0.<数字>`。否则，能新建一个 `release/x` 分支、往里放一个 npm 上还没有的版本、并让 `check` 通过的人，就能经 OIDC 把那个提交发出去。
- **审批**照 saveslot 的做法：正式版靠上面这些限制走工作流，不另设审批人；rc 由维护者在本机发，有 npm 的二次验证。
- 发布 job 的 checkout 不留令牌（`persist-credentials: false`，和 0016 的规矩一样）：带写权限的 GitHub 令牌只交给推标签的那一步，不在依赖安装（依赖的脚本）、构建、冒烟和发布的时候躺在 `.git/config` 里。发布 job 的 Node.js 钉到确切版本（`check` 跑的是各个大版本的最新版）。
- **第一次发布**：npm 只能给已经存在的包设置 trusted publisher，所以每个包的第一个版本，也就是第一个 rc，由 scope 的所有者在本机、带二次验证手工发布，不带 provenance。发完马上给它设置 trusted publisher。trusted publisher 设好后 2 天内没有发布过就会过期，所以在正式版之前不久再设。
- 工作流经 OIDC 发布过一次之后，把每个包的发布权限设为「Require two-factor authentication and disallow tokens」。
- 用到的 action 和 0016 一样，钉到提交 SHA；`contents: write`（推标签、建 Release）和 `id-token: write` 只给发布 job。

## 和 saveslot 的差别

| saveslot | batolin | 为什么 |
|---|---|---|
| 12 个包，另有自成版本线的包（`release-line.yml`） | 2 个包，一个固定组，没有自成版本线的包 | protocol 只给 `@fluxvita/batolin` 和第三方用，先跟主版本走；以后真有人单独用它、需要独立的版本节奏，再照 saveslot 拆出版本线。 |
| 容器镜像 `image.yml` | 没有 | 云端不发。 |
| soak（夜间和手动的属性搜索） | 先不做 | 还没有长时间跑的属性测试。 |
| `smoke:install` 起一个本地 registry（verdaccio），从它装 | 直接用 `npm install --offline` 装两个 tarball | batolin 本机这一侧没有第三方运行时依赖，两个 tarball 就是全部；`--offline` 同样能抓到版本对不上的依赖，而且不需要在 CI 上取 verdaccio。代价是没有走一遍「从 registry 按名字装」，这一步由发布后的读回（空目录里装一次）补上。 |
| `changesets:check`：要求 PR 带 changeset（或者写明不需要） | 第一个正式版之前先不强制，由维护者在审查时看 | 版本节奏还没稳定；发过一个正式版后再加。 |
| 文档中英两版对齐的检查 | 不适用 | 规格目前只有中文版（AGENTS.md）。 |

## 对已有决定的影响

- **0002**：
  - 「发布时用 `tsc` 编出 `dist`」细化为本文的做法：protocol 也编译，打包时套用 `publishConfig.exports`，加上 `files` 白名单；
  - 包名改成 `@fluxvita/*`；
  - 版本由 Changesets 管，发布照本文。
  - 本机这一侧没有运行时依赖、测试直接跑源码，这两条不变（Changesets 只是开发依赖）。
- **0015**：从 checkout 安装不变，仍然是贡献者的做法。README 的安装一节分成两部分：给用户的 npm 全局安装，和给贡献者的 checkout 安装。shim 和 `BATOLIN_ENTRY` 只属于后者。
- **0016**：
  - `check` 工作流还要在推到 `release/**` 时运行，因为发布工作流是在它通过之后才跑的；
  - 发布工作流和它用同样的规矩：action 钉 SHA，令牌只读，`contents: write` 和 `id-token: write` 只给发布 job。
- 仓库根目录加 `RELEASING.md`（英文，写规则；命令在工作流和脚本里），内容就是本文的流程。

## 不在这里定的

- 云端的发布方式（npm 包还是容器镜像）。
- 第一个公开版本的版本号（例如从 `0.1.0-rc.0` 开始），以及发版说明的写法（照 saveslot：rc 阶段就在 issue 里写稿请审）。
