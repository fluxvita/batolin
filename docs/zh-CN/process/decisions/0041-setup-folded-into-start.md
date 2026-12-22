# 0041 把上手时手做的几步并进命令

> 第一次用的人，`btl start` 之外要手做的步骤里，五项并进 batolin 的命令：声明席位用 `batolin seat add`；接入 Claude Code 账号时可选放行 batolin 的命令；`start` 可选替 batolin 的 dsh 席位建专用的 profile；`doctor` 和 `start` 指出还没被信任的工作目录；Antigravity 缺配置目录时照样列出、写明原因。凡是要写进宿主文件的，默认不勾、同一次确认、先备份；会话执行时，放宽权限的那一项不做。规格见 4.13。

## 起因

用户要的是上手尽量简单：一次 `btl start` 做完第一次用的人要做的事。按上手指南逐步看，`btl start` 之外要手做的事里，有的必须留给人：装 Node 和 batolin、接受宿主的信任提示、配模型的密钥、决定会话能不做询问就执行什么、比对核对码。有的只是因为没有命令：手写 `config.json` 声明席位、手改宿主的设置文件放行 batolin 的命令、记住建 dsh profile 的那条命令、席位起不来之后才知道目录没被信任。

## 决定

- **`batolin seat add`**：用参数声明一个事先声明的席位，写进本机配置的 `seats`，和手写的同样校验。每种宿主有默认的 `start.argv`。dsh 要写明提供方和模型（交互时问），batolin 不读 dsh 的配置来猜；专用的 profile 没有时，问一次替人建。
- **会话声明的席位不比会话自己的权限大**（安全审查之后）：会话能给的只有名字、line、宿主、工作目录、`on_message` 或 `manual`、提示（最多 8 KiB）、账号目录（只成为宿主的账号变量，照 `account add` 查）、dsh 的提供方、模型和已有的 profile。别的环境变量、`env_pass`、宿主声明之外的 `start.options`、非默认的 `argv`、跳过确认的权限模式、`always`、`--replace` 都不行。会话声明的 Claude Code 席位不带 `--allowedTools Bash(batolin:*)`。写经本机协议的 `seat.add`，限制由本机进程执行。
- **放行 batolin 的命令**（Claude Code）：`start` 第 2 步、`hook install` 里，每个账号多一项「也放行 batolin 的命令」，默认不勾。勾了就往那个账号的 `settings.json` 的 `permissions.allow` 里加 `Bash(batolin:*)`，和装 hook 同一次确认、同一份备份，记下是 batolin 加的，拿掉 hook 时一并拿掉。写明它放行了什么。会话执行时不做这一项。
- **dsh 的专用 profile**：`start` 选了 dsh 账号、找到能用的 dsh 之后，`<DSH_HOME>/profiles/batolin` 还没有时，多一项「为 batolin 的席位建 profile `batolin`」，默认不勾。已经有的不碰：dsh 再建一次会用模板替换掉它。
- **还没被信任的目录**：Claude Code 的席位声明里的工作目录，batolin 读得出这个账号还没接受过信任的，`doctor` 报 `warning`、写出要执行的那一行命令；`start` 的自检照常列出它。读不出时不报。
- **Antigravity 缺配置目录**：有数据目录、没有 `~/.gemini/config` 时，`start` 照样列出它，不能勾选，写明「先打开一次 Antigravity，再执行 `btl start`」。

## 为什么

**为什么放行命令默认不勾、会话不能做。** 放行之后，这个账号的每个会话都能不经询问执行任何 batolin 命令，包括给别的席位发消息。这是人对宿主权限的决定，和信任提示一样属于人。默认不勾，让人看清楚再选。会话替自己放宽权限，是一条注入的消息就能做到的事，所以会话执行时不做；会话本来就能直接改设置文件（8.1 前提 1），这是护栏。

**为什么会话声明的席位要收窄。** 席位由 batolin 以人的账号启动、在后台跑。会话要是能给它任意的命令、环境变量、跳过确认的模式，或者 `always` 让它一直在，就等于借 batolin 起一个比自己权限大的进程；`--replace` 则能改写人声明过的席位。收窄之后，会话能做的和它在自己终端里开一个新会话差不多。这些都是同一个用户之内的护栏（8.1 前提 1）：会话本来就能直接改 `config.json`。dsh 的 profile 由名字选，人在某个 profile 里放开过的权限，会话也能借到，这一点照样是护栏。

**为什么 dsh 的提供方和模型要人写。** 那份配置在 dsh 的 profile 和覆盖层里，可能连着密钥（0038）；batolin 不读它。名字由人照 dsh 的说法给出。

**为什么读信任的状态只报不改。** 信任是宿主的安全确认，batolin 不代做（4.8）。提前说出来，人就不用等席位起不来再去查。读的是宿主自己记的状态，读不出（格式变了、文件没有）就不报，不猜。

## 不做的

- 替人装 dsh 或别的软件：只给出命令。
- 替人接受信任提示、配密钥、决定会话的权限模式。
- 多台电脑的向导：另做。

## 要核对的

- Claude Code 记信任的地方：账号配置目录下的 `.claude.json`（默认账号是 `~/.claude.json`），`projects` 里按目录的真实路径记 `hasTrustDialogAccepted`，信任过的为 `true`，已在一台机器上核对过（只读了这个字段）。字段不在（旧版本或别的记法）时不报。
