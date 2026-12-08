# 可借鉴的协议与系统

**状态：调研材料**（不是设计决定。文中标「判断」的是调研者的看法，其余是有来源的事实。）

- 写于 2026-11-28，那时项目还叫 baton（文中已改称 batolin），规格还没有写。「判断」是当时的看法，后来的设计以规格为准，不少地方已经不同（例如主题的形状、会话里的工具面）。这里只收协议与系统。

- 所有来源的读取日期都是 **2026-11-28**，下文不逐条重复。标「未验证」的条目，是没能在官方原文里读到、只来自搜索摘要或第三方，或者是推断。
- 引文保留原文英文。协议版本以读取当日的官方文档为准。
- 「agentline」指 batolin 之前的单机实现，没有公开。

---

## 总结论

**最值得借的 8 条**

1. **对齐按「水平触发」做，带代号。**
   - 这是 Kubernetes 的做法：「level-based rather than edge-based」，理由是「robust behavior in the presence of missed intermediate state changes」。
   - 落到 batolin：设备每次都拿「当前的全部期望状态」和本机实际状态比，不靠收齐每一条变更。期望状态带 `generation`，设备上报 `observedGeneration` 和状态条件，云端借此分清「还没收到」和「收到了但失败」。
   - 笔记本经常一离线就是几天，所以**重连后默认全量拉一次期望状态**。这是常态，不是像 K8s 的 410 那样的例外。
2. **「离线」分阶段处理，并且写明重连时谁说了算。**
   - Nomad 的 `disconnect` 块（`lost_after`、`replace`、`reconcile`、`stop_on_client_after`）几乎可以原样对应到席位：
     - 设备失联后，席位状态是 `unknown`，不是「挂了」；
     - 席位要不要在别处补起来；
     - 重连后两边都在跑时，留哪一个；
     - 设备失联多久后，自己停掉不允许双跑的会话。
3. **离线消息按设备排队，下一次请求带的游标就是对上一批的确认。**
   - 来自 Matrix 的 to-device 消息：服务器替每台设备存着待投递的消息；客户端用上一批的 `next_batch` 再调 `/sync`，服务器就认为上一批已送达，然后删掉。
   - 配合两条：每条消息有全局 ID，在时间窗内去重（NATS `Nats-Msg-Id`）；重试时同一批的内容不变（Matrix 应用服务 txnId）。
4. **在线状态 = 遗嘱 + 宽限期 + 连接代号，不进日志。**
   - MQTT 的 Last Will + Will Delay：网络短暂抖一下不算离线。
   - Sparkplug B 的 `bdSeq`：只有代号与当前上线声明一致的离线声明才生效，避免「设备已经重连，旧连接的遗嘱这时才到」把它误标成离线。
   - Matrix 把在线状态放进不持久化的 EDU；batolin 同样走临时信号，不写进只追加的日志。
5. **主题命名和权限照 NATS 来。**
   - 命名：用 `.` 分层，`*` 匹配一层，`>` 只能放末尾；`$` 前缀留给系统，普通通配符匹配不到 `$` 开头的主题（MQTT §4.7.2 是同一条规则）。
   - 权限：按主题设 publish/subscribe 的 allow/deny，重叠时 deny 优先。
   - 跨用户：每个用户一个账户，主题空间互相隔离；跨用户通信用显式的 export/import，导入方把主题重映射成自己的名字。
6. **本机 broker 主动拨号连中继，只转发有订阅兴趣的主题。**
   - 这是 NATS leaf node 的形状：本地客户端在本机认证，从不出现在中心端；leaf 只把对端有兴趣的主题桥接过去。
   - 但是 core NATS 是至多一次，**断链期间的消息靠 leaf 本身保不住**。batolin 的「设备离线时先存、重连后补发」得自己做，或者用 JetStream 的 source/mirror。
7. **「哪里变了」的信号只带 `(用户, 最新 seq)`，数据回 saveslot 读。**
   - 这有几个已知名字：Fowler 的 Event Notification，EIP 的 Claim Check，PG NOTIFY 文档里的「I changed this table, take a look at it」。
   - 消费方自己保存游标，所以能同时容忍合并、乱序、丢失和重复。
   - 信号必须在日志追加提交之后才发：PG NOTIFY 也是「提交后才投递」。
8. **设备身份分两层。**
   - 参照 Tailscale：长期的设备密钥，加上会过期、需要续期的凭据；无人值守的设备用 tag 和用户脱钩；入网用一次性或可复用、可预先批准的 key。
   - 有人在场的设备用 RFC 8628 设备码流程入网。
   - 名字的归属参照 Matrix：名字带上签发方的命名空间（`@localpart:domain`）；外部信息源申请独占前缀，申请过宽的会被拒绝。

**最该避开的坑**

- **不要把 MCP 当 batolin 的传输或投递层。**
  - 现行版本 `2026-07-28` 改成了无状态协议：去掉了 session，去掉了断线续传（`Last-Event-ID`），服务端不再主动发起请求，订阅不跨重连保留。
  - MCP 只适合作为会话里的 Agent 调用 batolin 的工具面。
- **防循环别只靠限速。**
  - Claude Code 官方自己承认：「two sessions that answer each other slowly enough not to be throttled can exchange thousands of messages」。
  - 要有结构约束（星形、不能广播）、唤醒配额，以及「连续多少轮纯 Agent 往返之后，必须等一次人工输入」。
- **不要照搬 MQTT 的「会话过期就丢掉排队中的消息」**，也不要照搬它按 ClientID 接管会话。batolin 要以设备为单位排队，席位名字的接管规则自己定义。
- **不要给每台离线设备开一个服务端游标或复制槽。** 复制槽会为离线的消费者无限期保留 WAL。游标应该存在消费方。
- **不要用 PostgreSQL LISTEN/NOTIFY 当对外通道。** 它要求一直连着，断线期间的通知不补发，队列满了还会让写事务在提交时失败。

---

## 1. Agent 间通信协议

### 1.1 A2A（Agent2Agent）

**解决什么，和 batolin 哪里重合**

- A2A 解决「一个 Agent 把任务交给另一个远程 Agent，并跟踪任务进度」。重合的部分是 batolin 的点对点消息，以及「消息只是信号，关键数据另外取」的取向。
- A2A 不涉及 batolin 的另外几块：主题订阅、中继转发、唤醒空闲会话、席位调度。

**现状**

- 规范页标注「Latest Released Version」为 `1.0.0`（https://a2a-protocol.org/latest/specification/ ）。
- 治理：Google 于 2025 年捐给 Linux Foundation；规范页首的公告是「A2A joins the Agentic AI Foundation」。
- v1.0 的冻结日期、并入 AAIF 的日期：未验证，只有 AAIF 博客摘要这一个来源（https://aaif.io/blog/a2a-joins-aaif ）。

**关键设计与理由**

- **把 Agent 当黑盒服务。**「the remote agent is an opaque (black-box) system」，「A2A treats agents as standard enterprise applications」。认证在 Agent Card 的 `securitySchemes` 里声明，可选 APIKey、HTTP、OAuth2、OIDC、mTLS（https://a2a-protocol.org/latest/topics/key-concepts/ ，以及规范页）。
- **异步优先。**「Designed for (potentially very) long-running tasks and human-in-the-loop interactions.」
- **Task 状态机。**
  - 状态：`SUBMITTED`、`WORKING`、`INPUT_REQUIRED`、`AUTH_REQUIRED`、`COMPLETED`、`FAILED`、`CANCELED`、`REJECTED`。
  - 两个中断态（`INPUT_REQUIRED`、`AUTH_REQUIRED`）表示「需要外部输入才能继续」。
  - Task ID 由服务端生成，客户端不能提供。
- **`contextId`** 把相关的 Task 和 Message 归成一组。
- **订阅时先给快照。** `SubscribeToTask` 先返回当前 Task，再推增量，避免 GetTask 和订阅之间漏掉状态变化。
- **明说消息不可靠。**「Messages MUST NOT be considered a reliable delivery mechanism for critical information.」
- **Push（webhook）是至少一次。**「Agents MUST attempt delivery at least once for each configured webhook」。接收方返回 2xx，并校验 task ID。

**batolin 可以借**

- 「订阅先回当前快照、再推增量」的语义：花名册订阅、席位状态订阅都适用。
- 用中断态的思路表达「这个会话在等人」。
- Agent Card 作为能力声明，v1.0 还加了签名，将来可以给席位附上它。

**不适用**

- 每个 Agent 都要暴露一个 HTTP 端点，而本机的 coding-agent 会话做不到。
- 没有主题、没有中继、没有唤醒。
- 消息模型（Message/Part/Artifact）是为 LLM 输出设计的，对 batolin 这种不调用模型的路由层太重。

### 1.2 MCP（Model Context Protocol）

**现行版本**

- 现行版本是 `2026-07-28`，上一版是 `2025-11-25`（https://modelcontextprotocol.io/specification/2026-07-28/changelog ）。这一版改动很大，下面按 batolin 关心的部分说。

**会话、推送、续传**

- 「Remove protocol-level sessions and the `Mcp-Session-Id` header」。
- 「Make MCP stateless: remove the `initialize`/`notifications/initialized` handshake」：每个请求在 `_meta` 里自带协议版本和客户端能力。
- 「Replace the HTTP GET endpoint and `resources/subscribe`/`resources/unsubscribe` with `subscriptions/listen`: a single long-lived POST-response stream」。服务端要先发 `notifications/subscriptions/acknowledged`，回执里写明实际答应推送的子集（https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions ）。
- 「the server holds no subscription state across reconnections」（同上）：订阅不跨重连保留。
- 「Remove SSE stream resumability and message redelivery (the `Last-Event-ID` header and SSE event IDs)… clients MUST re-issue it」：断线后不补发，客户端必须重发请求。

**资源变更通知**

- `notifications/resources/updated` 只带 `uri`，不带内容。客户端随后自己调 `resources/read`（https://modelcontextprotocol.io/specification/2026-07-28/server/resources ）。
- 这和 batolin「信号只带指针」是同一个做法。

**sampling / elicitation**

- 服务端主动发起的请求被 MRTR（多轮请求）取代：服务端返回 `InputRequiredResult`，客户端带上 `inputResponses` 重试原请求（SEP-2322）。
- Roots、Sampling、Logging 被标为 Deprecated：「integrate directly with LLM provider APIs instead of Sampling」。

**tasks**

- 已移出核心协议，成为扩展 `io.modelcontextprotocol/tasks`。
- 状态：`working`、`input_required`、`completed`、`failed`、`cancelled`。
- 「Polling is the default」；任务在回应之前就已持久创建（「durably created before the response is sent」），带 `ttlMs` 和 `pollIntervalMs`（https://modelcontextprotocol.io/extensions/tasks/overview ）。

**这些决定背后的取向（判断）**

- MCP 正在主动放弃「长连接加服务端推送」，换取无状态、好扩展。可靠性要么交给轮询，要么交给应用自己。

**Claude Code channels（基于 MCP 的私有扩展，research preview）**

- 形态：一个本机 stdio MCP server 发 `notifications/claude/channel`，内容进入正在运行的会话（https://code.claude.com/docs/en/channels-reference.md ）。
- 投递保证：「Claude Code doesn't acknowledge notifications… drops the events silently」。也就是没有回执，丢了也不报错。
- 会话必须开着：「Events only arrive while the session is open」。
- 门槛：需要 `--channels` 显式启用；自研的 channel 要用 `--dangerously-load-development-channels`。
- 与 MCP 新版本冲突：「On the v2 runtime, a channel server that negotiates MCP protocol revision 2026-07-28 can't deliver channel messages」（https://code.claude.com/docs/en/mcp.md ）。

**batolin 可以借**

- 订阅回执里写明「实际答应的子集」。
- 用 subscriptionId 区分同一连接上的多个订阅。
- 区分「服务端主动正常结束」和「异常断线」。
- 通知只带 URI。
- 结果上带 `ttlMs` 缓存提示，减少轮询。

**不适用**

- MCP 当 batolin 的传输层：不补发、不跨重连、服务端不能主动发起请求。
- channels 当主要的唤醒路径：没有回执，是 research preview，要特殊启动参数，还和新版 MCP 冲突。

### 1.3 ACP：两个同名协议

**(a) Agent Client Protocol（Zed 发起）**

- 编辑器和 coding agent 之间的 JSON-RPC 协议。当前只定义了 stdio 一种传输：「The client launches the agent as a subprocess」（https://agentclientprotocol.com/protocol/transports ）。
- 方法：`session/new`、`session/load`、`session/prompt`、`session/cancel`，通知 `session/update`；agent 反向调用 `session/request_permission`、`fs/*`、`terminal/*`。
- `StopReason` 取值：`end_turn`、`max_tokens`、`max_turn_requests`、`refusal`、`cancelled`（https://agentclientprotocol.com/protocol/prompt-turn ）。
- 一个 prompt 对应一个 turn，严格串行，没有「在一轮进行中插入」的原语。
- 正式版本号：未验证（URL 路径里有 `v1`）。
- 对 batolin：它是「启动器驱动某一种 Agent」时可选的统一下层接口，前提是那个宿主支持 ACP。它不涉及寻址和中继。

**(b) Agent Communication Protocol（IBM/BeeAI）**

- 已并入 A2A：「ACP team is winding down active development and contributing its technology and expertise to A2A」（https://research.ibm.com/projects/agent-communication-protocol ）。具体日期只来自搜索摘要，未验证。
- 不再作为参考对象。

### 1.4 其他在用的协议

**OpenAI Codex app-server**

- 来源：https://learn.chatgpt.com/docs/app-server.md ，由 developers.openai.com/codex/app-server 308 跳转而来。
- 形态：JSON-RPC，默认走 stdio。概念是 Thread → Turn → Item。
- 方法：`thread/start`、`thread/resume`、`turn/start`、`turn/interrupt`。
- **`turn/steer`** 向进行中的一轮追加输入，必须带 `expectedTurnId`，没有进行中的一轮时失败。
- 用通知 `thread/status/changed` 判断会话是否空闲。
- 对 batolin：这是 Codex 适配器最直接的下层接口。「插话」（steer）和「唤醒」（新开一轮）是两个分开的原语，`expectedTurnId` 是乐观并发的写法。

**AGNTCY SLIM**

- 基于 gRPC，支持发布订阅和请求-响应，用 MLS 做组加密；路由节点只转发、不解析载荷。
- 这是唯一一个和 batolin「中继 + 主题」形状接近的 Agent 协议。
- IETF 草案还是个人提交，实际部署量未验证（https://github.com/agntcy/slim ）。

**LangChain Agent Protocol、ANP**

- LangChain Agent Protocol 是「Agent 即服务」的 API，提供 Runs、Threads、Store。
- ANP 面向开放互联网上的 Agent 发现，身份用 DID。
- 两者都和 batolin 关系不大，实际采用度未验证。

### 对 batolin 的含义（判断）

- **现有协议都不覆盖 batolin 的核心部分**：多设备中继、主题订阅、名字归属与授权、期望状态对齐。这块是 batolin 自己的设计空间，不需要去「兼容某个协议」。
- **对上**：给会话里的 Agent 一个 MCP 工具面（发送、看花名册、订阅），按 2026-07-28 的无状态方式写，不依赖推送。
- **对下**：适配器按宿主各写一个。Claude Code 走 cross-session socket 或 asyncRewake（后来的实测见 `claude-code-probes.md`），Codex 走 app-server，其他宿主能用 ACP 就用 ACP。
- **A2A 留作将来的对外接口**：别人的 Agent 通过 A2A 调用 batolin 里的某个席位时，由 batolin 充当那个 HTTP 端点。第一版不做。

---

## 2. 消息系统：NATS、MQTT、Matrix

### 2.1 NATS

**主题**

- 来源：https://docs.nats.io/nats-concepts/subjects
- 用 `.` 分层；`*` 只匹配一个 token；`>` 匹配一个或多个 token，「can only appear at the end」。
- 「Subjects starting with `$` are reserved for system use」；`_INBOX` 是回复主题的约定前缀。

**投递**

- core NATS：「core NATS is at-most-once」，「The server does not store it for later.」（https://docs.nats.io/nats-concepts/core-nats ）
- JetStream 提供持久化：
  - 去重：「deduplication using a `Nats-Msg-Id` header and a sliding window」。默认窗口时长未验证。
  - durable consumer 自己记游标；`AckWait` 内没收到确认就重投；`MaxDeliver` 限制最多投递几次；设了 `BackOff` 就整个取代 `AckWait`。
  - 保留策略：Limits、Interest、WorkQueue。
  - 来源：https://raw.githubusercontent.com/nats-io/nats.docs/master/nats-concepts/jetstream/consumers.md 和 streams.md（官方文档源码仓库，可能是旧版内容）。
- KV：建在 stream 上；`create` 是「only if there is currently no value」；watch 先给每个 key 的当前值作为快照，再推实时更新（https://docs.nats.io/nats-concepts/jetstream/key-value-store ）。

**leaf node（与 batolin 的「本机 broker + 中继」最像）**

- 来源：https://docs.nats.io/running-a-nats-service/configuration/leafnodes
- **主动向外拨号**：「The outbound direction is what makes this work.」「The server the leaf dials is the hub.」这适合躲在 NAT 后面、时常离线的笔记本。
- **本地流量留在本地，只按兴趣桥接**：「A factory machine connects to `factory-1` as a plain client. It never appears on the hub as a connection.」「The bridge is by interest, not by exposing clients.」leaf 可以多级嵌套成树。
- **认证与权限**：
  - 本地客户端在本机认证。
  - leaf 连接本身受建立连接所用的用户凭据约束：「Subjects that the user is allowed to publish are exported to the cluster」「Subjects the user is allowed to subscribe to, are imported into the leaf node」（https://raw.githubusercontent.com/nats-io/nats.docs/master/running-a-nats-service/configuration/leafnodes/README.md ）。
  - 绑定独立账户时，只有该账户导入导出的主题才过链路。
- **断链期间**：官方文档没有说明。从 core 至多一次的语义可以推出，断链时没有本地订阅者的消息会丢。未验证。
- **离线存储靠 JetStream domain 和 mirror/source**：
  - 「A domain is a name that isolates one JetStream system from another across a leaf link」（https://docs.nats.io/running-a-nats-service/configuration/leafnodes/jetstream_leafnodes ）。
  - source 汇聚时会重新分配序号。
  - 配置错了是静默失败：「replication doesn't fail with an error; the mirror never catches up」（https://docs.nats.io/nats-concepts/jetstream/source_and_mirror ）。
  - 「本地先存、重连后 source 到 hub」只是从语义推出来的，文档里没有现成示例，未验证。

**账户与权限**

- 来源：官方文档源码仓库的 `jwt/README.md`、`accounts.md`、`authorization.md`。
- 签发链：「Operators issue Accounts which in turn issue Users」；「The server is never aware of private keys」。
- 账户之间主题空间隔离，跨账户靠 export/import，导入时可以用 `to` 重映射。
- 按主题设 pub/sub 的 allow/deny：「In case of overlap `deny` has priority.」

**在线状态**

- 没有专门的 presence 功能。只有系统账户发的 `$SYS.ACCOUNT.<id>.CONNECT` 和 `DISCONNECT` 事件，粒度到连接，没有宽限期。

### 2.2 MQTT 5.0

来源：OASIS 规范原文 https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html

- **主题**：用 `/` 分层，`+` 匹配一层，`#` 放在末尾。以通配符开头的订阅「MUST NOT match … Topic Names beginning with a $ character [MQTT-4.7.2-1]」。
- **QoS**：
  - QoS 1 是「At least once, where messages are assured to arrive but duplicates can occur」。
  - batolin 选「至少一次 + 接收方幂等」，对应 QoS 1。
- **离线排队**：
  - 服务端的会话状态包括订阅，以及「QoS 1 and QoS 2 messages pending transmission」。
  - 但 Session Expiry 到期后「MUST discard the Session State [MQTT-4.1.0-2]」，排队中的消息跟着丢掉。
  - 每条消息可以带 Message Expiry。
- **会话按 ClientID 计**：同一 ClientID 再次连接时，旧连接收到「0x8E (Session taken over)」被踢掉。
- **保留消息**：每个主题保留最后一条，不属于会话状态。适合放「当前状态」。
- **遗嘱与延迟**（§3.1.2.5、§3.1.3.2.2）：
  - 非正常断开后发布 Will；正常 DISCONNECT 时删除 Will。
  - 在 Will Delay 内重新连上，Will 就不发了。
  - 理由：「to avoid publishing Will Messages if there is a temporary network disconnection and the Client succeeds in reconnecting」。
- **Sparkplug B 的上线和离线声明**（https://sparkplug.eclipse.org/specification/version/3.0/documents/sparkplug-specification-3.0.0.pdf ）：
  - 离线声明（NDEATH）注册为 Will，里面带 `bdSeq`。
  - 只有 `bdSeq` 与前一条上线声明（NBIRTH）一致时才判为离线，`bdSeq`「MUST start at zero and increment」。
- **桥接**：规范不定义桥接，只提供 `No Local` 和 `Retain As Published` 这类订阅选项给实现用。防环只有「不回送给发送者自己」一条。
- **权限**：规范不定义 ACL，由各实现自己决定。

### 2.3 Matrix

来源：https://spec.matrix.org/latest/

- **持久与临时分开**：PDU 进入历史并持久化；EDU「are not persisted」，用于在线状态、输入中提示这类信号。PDU 由源服务器签名，「so that it is possible to deliver them through third-party servers」（server-server API）。
- **游标补齐**：
  - `/sync` 带上次的 `next_batch` 作为 since。
  - 积压太多时返回 `limited` 时间线，客户端用 `/messages` 回填缺口。
- **to-device 消息**：
  - 「Servers should store pending messages for local users until they are successfully delivered to the destination device」。
  - 「When the client calls /sync again with the next_batch token … the server should infer that any send-to-device messages in that response have been delivered successfully, and delete them」。
  - 建议每批最多 100 条；设备 ID 写 `*` 表示该用户的所有设备。
- **幂等**：用 txnId 区分新请求和重传；应用服务推送重试时「MUST NOT alter … events they were going to send within that transaction ID」。
- **设备身份**：
  - 每个 access token 关联一个 `device_id`。
  - 交叉签名：主密钥代表用户身份，自签名密钥签自己的设备，用户签名密钥签别人的主密钥。理由是「only need to verify once」，跨用户只需验证一次。
- **在线状态**：`online`、`unavailable`、`offline`，外加 `last_active_ago`；由 homeserver 按用户汇总各设备，只推给共享房间的人。
- **权限**：power levels 是按房间设的数值门槛，适合群聊治理。
- **名字归属**：
  - 用户 ID 形如 `@localpart:domain`，「namespaced to the homeserver which allocated the account」。
  - 应用服务注册独占命名空间（正则），独占命名空间应以下划线开头。
  - 注册改为通过配置文件，而不是 HTTP 动态注册。理由是「A compromised application service could re-register for a global * regex and sniff all traffic」（https://spec.matrix.org/latest/application-service-api/ ）。

### 对 batolin 的含义（判断）

- **主题命名**：
  - 照 NATS 的分层和通配符，`$` 前缀留给系统；照 MQTT §4.7.2，普通通配符匹配不到 `$` 开头的主题。
  - 建议的形状是 `<owner>.<…>`，例如 `u.<user>.seat.<name>`、`u.<user>.src.github.<repo>`、`$sys.presence.<device>`。只是示意，没有定稿。
  - 点对点可以视为发往 `seat.<name>` 这个主题，这样两种消息模型只需要一套路由。
- **离线排队的单位是「设备」**，不是连接或会话：
  - 中继为每台设备保存待转发的消息；设备重连时带上游标，游标同时就是确认（Matrix to-device）。
  - 设备本机再为每个席位排队，这部分 agentline 已经有了。
  - 两段队列都要有消息全局 ID，并按 ID 去重。
  - **不设「会话过期就丢」**：保留期限由规则写明，过期前转成待处理事项，而不是静默丢弃。
- **在线状态要分层**：设备在线（中继看得到）和会话在线（只有设备看得到）是两件事。
  - 设备层：连接代号加宽限期，按 bdSeq 的方式防「迟到的遗嘱」。
  - 会话层：由设备汇报，带最后活跃时间。
  - 两层都不进持久日志。
- **权限**：
  - 用 NATS 式的 allow/deny，deny 优先，按主题写在中继保存的规则里。
  - 「谁能用哪个名字」用 Matrix 式的命名空间独占：外部信息源申请 `src.*` 下的前缀，过宽的通配符申请要人工审核。
  - 跨用户时，每个用户一个账户，用 export/import 显式开放，导入方重映射成自己的名字。
- **要不要直接用 NATS 当底座**：
  - 好处：形状吻合（leaf、账户、JWT），省掉中继的大半工作。
  - 代价：
    - 断链期间不保消息，要靠 JetStream domain 和 mirror/source，而这正是文档最薄、而且配错了只会静默失败的部分；
    - 本机多一个重量级的进程，和 agentline「运行时零依赖」的取向冲突；
    - 席位、唤醒、规则这些语义仍然要在上面自己做。
  - 第一版倾向于**借概念、不借实现**：自己做「设备拨号 + 按设备排队 + 游标确认」。等跨用户、多租户真的要做的时候，再评估中继换成 NATS。

---

## 3. 期望状态与对齐

### 3.1 Kubernetes：controller 与 kubelet

- **水平触发**：
  - 「the system's behavior is level-based rather than edge-based」，「This enables robust behavior in the presence of missed intermediate state changes」（https://github.com/kubernetes/community/blob/master/contributors/devel/sig-architecture/api-conventions.md ）。
  - 控制器编写准则：「Level driven, not edge driven」「Informers can periodically resync」「Operate on one item at a time」（https://github.com/kubernetes/community/blob/master/contributors/devel/sig-api-machinery/controllers.md ）。
- **spec 与 status 分开**：`generation` 是「monotonically increasing, per-resource」，`observedGeneration` 是负责执行的组件最近观察到的 generation。
- **list + watch**：
  - 断线后从最后一个 `resourceVersion` 继续 watch。
  - 历史默认只保留约 5 分钟（「preserve changes in the last 5 minutes by default」）。太旧时返回 `410 Gone`，客户端要清空本地缓存，重新 list（https://kubernetes.io/docs/reference/using-api/api-concepts/ ）。
- **节点失联分阶段处理**：
  - 节点不可达时，Ready 状态先置为 `Unknown`；
  - 「waits 5 minutes between marking the node as Unknown and submitting the first eviction request」；
  - 不可达的污点默认容忍 `tolerationSeconds=300`。
  - 来源：https://kubernetes.io/docs/concepts/architecture/nodes/ ，https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/
- **分区期间旧节点上的 Pod 可能还在跑**：「The decision to delete the pods cannot be communicated to the kubelet until communication with the API server is re-established. In the meantime, the pods … may continue to run on the partitioned node.」
- **static Pod**：kubelet 从本地目录读取声明；API server 上只有镜像，从 API server 删镜像不会删掉 static Pod（https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/ ）。

### 3.2 Nomad client

- 客户端注册、发心跳、等新分配、上报分配状态（https://developer.hashicorp.com/nomad/docs/concepts/architecture ）。
- **阻塞查询**：默认等 5 分钟，加抖动；「the return of a blocking request is no guarantee of a change」，返回了不代表真有变化（https://developer.hashicorp.com/nomad/api-docs ）。
- **心跳参数**：`heartbeat_grace` 默认 10s，用于吸收「network and processing delays and clock skew」；`max_heartbeats_per_second` 让客户端越多、心跳 TTL 自动越长（https://developer.hashicorp.com/nomad/docs/configuration/server ）。
- **`disconnect` 块**（https://developer.hashicorp.com/nomad/docs/job-specification/disconnect ）：
  - `lost_after`：「Allocations with a `lost_after` > 0s are put into an `unknown` state until they reconnect or the `lost_after` expires.」
  - `replace`：是否在别处补起来。
  - `reconcile`：重连后两份都在时保留哪份，可选 `keep_original`、`keep_replacement`、`best_score`、`longest_running`。
  - `stop_on_client_after`：客户端失联一段时间后自己停掉分配。
  - 这个块取代旧的 `max_client_disconnect` 的版本号来自搜索摘要，未验证。

### 3.3 systemd / launchd

- **systemd**（https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html 、systemd.unit.html 、systemd-system.conf.html ）：
  - `Restart=` 取 `no`、`on-success`、`on-failure`、`on-abnormal`、`on-watchdog`、`on-abort`、`always`。
  - `RestartSec` 默认 100ms。
  - 指数退避用 `RestartSteps` 加 `RestartMaxDelaySec`。
  - 启动频率限制：「started more than burst times within an interval … not permitted to start any more」，默认 10s 内 5 次。触发后不再自动重启，需要 `reset-failed`。
- **launchd**（Apple man page 镜像 https://keith.github.io/xcode-man-pages/launchd.plist.5.html ）：
  - `KeepAlive` 可以是布尔值或条件字典。
  - `ThrottleInterval` 默认 10 秒，即同一个任务 10 秒内最多拉起一次。
  - `NetworkState`「is no longer implemented」。

### 3.4 Erlang/OTP supervisor

来源：https://www.erlang.org/doc/apps/stdlib/supervisor.html ，https://www.erlang.org/doc/system/sup_princ.html

- 重启策略：`one_for_one`、`one_for_all`、`rest_for_one`。
- 子进程类型：`permanent`、`transient`（只在异常退出时重启）、`temporary`。
- `intensity` 默认 1，`period` 默认 5：period 秒内重启超过 intensity 次，supervisor 就终止所有子进程和自己，交给上一层处理。
- 理由：「to prevent a situation where a process repeatedly dies for the same reason」。
- 多层监督时，总重启次数是各层 intensity 的乘积。

### 对 batolin 的含义（判断）

- **控制模型**：
  - 中继保存每个席位的 `spec`（宿主、工作目录、设备、重启策略、`generation`）。
  - 设备上报 `status`（`observedGeneration`、实例代号、状态条件、最后活跃时间）。
  - 设备端是一个水平触发的循环：触发它的有「中继通知有变化」、周期性复查、本机会话退出。每次都全量对比，按席位逐个处理。
- **重连**：设备带上次的游标去拉；游标太旧时退回全量拉取。因为笔记本经常离线好几天，**全量拉取要当作常规路径来做好，不能当作降级分支**。每台设备的期望状态很小，全量拉取很便宜。
- **离线**：
  - 设备失联后，它的席位标为 `unknown`，不判成 `offline`，也不自动迁走。
  - 席位上写明 `replace`，默认 false，因为席位通常绑在某个工作目录和某台机器上。
  - 允许迁移的席位要写 `reconcile` 策略。
  - 要承认分区期间旧设备上的会话可能还在跑，接管要靠实例代号来裁决。
- **重启**：
  - 席位的重启策略用 OTP 的三档词汇（permanent、transient、temporary），加 systemd 式的退避（初始延迟、步数、最大延迟）。
  - 再加「窗口内超过 N 次就停止，并上报 `failed` 状态条件」。上报给中继这一点，systemd 和 launchd 都不做，batolin 必须做。
  - 注意不要在多层（launchd 拉 broker、broker 拉会话、宿主自己的重试）叠加重启次数。
- **本地声明的席位**：参照 static Pod，允许设备本机声明席位，在中继上只读展示、云端删不掉。这正好覆盖「不想上云的私人席位」。

---

## 4. 设备网络与身份：Tailscale

**控制面和数据面分开**

- 来源：https://tailscale.com/blog/how-tailscale-works
- 控制面「carries virtually no traffic」，「It just exchanges a few tiny encryption keys and sets policies」。
- 私钥「never, ever leaves its node」。
- ACL 在节点上执行：「Each node is responsible for blocking incoming connections that should not be allowed」，理由是「central control over policy, but efficient, distributed enforcement」。
- DERP 中继「blindly forwards already-encrypted traffic」。

**设备身份的两层**

- machine key 在安装时生成，代表设备；node key 在登录时生成，默认 180 天过期（https://tailscale.com/kb/1010/node-keys ，来自搜索摘要，未整页核对）。
- 密钥过期是安全特性：用户要定期重新认证；带 tag 的设备默认不过期（https://tailscale.com/kb/1028/key-expiry ）。

**tag**

- 「how you authenticate and identify non-user devices」；「Adding a tag to a device removes the associated user」（https://tailscale.com/kb/1068/tags ）。

**auth key**

- 分一次性和可复用两种，另有 ephemeral、pre-approved、tags 三个选项。
- 「If an auth key expires, any device authorized by it remains authorized until its node key expires.」入网凭据过期，不影响已经入网的设备（https://tailscale.com/kb/1085/auth-keys ）。

**设备批准与 tailnet lock**

- 设备批准：「A device awaiting approval cannot send or receive traffic … until it is approved」（https://tailscale.com/kb/1099/device-approval ）。
- tailnet lock：新的 node key 必须由已有的 lock key 签名，这样就不必信任控制面分发的公钥（https://tailscale.com/kb/1226/tailnet-lock ）。

**RFC 8628 设备码流程**

- 来源：https://www.rfc-editor.org/rfc/rfc8628
- 参数：`device_code`、`user_code`、`verification_uri`、`verification_uri_complete`，以及 `interval`（默认 5 秒）。
- 轮询错误：`authorization_pending`、`slow_down`（间隔加 5 秒）、`access_denied`、`expired_token`。
- 安全考虑：远程钓鱼（要提示用户确认设备就在自己手边），用户码暴力猜测（服务端要限速）。

### 对 batolin 的含义（判断）

- **中继只管规则和转发，执行在设备上**，这和 Tailscale 同构：
  - 中继分发规则；
  - 设备在本机执行权限检查和投递；
  - 中继在转发时**也**检查一次，因为中继要防止被冒用的设备往别人的队列里塞消息。这一点和 Tailscale 不同，它的数据面不经过控制面。
- **设备身份**：
  - 设备首次运行时生成长期密钥对，私钥不离开本机。
  - 入网：有人在场的设备走 RFC 8628，在 CLI 里显示用户码；服务器和 CI 用一次性或可预先批准的入网 key。
  - 入网后中继签发短期凭据，定期续期。
- **归属**：设备归属于用户。将来的共享设备、外部信息源用 tag 式的「服务身份」，和个人脱钩，权限也单独写。
- **数据面不经中继直连**（WireGuard、DERP）：第一版不需要。batolin 的流量小，经中继转发更简单。设备之间点对点直连，留到「中继不能看到消息内容」成为需求时再说。
- **端到端加密**：Tailscale 的私钥不出设备、Matrix 的 PDU 带源签名，都指向同一个方向——中继将来应当做到「只转发、不能读、不能伪造」。第一版至少做到消息带源设备签名，中继不必背书。

---

## 5. 变更通知：「只带指针，数据回源读」

**这个做法的已知名字**

- **Event Notification**（Fowler）：「An event need not carry much data on it, often just some id information and a link back to the sender」。代价是业务流程「not explicit in any program text」（https://martinfowler.com/articles/201701-event-driven.html ）。
- 与之相对的 Event-Carried State Transfer，代价是「lots of data schlepped around and lots of copies」。
- **Claim Check**（EIP）：「Store message data in a persistent store and pass a Claim Check to subsequent components」（https://www.enterpriseintegrationpatterns.com/patterns/messaging/StoreInLibrary.html ）。
- webhook 圈子里叫 thin payload 和 fat payload，Standard Webhooks 把它当作一个权衡来讨论：「Thin payloads, however, offer better performance」（https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md ）。

**PostgreSQL LISTEN/NOTIFY**

- 来源：https://www.postgresql.org/docs/current/sql-notify.html
- payload「must be shorter than 8000 bytes」，文档建议只发 key。
- 「not delivered until and unless the transaction is committed」。
- 同一事务内，channel 和 payload 都相同的通知只投递一次。
- 队列默认 8GB；「If this queue becomes full, transactions calling NOTIFY will fail at commit」。
- 断线的监听者错过的通知不会补发：这是由「只投递给已执行 LISTEN 的会话」推出来的，文档没有直接写，未验证。

**CDC**

- 逻辑复制槽在正常运行时每个变更只发一次。但崩溃后位置「might return to an earlier LSN」，所以会有重复。没人连着的槽也会一直保留 WAL（https://www.postgresql.org/docs/current/logicaldecoding-explanation.html ）。
- Debezium：先做一致性快照，再从快照点开始流式读取；offset 指向的 WAL 已经被清理时，可以用 `when_needed` 重新做快照（https://debezium.io/documentation/reference/stable/connectors/postgresql.html ）。

**change feed**

- CouchDB `_changes`（https://docs.couchdb.org/en/stable/api/database/changes.html ）：
  - 用 `since` 和 `last_seq` 续读。
  - 「Only the most recent change for a given document is guaranteed to be provided」，中间状态可能被合并掉。
  - 多次调用之间不保证顺序；副本切换后可能看到已经见过的变更，要求消费方幂等。
- CockroachDB changefeed：同一个 key 的首次发送保证顺序，key 之间没有顺序；「can emit duplicate messages in any order」；resolved timestamp 作为高水位线（https://docs.cockroachlabs.com/docs/stable/changefeed-messages ）。

**webhook**

- Standard Webhooks：
  - 三个请求头：`webhook-id`（作幂等键）、`webhook-timestamp`、`webhook-signature`（HMAC-SHA256，签 `id.timestamp.payload`）。
  - 重试：跨越多日的指数退避，加 jitter。
- A2A 的 push 明确是至少一次（§1.1）。

**惊群**

- 「If all the failed calls back off to the same time, they cause contention or overload again」，解决办法是加 jitter（https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter ）。

**已知的坑，对照 batolin 的做法**

| 坑 | 来源实例 | batolin 的对策（判断） |
|---|---|---|
| 合并：中间的变更不单独通知 | CouchDB 只保证最新一次；PG 同一事务内去重 | 信号只带 `(user, seq)`，消费方只在乎最大的 seq，合并无害 |
| 乱序 | CouchDB、CockroachDB、webhook | 取 max(seq)，并从自己的游标往后读，顺序以 saveslot 日志为准 |
| 丢失 | NOTIFY 不补发；channels 静默丢弃 | 信号不可靠是前提：重连、周期复查时都主动按游标去读一次 |
| 重复 | 复制槽崩溃回退、webhook 重试 | 按 seq 读天然幂等 |
| 信号先于数据可见 | — | 只在 saveslot 追加提交之后发信号，照 NOTIFY 的语义 |
| 游标太旧 | K8s 410、Debezium `when_needed` | saveslot 的日志是只追加的，原则上不会「太旧」。但隐私删除会让一段 seq 读不到，读取方要能处理这种缺口 |
| 惊群：一个信号唤醒很多消费者，同时回源读 | AWS 退避文章 | 设备端合并信号、加抖动；按 slot 过滤订阅，只唤醒相关的席位 |
| 服务端为离线消费者保留资源 | 复制槽保留 WAL | 游标存在消费方，中继不为每个设备保存 saveslot 的读取位置 |

### 对 batolin 的含义（判断）

- **batolin 和 saveslot 的接口**可以小到一条主题：`u.<user>.saveslot.<slot>`，载荷是 `{seq}`，可选再带被改动的表名。
  - 「被改动的表名」是为了让订阅方过滤。它不是数据，但会暴露「哪张表变了」，要按 slot 的权限过滤后再发。
  - 订阅方（会话里的 Agent，或者设备上的某个规则）自己保存「已读到的 seq」，收到信号后找 saveslot 读 `(已读, 最新]` 这一段。
- **信号是否值得唤醒一个空闲会话**，是规则层的事，不是 saveslot 的事。默认不唤醒，只记入「有更新」的标记，下一轮开始时注入。否则 saveslot 的一次批量写入会唤醒一串会话，这正是上面「防循环别只靠限速」说的失控风险。
- **外部信息源**（GitHub、监控脚本）也按这个形状接入：只发不收，发的是「哪里变了 + 链接或 ID」。用 Standard Webhooks 的头部和签名把来源固定下来，用 `webhook-id` 去重。

---

## 附：本调研最没把握的地方

- **Claude Code cross-session socket 能否替代 agentline 的 asyncRewake 路径**：写这份调研时没有实测；后来的实测见 `claude-code-probes.md`。
- **NATS leaf node 断链期间的行为**和「本地 JetStream source 到 hub」的离线补发，官方文档都没有写明，是推断。
- **Claude Code channels 与 MCP 2026-07-28 的冲突**只读到一句文档，最低版本也未验证。
- **A2A v1.0 和并入 AAIF 的日期**、**IBM ACP 并入 A2A 的日期**、**Nomad `disconnect` 块的引入版本**：都只来自搜索摘要或第三方。
