# 上手

> 这是 [`docs/getting-started.md`](../getting-started.md) 的中文版，两份一一对应，一起维护。命令、参数和程序打印的输出照英文原样保留。

这份指南分两部分，外加一个附录：

- **第一部分：一台电脑**（第 1–7 节）。两个 Claude Code 会话互相派活，其中一个用第二个 Claude 账号；第三个席位有消息给它时 batolin 才把它拉起来；Antigravity 的对话、dsh 的会话和 Claude Code 的会话一起参与。
- **第二部分：几台电脑**（第 8、9 节）。同一个局域网里的几台电脑经局域网中枢连起来，每台上都可以有 Claude Code 和 Antigravity。第 9 节讲另一个人怎么用自己的电脑和账号，在你的一条 line 上和你一起干活。
- **附录：交给你的 Agent。** 可以交给你自己的 Agent（例如 Claude Code）的提示词，让它把它能做的那部分装好；每一部分、每种电脑各一段。

每一节开头写明**谁来做**：哪些 Agent 可以替你做，哪些要你自己做。属于你的那些步骤，会话来执行时 batolin 会拒绝；这种拒绝是防止会话出错的护栏，不是安全边界。

下面用到的词：
- **席位**是一个会话参与时用的名字，在一条 **line** 上（line 是一组席位；默认的 line 叫 `default`）。
- **本机进程**是 batolin 在这台机器上、为你这个用户跑的后台进程。命令在需要时把它拉起来；它再拉起 batolin 自带的适配器（Claude Code 的，以及你接入 Antigravity、dsh 之后它们的），由适配器去找、去起会话。

下面的 `batolin` 命令都在你自己的终端里执行。Claude Code 会话可以替你执行几条接入命令（`start`、`account`、`hook`、`line use`、`line init`）；要让它这样做，见写给 Agent 的[安装步骤](../install-for-agents.md)（英文）。其余只给你用的命令照旧只给你用，会话里执行会被 batolin 拒绝，例如 `uninstall`、`ui`、`local stop`、`seat rebind` 和 `doctor --probe`。会话也不能接入看起来不像账号目录的目录、不能接入版本库工作区（git、Mercurial、Jujutsu、Subversion）里的目录，你执行过 `btl uninstall` 之后也不能执行 `btl start`。

# 第一部分：一台电脑

## 1. 安装

**谁来做**：Agent 可以替你做（见写给 Agent 的[安装步骤](../install-for-agents.md)（英文））。

需要 Node.js 24 或更新的版本，以及 Claude Code（`claude` 在你的 `PATH` 上），而且已经打开过一次、登录好了：还没有用过的账号，`btl start` 会跳过。Antigravity 可有可无：它的桌面应用、命令行 `agy`，或者两样都有。dsh 0.3 也可有可无（第 7.2 节）。

```sh
npm install --global @fluxvita/batolin
btl --version
```

`btl --version` 打出的版本应当和 `npm view @fluxvita/batolin version --prefer-online` 给的一样。打出的是更旧的版本时，是 npm 用了它缓存的元数据：照那个版本号装，`npm install --global @fluxvita/batolin@<版本>`。

装的是最新的正式版；`@fluxvita/batolin@next` 装的是最新的预发布版。这个包装上 `batolin` 和它的短名 `btl`；这一页用 `btl`。用 Node.js 版本管理器（fnm、nvm）时，装上的东西属于装它时用的那个 Node.js 版本：换了 Node.js 版本之后，要重新装 batolin、执行 `btl start`。要开发 batolin 本身，改为从检出的代码安装：见 README 的 [From a checkout](../../README.md#from-a-checkout)。

## 2. `btl start`

**谁来做**：Agent 可以替你做，不在终端里执行，接入你写明的账号（见本节末尾）。

```sh
btl start
```

装上之后什么都不会自己起来；其余的由 `btl start` 来做，重复执行结果一样（升级之后、加了 Claude 账号之后都再执行一次）：

1. 拉起 batolin 的本机进程，或者把另一个版本的本机进程换掉。
2. 列出你的 Claude 账号：默认账号（`~/.claude`）、之前接入过的、正在跑的 Claude Code 会话用的账号，以及主目录下看起来像账号的目录（列出来，但不勾选）。用方向键移动、空格勾选、回车确定；最后一项用来加上它没找到的账号的路径。默认账号和以前接入过的不能在这里取消（以前接入过的，拿掉用 `btl account rm`；默认账号拿不掉，只能把 batolin 的 hook 去掉：`btl hook uninstall --config-dir ~/.claude`，下次 `btl start` 会再装上）。找到的别的宿主（Antigravity、dsh）各问一次，默认是 No。这些和第 3 步都问完才开始写：在其中哪一问按 Ctrl-C 或 Ctrl-D 都是放弃，什么都不改。已经接入的不再问。每个接入的账号都写进 batolin 的配置（`~/.batolin/config.json` 的 `adapters.claude-code.scan`），并在它的 `settings.json` 里装上 batolin 的 hook（先备份）。hook 在会话开始时告诉会话怎么用 batolin，并让消息等到它下一轮开始时再送进去，不打断它。每个账号还会放一份 batolin 的 skill（在它配置目录里的 `skills/batolin/SKILL.md`）：任务和把活交给别的会话有关时，Claude Code 会读它，它再让会话去看 `batolin guide`。
3. 只在第一次请你选一条默认的 line（Pick a default line），也就是当前 line：你不写 line 时你的命令作用于它（回车就是 `default`；会话里的命令不写 line 时作用于 `default`，所以 Agent 要写明 line，例如 `btl status <line>`）；它和你在哪个目录里执行无关。并为这条 line 写出默认的规则文件（`~/.batolin/lines/<line>/rules.json`）。以后再执行只显示当前 line；用 `btl line use <line>` 换。
4. 检查一切（`btl doctor`），列出错误和警告，提示有几条说明（用 `btl doctor` 看），并说下一步做什么。
5. 在你自己的终端里、检查没有发现错误时，问一次你是不是几台电脑一起用。回车是「Not now」（现在不用）；别的选项见第 8 节，以后随时用 `btl start --several` 回到这一步。

如果有 Antigravity 的数据目录（`~/.gemini/antigravity` 或 `~/.gemini/antigravity-cli`），还会问一次「Should batolin work with Antigravity too?」，以前接入过的不问；答 Yes 会做什么见第 7 节。还没打开过 Antigravity（没有 `~/.gemini/config`）时，它不问，只写明原因。

不在终端里时（例如 Claude Code 会话替你执行时），它什么都不问：`btl start --yes` 接入它本来会勾选的那些（默认账号、之前接入过的、正在跑的 Claude Code 会话用的账号），`--account <配置目录>`（可以重复）指定账号：这时不再接入正在跑的会话用的账号，默认账号（`~/.claude` 在的话）和之前接入过的照样接入，`--line <line>` 指定 line。不在终端里时它从不接入 Antigravity；要接入用 `btl account add --host antigravity --yes`（第 7 节）。

以后：`btl account add <配置目录>`、`btl account rm <配置目录>` 接入或拿掉一个账号；`btl line use <line>` 换当前 line；`btl language zh`、`en` 或 `system` 选 batolin 在终端里对你用哪种语言（0.4.0 起）；`btl uninstall` 拿掉 hook、停掉 batolin（`--purge` 连数据目录一起删）。

**退回上一个版本。** 没有当中枢的电脑，直接装回上一个版本就行，数据照旧能用。中枢那台电脑，升到 0.7.0 会改中枢数据的存法，所以先留一份升级前的，留 14 天，`btl start` 会写明。这段时间里想退回，先不要卸载：执行 `btl local go-back`，它说清会没有什么，把那一份换回去，再写出接下来执行哪几条。`btl local go-back --undo` 反悔。这一份里有名字、规则、账号和中枢的密钥，没有消息；只有你读得到。你是管理员，删掉自己的一条 line 或者一个账号时，它也跟着整份删掉，动手之前会先告诉你。

## 3. 起会话之前：信任和权限

**谁来做**：你自己。接受宿主的信任提示、决定会话不问你就能执行什么，都由你来定。

**信任。** Claude Code 不肯在还没人接受过的目录里起会话，并且按项目记住这一点（一个 git 仓库算一个项目，即使它在你信任过的目录里面），也按配置目录记。在你的会话要工作的每个目录里，用每个要在那里用的账号各执行一次 `claude`，接受信任的提示。

**权限。** 后台会话没有人替它批准命令，所以事先放开 batolin 的命令。`btl start` 接入账号之后会问一次「Let sessions run batolin's commands without asking you?」，默认是不：不放开时，Claude Code 在会话每次执行 batolin 命令之前都问你。放开之后，那个账号的每个会话都能不经询问执行任何 batolin 命令，包括给别的席位发消息（也就能让它们起来干活）、声明新席位。以后随时能改：`btl account allow-batolin` 放开，加 `--undo` 收回，写上配置目录就只改那一个账号；不在终端里时用 `btl start --allow-batolin`。它往账号的 `settings.json` 里写下面这一项，你也可以自己写；batolin 写的，`--undo` 和 `btl uninstall` 会拿掉：

```json
{ "permissions": { "allow": ["Bash(batolin:*)"] } }
```

或者，对 batolin 拉起的席位，写在它的 `start.argv` 里：`["claude", "--allowedTools", "Bash(batolin:*)"]`。

**沙箱。** 宿主在沙箱里执行命令时，不要把 batolin 的 socket（`~/.batolin/batolin.sock`）放进沙箱的放行清单，也不要为它放行全部 Unix socket：沙箱里的程序连上它，就能让 batolin 在沙箱外面写文件、起会话。dsh 的沙箱管写文件、不管网络：在 macOS 上，只读的 dsh 会话里的命令照样连得上 batolin，别把它当成关严的。

**后台会话和 `PATH`。** Claude Code 在一个后台服务里跑后台会话，每个后台会话拿到的是最先拉起这个服务的那条命令的环境，不是你起它时那条命令的环境。如果那个 `PATH` 上没有 `batolin`，会话开始时的提示会改用完整路径写出这条命令（用 npm 装的，是 Node.js 加上 batolin 的脚本）。要让那里有 `batolin`，先停掉你的后台会话（一个都不剩时服务就退出），再从一个 `PATH` 上有 `batolin` 的终端起下一个。同样的原因，席位的凭据（`BATOLIN_CREDENTIAL`）只给需要它的那个进程，不要在会运行 `claude` 的 shell 里 `export` 它：如果恰好是那个 shell 拉起了后台服务，之后所有后台会话都带着这个凭据，都会被认成那个席位。batolin 拉起的席位，凭据经那个会话自己的设置传入，不经命令的环境，所以它自己的席位不会这样。

## 4. 开两个会话，让它们加入

**谁来做**：会话由你打开，由你叫它参加；命令由会话里的 Agent 执行。

**只有一个账号的**，在两个终端里都执行 `claude`，接着往下做。

**有第二个账号的**，要先让 batolin 接入它：没有接入的账号，消息送不进它的会话。先用那个账号打开一次、登录、退出，再在你自己的终端里接入：

```sh
CLAUDE_CONFIG_DIR=~/.claude-work claude   # once: log in, then exit
btl account add ~/.claude-work
```

然后在两个终端里：

```sh
claude                                    # your usual account
CLAUDE_CONFIG_DIR=~/.claude-work claude   # the second account
```

在一个会话里说这一句就够了：

> 参加 batolin。

Agent 按它手上的活给自己起名字，写明这个席位负责什么，再用一句话告诉你它选了什么。想改就跟它说。不用给会话改名：会话叫什么都行。

也可以由你指定它当哪个席位。为了照着做下面几步，对第一个会话说：

> 加入 batolin 的 default 这条 line，当 orch。

对第二个说同样的话，换成 `review`。Agent 执行 `batolin join default:orch`，然后告诉你它现在是哪个席位、这条 line 上还有谁。Claude Code 第一次可能要你批准这条命令（怎么事先放开见第 3 节）。然后：

```sh
batolin status
```

会列出 `orch` 和 `review` 和它们的状态（等你时是 `idle`）。表头在中文终端里是中文：`UNDELIVERED`（未送达）是有几条消息在等这个席位；`USAGE`（额度）是消息这一小时还能叫醒它几次（`seat_hour`）、今天还能叫醒这条 line 上的席位几次（`line_day`）；`SAME`（同名）是还有哪些开着的会话和它同名；`NOTE`（备注）写的是不寻常的地方。

- **席位一直是 `unknown`、消息又在等**，可能是它那个会话的账号没有接入：`btl account ls` 列出已经接入的。用 `btl account add <配置目录>` 接入，再让那个会话重新加入。

- **关掉再打开**（`claude --resume`），会话还是那个席位；`/clear` 之后也还是（它的账号里装了 batolin 的 hook 时，见第 2 节）。
- **已经有别的会话是那个席位时**，这个会话排队，那个一关就自动接手。已经是别的席位的会话不排队，先让它离开原来的。会话关着的时候席位被别的会话接走了的，再打开时会告诉它，它不会自己抢回来：让它重新加入。
- **不想再当席位**，让它离开这条 line（`batolin leave`）：会话照常继续，只是没有席位。席位和在等它的消息都留着，这个会话或者别的会话都能再坐上去。关掉窗口不算离开：消息先等着，再打开，会话还是那个席位。
- **要把席位彻底删掉**，在你自己的终端里执行 `btl seat unregister <席位>`：席位没有了，在等它的消息也作废。（写在 `config.json` 里的席位用 `btl seat rm`，见第 6 节。）
- **把席位换给另一个会话**：用 `btl session ls` 看开着哪些会话，再在你自己的终端里执行 `btl seat rebind review <会话 ID>`。席位的消息和规则不变；原来的会话照常继续，只是没有席位，batolin 启动的那种会在空闲时停掉。
- **line 不存在时**，例如写错了，加入不会新建它，而是列出已有的 line。要新建就说明白，Agent 会加上 `--new-line`。
- **会话不是你以为的那个席位时**，`batolin status` 在末尾说明原因和怎么办。Claude Code 会话的名字写的是你的某条 line、却当不了席位的，也列在那里并给出能用的名字，例如 `Default:Dev`：line 和席位的名字只能用小写字母、数字、`-` 和 `_`。也可能是因为会话名：从 0.7.0 或更早升级上来的电脑上，名字写成 `<line>:<席位>` 的会话会按名字被认领成那个席位，改名就跟着换，加入过的除外。新装的电脑不看会话名。新装的也想按名字认领，在 `config.json` 的 `adapters` 里给那种宿主写 `"claim": "named"`。

会话在它第一条消息开始的那一轮开头，会收到自己是哪个席位（装了 hook 时，见第 2 节）。

**line 的规则。** `btl start` 已经用默认规则写出了这条 line 的规则文件：这里是 `~/.batolin/lines/default/rules.json`（不是用 `btl start` 设定的 line，batolin 在它上面第一次出现席位时写出）。打开它看生效的限制；改它就改了限制（`batolin rules check` 会报出问题）。`batolin rules show` 打出一条 line 现在按的规则，只能靠不写某个键来表达的默认值也解释出来。要在还没有会话之前定好一条 line 的规则，先用 `batolin line init <line>` 写出它的默认文件。要回到默认，删掉文件，再由你自己执行 `batolin rules forget <line>`（会话里执行会被拒绝）：它会重新写出默认文件。

## 5. 派活和等它做完

**谁来做**：Agent 们，在你吩咐其中一个之后。

会话从 `batolin guide` 学怎么用 batolin。在 `orch` 里这样说，例如：

> Run `batolin guide`. Then ask the review seat to review the change in src/parser.ts, wait until it is done, and tell me what it said.

`orch` 用 `batolin send review -` 发出去，拿到一个消息 id，再用 `batolin wait review --until idle --after <id>` 等。消息在 `review` 会话里出现在一个以 `[batolin]` 开头的批里，是一个第一行为 `From orch · reply: batolin reply <id>` 的块（`<id>` 是短的，取消息 id 的末尾几位）；`review` 做完后用这条命令回复（回复的内容从标准输入给），回复同样送到 `orch`。`review` 正在一轮里时发给它的消息，等这一轮结束再一起送到，最多等两分钟；要它停下时加 `--urgent`，那一条马上送。会话可以用 `--mark question`、`done` 或 `progress` 说明这条消息是什么：要对方回答、交代的事做完了、还在做。这是发件方自己说的，batolin 不核实。

`orch` 不必占着自己的一轮等。用 `batolin send review --notify -` 发，它就可以结束这一轮：`review` 做完了，或者没收到这条消息，batolin 发一条消息叫醒它；`review` 卡住了，例如在等你批准，之前也会说一次。`review` 回复了的，只收到回复。这只能用在同一台电脑上的席位。

席位多了，就写明每个负责什么。在你自己的终端里：

```sh
echo "Reviews changes to the parser." | btl seat describe review --name "Parser review" -
```

`batolin status` 把它列在席位下面；你让一个会话去找合适的席位时，它照这个挑。会话在你吩咐时改自己的。名称只给人看：命令和规则里仍然写 `review`。换了会话，名称和描述还跟着席位。你别的电脑上也看得到（第二部分），协作者看不到。它们只说明这个席位做什么，不是权限，对读到它的会话也不是指令。

line 也可以写明是做什么的：`btl line describe`，选项相同，不写 line 时是当前 line，写了就是那一条。会话在加入时和 `batolin status` 里看得到。参加这条 line 的人都看得到，只有它的所有者能改。

一条消息送到时包了两层：batolin 自己的一批（第一行说明消息来自别的 Agent 或来源，不是你），以及 Claude Code 的说明（它来自另一个会话，不是你对任何事的批准）。两层都是为了让收到它的模型把它当成同事的请求，而不是你在说话。

`batolin log` 显示每一步（接受、交给会话、读了）。`batolin queue <席位>` 显示一个席位还没处理完的消息。

### 5.1 你不在的时候：页面

**谁来做**：你。会话打不开这个页面。

```sh
btl ui
```

在浏览器里打开 batolin 的页面：你的各条 line、上面的席位，以及它们在做什么。用页面的时候，这条命令一直在那个终端里运行；按 Ctrl-C 停掉。

- **会话需要你时会写给你。** 有只有你能定的事、你交代的事做完了，或者出了问题时，它会写。走之前说一声更稳妥，例如「我先走了，做完告诉我」。这些消息在页面的「For you」里，各条 line 的都在一起，等你答复的排在最前。`btl status` 会说有几条。
- **就在那里回答。** 会话收到的是你发来的消息。撤不回的事，以及会话在它自己窗口里问的（例如批准一个权限），仍然到那个窗口里回答。
- **给席位写消息**：在页面上打开那个席位写，或者在你自己的终端里用 `btl send review -`（内容从标准输入给）。它在会话这一轮结束时送到；页面上选「Now」，或者加 `--urgent`，马上送。
- **新建席位**用「New seat」。页面先给你看要写进 `config.json` 的内容，再写。第 6 节在终端里做同一件事，也说明席位要先有什么。

## 6. 有消息才启动的席位

**谁来做**：信任目录由你来做；声明席位是一条命令（`btl seat add`），你吩咐了 Agent 就可以执行，你再看一眼它写了什么。会话里不能给席位指定自己的启动命令，也不能用跳过询问的权限模式：这两样由你在自己的终端里做。

先用这个席位要用的账号，信任它的工作目录（第 3 节）：

```sh
cd ~/projects/app && claude    # accept the trust prompt, then exit
```

再声明它：

```sh
btl seat add tester --host claude-code --cwd ~/projects/app
```

它先列出要写什么、问一次（不在终端里要带 `--yes`），备份 `config.json`，batolin 立即采用这个席位。不带 `--cwd` 时是当前目录；`--run always` 或 `manual` 改它什么时候起；`--prompt`、`--account <配置目录>` 设其余的；自己的启动命令写在 `--` 之后。`btl seat add` 往 `~/.batolin/config.json` 里写的是下面这些，你也可以手写。由会话执行时，它不写 `--allowedTools`：会话能不问就执行什么，由你来定。要是你没有为那个账号放开 batolin 的命令（第 3 节），这样的席位要回消息时可能没有人批准；你自己加上这一项，或者放开那些命令。

不要这个席位了：`btl seat rm tester`。它先说明会没掉什么、问一次；正在做的一轮先做完，新消息马上不收，没送到的消息会告诉发件方。

```json
{
  "seats": [
    {
      "name": "tester",
      "kind": "claude-code",
      "run": "on_message",
      "start": {
        "argv": ["claude", "--allowedTools", "Bash(batolin:*)"],
        "cwd": "/Users/alice/projects/app",
        "prompt": "You are the tester seat. Run batolin guide, then do what the messages ask."
      }
    }
  ]
}
```

手写的话，执行 `batolin status`，让它马上被采用。要暂停一个席位，用 `btl seat stop`；从文件里删掉它，10 分钟后它没送到的消息就作废了。在 `orch` 里说：

> Ask the tester seat to run the unit tests and report the result, and wait for it.

`tester` 还没有会话。batolin 在一秒左右内起一个（`batolin status` 先显示它 `starting`，再显示 `working`），把消息交给它，席位做完后回复。用 `restart: transient`（默认）时，之后有消息来，它会再被拉起。

如果它的目录没被信任过，`tester` 显示为失败，`batolin doctor` 也会指出：照上面信任这个目录，再执行 `batolin seat clear tester`。

## 7. 同一台电脑上的 Antigravity、dsh、Codex 和 OpenCode

### 7.1 Antigravity

**谁来做**：接不接入 Antigravity 由你选；你吩咐了，Agent 可以替你执行命令。对话当哪个席位由你说。

Antigravity 只有一个登录，桌面应用和命令行 `agy` 共用，所以 batolin 把它当成一个账号。先打开一次 Antigravity（应用或 `agy`）：接入要用到它的配置目录 `~/.gemini/config`，还没有时会停下并说明。然后在 `btl start` 问到它时答 Yes（第 2 节）就接入了，或者：

```sh
btl account add --host antigravity --yes
```

它在 `~/.batolin/config.json` 里写上 `adapters.antigravity.enabled`，并把 batolin 的插件放进 `~/.gemini/config/plugins/batolin/`，应用和 `agy` 都会加载它。`btl account rm --host antigravity` 把它拿掉，`btl uninstall` 也会。如果 `~/.gemini` 或 `~/.gemini/config` 是符号链接（例如指向 dotfiles 仓库），batolin 不往那里装插件，`btl doctor` 会说明。

**让对话成为席位。** 和 Claude Code 的会话一样，让它加入（「加入 batolin 的 default 这条 line，当 dev」）。对话里的 Agent 执行：

```sh
batolin join default:dev
```

命令行（`agy`）的对话，加入之后和 Claude Code 的会话一样：消息叫得醒它，关掉再打开还是那个席位，席位被占着时会排队。它要认得出那个 `agy` 在跑哪个对话：装好 batolin 的插件之后开的 `agy`，或者用 `agy --conversation=<ID>` 打开的，都认得出。

桌面应用的对话，和认不出来的，加入之后有三点不同，`batolin join` 会说明：
- 消息叫不醒它：要等到它下一轮开始时送到，也就是你下次给它写东西时。
- 关掉再打开，它还是那个席位，但没有人替它占着：别的会话加入同一个席位，就接走了。
- 已经有别的会话是那个席位时，它不排队：加入时只说席位被占着，过后再让它加入。

在按会话名认领席位的电脑上（第 4 节），在 Antigravity 应用里把标题改成 `<line>:<席位>` 的对话占得住席位。

对话在 batolin 带给它的第一条消息里得知自己是哪个席位，在它下一轮开始时。它的子代理不算这个席位：`batolin join`、`send`、`reply` 都由对话自己来执行。

**什么送得到对话里，什么时候送到。**
- 命令行（`agy`）的对话，不论是 batolin 启动的、加入的，还是标题是 `<line>:<席位>` 的：给它的消息会叫醒它。它空闲时，batolin 带着这条消息在它上面另跑一轮 `agy`；它正在一轮里时，消息等这一轮结束。你正开着这个对话的窗口时，窗口不显示那一轮，重新进入对话才看得到，除非让它在窗口里等（见下）。
- 桌面应用的所有对话，和上面说的认不出来的：batolin 叫不醒它。消息等到这个对话下一轮开始时送到，也就是你下次给它写东西时。

**让消息在你开着的窗口里处理。** 跟对话说：「加入 batolin 的 line default，当 dev，并在这个窗口里等消息」（已经是席位的就说「在这个窗口里等 batolin 的消息」）。它会把 `batolin listen` 放在后台；消息来了，它的下一轮就在那个窗口里开始，你看得到。你自己打的字照常处理。
- 你不说就不开：每条不用回复的消息要多花一次模型调用。
- 消息 15 秒内没有在窗口里被取走的（例如窗口关了），batolin 照原来的办法另跑一轮。
- `agy` 执行 batolin 的命令之前可能会问你，没人在的话，回复就等在那里。在 `agy` 的沙箱里，命令还可能先失败一次，再由 `agy` 放到外面执行，多花一次模型调用。
- 不要了：让它执行 `batolin listen --off`，或者离开席位。
- 只用于终端里的命令行，不用于桌面应用，也不用于 batolin 启动的席位。在 macOS 上试过。

**有消息才启动的席位**，同第 6 节，`kind` 写 `"antigravity"`：

```json
{
  "seats": [
    {
      "name": "researcher",
      "kind": "antigravity",
      "run": "on_message",
      "start": {
        "argv": ["agy"],
        "cwd": "/Users/alice/projects/app",
        "prompt": "You are the researcher seat. Run batolin guide, then do what the messages ask."
      }
    }
  ]
}
```

batolin 在那个目录里用命令行起这个对话，之后发给这个席位的每条消息都接着同一个对话。这样的一轮里没有人批准工具调用，Antigravity 按它自己的设置，本来要问你的就拒绝；席位要用的，在 Antigravity 的设置里放开。

**进入**命令行的对话用 `agy --conversation=<conversation id>`；应用的对话在应用里打开。

**只管 batolin 启动的席位。** 不想让 batolin 按标题认领对话，就在 `~/.batolin/config.json` 的 `adapters.antigravity` 下写 `"claim": "launched"`：batolin 只接管它自己启动的对话，不按标题认领任何对话。`claude-code` 也有同样的设置，在那里是不按会话名认领。

### 7.2 dsh

**谁来做**：装 dsh、建它的 profile、配好模型和密钥由你做。接不接入 dsh 由你选；你吩咐了，Agent 可以替你执行命令。会话当哪个席位由你说。

**装 dsh 0.3。** batolin 配合的是 dsh 0.3（npm 包 `@deepseek-ai/dsh`）：

```sh
npm install --global @deepseek-ai/dsh
dsh --version      # should print 0.3.something
```

如果你的 `PATH` 上排在前面的是另一份 dsh（例如给终端界面用的旧版本），留着它，在下面的 `btl account` 命令里用 `--dsh <路径>` 指明 0.3 的那一份。照 dsh 的提示配好一次模型提供方的密钥（例如在 `dsh web` 里）。batolin 从不读 dsh 的密钥和配置。

**给 batolin 的席位建一个 profile。** batolin 启动的席位在一个专用的 dsh profile 里跑，你日常用的 profile 保持原样。接入了 dsh 之后，`btl start` 会多一项替你建它（默认不勾；不在终端里用 `--dsh-seat-profile`）；`btl seat add` 声明 dsh 席位时，那个 profile 还没有也会问你要不要建。手动建，就用 dsh 的 `sdk` 模板建一个，只建一次：

```sh
dsh --profile batolin --from-default-profile sdk < /dev/null
```

它在 `~/.dsh/profiles/` 下建好 `batolin` 这个 profile 就退出；不带 `< /dev/null` 时，建好后它会等输入，按 Ctrl-D 结束。只执行一次：再执行会用模板的新副本替换这个 profile，你在里面改的都会丢。提供方和模型由 batolin 指明（见下），所以这个 profile 不用配模型；要配的是席位干活需要的权限（见下）。

**接入 dsh：**

```sh
btl account add --host dsh --profile web
```

它接入 `~/.dsh` 这个 dsh 账号，并用 dsh 自己的 `dsh plugin` 命令把 batolin 的 dsh 插件装进你指定的 profile：你打开 dsh 的 web 用的那一个（这里是 `web`）。batolin 靠这个插件看到你在那里开的会话。它先列出要改什么，问一次。别的 `DSH_HOME` 就写出它的目录：`btl account add --host dsh <DSH_HOME> --profile web`。不带 `--profile` 时只接入账号：batolin 启动的席位能用，你自己开的会话看不到。`btl account rm --host dsh` 把它拿掉，插件一起拿掉；`btl uninstall` 也会。

`~/.dsh` 是你日常用的 dsh，所以只有你自己接入它，它才算一个账号。`btl start` 会问要不要接入 dsh，默认是 No；接入别的 `DSH_HOME` 也不会顺带接入 `~/.dsh`。

**有消息才启动的席位**，同第 6 节，写明 dsh 要用的提供方和模型：

```sh
btl seat add coder --host dsh --cwd ~/projects/app --provider <provider> --model <model>
```

它在 `batolin` 这个 profile 里跑，`--profile` 可以换一个；`--account <DSH_HOME>` 指另一个 dsh 目录。它写进去的是 `"kind": "dsh"`，profile 在 `argv` 里，模型在 `options` 里：

```json
{
  "seats": [
    {
      "name": "coder",
      "kind": "dsh",
      "run": "on_message",
      "start": {
        "argv": ["dsh", "--profile", "batolin"],
        "cwd": "/Users/alice/projects/app",
        "prompt": "You are the coder seat. Run batolin guide, then do what the messages ask.",
        "options": { "provider": "<provider>", "model": "<model>" }
      }
    }
  ]
}
```

`provider`、`model` 写 dsh 对它们的叫法。别的 `DSH_HOME` 在 `start` 里加 `"env": { "DSH_HOME": "<它的目录>" }`。每一批消息，batolin 在那个 profile 里起一个 dsh 进程，接着这个席位的会话跑一轮，然后退出。那时你正在 dsh 的 web 里开着这个会话的话，dsh 不让第二个进程进来：batolin 过一会儿再试。

**它的 API 密钥**最好存在 dsh 里（dsh web 的 Models）。要给一个席位单独的密钥，把放密钥的变量名写进 `start.env_pass`，例如 `"env_pass": ["DEEPSEEK_API_KEY"]`；值取自启动 batolin 后台进程时的环境，不会存下来。以后每次启动 batolin 都要有这个变量，重启电脑之后也是，没有的话席位会登录不上。之后才设的变量，要重启才取得到：先 `btl local stop`，再在设了这个变量的终端里执行 `btl start`。变量名里有 `KEY`、`SECRET`、`TOKEN` 或 `PASSWORD` 的，dsh 不会传给席位执行的命令；用别的名字，那些命令就读得到。不要把密钥本身写进 `start.env`：它会留在 `config.json` 里，也留在 `config.json.bak` 里，那是 batolin 上次改它之前存的一份（0.4.1 之前，还会留在 batolin 的记录里）。

**审批。** 这样的一轮里没有人来批准工具调用，所以本来会问你的，dsh 当场拒绝；Agent 拿到错误接着做，你在席位的会话记录里看得到（见下）。在 `batolin` 这个 profile 里放开席位要用的权限，或者在 `start` 里把 `"permission_mode"` 设成 dsh 的预设之一：`read-only` 或 `workspace-write`。

**可写的席位在 `PATH` 上找得到什么。** 在 `workspace-write` 里的席位（`start` 没写 `permission_mode` 时也是它），拿到的是你的 `PATH` 去掉会话写得到的目录（它的工作目录、临时目录）和相对路径的项。项目自己的工具写路径执行，或者用 `pnpm exec`、`npx`。去掉了哪些，`btl doctor` 会列出来。不要拿主目录当这种席位的工作目录：会话写得到 batolin 自己的文件或 dsh 的程序的，batolin 不启动它，`btl doctor` 和 `btl status` 会写明是哪一样。

**席位干过活的仓库，你自己在里面跑 git 之前**，先看一眼 `.git/hooks` 和 `.git/config`：dsh 的沙箱允许会话改它们，而你的 git 会在沙箱外面执行它们指明的程序。

**你在 dsh 里开的会话。** 你打开 dsh 用的 profile 里装了 batolin 的插件时（升级 batolin 之后，先执行一次 `btl start`），照第 4 节让会话加入（「加入 batolin 的 default 这条 line，当 dev」）：它用自己的 `batolin` 工具加入，之后也用这个工具以席位的身份发消息、回复。会话要用 dsh 的 Standard 模式：Chat 模式（dsh 0.3.0-rc.3 起）里没有 batolin 的工具，加入、发消息、回复都不行。关掉再打开，还是那个席位。它关着的时候，消息等着它；关满三分钟之后，别的会话加入这个席位就会接手，连同那些消息。标题是 `<line>:<席位>` 的会话也会被认领。给它的消息：它在干活时，在当前这一步之后进入这一轮；它空闲时，开始新的一轮。有一个限制：dsh 的 web 在一个进程里跑它所有的会话，所以在那里执行的 `batolin` 命令认不出自己在哪个会话里。工具认得出；用命令查看时写明 line（`batolin status <line>`）。开着的 dsh 接着用它已经装载的那份插件，直到你重启它，或者它重新装载插件（你在它里面改动了某个插件时）。重启总是管用。`btl doctor` 会说哪个 dsh 还在用旧的；更新 batolin 而插件没有变时，没有旧的，也不用重启。

**看席位的会话**：`btl seat show coder --follow --transcript`（只读，只在这台电脑上，只给你本人）。没有命令能进入一个 dsh 会话；在 dsh 的 web 里打开它。

### 7.3 Codex 和 OpenCode（试用）

**谁来做**：接不接入由你决定；你吩咐了，命令 Agent 可以执行。

0.4.0 起可以用。先在你自己的终端里看 `btl guide --host codex` 或 `btl guide --host opencode`：这样的席位能做什么、花不花额度、哪些还没有试过。然后：

```sh
btl account add --host codex
btl seat add reviewer --host codex --cwd ~/projects/app   # a git repository

btl account add --host opencode   # OpenCode 2.6, logged in with a provider's key
btl seat add reader --host opencode --cwd ~/projects/app
```

只有 batolin 启动的会话能当席位，你自己打开的加入不了。这样的席位默认只能读文件。

# 第二部分：几台电脑

## 8. 几台电脑：局域网中枢

**谁来做**：你自己，在你自己的终端里、在写明的那台电脑上。Agent 可以在每台电脑上安装 batolin、执行 `btl start`（第 1、2、7 节），也可以给会话起名；下面改动网络的步骤都由你来做。

同一个局域网里不同电脑上的会话，经一个**中枢**互相联系：中枢是在其中一台电脑上跑的 batolin，别的电脑作为**设备**加入它。下面的一切都由你在你自己的终端里、在写明的那台电脑上执行。起中枢、加入设备、批准设备和确认提案都由你来做：会话可以告诉你执行什么。这些命令大多会被 batolin 拒绝在会话里执行；会话执行 `device rejoin` 和 `hub handover` 只会交出提案，确认仍然由你来做。

这种拒绝是防止会话出错的护栏，不是安全边界。被操纵的会话以你的操作系统用户运行，它可以换掉你 `PATH` 上的 `batolin`，或者读到你在里面输入的东西。要有边界，就用一个单独的操作系统用户跑中枢（8.1），并且只在你自己打开的终端里输入口令。

这里用到的词：
- 中枢上有**账号**，写成 `lan:<名字>`。第一个账号在中枢启动时建，是这个网络的**管理员**。
- 每台设备有一把**确认密钥**，用你在这台设备上选的**口令**锁着。改动网络的事（批准一台设备、共享一条 line、改规则、移交中枢）都是一份**提案**，要用对的账号的一台设备的确认密钥来确认。
- 设备加入时，两块屏幕上各显示一个**核对码**。比对了它们，你就知道批准的正是眼前的这台设备。

例子用两台电脑，`box`（中枢）和 `laptop`，在一个 `box` 的地址是 `192.168.1.20` 的网络里。

**由 `btl start` 带着做。** `btl start` 最后会问几台电脑的事，`btl start --several` 直接到这一步。它替你按顺序执行 8.1 到 8.4 的命令：
- 在 `box` 上选「Start a hub on this computer」（在这台上起中枢）：它起中枢，共享你选的一条 line 或者新建一条（`team`），然后等另一台电脑来加入，来了就请你批准。
- 在 `laptop` 上选「Join a hub that is there already」（加入已有的中枢）：它列出在附近找到的中枢，也可以输入地址；等批准之后，让你选要参加的 line。

每个问题、口令和核对码都和下面各节里的一样，一样不少。中途停下时，做完的保留，并写明还没做什么，再执行 `btl start --several` 就从那里接着做。

### 8.1 起中枢（在 box 上）

```sh
btl hub start
```

第一次启动时设置中枢。它问管理员账号的名字（`The administrator's account name:`），以及这台电脑的 batolin 口令，问两次：由你自己定，不是电脑的登录密码。它锁着这台设备的确认密钥。不在终端里时，用 `--admin <名字>` 和 `--passphrase-file <路径>`（一个只有你能读的文件）给出。它听这台电脑以太网或无线网卡上的私有地址，端口 7443；有几个时会问选哪个，`--listen <地址>[:<端口>]` 可以指定一个。

```
the hub is running (pid 4039), listening on 127.0.0.1:7443, 192.168.1.20:7443
certificate fingerprint: iJFCVn99Phil_YJtG5vRt5OJd6b0s1UTpy2aK2qsEPw
idle sleep: held off
other devices join with: batolin device join --lan 192.168.1.20
```

中枢用 mDNS 在局域网里宣告自己，不带地址的 `device join --lan` 就是这样找到它的；用 `--listen 127.0.0.1` 时它只听这台电脑，什么都不宣告。

中枢运行时，请求电脑不要因为空闲而睡眠（合上盖子照样睡）；请求不了的地方，`btl hub status` 把空闲睡眠显示为不可用，中枢照样跑。`--allow-idle-sleep` 让电脑可以睡眠。`btl hub status` 显示中枢的情况，`btl hub stop` 停掉它，`btl hub start` 按原样再起来。

**同一个用户。** 如果跑中枢的用户还有被 batolin 接入的 Claude 账号（第 2 节），这些账号的会话能直接改中枢的数据：批准设备、改规则。`hub start` 会说明这一点，并在继续之前问（`Go on?`）；不在终端里时，`--same-user` 就是答「是」。别人要依靠的中枢，用一个没有 Claude 账号的单独的操作系统用户来跑。

### 8.2 让另一台电脑加入（在 laptop 上）

在那台电脑上装好 batolin 并执行 `btl start`（第 1、2 节）：batolin 接入了它的 Claude 账号，它的会话才会参与。然后执行中枢打印的那条命令：

```sh
btl device join --lan 192.168.1.20
```

不带地址时，它在网络里找中枢，列出来让你选。它为这台电脑问一个新的 batolin 口令，问两次；这台电脑已经有确认密钥时，改为问那把密钥的口令。不在终端里时，给 `--passphrase-file <路径>` 和 `--account lan:<名字>`（你预期它被批准进的账号）。然后：

```
Check code (compare it there, do not type it): V6PEC-1MKA2
Look at the hub's computer: if batolin start waits there, it asks about this device now. If nothing asks there, run on that computer, or on another device of yours:
  batolin device approve VQBC-WKMG
Approve it only if the check code shown there is this one. Waiting for the approval…
```

批准要在 5 分钟内做；过了时间，再执行一次 `device join`。Mac 上中枢那台明明开着、这台却一直连不上的，见 8.12 末尾。

### 8.3 批准它（在 box 上）

```sh
btl device approve
```

只有一条加入在等时，它直接认领那一条；有几条时，列出来（序号、设备名、地址、从什么时候起）让你选。`btl device approve VQBC-WKMG` 带上新设备显示的用户码，认领的就是那一条。不论哪种，确保批准的正是眼前这台设备的，是接下来比对的核对码。它显示你要批准的是什么，然后问：

```
Make the computer "laptop" one of yours
  a new device asks to join lan:alice; compare the check code (asked for at 13:24, open until 13:29)
  Once approved, it is a computer of yours: it can take part in every line of yours, give your sessions work and, with a passphrase of its own, change rules, invite people, and approve or revoke computers of yours. Approve only computers of your own.
  the name it gives itself:
  │ "laptop"
  its key: o9Y3dLOgd_96kPCV8zgz6MqEtl1FCmwFVM7ta9J64mo
  its confirm key: h5IAI0sW0pByARZVSilCwIZ6B0CG0Zqdj_VpJ-F6wTM
  check code: V6PEC-1MKA2 (refuse if the device is not at hand)
  Id yqRGhACfYejyI_wnRoIu8Q (device.approve)

◆  Does that computer show V6PEC-1MKA2 too, and whose is it?
│  ○ The same, and it is mine
│  ○ It is somebody else's
│  ● It is not the same, or I am not adding a computer
│
│  ↑↓ or m/t/n move · enter choose
└
```

只有 laptop 就在你面前、显示的是同一个核对码、而且是你自己的电脑时，才选第一项（按 `m` 再回车）。别人的电脑不要这样批：批准以后它就和你自己的电脑一样；请别人加入用 `btl hub user add <name>`。然后输入 box 的口令。批准的回答是 `approved, it joins your account: "laptop"`。在 laptop 上，`device join` 问 `This device was approved into the account lan:alice. Is it yours?`，你答 `y` 之后：

```
joined the LAN hub https://192.168.1.20:7443 as “laptop” (o9Y3dLOgd_96kPCV8zgz6MqEtl1FCmwFVM7ta9J64mo); connected
```

`device approve` 只在终端里能用。`btl device approve --list` 列出等着批准的加入，`--reject <序号>` 清掉一个。

有提案在等这台设备确认时（这次批准、共享一条 line、改规则），`btl status` 在第一行说出来，`btl doctor` 给一条警告，说的是同一句：

```
1 thing waits for you to confirm: batolin confirm
```

你在自己别的每台设备上执行的下一条命令，会显示你的账号发生了什么（box 上不说：laptop 就是在那里批准的）：

```
batolin: !! notices from the hub about your account:
batolin: !! 2026-12-13T05:24:18.000Z: device “laptop” was registered on your account (approved with a check code on one of your devices)
batolin: !! 2026-12-13T05:24:18.000Z: a confirm key was registered for your device “laptop” (confirmed on your device “box”)
batolin: !! if this was not you, look at your devices (batolin device list) and revoke one you do not know (batolin device revoke <name>)
```

`btl device list` 列出你账号下的设备和它们的核对码（8.11）。

### 8.4 共享一条 line（在 box 上），并参加它（在 laptop 上）

一条 line 在你共享它之前只在一台电脑上。中枢从它的规则文件（`~/.batolin/lines/team/rules.json`）开始，所以这条 line 要有一份：`btl line init team` 写出默认的那份（`btl line use team` 还会把它设成当前 line）。`default` 是每台电脑自己的 line，不共享。如果规则在 `star` 里写了一个中枢，那个中枢必须在 `devices` 里绑定到一台设备上。

在 box 上，把 line `team` 放到中枢上：

```sh
btl line share team
```

它显示这份提案，问 box 的 batolin 口令；输了口令就是确认（空着回车是先不确认）：

```
team is on the hub, and this device takes part in it (confirmed); lines/team/rules.json is now the draft of its rules
```

如果这条 line 有名称或描述（第 5 节），`btl line share` 在你确认之前先显示出来：参加这条 line 的人都会看到。

在 laptop 上参加它（同样确认，用 laptop 的口令；可以一次给几条 line）：

```sh
btl device lines add team
```

```
this device takes part in team (confirmed)
```

`btl device lines` 列出一台设备参加的 line；`btl device lines remove <line>` 退出一条。

**删除一条 line。** `btl line remove <line>` 把一条 line 整个删掉：它的席位、席位的消息，还有 `config.json` 里的声明。它先列出会没的东西，包括还有几条消息在等，问一次；删了撤不回来。规则文件挪到 `~/.batolin/removed/`，不删。你开着的会话照常继续，只是没有席位了。

- 你共享过的 line，中枢上的也一起删，用你的口令确认。你别的电脑会在 `btl status` 里说哪条 line 删掉了、什么时候清掉它们自己的部分：从得知起 7 天。在那台电脑上，`btl line keep <line>` 把它留下来，只当那台电脑自己的 line；`btl line remove <line>` 马上清。
- 别人的电脑只是退出这条 line，上面什么都不清。
- 别人共享给你的 line，只从这台电脑上删。
- 中枢上有一条你的、这台电脑没有参加的 line：`btl line remove <line> --on-hub`。

### 8.5 两台电脑上的会话

照第 4 节，在每台电脑上让会话加入：例如在 box 上的一个会话里说「加入 batolin 的 team 这条 line，当 dev」，在 laptop 上的一个会话里说同样的话，当 `ops`。共享的 line 上，会话跨电脑互相联系，和在一台电脑上一样：在 `dev` 里，`batolin send ops -` 发给 laptop 的 `ops`，`ops` 用 `batolin reply <id>` 回复（第 5 节）。

共享的 line 上，会话被认领成某个席位之前，它的名字要先在中枢上登记。中枢拒绝（另一台设备占着这个名字，或者 line 的规则不允许），或者连不上中枢时，会话不会被认领：`batolin status` 在末尾列出它和原因，30 秒后、或者这条 line 的名字或规则一变就再去问。会话改名改到这样的名字上时，它仍是原来那个席位，`btl doctor` 会说它还是那个席位。

消息发出时关着机的电脑，回来之后会收到它，前提是在这条 line 的保留期内（除非 line 另有规定，是 14 天）。

**另一台电脑上有消息才启动的席位。** 常见的用法：你在一台电脑上工作，另一台上跑一个有消息才由 batolin 拉起的席位（第 6 节，`run: on_message`）。那台电脑上不用开着会话，但 batolin 要在那里跑。电脑开机时 batolin 不会自己起来：每次重启后执行一次 `btl start`，或者任何一条 `btl` 命令。共享的 line 上，这个席位的名字在那台电脑的 batolin 连上中枢时登记，加入 line 或者席位的声明变了时再登记一次。登记之前，发给这个席位的消息立即被拒：发件方的 `batolin send` 以 `unknown_name` 失败（`there is no seat tester on line team`），什么都不为它留着。登记之后，那台电脑可以关机：发给这个席位的消息在中枢上等着，在保留期内它回来时送到。

**Claude Code 和 Antigravity 一起用。** 跨电脑时宿主是什么无所谓：同一条共享的 line 上，box 上的 Claude Code 会话和 laptop 上的 Antigravity 对话按名字互相联系。例如在 box 上把一个 Claude Code 会话起名为 `team:orch`；在 laptop 上接入 Antigravity（第 7 节），在 `team` 这条 line 上声明一个有消息才启动的席位 `dev`（第 7 节）。在 `orch` 里，`batolin send dev -` 启动 laptop 上的对话，和 Claude Code 的席位一样（上面），之后的消息也叫得醒它。

### 8.6 改规则

共享的 line 上，`~/.batolin/lines/team/rules.json` 是一份草稿：生效的规则是中枢上的。改草稿，然后交上去、当场确认：

```sh
btl rules push team
```

它显示这份提案，问你的 batolin 口令；输了口令就是确认（空着回车是先不确认）：

```
Change the rules of the line "team"
  ...
  nothing that may give more than before
  new rules:
  ...
```

```
the rules of team are changed (confirmed); they take effect here once pulled
```

确认页先列出可能比以前放得更宽的改动。在另一台设备上改之前，先用 `btl rules pull team` 把中枢的规则写进那里的草稿。

没有当场确认的提案（你空着回车，或者不在终端里执行、又没给 `--passphrase-file`）会等着。`btl confirm` 显示它；有几份时先列出每份是做什么的，让你选一份。`btl confirm <proposal id>` 确认一个，`btl confirm --reject <proposal id>` 拒绝它。

### 8.7 把中枢移交给另一台电脑

只有管理员能移交中枢。要从 box 移到 laptop，在 box 上执行：

```sh
btl hub handover laptop
```

先在那里确认：

```
Confirmed here. To be confirmed by lan:alice on the device "laptop", who runs: batolin hub accept
until it is confirmed there, withdraw it with: batolin confirm --reject rUjKcTjZDNT78WLZ_CRXdw
```

然后在 laptop 上。它问 laptop 的口令，并像 `hub start` 那样问同一个用户的事（8.1；不在终端里时用 `--same-user`）。它听这台电脑的私有地址上的 7443 端口，选地址的办法同 `hub start`；有几个时会问，不在终端里时要用 `--listen <地址>[:<端口>]`：

```sh
btl hub accept
```

```
this device is the hub now (pid 7718), at https://192.168.1.21:7443
certificate fingerprint: o9etC8ZcFBAjYEEvdVs-mLk03gCTeJq2MdYITfciUGo, epoch 2
the other devices follow it on their own (hub.moved)
Your computers would not follow a hub restored from an earlier backup. Make a new one now: batolin hub backup <file>
```

旧中枢把一切交出去，再告诉每台设备新中枢在哪里。box 仍是这个网络的一台设备，也连到新中枢。

如果 `hub accept` 停在半路，laptop 上的 `btl hub status` 会说它停在哪一步、下一步做什么。再执行一次 `btl hub accept` 就接着做。`btl hub accept --abandon` 放弃它、删掉它在 laptop 上建的东西，只在安全的时候才做：
- laptop 还没请旧中枢交出网络之前，直接放弃；
- 请过之后，旧中枢回答说移交失败了（它不等了，10 分钟后）；
- 旧中枢连不上时，只在你确认它已经不在了、移交没有做成之后（在终端里问；不在终端里时用 `--old-hub-gone`）。如果旧中枢其实做成了移交，各台设备会跟着它去一个已经不存在的中枢，每台都要重新加入（8.8）。

### 8.8 离开过的电脑

要把中枢移回来，从 laptop 上照样做一遍：在 laptop 上执行 `btl hub handover box`，再在 box 上执行 `btl hub accept`，不用等。`hub accept` 会列出中枢离开之后还没见过的设备。

移交时关着机的设备，回来之后 7 天内会跟上中枢。旧中枢那台电脑醒着、batolin 在跑时马上就跟；不然它先找 10 到 15 分钟，`btl status` 会说在等什么；想马上跟，在它上面执行 `btl device connect`，把核对码和中枢那台电脑上 `btl hub status` 的比对。连不上自己中枢的设备，`btl doctor` 会显示；超过 7 天没连上过（或者从来没连上过）时，doctor 还会说怎么重新加入：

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

   它问你在这台电脑上的 batolin 口令（确认密钥不变），再显示一个核对码，你照 8.3 用 `btl device approve` 比对、批准。它的名字和 line 照旧。

### 8.9 中枢的地址变了

中枢会跟着它那台电脑在同一块网卡、同一个网络上的地址走（例如换了一个 DHCP 租约），设备也会自己重新找到它。如果它的地址没了，或者不再合格（笔记本到了另一个网络），中枢只听这台电脑，中枢那台电脑上的 `btl doctor` 报一个错误。要给它一个地址：

```sh
btl hub stop
btl hub start --listen 192.168.1.30
```

不给端口时端口不变。证书也不变，所以设备会在新地址找到中枢。

### 8.10 忘了口令

- **一台设备忘了，另一台还能用：**在另一台设备上，用 `btl device list` 找到它，用 `btl device revoke <名字>` 吊销它（8.11）。然后在忘了口令的那台设备上：

  ```sh
  btl device reset-key
  ```

  ```
  this device's key is replaced: zxVYMlmQBIetWHMkPSPaboH5fANtkZDruZsnEPF3OlE
  it has left https://192.168.1.20:7443
  its confirm key went with the old device (kept as confirm-key.replaced-20261213T074324Z.json); joining makes a new one under a new passphrase
  join again with: batolin device join --lan 192.168.1.20
  ```

  然后执行它给出的那条命令。`device join` 问一个新口令，你照 8.3 从另一台设备批准它。它作为一台新设备加入：重新加上它的 line（8.4）。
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
  btl hub user reset alice --local --key ~/.batolin/confirm-key-reset.json
  ```

  ```
  alice's confirm keys are revoked; the new one is registered for the device o9Y3dLOgd_96kPCV8zgz6MqEtl1FCmwFVM7ta9J64mo.
  That device confirms with its new passphrase now. The administrator's other devices confirm
  nothing until they are revoked and join again (batolin device join --lan).
  ```

  如果中枢用单独的用户跑，第一条命令以你执行，第二条以那个用户执行，那个文件要复制到那个用户读得到的地方。你的别的设备会收到通知（`btl doctor` 在那里显示 7 天）。如果不是你做的，去看中枢那台电脑。

  你的别的设备现在什么都确认不了。在中枢那台电脑上吊销它们每一台（`btl device revoke <名字>`），再在每一台上照上面执行 `btl device reset-key` 和 `btl device join --lan <地址>`。

### 8.11 丢了的设备

你的一台电脑丢了或被偷了，从你的另一台设备上吊销它。先找到它：

```sh
btl device list
```

```
"desk"  T0NF0-V1M4X  last seen 2026-12-13T07:01:57.185Z
"box"  2X9P4-2FY4H  last seen 2026-12-13T07:01:45.164Z
"laptop"  8E3WA-YJPVV  this device  last seen 2026-12-13T07:01:51.166Z
```

每一行是你账号下的一台设备：名字、核对码、哪一台是这台设备，以及它最后一次连上的时刻。你认不出的设备，或者你没比对过的核对码，就是要吊销的。然后吊销它，照 8.4 当场确认：

```sh
btl device revoke desk
```

```
Revoke the computer "desk": it cannot connect any more
  proposed by lan:alice, asked for at 15:01, open until 15:16
  on the device named:
  │ "laptop"
  revoke a device, for good:
  device name:
  │ "desk"
  its key: 0CrwbDQnftcYBkP_4HN_mpxXla1VN8uzOlMJIgc_oAE
  its names on every line released, what the relay holds for it dropped, its token and its confirm key void
  to be used again, it joins anew
  Id mZX7aO6t35fRAX7gkw8zcg (device.revoke)
...
the device "desk" is revoked
```

之后 `btl device list` 把它显示为 `revoked`；它留在列表里，所以一台被吊销后又重新加入的设备会出现两次，其中一次是吊销了的。拿着它的人不能再以它的身份连上，也不能用它确认任何事。你自己这台设备不能这样吊销：要用 `btl device reset-key`，它会吊销并换掉密钥。局域网中枢上，管理员最后一台没吊销的设备不能被吊销。

### 8.12 局域网中枢上的 `btl doctor`

`hub:` 那一行显示连接的情况（`connected`、`connecting`、`offline`）。另外它可能报出：

| 报出的情况 | 级别 | 怎么办 |
|---|---|---|
| 中枢不在线，并写明这台设备最后连上的时刻 | warning | 看看中枢那台电脑开着没有。过了 7 天，重新加入（8.8）。 |
| 这台设备被吊销了 | error | 它再也连不上中枢；见 8.11。 |
| 管理员的确认密钥在中枢那台电脑上被重设了 | warning | 如果不是你做的，去看那台电脑。 |
| 两个中枢在宣告这个网络 | warning | 停掉不该跑的那个。 |
| 中枢开启了但没在跑（在中枢那台电脑上） | error | `btl hub start`。 |
| 中枢的数据属于一个接入了 Claude 账号的用户（在中枢那台电脑上） | warning | 用单独的用户跑中枢（8.1）。 |
| 中枢的局域网地址没了（在中枢那台电脑上） | error | 见 8.9。 |
| 空闲睡眠没有挡住（在中枢那台电脑上） | info | 会给出原因；中枢照样跑。 |
| 中枢没有管用的备份（在中枢那台电脑上） | info | 见 8.13。 |
| 有另一个中枢是用这个中枢的钥匙做的（在中枢那台电脑上） | warning | `btl hub superseded`（8.13）。 |
| 中枢从备份恢复过 | info | 看看有什么要重做（8.13）。 |

在会话里执行时，`doctor` 不检查中枢那台电脑；要检查，在你自己的终端里执行。

**Mac 上，中枢那台电脑开着，这台却连不上。** 从 macOS 15 起，程序要系统允许才能连本地网络里别的电脑，而 batolin 有没有这个许可，看它是从哪个程序里启动的。从没有许可的程序里启动，batolin 就只能在这台电脑上用：常见于更新之后，这次的 `btl start` 换了个地方执行。怎么分辨：在系统自带的「终端」里（它不需要许可）执行

```sh
nc -vz 192.168.1.20 7443
```

它通，而 batolin 连不上，就这样做：

1. 在「系统设置 → 隐私与安全性 → 本地网络」里，把你开会话用的程序都打开：终端程序（例如 Ghostty）、编辑器、桌面版。batolin 没在跑时，随便哪条 `batolin` 命令都会把它启动，会话里执行的也算，那时看的就是那个会话所在的程序。
2. 在其中一个程序里把 batolin 重新启动一次。已经在跑的一直是启动时的样子，只打开开关不管用：

   ```sh
   btl local stop
   btl start
   ```

一个程序试过连本地网络以后，才会出现在列表里。你的不在里面，就在系统自带的「终端」里执行同样两条。那样管到 batolin 下一次从别处启动为止，最晚到重启电脑。「终端」关掉以后还管不管用，没有试过。

中枢那台电脑要让别人连上，用不着这些。不要为此关防火墙，也不要用 `sudo` 启动 batolin：原因不在那里。

### 8.13 备份中枢，丢了再恢复

中枢那台电脑丢了又没有备份，每台设备都要加入一个新的网络。在中枢那台电脑上，在你自己的终端里：

```sh
btl hub backup ~/hub.backup
```

它显示一个口令，只显示一次。把它抄下来：它要你输回最后 6 个字符，对了才写出一个加密的文件。文件放到另一台电脑上，口令和文件分开放：两样都拿到的人能冒充你的中枢；没有口令，文件就没用。里面有网络的密钥、账号、设备、line 和规则，没有消息。之后的改动不在里面，所以有要紧的改动之后再备份一次。`btl hub status` 显示最后一次备份的时刻。

中枢那台电脑没了时，在另一台装了 batolin 的电脑上（你的一台设备，或者一台新电脑）：

```sh
btl hub restore ~/hub.backup
```

它说明备份里有什么、哪些事要重做，然后问你：原来那台电脑是不是丢了或被偷了（是就吊销它的设备），不是的话，找一找原来的中枢，再问它是不是彻底没了；之后删过哪些账号（先列出会跟着没有的，再删一次）；还有哪些设备丢了或者吊销过。在还不属于这个网络的电脑上，它问一个新的 batolin 口令，这台电脑成为管理员的一台设备。之后中枢就在这里跑，你的别的设备会自己找到它、跟过来：现在开着的要 10 到 15 分钟，关着的在 30 天内开机就行。它们先确认旧中枢不是正在重启。想让某一台马上跟，在它上面执行 `btl device connect`，把显示的核对码和中枢那台电脑上 `btl hub status` 的比对。如果原来那台电脑在别人手里，或者有人拿你的备份开了一个中枢，连着那一个的设备会留在那边，要你在 24 小时内逐台重新加入：在每台上执行 `btl device join --lan <地址> --rejoin`，在新中枢那台电脑上批准。

设备跟过去之后说一次，带着那个核对码。跟到的中枢不是你的，就是别人拿到了你的备份：30 天内在那台设备上执行 `btl device connect --back`，它回到原来的中枢，不再跟另一个。这段时间里它发的消息，那边读得到。然后给中枢换一张新证书（见下）。

没跟过来的设备照 8.8 重新加入。原来的中枢里还排着的消息就丢了。

原来那台电脑又找到了、它的中枢又开起来时，它先找一找恢复出来的那个，不会和它同时工作：它等着，不收消息，问你是怎么回事。你的设备跟着它一起等，每台上的 `btl status` 都会说。跑着的时候它也会找，找到了通知你的设备。在原来那台电脑上，在你自己的终端里回答：

```sh
btl hub superseded
```

它显示另一个中枢的证书核对码。只有你恢复的那台电脑上 `btl hub status` 显示同一个码，那才是你的。答是，旧中枢挪到 `~/.batolin/hub.superseded-<时刻>/`，什么都不删，这台电脑加入恢复出来的中枢。答不是，那就是别人拿到了你的备份：旧中枢照常跑，你给它换一张新证书（见下）。答错了，用 `btl hub restore <那个目录> --stale` 找回来。找另一个中枢靠 mDNS：网络挡住它时找不到。

恢复、移交（8.7）或者 rekey 之后，中枢换了证书，要重新备份：用以前的备份恢复，账号、line 和规则还在，但每台电脑都要重新加入。

备份或者它的口令可能落到别人手里时，给中枢换一张新证书，在管理员的任何一台设备上，用你的口令确认：

```sh
btl hub rekey
```

它列出还没回来的设备：尽快开机，它们每一台在连上一次之前都还认旧的钥匙。

## 9. 局域网中枢上的另一个人

**谁来做**：你自己，在你自己的终端里、在写明的那台电脑上；对方在对方的电脑上。短的走法里，会话可以替你要邀请、替对方申请加入；要点头、要确认的，都由人自己做。

同一个局域网里的另一个人，用自己的电脑和账号，可以在你的一条 line 上和你一起干活。下面你是 `alice`，`box` 上那个中枢的管理员；对方是 `bob`，电脑是 `desk`。一台电脑一次只能在一个中枢里：已经在别的中枢里的，先退出那边。

对方得到什么、得不到什么：
- 对方在你的 line 上的席位，名字以 `bob-` 开头。你看得到对方的账号，和这些席位的名字和状态。
- 你的席位，对方只看得到你放开的那些，而且只有名字和状态：看不到席位怎么说自己、在哪里跑、为什么停了。
- 你核对过那台电脑是对方的之前，两边的席位一条消息都不通。
- 各花各的额度。
- 两边都一样：你放开的席位写给对方的话，对方的会话也可能照着做（9.1）。
- **中枢在谁的电脑上，谁就读得到经过它的东西**：这些 line 上的消息，席位和电脑的名字，席位的状态和它们问自己主人的问题，还有加入的电脑报上来的 Agent 账号的名字和用量。**存心的话，也改得了**：改这些 line 的规则，往上面的会话里送消息。除了上面说过的，batolin 不会把这些显示给你，也没有给你这样改的命令，但是在你自己的电脑上，除了信任，没有什么拦得住。请在对方加入之前就告诉 TA。

### 短的走法：一段话，点一次

同事第一次上你的中枢，而且你们能当面或打电话说上话时用，0.7.0 起有。这条 line 要已经在中枢上（8.4）。

1. **你要一段话**（在 box 上，或者让你在那条 line 上的会话替你要）：

   ```sh
   btl invite new bob --line team
   ```

   把它打印的整段发给 bob，走平常的聊天就行，里面没有秘密。24 小时内有效。
2. **TA 粘给自己的 Claude Code。** 它装好 batolin、接入、申请加入，浏览器里打开一页。页上写着这段话说这是谁的中枢，这一点 batolin 核实不了，所以 TA 先问你一句是不是你发的；还写着你能看到什么、能做什么，哪个会话会收消息。TA 在页上点一次，页上显示核对码。TA 的 Claude Code 要是每条命令都问，batolin 的命令也要 TA 逐条点允许。
3. **你放行**：

   ```sh
   btl invite admit bob
   ```

   当面或打电话，请 bob 把页上的核对码念给你，你对着看，别先念给 TA 听。对上了，输口令确认。不一样、或者还没有问的，停在它默认的那一项，什么都不会发生。

之后 TA 的会话坐上 `bob-desk`，接着做：执行 batolin 的命令不用问的，自己就接着做；要问的，停在下一条命令上，等 TA 点允许。想事先放行，bob 在自己的终端里执行 `batolin account allow-batolin`：它列出要改的账号、问过再改，之后这些账号的每个会话执行所有 batolin 命令都不再问，别的命令照旧（第 3 节）。这个席位和你名字以 `-desk` 结尾的席位能互发消息、互相叫醒，别的都不通；放行时可以改。9.1 里「放开哪些席位」那一段照样要看。`btl invite ls` 列出还没用掉的，`btl invite cancel bob` 作废。

TA 没有设过口令。第一次要用时才设，例如加第二台电脑、参加别的 line：在自己的终端里执行 `btl device passphrase`。离开不要口令：`btl line leave team`。

下面用配对码的走法，留给别的情形：你们当时说不上话，TA 的电脑以前在这个中枢上待过，或者那台电脑上已经有一条同名的 line。

### 9.1 添加并邀请对方（在 box 上）

```sh
btl hub user add bob --line team
```

它问你的哪些席位可以和对方的席位互相发消息（对方那边是全部席位），再问这些消息可不可以叫醒会话；叫醒之后，花的是会话所属的人的额度。一个都不选，也就是直接回车，就一条都不通；以后可以再放开（9.4）。然后显示确认页，要你的口令。

**放开哪些席位。** 对方写来的话，那个席位的会话可能照着做，用的是它在那台电脑上的全部权限：读得到的文件、执行得了的命令都算。batolin 只管消息送到哪个席位，管不了会话照不照做。所以：
- 专门开一个席位接待对方，只放开它，不要用 `*`。放开的是名字：以后换一个会话来坐，放开还在。
- 那个会话用执行命令之前要问你的权限模式，在不放密钥的目录里干活。你不在时它停在那里等你批准，这正是要的。只读的沙箱也读得到你的文件，读到的能写进回复里。Codex、OpenCode 的席位在这样的 line 上回不回得了，见 9.3。
- 不叫醒只是晚一点送到，不是更安全。
- 同一条 line 上你别的席位，它平常也写得到，能请它们代做。权限大的会话，放在另一条 line 上。

之后它显示两样东西，彼此分开：
1. 一个**配对码**，只显示一次。谁先用它，谁就是 `bob`：用你信得过的办法亲自交给对方。24 小时内有效。要一个新的，再执行一次这条命令。
2. **发给 bob 的一段话**，可以走平常的聊天，里面没有配对码。对方粘给自己的 Claude Code，由它装好 batolin、接入，给出唯一一条要本人执行的命令（9.2），等本人加入，再坐上席位 `bob-desk`。

### 9.2 对方加入并接受（在 desk 上）

bob 的 Agent 拿到 9.1 那段话，会装好 batolin，再给出这一行，让 bob 在自己的终端里执行。没有用 Agent 的，自己装好 batolin、执行 `btl start`，然后：

```sh
btl device join --lan 192.168.1.20 --pair -
```

也可以执行 `btl start --several`，选「Somebody gave me a pairing code」（别人给了我配对码）：它在附近找中枢，也可以输入你给的地址，后面都一样。

它问配对码，再给这台电脑定一个新的 batolin 口令。然后显示你的邀请，问接不接受。直接回车是不接受：邀请还在，以后用 `btl invite accept team` 接受，用 `btl invite decline team` 谢绝。

最后显示这台电脑的**核对码**，并写明念给谁：当面或打电话，不要用聊天发。

已经有一条自己的 line `team` 的电脑，不会因此参加。它会说明，并写出要执行什么：`btl device lines add team`。**执行之后，上面名字不以 `bob-` 开头的席位就不再是席位，等着它们的消息会丢掉。** 这条命令在要口令之前，会列出是哪几个、各有几条消息在等。

### 9.3 核对那台电脑是对方的（在 box 上）

对方接受时会通知你。当面或者打电话问对方那台电脑的核对码（加入时显示过，在那边执行 `btl device list` 也看得到），不要用 batolin 问。然后：

```sh
btl invite open team --to bob
```

确认页列出对方每一台你还没核对过的电脑和它的核对码。码不一样，或者有对方不认识的电脑，就不要确认：可能是别人用了给对方的配对码。删掉这个账号（9.5），再重新添加；它说 `bob` 不能再用的，换一个名字。

要在 `btl status` 写的日期之前做。过了那天，这条命令就不再放开，要照 9.4 放开。

对方的 Agent 还没有坐上席位的话（在 box 上执行 `btl status team`，会写谁还没有席位），现在可以让一个会话坐上，在会话里说：`加入 batolin 的 team 这条 line，当 bob-dev。` 你放开的席位和对方的，就像第 5 节那样互相联系。

你的 OpenCode 席位，和不是全权的 Codex 席位，在这样的 line 上收得到、回不了，除非你允许：`btl status` 会说怎么办。line 上没有别人以后，它又能回了。

### 9.4 再放开，或者收回

哪些席位可以互相发消息，写在这条 line 的规则里（8.6），在 `open` 下面，每个方向一项。先取回现在生效的规则：9.3 放开的在那里面，你的草稿里还没有。

```sh
btl rules pull team
```

然后改 `~/.batolin/lines/team/rules.json`，其中的 `version` 要是 3 或 4：

```json
"open": [
  { "from": { "match": ["dev"] }, "to": { "user": "lan:bob", "match": [{ "prefix": "bob-" }] }, "deliver": "turn" },
  { "from": { "user": "lan:bob", "match": [{ "prefix": "bob-" }] }, "to": { "match": ["dev"] }, "deliver": "turn" }
]
```

不写 `user` 的一侧是你的。`turn` 会叫醒席位；不写 `deliver` 的，消息等到席位的下一轮。去掉一项就是收回。用 `btl rules push team` 交上去。你再放开更多时，不会再问对方。

### 9.5 结束的时候

| | 谁来做 | 什么没有了 |
|---|---|---|
| `btl line leave team` | 对方，在自己的一台电脑上 | 对方退出这条 line，对方的电脑全部退出；会通知你 |
| `btl collaborator rm team bob` | 你 | 对方不在这条 line 上了；会通知对方。账号还在 |
| `btl hub user remove bob` | 你，管理员 | 对方的账号，撤不回：对方的电脑都连不上了，对方自己的 line 也删掉，连同别人在上面的席位 |

每一条都先说明什么没有了、什么留下，再要你的口令。已经送到对方电脑上的，留在那里。对方的席位和会话也都留在对方的电脑上，在它自己的一条 line 里。

### 9.6 对方忘了口令

对方每台电脑的口令都忘了的，由你执行：

```sh
btl hub user reset bob
```

它显示一个**重设码**，只显示一次，一小时内有效。像配对码那样交给对方。对方在自己的一台电脑上执行 `btl device confirm-key reset --code -`，它会问重设码和新的口令。还有一台电脑记得口令的，照 8.10 做。

## 出问题时

- 先看 `batolin doctor`。`built-in adapter: claude-code unavailable` 表示本机进程的 `PATH` 上没有 `claude`；`backoff` 表示适配器一直在退出（它的输出在 `~/.batolin/adapter-claude-code.log`）。`batolin doctor --verbose` 还会列出 Claude Code 的后台服务在环境里带着什么。
- 升级 Claude Code 之后，`batolin doctor` 可能提示这个版本还没有为 `turn` 实测过：消息照样送到，在会话空闲时、或者它来取时。`batolin doctor --probe`（它会起一个测试会话，用掉一点额度）启用 `turn`。
- 会话不是你以为的那个席位：batolin 知道它加入过、或者名字是某个席位的，`batolin status` 在末尾说明原因。否则让会话加入（第 4 节），并检查它的账号是 batolin 会去找的：`btl account ls` 列出它们，`btl account add <配置目录>` 加一个。
- `batolin log --seat <席位>` 显示这个席位的消息经历了什么。
- 要暂时停掉本机进程：`batolin local stop`。batolin 拉起的会话照常跑，下一个本机进程会重新认领它们。要全部停掉，包括这些会话，并拿掉 hook：`btl uninstall`（`btl start` 会重新启用 batolin）。

# 附录：交给你的 Agent

在要装的那台电脑上，把下面的一段交给你自己的 Agent（例如一个 Claude Code 会话）。每一段只让它做它可以做的，到了要你做的步骤就停下来告诉你执行什么。先把尖括号里的部分换掉。

**一台电脑**（第一部分）：

```text
请在这台电脑上替我装好 batolin。照 batolin 写给 Agent 的安装步骤做（https://github.com/fluxvita/batolin/blob/main/docs/install-for-agents.md）。它第 3 步要定的，这段话已经定了，不要问我：line 是 <line>，除了默认账号要接入的 Claude 账号是 <配置目录，或者没有>。这些账号都用 --account 写明。正在跑的 Claude Code 会话用的账号也可能被接入，所以告诉我 btl start 接入了哪些账号。这台电脑上用不用 Antigravity：<用/不用>。用的话执行 btl account add --host antigravity --yes；如果它说要先打开 Antigravity，告诉我，等我。这台电脑上用不用 dsh：<不用，或者我打开 dsh 的 web 用的 profile>。给了 profile 的话执行 btl account add --host dsh --profile <那个 profile> --yes；如果它说 dsh 不是 0.3 或者没有那个 profile，告诉我，等我。核对结果时写明 line：btl status <line>。只做 batolin 允许会话做的步骤。到了要我做的步骤（接受信任提示、batolin 拒绝会话执行的任何命令），停下来，告诉我确切的命令，等我。batolin 拒绝的命令，绝不要找办法绕过去。
```

**当中枢的电脑**（第二部分）：

```text
请把这台电脑准备成我几台电脑的 batolin 中枢。共享的 line 是 <line>（不能叫 default）。先照一台电脑的做法装好 batolin：照 batolin 写给 Agent 的安装步骤做（https://github.com/fluxvita/batolin/blob/main/docs/install-for-agents.md），用 line <line>；这台电脑上用不用 Antigravity：<用/不用>（用的话执行 btl account add --host antigravity --yes，如果它说要先打开 Antigravity，告诉我）；这台电脑上用不用 dsh：<不用，或者我打开 dsh 的 web 用的 profile>（给了 profile 的话执行 btl account add --host dsh --profile <那个 profile> --yes，如果它说 dsh 不是 0.3 或者没有那个 profile，告诉我）。然后停下来，剩下的交给我：我在自己的终端里执行 btl start --several，选「Start a hub on this computer」。先告诉我它会问什么：管理员的账号名和口令（都由我定）；"Go on? [y/N]"，因为这个用户接入了 Claude 账号（只有我自己用的中枢，我答 y；别人要依靠的中枢，batolin 入门指南第 8.1 节说要改用一个单独的操作系统用户来跑）；共享哪条 line（<line>）；以及用我的口令确认。之后它等我别的电脑加入，只有核对码和那台电脑上显示的一样我才批准。中途停下的话，我再执行 btl start --several，它接着做。start --several、hub start、line share、device approve、confirm，以及任何要口令的命令，你都不能自己执行；batolin 拒绝的命令，绝不要找办法绕过去。这些步骤在 batolin 入门指南的第 8 节。
```

**加入中枢的电脑**（第二部分）：

```text
请把这台电脑准备好，加入我的 batolin 中枢。共享的 line 是 <line>（不能叫 default）。先照一台电脑的做法装好 batolin：照 batolin 写给 Agent 的安装步骤做（https://github.com/fluxvita/batolin/blob/main/docs/install-for-agents.md），用 line <line>；这台电脑上用不用 Antigravity：<用/不用>（用的话执行 btl account add --host antigravity --yes，如果它说要先打开 Antigravity，告诉我）；这台电脑上用不用 dsh：<不用，或者我打开 dsh 的 web 用的 profile>（给了 profile 的话执行 btl account add --host dsh --profile <那个 profile> --yes，如果它说 dsh 不是 0.3 或者没有那个 profile，告诉我）。然后停下来，剩下的交给我：等中枢那台电脑在等别的电脑加入时，我在自己的终端里执行 btl start --several，选「Join a hub that is there already」。先告诉我它会问什么：加入哪个中枢（它在附近找到的，或者中枢那台电脑显示的地址）；这台电脑的口令；核对码，我和中枢那台电脑上的比对，由那边批准；"This device was approved into the account lan:<名字>. Is it yours? [y/N]"，我答 y；以及要参加哪些 line（<line>）。中途停下的话，我再执行 btl start --several，它接着做。之后我说了这个会话当哪个席位，你就执行 batolin join <line>:<席位>，再用 btl status <line> 核对。start --several、device join、device lines add、confirm，以及任何要口令的命令，你都不能自己执行；batolin 拒绝的命令，绝不要找办法绕过去。这些步骤在 batolin 入门指南的第 8 节。
```
