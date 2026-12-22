# batolin 还没定的和还没有依据的

> 章节编号在几个文件之间是连续的：§1–§8 在 `spec/spec.md`，§9 在 `process/decisions/0001-initial-design.md`，§10–§12 在 `process/open-questions.md`，§13 在 `process/walkthroughs/initial.md`。「实测记录」指 `research/claude-code-probes.md`。路径都相对 `docs/zh-CN/`。
> 这里只是索引，每一条的内容和进展以 GitHub issue 为准。新的问题直接开 issue，不再往这里加。挂在 0.1.0 到 1.0.0 某个里程碑上的 issue 挡第一版（`v1-scope.md` §4）。

## 10. 以后再说

- 所有者的设备签名成员与规则，正文只加密给签过名的设备，云端读不到正文、伪造不了成员：[#23](https://github.com/fluxvita/batolin/issues/23)
- 由 batolin 持有 Agent 进程的适配器（经 ACP）：[#24](https://github.com/fluxvita/batolin/issues/24)，挂在 0.3.0，「若可行」。dsh 的适配器（0038）已经是这样：每批持有一个宿主进程、经它的 JSON-RPC 送消息、看一轮的起止，会话仍能在宿主自己的界面里打开，审批由宿主当场拒绝、batolin 不替人批。#24 原来担心的两处（没有宿主原生的界面、要替人答审批）按这个做法都不成立。通用的 ACP 适配器的价值只剩「一个适配器接几种宿主」，现有的宿主都不需要它；排在 Codex 之后，Codex 不经 ACP 也接得上就移出 0.3.0。
- 认出并终止席位之间的循环：[#25](https://github.com/fluxvita/batolin/issues/25)
- 管理席位在别的用户的设备上生成席位：[#26](https://github.com/fluxvita/batolin/issues/26)
- 设备失联后的自动补位：[#27](https://github.com/fluxvita/batolin/issues/27)
- 设备之间不经中继直连：[#28](https://github.com/fluxvita/batolin/issues/28)
- 多个云端之间互通：[#29](https://github.com/fluxvita/batolin/issues/29)

## 11. 待定

- 别的设备上的席位的 `seat.wait --after`：[#30](https://github.com/fluxvita/batolin/issues/30)
- 多人的 line 里协作者之间共同可读的数据：[#31](https://github.com/fluxvita/batolin/issues/31)
- 控制面与中继拆成不同进程、中继多实例：[#32](https://github.com/fluxvita/batolin/issues/32)
- 5.9 的控制通道、远程生成的并发上限、生成的席位名里设备区分段的写法：[#33](https://github.com/fluxvita/batolin/issues/33)
- 多个调度方同时用同一个席位时要不要有「占用」：[#34](https://github.com/fluxvita/batolin/issues/34)
- batolin 启动的席位可选在前台（tmux）起：[#255](https://github.com/fluxvita/batolin/issues/255)。它要解决的是「看得到、接得上一个跑着的会话」，现在由两样做到：界面和 `seat show` 里只读的会话记录（决定记录 0036，凡是声明了 `transcript` 的宿主），以及「进入」打开宿主原生的接入（Claude Code 的 `claude attach`、Antigravity 的 `agy --conversation`）。剩下的空缺是每批一个进程的宿主（Antigravity、dsh）在一批跑着的时候插手：tmux 帮不上，那个进程只活一轮。建议移出 0.3.0，等有人用过「进入」和会话记录、还说看不到或接不上时再开。

## 12. 还没有依据的地方

- Codex 的入口实测，挡 0.3.0：[#35](https://github.com/fluxvita/batolin/issues/35)。静态部分见 `research/codex-probes.md` §8–10，还差 B 档实测
- 所有标「初值」的数字：[#36](https://github.com/fluxvita/batolin/issues/36)
- Claude Code 的行为大多只在 2.1.326、2.1.330 上测过一次，1.0 之前在当时的版本上重测：[#37](https://github.com/fluxvita/batolin/issues/37)
- `acceptEdits`、`dontAsk` 会不会扣住经收件 socket 送入的消息：[#38](https://github.com/fluxvita/batolin/issues/38)
- Claude Code 还没测的几项行为：[#39](https://github.com/fluxvita/batolin/issues/39)
- 后台会话拿到常驻进程的环境；不同配置目录是不是各有一个常驻进程：[#40](https://github.com/fluxvita/batolin/issues/40)
- 会话能不能驱动同一台设备上的浏览器、替人完成通行密钥验证：[#41](https://github.com/fluxvita/batolin/issues/41)。界面里用通行密钥确认的签名模型、界面的地址（`localhost`）也等这台设备上的实测（`research/passkey-confirm.md`）；在那之前界面用口令证明人在场（规格 4.13）
- 飞书和 GitHub 的登录接口对真实服务核对：[#42](https://github.com/fluxvita/batolin/issues/42)
- 收到 batolin 送入的消息后，会话会不会照做：[#43](https://github.com/fluxvita/batolin/issues/43)
- 4.16 需要人接入的依据：[#44](https://github.com/fluxvita/batolin/issues/44)

## 已经有了依据、可以关掉的

- Antigravity 的入口实测：[#110](https://github.com/fluxvita/batolin/issues/110)。`research/antigravity-probes.md`，规格 4.11「Antigravity」，随 0.2.0 发布。
- dsh 的入口实测：[#45](https://github.com/fluxvita/batolin/issues/45)。`research/dsh-probes.md` §8–10，规格 4.11「dsh」，决定记录 0038、0039，在 0.2.1。
