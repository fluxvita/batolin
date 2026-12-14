# 上手

> 这是 [`docs/getting-started.md`](../getting-started.md) 的中文版，两份一一对应，一起维护。命令、参数和程序打印的输出照英文原样保留。

这一页先在一台机器上走一遍 batolin：两个 Claude Code 会话互相派活，其中一个用第二个 Claude 账号；再加第三个席位，有消息给它时 batolin 才把它拉起来。第 7 节接着把同一个局域网里的几台电脑经局域网中枢连起来。

下面用到的词：
- **席位**是一个会话参与时用的名字，在一条 **line** 上（line 是一组席位；默认的 line 叫 `default`）。
- **本机进程**是 batolin 在这台机器上、为你这个用户跑的后台进程。命令在需要时把它拉起来；它再拉起 batolin 自带的 Claude Code 适配器，由适配器去找、去起 Claude Code 会话。

下面的 `batolin` 命令都在你自己的终端里执行。Claude Code 会话可以替你执行几条接入命令（`start`、`account`、`hook`、`line use`）；要让它这样做，见 README 的 [For agents](../../README.md#for-agents-installing-batolin-for-your-user)。其余只给你用的命令照旧只给你用，会话里执行会被 batolin 拒绝，例如 `uninstall`、`ui`、`local stop`、`seat rebind` 和 `doctor --probe`。会话也不能接入看起来不像账号目录的目录、不能接入版本库工作区（git、Mercurial、Jujutsu、Subversion）里的目录，你执行过 `btl uninstall` 之后也不能执行 `btl start`。

## 1. 安装

需要 Node.js 24 或更新的版本，以及 Claude Code（`claude` 在你的 `PATH` 上）。

```sh
npm install --global @fluxvita/batolin@next
```

`@next` 装的是最新的预发布版，第 7 节（几台电脑）要用它；不带它，npm 装的是最新的正式版。这个包装上 `batolin` 和它的短名 `btl`；这一页用 `btl`。用 Node.js 版本管理器（fnm、nvm）时，装上的东西属于装它时用的那个 Node.js 版本：换了 Node.js 版本之后，要重新装 batolin、执行 `btl start`。要开发 batolin 本身，改为从检出的代码安装：见 README 的 [From a checkout](../../README.md#from-a-checkout)。

## 2. `btl start`

```sh
btl start
```

装上之后什么都不会自己起来；其余的由 `btl start` 来做，重复执行结果一样（升级之后、加了 Claude 账号之后都再执行一次）：

1. 拉起 batolin 的本机进程，或者把另一个版本的本机进程换掉。
2. 列出你的 Claude 账号：默认账号（`~/.claude`）、之前接入过的、正在跑的 Claude Code 会话用的账号，以及主目录下看起来像账号的目录（列出来，但不勾选）。用方向键移动、空格切换勾选、回车确定；最后一项用来加上它没找到的账号的路径。按 Ctrl-C 或 Ctrl-D 放弃，什么都不改。每个接入的账号都写进 batolin 的配置（`~/.batolin/config.json` 的 `adapters.claude-code.scan`），并在它的 `settings.json` 里装上 batolin 的 hook（先备份）。hook 在会话开始时告诉会话怎么用 batolin，并让消息等到它下一轮开始时再送进去，不打断它。每个账号还会放一份 batolin 的 skill（在它配置目录里的 `skills/batolin/SKILL.md`）：任务和把活交给别的会话有关时，Claude Code 会读它，它再让会话去看 `batolin guide`。
3. 只在第一次问当前 line：你不写 line 时命令作用于它（回车就是 `default`）；它和你在哪个目录里执行无关。并为这条 line 写出默认的规则文件（`~/.batolin/lines/<line>/rules.json`）。以后再执行只显示当前 line；用 `btl line use <line>` 换。
4. 检查一切（`btl doctor`），列出错误和警告，提示有几条说明（用 `btl doctor` 看），并说下一步做什么。

不在终端里时（例如 Claude Code 会话替你执行时），它什么都不问：`btl start --yes` 接入它本来会勾选的那些，`--account <配置目录>`（可以重复）指定账号，`--line <line>` 指定 line。

以后：`btl account add <配置目录>`、`btl account rm <配置目录>` 接入或拿掉一个账号；`btl line use <line>` 换当前 line；`btl uninstall` 拿掉 hook、停掉 batolin（`--purge` 连数据目录一起删）。

## 3. 起会话之前：信任和权限

**信任。** Claude Code 不肯在还没人接受过的目录里起会话，并且按项目记住这一点（一个 git 仓库算一个项目，即使它在你信任过的目录里面），也按配置目录记。在你的会话要工作的每个目录里，用每个要在那里用的账号各执行一次 `claude`，接受信任的提示。

**权限。** 后台会话没有人替它批准命令，所以事先放开 batolin 的命令，可以写在那个账号的 `settings.json` 里：

```json
{ "permissions": { "allow": ["Bash(batolin:*)"] } }
```

或者，对 batolin 拉起的席位，写在它的 `start.argv` 里：`["claude", "--allowedTools", "Bash(batolin:*)"]`。

**后台会话和 `PATH`。** Claude Code 在一个后台服务里跑后台会话，每个后台会话拿到的是最先拉起这个服务的那条命令的环境，不是你起它时那条命令的环境。如果那个 `PATH` 上没有 `batolin`，会话开始时的提示会改用完整路径写出这条命令（用 npm 装的，是 Node.js 加上 batolin 的脚本）。要让那里有 `batolin`，先停掉你的后台会话（一个都不剩时服务就退出），再从一个 `PATH` 上有 `batolin` 的终端起下一个。同样的原因，席位的凭据（`BATOLIN_CREDENTIAL`）只给需要它的那个进程，不要在会运行 `claude` 的 shell 里 `export` 它：如果恰好是那个 shell 拉起了后台服务，之后所有后台会话都带着这个凭据，都会被认成那个席位。batolin 拉起的席位，凭据经那个会话自己的设置传入，不经命令的环境，所以它自己的席位不会这样。

## 4. 开两个会话，给它们起名

在两个终端里：

```sh
claude                                              # your usual account
CLAUDE_CONFIG_DIR=/home/alice/.claude-work claude   # the second account
```

在第一个会话里执行 `/rename default:orch`，在第二个里执行 `/rename default:review`。只有会话名是 `<line>:<席位>` 时，会话才会被认领成那个席位；不带冒号的名字不算。也可以不改名，让会话里的 Agent 自己登记：`batolin seat register default:review`。这样登记的席位，之后会话改名，它的名字也不变。要等几秒：适配器每 2 秒找一次新会话。然后：

```sh
batolin status
```

会列出 `orch` 和 `review` 和它们的状态（等你时是 `idle`）。

会话开始时的提示还不知道它的名字，所以只说：如果这个会话的名字是 `<line>:<席位>` 的形式，它就是那个席位。被认领之后，在它第一条消息开始的那一轮开头，它会收到自己是哪个席位（装了 hook 时，见第 2 节）。

**line 的规则。** `btl start` 已经用默认规则写出了这条 line 的规则文件：这里是 `~/.batolin/lines/default/rules.json`（不是用 `btl start` 设定的 line，batolin 在它上面第一次出现席位时写出）。打开它看生效的限制；改它就改了限制（`batolin rules check` 会报出问题）。`batolin rules show` 打出一条 line 现在按的规则，只能靠不写某个键来表达的默认值也解释出来。要在还没有会话之前定好一条 line 的规则，先用 `batolin line init <line>` 写出它的默认文件。要回到默认，删掉文件，再执行 `batolin rules forget <line>`：它会重新写出默认文件。

## 5. 派活和等它做完

会话从 `batolin guide` 学怎么用 batolin。在 `orch` 里这样说，例如：

> Run `batolin guide`. Then ask the review seat to review the change in src/parser.ts, wait until it is done, and tell me what it said.

`orch` 用 `batolin send review -` 发出去，拿到一个消息 id，再用 `batolin wait review --until idle --after <id>` 等。消息在 `review` 会话里出现为一个以 `batolin <id> from seat orch` 开头的块；`review` 做完后用块里给出的那条 `reply:` 回复（`batolin reply <id>`，回复的内容从标准输入给），回复同样送到 `orch`。`review` 正在一轮里时发给它的消息，会放进这一轮。

一条消息送到时包了两层：batolin 自己的一批（第一行说明消息来自别的 Agent 或来源，不是你），以及 Claude Code 的说明（它来自另一个会话，不是你对任何事的批准）。两层都是为了让收到它的模型把它当成同事的请求，而不是你在说话。

`batolin log` 显示每一步（接受、交给会话、读了）。`batolin queue <席位>` 显示一个席位还没处理完的消息。

## 6. 有消息才启动的席位

先用这个席位要用的账号，信任它的工作目录（第 3 节）：

```sh
cd /home/alice/projects/app && claude    # accept the trust prompt, then exit
```

再在 `~/.batolin/config.json` 里、`adapters` 旁边声明它：

```json
{
  "seats": [
    {
      "name": "tester",
      "kind": "claude-code",
      "run": "on_message",
      "start": {
        "argv": ["claude", "--allowedTools", "Bash(batolin:*)"],
        "cwd": "/home/alice/projects/app",
        "prompt": "You are the tester seat. Run batolin guide, then do what the messages ask."
      }
    }
  ]
}
```

执行 `batolin status`，让它马上被采用。在 `orch` 里说：

> Ask the tester seat to run the unit tests and report the result, and wait for it.

`tester` 还没有会话。batolin 在一秒左右内起一个（`batolin status` 先显示它 `starting`，再显示 `working`），把消息交给它，席位做完后回复。用 `restart: transient`（默认）时，之后有消息来，它会再被拉起。

如果它的目录没被信任过，`tester` 显示为失败，`batolin doctor` 也会指出：照上面信任这个目录，再执行 `batolin seat clear tester`。

## 7. 几台电脑：局域网中枢

同一个局域网里不同电脑上的会话，经一个**中枢**互相联系：中枢是在其中一台电脑上跑的 batolin，别的电脑作为**设备**加入它。下面的一切都由你在你自己的终端里、在写明的那台电脑上执行。起中枢、加入设备、批准设备和确认提案都由你来做：会话可以告诉你执行什么。这些命令大多会被 batolin 拒绝在会话里执行；会话执行 `device rejoin` 和 `hub handover` 只会交出提案，确认仍然由你来做。

这种拒绝是防止会话出错的护栏，不是安全边界。被操纵的会话以你的操作系统用户运行，它可以换掉你 `PATH` 上的 `batolin`，或者读到你在里面输入的东西。要有边界，就用一个单独的操作系统用户跑中枢（7.1），并且只在你自己打开的终端里输入口令。

这里用到的词：
- 中枢上有**账号**，写成 `lan:<名字>`。第一个账号在中枢启动时建，是这个网络的**管理员**。
- 每台设备有一把**确认密钥**，用你在这台设备上选的**口令**锁着。改动网络的事（批准一台设备、共享一条 line、改规则、移交中枢）都是一份**提案**，要用对的账号的一台设备的确认密钥来确认。
- 设备加入时，两块屏幕上各显示一个**核对码**。比对了它们，你就知道批准的正是眼前的这台设备。

例子用两台电脑，`box`（中枢）和 `laptop`，在一个 `box` 的地址是 `192.168.1.20` 的网络里。

### 7.1 起中枢（在 box 上）

```sh
btl hub start
```

第一次启动时设置中枢。它问管理员账号的名字（`The administrator's account name:`），以及这台设备的确认密钥的口令，问两次。不在终端里时，用 `--admin <名字>` 和 `--passphrase-file <路径>`（一个只有你能读的文件）给出。它听这台电脑以太网或无线网卡上的私有地址，端口 7443；有几个时会问选哪个，`--listen <地址>[:<端口>]` 可以指定一个。

```
the hub is running (pid 4039), listening on 127.0.0.1:7443, 192.168.1.20:7443
certificate fingerprint: iJFCVn99Phil_YJtG5vRt5OJd6b0s1UTpy2aK2qsEPw
idle sleep: held off
other devices join with: batolin device join --lan 192.168.1.20
```

中枢用 mDNS 在局域网里宣告自己，不带地址的 `device join --lan` 就是这样找到它的；用 `--listen 127.0.0.1` 时它只听这台电脑，什么都不宣告。

中枢运行时，请求电脑不要因为空闲而睡眠（合上盖子照样睡）；请求不了的地方，`btl hub status` 把空闲睡眠显示为不可用，中枢照样跑。`--allow-idle-sleep` 让电脑可以睡眠。`btl hub status` 显示中枢的情况，`btl hub stop` 停掉它，`btl hub start` 按原样再起来。

**同一个用户。** 如果跑中枢的用户还有被 batolin 接入的 Claude 账号（第 2 节），这些账号的会话能直接改中枢的数据：批准设备、改规则。`hub start` 会说明这一点，并在继续之前问（`Go on? [y/N]`）；不在终端里时，`--same-user` 就是答「是」。别人要依靠的中枢，用一个没有 Claude 账号的单独的操作系统用户来跑。

### 7.2 让另一台电脑加入（在 laptop 上）

在那台电脑上装好 batolin 并执行 `btl start`（第 1、2 节）：batolin 接入了它的 Claude 账号，它的会话才会参与。然后执行中枢打印的那条命令：

```sh
btl device join --lan 192.168.1.20
```

不带地址时，它在网络里找中枢，列出来让你选。它为这台设备的确认密钥问一个新口令，问两次；这台电脑已经有确认密钥时，改为问那把密钥的口令。不在终端里时，给 `--passphrase-file <路径>` 和 `--account lan:<名字>`（你预期它被批准进的账号）。然后：

```
To approve this device, run on another device of yours: batolin device approve VQBC-WKMG
  user code (type it on your other device):        VQBC-WKMG
  check code (compare it there, do not type it):  V6PEC-1MKA2
If it shows another check code, refuse there. Waiting for the approval…
```

批准要在 5 分钟内做；过了时间，再执行一次 `device join`。

### 7.3 批准它（在 box 上）

```sh
btl device approve
```

只有一条加入在等时，它直接认领那一条；有几条时，列出来（序号、设备名、地址、从什么时候起）让你选。`btl device approve VQBC-WKMG` 带上新设备显示的用户码，认领的就是那一条。不论哪种，确保批准的正是眼前这台设备的，是接下来比对的核对码。它显示你要批准的是什么，然后问：

```
Proposal yqRGhACfYejyI_wnRoIu8Q: device.approve
  a new device that calls itself "laptop" asks to join lan:julian; compare the check code (at 2026-12-13T05:24:11.000Z, expires 2026-12-13T05:29:11.000Z)
  approve device "laptop" into your account
  its key: o9Y3dLOgd_96kPCV8zgz6MqEtl1FCmwFVM7ta9J64mo
  its confirm key: h5IAI0sW0pByARZVSilCwIZ6B0CG0Zqdj_VpJ-F6wTM
  check code: V6PEC-1MKA2 (refuse if the device is not at hand)
Is "laptop" at hand, and does it show the check code V6PEC-1MKA2? [y/N]
```

只有 laptop 就在你面前、而且显示的是同一个核对码时，才答 `y`。然后输入 box 的口令。批准的回答是 `approved: "laptop" joins your account`。在 laptop 上，`device join` 问 `This device was approved into the account lan:julian. Is it yours? [y/N]`，你答 `y` 之后：

```
joined the LAN hub https://192.168.1.20:7443 as “laptop” (o9Y3dLOgd_96kPCV8zgz6MqEtl1FCmwFVM7ta9J64mo); connected
```

`device approve` 只在终端里能用。`btl device approve --list` 列出等着批准的加入，`--reject <序号>` 清掉一个。

有提案在等这台设备确认时（这次批准、共享一条 line、改规则），`btl status` 在第一行说出来，`btl doctor` 给一条警告，说的是同一句：

```
1 proposal waits for this device's confirmation: batolin confirm
```

你在自己每台设备上执行的下一条命令，会显示你的账号发生了什么：

```
batolin: !! notices from the hub about your account:
batolin: !! 2026-12-13T05:24:18.000Z: device “laptop” was registered on your account (approved with a check code on one of your devices)
batolin: !! 2026-12-13T05:24:18.000Z: a confirm key was registered for your device “laptop” (confirmed on your device “box”)
batolin: !! if this was not you, look at your devices (batolin device list) and revoke one you do not know (batolin device revoke <name>)
```

`btl device list` 列出你账号下的设备和它们的核对码（7.11）。

### 7.4 共享一条 line（在 box 上），并参加它（在 laptop 上）

一条 line 在你共享它之前只在一台电脑上。中枢从它的规则文件（`~/.batolin/lines/team/rules.json`）开始，所以这条 line 要有一份：`btl line init team` 写出默认的那份（`btl line use team` 还会把它设成当前 line）。`default` 是每台电脑自己的 line，不共享。如果规则在 `star` 里写了一个中枢，那个中枢必须在 `devices` 里绑定到一台设备上。

在 box 上，把 line `team` 放到中枢上：

```sh
btl line share team
```

```
To put team on the hub, confirm at:
  batolin confirm IR-sdN7UieJnx0UWEX0W_g (on one of your devices)
Waiting for the confirmation… (nothing changes until then)
```

接着它显示这份提案，问 `Confirm it now with this device's confirm key? y: confirm, r: reject, anything else: leave it pending [y/r/N]`，再问 box 的口令：

```
team is on the hub, and this device takes part in it (confirmed); lines/team/rules.json is now the draft of its rules
```

在 laptop 上参加它（同样确认，用 laptop 的口令）：

```sh
btl device lines add team
```

```
this device takes part in team (confirmed)
```

`btl device lines` 列出一台设备参加的 line；`btl device lines remove <line>` 退出一条。

### 7.5 两台电脑上的会话

照第 4 节，在每台电脑上给会话起名：例如在 box 上的一个会话里 `/rename team:dev`，在 laptop 上的一个会话里 `/rename team:ops`。共享的 line 上，会话跨电脑互相联系，和在一台电脑上一样：在 `dev` 里，`batolin send ops -` 发给 laptop 的 `ops`，`ops` 用 `batolin reply <id>` 回复（第 5 节）。

共享的 line 上，会话被认领成某个席位之前，它的名字要先在中枢上登记。中枢拒绝（另一台设备占着这个名字，或者 line 的规则不允许），或者连不上中枢时，会话不会被认领：`batolin status` 不列出它，30 秒后、或者这条 line 的名字或规则一变就再去问。会话改名改到这样的名字上时，它仍是原来那个席位，`btl doctor` 会说它还是那个席位。

消息发出时关着机的电脑，回来之后会收到它，前提是在这条 line 的保留期内（除非 line 另有规定，是 14 天）。

**另一台电脑上有消息才启动的席位。** 常见的用法：你在一台电脑上工作，另一台上跑一个有消息才由 batolin 拉起的席位（第 6 节，`run: on_message`）。那台电脑上不用开着会话，但 batolin 要在那里跑。电脑开机时 batolin 不会自己起来：每次重启后执行一次 `btl start`，或者任何一条 `btl` 命令。共享的 line 上，这个席位的名字在那台电脑的 batolin 连上中枢时登记，加入 line 或者席位的声明变了时再登记一次。登记之前，发给这个席位的消息立即被拒：发件方的 `batolin send` 以 `unknown_name` 失败（`there is no seat tester on line team`），什么都不为它留着。登记之后，那台电脑可以关机：发给这个席位的消息在中枢上等着，在保留期内它回来时送到。

### 7.6 改规则

共享的 line 上，`~/.batolin/lines/team/rules.json` 是一份草稿：生效的规则是中枢上的。改草稿，然后交上去、当场确认：

```sh
btl rules push team
```

```
To change the rules of team, confirm at:
  batolin confirm FR-MvKb_caNMIPV6lObxYA (on one of your devices)
Waiting for the confirmation… (the rules in effect stay until then)
```

接着它显示这份提案，问 `Confirm it now with this device's confirm key? y: confirm, r: reject, anything else: leave it pending [y/r/N]`，再问你的口令：

```
Proposal FR-MvKb_caNMIPV6lObxYA: line.rules
  ...
  change the rules of line "team"
  nothing that may give more than before
  new rules:
  ...
```

```
the rules of team are changed (confirmed); they take effect here once pulled
```

确认页先列出可能比以前放得更宽的改动。在另一台设备上改之前，先用 `btl rules pull team` 把中枢的规则写进那里的草稿。

没有当场确认的提案（你答的不是 `y`，或者不在终端里执行、又没给 `--passphrase-file`）会等着。`btl confirm` 列出等你的账号确认的提案，让你选一个。`btl confirm <proposal id>` 确认一个，`btl confirm --reject <proposal id>` 拒绝它。

### 7.7 把中枢移交给另一台电脑

只有管理员能移交中枢。要从 box 移到 laptop，在 box 上执行：

```sh
btl hub handover laptop
```

先在那里确认：

```
Confirmed here. To be confirmed by lan:julian on the device "laptop", who runs: batolin hub accept
until it is confirmed there, withdraw it with: batolin confirm --reject rUjKcTjZDNT78WLZ_CRXdw
```

然后在 laptop 上。它问 laptop 的口令，并像 `hub start` 那样问同一个用户的事（7.1；不在终端里时用 `--same-user`）。它听这台电脑的私有地址上的 7443 端口，选地址的办法同 `hub start`；有几个时会问，不在终端里时要用 `--listen <地址>[:<端口>]`：

```sh
btl hub accept
```

```
this device is the hub now (pid 7718), at https://192.168.1.21:7443
certificate fingerprint: o9etC8ZcFBAjYEEvdVs-mLk03gCTeJq2MdYITfciUGo, epoch 2
the other devices follow it on their own (hub.moved)
```

旧中枢把一切交出去，再告诉每台设备新中枢在哪里。box 仍是这个网络的一台设备，也连到新中枢。

如果 `hub accept` 停在半路，laptop 上的 `btl hub status` 会说它停在哪一步、下一步做什么。再执行一次 `btl hub accept` 就接着做。`btl hub accept --abandon` 放弃它、删掉它在 laptop 上建的东西，只在安全的时候才做：
- laptop 还没请旧中枢交出网络之前，直接放弃；
- 请过之后，旧中枢回答说移交失败了（它不等了，10 分钟后）；
- 旧中枢连不上时，只在你确认它已经不在了、移交没有做成之后（在终端里问；不在终端里时用 `--old-hub-gone`）。如果旧中枢其实做成了移交，各台设备会跟着它去一个已经不存在的中枢，每台都要重新加入（7.8）。

### 7.8 离开过的电脑

移交时关着机的设备，回来之后 7 天内会跟上中枢。连不上自己中枢的设备，`btl doctor` 会显示；超过 7 天没连上过（或者从来没连上过）时，doctor 还会说怎么重新加入：

1. 在你一台连着的设备上，把它标成重新加入（24 小时内有效）：

   ```sh
   btl device rejoin desk
   ```

   ```
   marked to join again for 24 hours: on that device, batolin device join --lan <hub address> --rejoin
   ```

2. 在离开过的那台设备上：

   ```sh
   btl device join --lan 192.168.1.21 --rejoin
   ```

   它问这台设备的口令（它的确认密钥不变），再显示一个核对码，你照 7.3 用 `btl device approve` 比对、批准。它的名字和 line 照旧。

### 7.9 中枢的地址变了

中枢会跟着它那台电脑在同一块网卡、同一个网络上的地址走（例如换了一个 DHCP 租约），设备也会自己重新找到它。如果它的地址没了，或者不再合格（笔记本到了另一个网络），中枢只听这台电脑，中枢那台电脑上的 `btl doctor` 报一个错误。要给它一个地址：

```sh
btl hub stop
btl hub start --listen 192.168.1.30
```

不给端口时端口不变。证书也不变，所以设备会在新地址找到中枢。

### 7.10 忘了口令

- **一台设备忘了，另一台还能用：**在另一台设备上，用 `btl device list` 找到它，用 `btl device revoke <名字>` 吊销它（7.11）。然后在忘了口令的那台设备上：

  ```sh
  btl device reset-key
  ```

  ```
  this device's key is replaced: zxVYMlmQBIetWHMkPSPaboH5fANtkZDruZsnEPF3OlE
  it has left https://192.168.1.20:7443
  its confirm key went with the old device (kept as confirm-key.replaced-20261213T074324Z.json); joining makes a new one under a new passphrase
  join again with: batolin device join --lan 192.168.1.20
  ```

  然后执行它给出的那条命令。`device join` 问一个新口令，你照 7.3 从另一台设备批准它。它作为一台新设备加入：重新加上它的 line（7.4）。
- **管理员在每台设备上都忘了：**在中枢那台电脑上、中枢运行时，分两步重设。第一步在换掉密钥之前会先问（不在终端里时用 `--yes`）：

  ```sh
  btl device confirm-key reset --local
  ```

  ```
  A new confirm key is made; the old one is kept as ~/.batolin/confirm-key.replaced-20261213T052506Z.json.
  This device confirms nothing until the hub registers the new key. On this machine,
  the owner of the hub's data directory runs (with the administrator's name):
    batolin hub user reset <name> --local --key ~/.batolin/confirm-key-reset.json
  ```

  ```sh
  btl hub user reset julian --local --key ~/.batolin/confirm-key-reset.json
  ```

  ```
  julian's confirm keys are revoked; the new one is registered for the device o9Y3dLOgd_96kPCV8zgz6MqEtl1FCmwFVM7ta9J64mo.
  That device confirms with its new passphrase now. The administrator's other devices confirm
  nothing until they are revoked and join again (batolin device join --lan).
  ```

  如果中枢用单独的用户跑，第一条命令以你执行，第二条以那个用户执行，那个文件要复制到那个用户读得到的地方。你的别的设备会收到通知（`btl doctor` 在那里显示 7 天）。如果不是你做的，去看中枢那台电脑。

  你的别的设备现在什么都确认不了。在中枢那台电脑上吊销它们每一台（`btl device revoke <名字>`），再在每一台上照上面执行 `btl device reset-key` 和 `btl device join --lan <地址>`。

### 7.11 丢了的设备

你的一台电脑丢了或被偷了，从你的另一台设备上吊销它。先找到它：

```sh
btl device list
```

```
"desk"  T0NF0-V1M4X  last seen 2026-12-13T07:01:57.185Z
"box"  2X9P4-2FY4H  last seen 2026-12-13T07:01:45.164Z
"laptop"  8E3WA-YJPVV  this device  last seen 2026-12-13T07:01:51.166Z
```

每一行是你账号下的一台设备：名字、核对码、哪一台是这台设备，以及它最后一次连上的时刻。你认不出的设备，或者你没比对过的核对码，就是要吊销的。然后吊销它，照 7.4 当场确认：

```sh
btl device revoke desk
```

```
Proposal mZX7aO6t35fRAX7gkw8zcg: device.revoke
  proposed by lan:julian on device "laptop" at 2026-12-13T07:01:57.000Z, expires 2026-12-13T07:16:57.000Z
  revoke device "desk" (0CrwbDQnftcYBkP_4HN_mpxXla1VN8uzOlMJIgc_oAE), for good:
  its names on every line released, what the relay holds for it dropped, its token and its confirm key void
  to be used again, it joins anew
...
the device "desk" is revoked
```

之后 `btl device list` 把它显示为 `revoked`；它留在列表里，所以一台被吊销后又重新加入的设备会出现两次，其中一次是吊销了的。拿着它的人不能再以它的身份连上，也不能用它确认任何事。你自己这台设备不能这样吊销：要用 `btl device reset-key`，它会吊销并换掉密钥。局域网中枢上，管理员最后一台没吊销的设备不能被吊销。

### 7.12 局域网中枢上的 `btl doctor`

`hub:` 那一行显示连接的情况（`connected`、`connecting`、`offline`）。另外它可能报出：

| 报出的情况 | 级别 | 怎么办 |
|---|---|---|
| 中枢不在线，并写明这台设备最后连上的时刻 | warning | 看看中枢那台电脑开着没有。过了 7 天，重新加入（7.8）。 |
| 这台设备被吊销了 | error | 它再也连不上中枢；见 7.11。 |
| 管理员的确认密钥在中枢那台电脑上被重设了 | warning | 如果不是你做的，去看那台电脑。 |
| 两个中枢在宣告这个网络 | warning | 停掉不该跑的那个。 |
| 中枢开启了但没在跑（在中枢那台电脑上） | error | `btl hub start`。 |
| 中枢的数据属于一个接入了 Claude 账号的用户（在中枢那台电脑上） | warning | 用单独的用户跑中枢（7.1）。 |
| 中枢的局域网地址没了（在中枢那台电脑上） | error | 见 7.9。 |
| 空闲睡眠没有挡住（在中枢那台电脑上） | info | 会给出原因；中枢照样跑。 |

在会话里执行时，`doctor` 不检查中枢那台电脑；要检查，在你自己的终端里执行。

## 出问题时

- 先看 `batolin doctor`。`built-in adapter: claude-code unavailable` 表示本机进程的 `PATH` 上没有 `claude`；`backoff` 表示适配器一直在退出（它的输出在 `~/.batolin/adapter-claude-code.log`）。`batolin doctor --verbose` 还会列出 Claude Code 的后台服务在环境里带着什么。
- 升级 Claude Code 之后，`batolin doctor` 可能提示这个版本还没有为 `turn` 实测过：消息照样送到，在会话空闲时、或者它来取时。`batolin doctor --probe`（它会起一个测试会话，用掉一点额度）启用 `turn`。
- `batolin status` 没列出某个会话：检查它的名字正好是 `default:<席位>`，并且它的账号是 batolin 会去找的：`btl account ls` 列出它们，`btl account add <配置目录>` 加一个。
- `batolin log --seat <席位>` 显示这个席位的消息经历了什么。
- 要暂时停掉本机进程：`batolin local stop`。batolin 拉起的会话照常跑，下一个本机进程会重新认领它们。要全部停掉，包括这些会话，并拿掉 hook：`btl uninstall`（`btl start` 会重新启用 batolin）。
