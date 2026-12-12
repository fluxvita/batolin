# 0028 局域网中枢随 `@fluxvita/batolin` 发布

> 实现类的决定：局域网中枢（规格 5.11）的程序怎样到用户手里。修订 0017「云端首次公开不发包」对局域网中枢的适用：公网云端照旧不发包，局域网中枢编进 `@fluxvita/batolin`。0017 其余不变。

## 起因

中枢跑的是控制面和中继，代码在 `packages/cloud`。这个包是 `private`，不发 npm（0017、`RELEASING.md`），而且它的源码直接 import `@fluxvita/batolin/src/…`（`home.ts`、`files.ts`、`sqlite.ts`、`local/lock.ts`、`protocol/hello.ts`）。所以用 npm 装的 batolin 里根本没有中枢程序，`batolin hub start` 无从起。0.2.0 要用户装一个包就能当中枢。

## 结论

- **中枢随 `@fluxvita/batolin` 发布**，编进它的 `dist`，由 `batolin hub start` 拉起（入口按 `import.meta.url` 相对算，同本机进程）。不新增 npm 包，用户装的还是那一个。
- **代码这样分**：
  - 两种部署都用的核心（存储、控制面、中继、提案的状态机、设备的令牌和连接、通知、JCS）从 `packages/cloud` 挪进 `packages/local/src/hub/`，加上只有局域网用的部分（自签证书、加入的端点、设备上确认、移交、mDNS）。
  - `packages/cloud` 只留公网部署独有的：网页、登录与身份提供方、通行密钥、确认页、公网的配置和启动入口。它照旧 `private`，照旧 import `@fluxvita/batolin/src/…`（现在包括 `hub/`）。依赖方向只有 cloud → batolin，不成环。
- **`@fluxvita/batolin` 仍然没有 protocol 之外的运行时依赖。** 核心里现在用到的两个依赖这样换掉：
  - `jose`（JWS、DPoP 的签名核对）：换成 `node:crypto`。只支持 ES256 一种算法：`alg` 写死，拒绝 `none`、`HS*` 和别的曲线；`kid`、`jwk` 头按 5.10 的规则处理；签名按 `ieee-p1363` 编码（`r‖s`）用 `node:crypto` 校验。`jose` 留作开发依赖，测试里用它交叉校验同一批向量：合法的两边都通过，篡改过的两边都拒，结论必须一致，让手写的部分有一个独立的参照。
  - `ws`（WebSocket 服务端）：不另写，复用 #122 里已经过安全审查的 `WebSocketConnection`：按客户端、服务端的角色区分掩码，帧头不合格立即拒绝，有长度上限，支持半关闭。服务端多出来的只有握手。它解析的是局域网里任何设备都能发来的数据，所以和手写的 mDNS、证书一样配模糊测试。
  - `oauth4webapi`、`@simplewebauthn/server` 只在公网部署里用，留在 `packages/cloud`。
- **发布检查（`scripts/release-check.ts`）加两条**：
  - `packages/local/src/hub/` 下的文件只能 import `node:` 模块、本包里的文件和 `@fluxvita/batolin-protocol`，不能 import `packages/cloud` 或任何第三方包。这一条防止核心又依赖回公网部署的东西。
  - 「`@fluxvita/batolin` 没有 protocol 之外的运行时依赖」照旧检查，现在它也覆盖了中枢。
- **装包后的冒烟测试（`pnpm smoke:install`）**加上中枢：在它自己的临时目录里 `batolin hub start --listen 127.0.0.1 --admin <名字>`、`hub status`、`hub stop`，结束时不留进程。从 0.2.0 的第一步（中枢能起）实现之后开始要求。
- **`files`、`exports` 不用改**：`files` 是 `dist` 的白名单，`dist/hub/` 自然在内；中枢不是给别的包 import 的接口，不进 `exports`，没有新的 `bin`。
- **文档跟着改**：`RELEASING.md` 的包表里，`@fluxvita/batolin` 的说明加上局域网中枢，`@fluxvita/batolin-cloud` 的说明改成「公网部署，还不能用」；0017 里「云端首次公开不发包」那一条加一句「局域网中枢见 0028」。

## 为什么这样定

**为什么不发 cloud 包、让 batolin 依赖它（b）。** cloud 现在依赖 batolin；要反过来，先得把 cloud 对 batolin 源码的依赖拆掉，拆完的形状其实就是这里的核心挪进 batolin。而且 cloud 包带着网页、登录和通行密钥的第三方依赖，batolin 依赖它，就把这些装进了每个用户的机器，违反 0017「只有 protocol 一个运行时依赖」。

**为什么不另装一个中枢包（c）。** 用户要多装、多升级一个包，还要两个包的版本一致；中枢那台机器同时也是一台成员设备，本来就装着 batolin。多一个包换不来任何好处。

**为什么核心挪进 local 包，而不是 protocol 包。** protocol 是纯协议模块，第三方的适配器和客户端会依赖它，要保持小、不带存储和网络服务。中枢的核心是一个服务，用到 SQLite、文件、锁，这些本来就在 local 包里。

**为什么不放开 `ws`、`jose`。** 放开一个成熟的、自己没有依赖的库，也说得过去。但 0017 的「没有第三方运行时依赖」是一条简单、能自动检查的规矩，开了口子以后每一个都要讨论。WebSocket 这一侧已经有过了安全审查的实现，服务端复用它；JWS 只要一种算法，范围小，用 `jose` 在测试里做独立的参照。风险在解析不可信的输入和签名校验，分别用长度上限加模糊测试、交叉校验兜住。
