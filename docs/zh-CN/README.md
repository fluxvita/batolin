# batolin 文档

| 目录或文件 | 内容 |
|---|---|
| `getting-started.md` | 上手：一台电脑上走一遍，再经局域网中枢连几台。和英文版 `../getting-started.md` 一一对应 |
| `spec/spec.md` | 规格，§1–§8：定位、概念、组成、本机层、联网层、多人层、外部系统、安全。**行为以它为准。** |
| `process/v1-scope.md` | 第一版做什么、不做什么、按什么顺序做、分几个版本发布 |
| `process/decisions/` | 决定记录：为什么这样设计。`0001-initial-design.md` 是 §9；`0002-implementation-baseline.md` 是实现的起点与工具链 |
| `process/open-questions.md` | §10–§12：以后再说的、待定的、还没有依据的 |
| `process/walkthroughs/` | 推演：拿具体场景把规格走一遍。`initial.md` 是 §13 |
| `research/` | 公开的技术调研和实测。`claude-code-probes.md` 是在 Claude Code 上的实测记录；`host-wake-capabilities.md` 是各宿主能怎样从外部唤醒会话的调研；`prior-art-protocols.md` 是可借鉴的协议与系统（Agent 间协议、消息系统、期望状态、设备身份、变更通知）；`acp.md` 是 Agent Client Protocol 和各宿主对它的支持；`dsh.md` 是 dsh 0.2.2-rc.5 各个入口的读码记录；`lan-hub-test-vectors.md` 是局域网中枢签名和核对码的测试向量；`session-hosting.md` 比较 batolin 拉起的会话放在哪（宿主后台、终端、自己持有）；`passkey-confirm.md` 是在本机界面里用通行密钥确认提案的调研 |

规格目前是讨论稿，只有中文版。先读 `spec/spec.md` 的 §1 和 `process/v1-scope.md`。
