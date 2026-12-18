# 0033 席位的信号：管理者据此判断要不要换会话

> 状态对象加 `signals`，界面和用 `status --json` 的 Agent 共用。每一项可能缺，缺就写 `unknown` 和原因，不写成 0。项目如下：
> - 等人回答的问题；
> - 上下文用量；
> - 后台任务数；
> - 额度的等级。
>
> 额度本身挂在账号上，不挂在席位上。每个账号有不透明的随机标识 `account_ref` 和显示名 `account_label`。Claude Code 的上下文和额度从 status line 读：
> - batolin 拉起的实例经 `--settings` 注入；
> - 人自己开的会话要人打开一个可选的开关。
>
> 规格见 4.7 状态对象、4.11、4.13、4.14、5.10。来源的实测见 `research/seat-state-sources.md`（#281）和 `research/antigravity-probes.md`。需求见 [#279](https://github.com/fluxvita/batolin/issues/279)、决定记录 0032。

## 起因

0032 定了界面是人的控制台。用户补充：席位的状态要能让管理者判断「要不要换会话、是不是该开始交接」，像进程监视器一样。管理者有时是人，有时是替人调度的 Agent。现在的状态对象只有 `state`、`waiting_for`、`attention`，看不出：
- 一个会话还有多少上下文；
- 账号的额度快没了；
- 后台还挂着几个子代理；
- 卡住时问的是什么。

## 结论

**信号放在席位上**（状态对象的 `signals`）：

- `question`：等人回答的问题。没有为 `null`，有时是 `{kind, tool, text, options, since}`：
  - `kind` 是 `permission`（权限询问）或 `question`（向人提的问题）；
  - `text`、`options` 每项截到 200 个字符；
  - 有问题的席位进决策收件箱。
- `context`：`{state: "known", used_percent, window_tokens, source, observed_at}` 或 `{state: "unknown", reason}`。只有分子、没有分母时算 `unknown`，不估百分比。
- `background`：后台任务数。`{state: "known", count, by_type, source, observed_at}` 或 `unknown`。
- `quota_level`：席位所在账号的额度等级，`ok`、`near`、`at` 或 `unknown`，抄自账号，给看不到账号详情的人（协作者）一个能用的信号。
- 空闲了多久不另设字段：`state` 为 `idle` 时，就是 `since` 到现在。
- 本机进程重启后，全部回到 `unknown`，等下一次读到，不把旧值当成现在的。

**额度挂在账号上**。额度按账号计，4.16 的暂停也按账号，挂在席位上会是同一个账号的几十份互相对不上的数字。

- 账号的额度是 `{state: "known", windows: [{group, name, used_percent, resets_at}], level, source, observed_at}`，或 `{state: "limited", since, source}`（只知道撞上了上限），或 `unknown`。
- `level` 取最紧的那个窗口：超过 80%（初值，可配）是 `near`，到 100% 或撞上了是 `at`。

**账号的标识和显示名**：

- `account_ref` 是接入账号时生成的随机标识，存在设备上，重启不变，拿掉再接入就换一个。不用路径的哈希：路径的熵太低（`~/.claude`、`~/.claude-accounts/<名字>`），别的设备猜得回来。只有一个登录的宿主同样用随机的，宿主名另放 `host`。
- `account_label` 是给人看的名字：
  - 来源：`account add --label`；没给时从目录推出（`~/.claude` 是 `default`，`~/.claude-accounts/klaude` 是 `klaude`）；只有一个登录的宿主是宿主名。
  - 只给同一个用户的设备看；完整路径照旧只给本机的操作者。
  - 显示名不唯一，两台设备可能都有 `default`。界面按 `account_ref` 分组，显示名和设备名一起显示。
- 同一个登录用在两台设备上，算两个账号：batolin 不去认，也不标记。两边各报各的额度读数，数字会相近。

**跨设备**：

- 数字和等级（`context`、`background`、`quota_level`、`observed_at`）随 `status.report` 给看得到这个席位的设备。
- `question` 的 `text`、`options` 只给同一个用户的设备，按纯文本显示；协作者只看到 `{kind, since}`。
- 账号的额度另经 `account.report` 每个账号报一次，别的设备经 `account.list` 取，只给同一个用户的设备。
- 按 5.10 的兼容规矩，这些都放新字段，不往已有的数组里加新形状。

**Claude Code 的上下文和额度从 status line 读**（实测：`claude --bg --settings` 拉起的会话会跑 status line，`claude -p` 不跑）：

- batolin 拉起的实例：经已经在用的 `--settings` 注入 batolin 的 `statusLine` 命令。它把输入原样转给用户原来的 status line 命令，原样输出那个命令的结果，同时把要的字段报给本机进程。不碰用户的设置文件。
- 人自己开的会话：可选的开关 `batolin statusline install`，默认关。它先备份，把用户设置里的 `statusLine` 换成 batolin 的包装，原来的命令记下来，卸载时还原；包装有时间上限，绝不挡住用户的 status line。
- 常驻或主控的席位读不到上下文时，`btl start` 和 `doctor` 提示这个开关：人自己开的主控会话，正是上下文最要紧的地方。

**Antigravity**：
- 额度从 `agy usage` 读（按模型组的 5 小时、每周两个窗口），轮询的频率低；
- 上下文读不到；
- 后台只有「还有没有」，没有数目；
- 提问看不到：不挂 `PreToolUse`，4.11。

## 为什么这样定

**为什么是状态对象的字段，不是界面自己算的。** 管理者常常是 Agent，它只读 `status --json`。信号放在界面里，Agent 就看不到，而它正是替人决定什么时候交接的那一方。

**为什么 unknown 单独是一种状态。** 「读不到」和「是 0」意思相反：上下文 0% 是刚开始，unknown 是不知道。把 unknown 显示成 0，人和 Agent 都会在最该换会话的时候以为还早。

**为什么不估百分比。** 只有分子（token 数），没有分母（窗口大小随模型和设置变）时估出来的百分比，可能差出几倍，比不给更误导。

**为什么人开的会话要人自己打开开关。** status line 只有一个槽位，是用户自己的。替人改它，即使原样转发，也是在用户的设置里放进一个 batolin 的命令，用户之后自己改设置就会覆盖它。所以默认不改，只在最需要的地方提示。
