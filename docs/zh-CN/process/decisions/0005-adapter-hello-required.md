# 0005 适配器 hello 的声明字段全部必填

> 本机协议的一项不兼容改动：`hello.adapter` 里原来可以省略的声明字段，改为必填。规格见 4.14 `hello` 的 `adapter` 一行。

## 结论

- `client.kind` 为 `adapter` 时，`hello.adapter` 的九个声明字段全部必填：`host`、`host_process`、`session_env`、`session_only_env`、`default_capabilities`、`permission_modes`、`skip_permission_modes`、`host_tags`、`account_env`。缺了任何一个，回 `bad_request` 并断开。
- 列表可以是空的，空列表表示这种宿主确实没有这一类；`host` 不能是空串，`host_process`、`default_capabilities` 里的键也都必填。
- `skip_permission_modes` 必须是 `permission_modes` 的子集，`session_env` 必须是 `session_only_env` 的子集。
- 按 4.14 的版本规则，这是不兼容改动，本该升协议版本。协议还没有发布过、没有外部的适配器，所以版本仍是 `1`。

## 为什么这样定

每一项都是一道护栏或一项能力的依据，缺省等于悄悄削弱它，而且没有任何提示：

- 没有 `default_capabilities`：席位没有实例时，「能不能叫醒」按这种宿主声明的默认能力算（4.8），于是这种宿主的 `on_message` 席位永远叫不醒。
- 没有 `session_only_env`：拉起本机进程、拼实例的环境时什么也不清（4.11），子进程标记和收件 socket 的令牌会被带进实例。
- 没有 `host_tags`：正文里伪造的宿主包装不被破坏（4.6）。
- 没有 `permission_modes`、`skip_permission_modes`：本机配置里的 `permission_mode` 无从校验，也认不出跳过确认的模式（4.11、4.15）。
- 没有 `account_env`、`session_env`：本机进程拼不出实例的 `host_env`（4.14），命令行也带不出会话提示（4.2）。

要求写全，写错时在连接那一刻就看得到；宿主确实没有某一类时照实写空列表。两条子集约束也一样：违反了，说明声明自相矛盾，与其猜哪一项是对的，不如拒绝。

对已有的适配器：只有 batolin 自带的 Claude Code 适配器，它原来没有发 `permission_modes` 和 `skip_permission_modes`。实现改动另开合并请求，先补发这两项（多发字段，旧的解析器照常接受），再把解析器改成必填，中间不会有连不上的时候。之后自己写适配器的人，按 4.14 发全这些字段。

## 考虑过的别的做法

- **给缺省值**，例如 `default_capabilities` 缺了当作只有 `passive`、列表缺了当作空。适配器照常连上，问题要到很后面才显现，而且没有人知道是缺省造成的。
- **接受但警告**。警告写进运行记录或 `doctor`，但连接照常成功，实际行为和给缺省值一样；警告容易被忽略。
