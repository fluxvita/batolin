# batolin

[English](README.md) · 简体中文

batolin 是 Agent 基础设施里负责**信息通道与资源调度**的部件。

- **信息通道**：会话之间、外部事件与会话之间，按名字和主题传递消息。
- **资源调度**：把运行在各台机器上的 Agent 会话当作可以被调度的资源：有名字、看得到状态、能启动和停止、能被一条消息唤醒。

batolin 不调用模型，也不决定谁做什么；它给调度方（一个担任中枢的会话、一段脚本，或者人）提供做这件事的手段。它不取代你用的宿主：会话照常跑在 Claude Code 或别的 harness 里，用宿主自己的界面。

名字取自 baton 加 line：工作像接力棒一样沿着一条线传下去。

## 状态

设计阶段。仓库里是规格的讨论稿和第一版的计划，还没有代码。

- 规格：[`docs/zh-CN/spec/spec.md`](docs/zh-CN/spec/spec.md)
- 第一版范围：[`docs/zh-CN/process/v1-scope.md`](docs/zh-CN/process/v1-scope.md)
- 全部文档：[`docs/zh-CN/README.md`](docs/zh-CN/README.md)

## 参与

见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。安全问题见 [`SECURITY.md`](SECURITY.md)。

## 许可证

[Apache-2.0](LICENSE)
