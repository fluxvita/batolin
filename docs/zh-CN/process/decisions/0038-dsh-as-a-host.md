# 0038 dsh 作为宿主：每批一个进程，审批只会超时拒绝

> 0.3.0 接 dsh（`v1-scope.md`）。
> - batolin 启动的席位：每批起一个 `dsh --profile <席位用的 profile>` 的 sdk 进程，接续会话、送这一批、等这一轮结束、退出。和 Antigravity 一样是 `per_batch`，batolin 不持有 Agent 的常驻进程。
> - 人自己开的会话：经插件认领、送消息。
> - 审批：适配器绝不替人批准。一个审批挂着没人答，超时（初值 10 分钟，每个席位可调）后它答「拒绝」，并写明是因为没有人能批准。
>
> 宿主专用的启动参数放进席位声明的 `start.options`，由适配器声明它认哪几项。规格见 4.2、4.11「dsh」、4.14、4.15；实测见 `research/dsh-probes.md` §8、§9。

## 起因

adapter 的实测（`dsh-probes.md` §8）确认了 dsh 0.3.0 的两条路都走得通：
- **sdk profile**：stdio 上的 JSON-RPC。可以接续会话、送一轮、收到 `turn/end`。会话正忙时再送，就排成下一轮。
- **插件**：装进人用的 profile。`steer` 在这一轮的下一步之前进会话，`followup` 在空闲时叫醒新的一轮。来源必须写成 `plugin:<名字>`。

还要定下来的有四件：
- batolin 启动的席位，是常驻一个 dsh 进程，还是每批一个；
- sdk 进程收到的审批由谁答；
- 人开的会话里怎么认出调用方；
- 模型和提供方从哪来。

## 结论

- **每批一个进程**（`instances: per_batch`）。适配器每送一批：
  1. 起一个 `dsh` 的 sdk 进程（席位的 `start.argv` 选 profile），`initialize`；
  2. `session/resume` 接上这个席位的会话，`session/prompt` 送这一批；
  3. 等 `turn/end`，然后 `shutdown`。

  第一批由适配器给会话定 ID，送的是 `start.prompt`。
  - 席位的环境变量（4.11 的接入约定）经这个进程的环境带给会话里的命令。
  - 一条坏消息最多毁掉这一批。
  - 只有 `turn`，没有 `now`：sdk 没有 `steer`。
  - 人在 dsh 的 web 里开着这个会话时，`session/resume` 被拒（会话被那个进程锁着）。这一批起不来，按 4.8 的启动失败（`still_running`）处理，之后再试。两批之间看 `session.lock` 有没有被持有，就知道人开没开着。
- **审批只会超时拒绝。**
  - sdk 进程收到的审批只有它的客户端（适配器）能答：会话被这个进程锁着，人到 web 里也打不开它。
  - 适配器绝不批准。审批挂着时，席位是 `blocked`，带 `signals.question`（`kind: "permission"`），人在 `status` 和决策收件箱里看得到。
  - 超过时限（初值 10 分钟，`start.options.approval_timeout_seconds`）没人答，适配器答「拒绝」，理由写明没有人能批准。这一轮怎么继续由 dsh 定。
  - 能从 batolin 替人答一个会话的审批（收件箱 → 适配器），留到 0.3.0 之后。
  - 要不卡在审批上，就在 batolin 专用的 profile 里事先配好权限（`start.permission_mode` 选预设）。
- **人开的会话：经插件，认得出是 dsh 的会话，认不出是哪一个。**
  - npm 装的 dsh 以 `node …/@deepseek-ai/dsh/lib/bin.js` 运行，`host_process` 要按参数认（新增 `include_args`）。
  - dsh 的 web 一个进程服务它开着的所有会话，dsh 的命令执行工具也不设会话变量。所以这种会话里的命令只认得出「某个 dsh 会话」，按 4.2 当作未认领的会话，绝不当成操作者。
  - 认领哪个会话经插件，按标题。
  - 这样的席位收得到消息、看得到状态；会话里的 Agent 要以这个席位的身份发消息，做不到。要用 batolin 启动的席位。这是已知的限制。
- **模型配置：用户建一个 batolin 专用的 profile，提供方和模型写在席位声明里。**
  - `start.argv` 指向那个 profile；`start.options.provider`、`start.options.model` 由适配器在 `initialize` 时交给 dsh。
  - batolin 不读用户的覆盖层，也不用 `--dump-config`：里面可能有密钥。
  - 宿主专用的启动参数一律放进 `start.options`，由适配器在 `hello` 里声明认哪几项（`start_options`）。
- **来源固定是 `plugin:batolin`**，由一个常量给出，要有测试。写成字面量 `plugin` 会让被叫醒的那一轮以错误结束，坏消息卡在收件箱里。这是护栏。
- **其余**：
  - 没有 `attach_command`、`open_command`（dsh 的 web 不收会话参数）；
  - 会话记录逐个 zstd 帧地跟着 `session.v4.jsonl.zstd`（0036）；
  - 上下文取 `request/context` 和用量；
  - 额度是 `unknown`。

## 为什么这样定

**为什么每批一个进程。** batolin 不持有 Agent 的常驻进程，这是 `research/session-hosting.md` 和用户之前的决定，Antigravity 也是这样。dsh 的 sdk 进程起来加 `initialize` 约 0.7 秒，每批一个代价很小。常驻的话，一条坏消息会把整个进程卡住，连带别的事。

**为什么审批只能超时拒绝。** sdk 的审批是服务端问它的客户端，答案只能来自适配器。适配器替人批准，等于 batolin 越过了人；永远不答，这一批又会一直占着进程和会话锁。在时限之后答「拒绝」只收窄，不放宽：模型拿到一个失败的工具结果，事情不会多做。真正让人来答，要把人的决定从 batolin 送到适配器，这是另一件事，留到以后。

**为什么人开的会话里的命令不当操作者。** 认不出是哪个会话，不等于认不出是会话。往上找到 dsh 的进程，就知道调用方在某个 dsh 会话里；把它当成操作者，会让会话拿到操作者的权力。按 4.2，它最多是未认领的会话。

**为什么宿主专用的参数放进 `start.options`。** 提供方、模型、审批时限都是 dsh 才有的。给每种宿主在席位声明里加顶层的键，会让本机配置的格式跟着宿主走。放进一个由适配器声明键名的对象里，本机配置只多一个通用的位置；适配器不在线时这几项按依赖宿主的检查处理（4.15）。
