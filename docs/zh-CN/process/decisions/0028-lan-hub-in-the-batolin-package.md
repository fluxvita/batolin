# 0028 局域网中枢随 `@fluxvita/batolin` 发布

> 实现类的决定：局域网中枢（规格 5.11）的程序怎样到用户手里。修订 0017「云端首次公开不发包」对局域网中枢的适用：公网云端照旧不发包，局域网中枢编进 `@fluxvita/batolin`。0017 其余不变。

## 起因

中枢跑的是控制面和中继，代码在 `packages/cloud`。这个包是 `private`，不发 npm（0017、`RELEASING.md`），而且它的源码直接 import `@fluxvita/batolin/src/…`（`home.ts`、`files.ts`、`sqlite.ts`、`local/lock.ts`、`protocol/hello.ts`）。所以用 npm 装的 batolin 里根本没有中枢程序，`batolin hub start` 无从起。0.2.0 要用户装一个包就能当中枢。

有三种做法：

- (a) 中枢编进 `@fluxvita/batolin`；
- (b) 发布 cloud 包，让 batolin 依赖它；
- (c) 中枢另做一个包，单独装。

## 结论

选 (a)。

- **中枢随 `@fluxvita/batolin` 发布**，编进它的 `dist`，由 `batolin hub start` 拉起（入口按 `import.meta.url` 相对算，同本机进程）。不新增 npm 包，用户装的还是那一个。公网部署的 `@fluxvita/batolin-cloud` 照旧不发布。
- **代码这样分**：
  - 两种部署都用的核心（存储、控制面、中继、提案的状态机、设备的令牌和连接、通知、JCS）从 `packages/cloud` 挪进 `packages/local/src/hub/`，加上只有局域网用的部分（自签证书、加入的端点、设备上确认、移交、mDNS）。
  - `packages/cloud` 只留公网部署独有的：网页、登录与身份提供方、通行密钥、确认页、公网的配置和启动入口。它照旧 `private`，照旧 import `@fluxvita/batolin/src/…`（现在包括 `hub/`）。依赖方向只有 cloud → batolin，不成环。
  - `hub/` 不是对外的接口，不作任何承诺。`@fluxvita/batolin` 现在没有 `exports` 字段，cloud 正是靠这一点引用 `src/`；以后加 `exports` 时，要排除 `hub/`，同时给 cloud 的引用留出路（例如只在仓库里的 `exports` 放开，发布出去的 `publishConfig.exports` 不含）。
- **提案的确认方式是注入的。** 提案的状态机只有一个（5.10）；谁来确认、怎么证明人在场，由部署注入：公网部署是网页加通行密钥，局域网是设备上的确认密钥（5.11）。核心不知道网页和通行密钥。
- **搬之前先在 `packages/cloud` 里把核心和网页拆开。** 现在核心里引用网页一侧的地方：
  - `proposals/proposals.ts` 引用 `web/passkey-store`、`web/webauthn`、`web/http`：抽成上面那个「确认方」接口；
  - `device/registration.ts` 引用网页的部分：拆成设备码流程（核心）和网页上输入用户码的部分（cloud）；
  - `device/auth.ts` 引用 `admission.ts` 和 `web/accounts.ts`，它们又依赖 `config.ts` 的 `ProviderConfig`：把账号的查询拆成核心的一半（按用户 id 查）和身份提供方的一半；
  - `control/plane.ts` 引用 `config.ts`、`provider-ids.ts`：同上，提供方 id 的检查留在 cloud；
  - `device/token-endpoint.ts` 引用 `web/http`：这个 HTTP 小工具整个挪进核心；
  - `storage.ts` 的迁移是一条链，里面混着网页的表（`user_identities`、`web_sessions`、`login_flows`、`passkeys`、`webauthn_challenges`、`passkey_resets`、`provider_ids`）：拆成核心和 cloud 两条迁移链，各管各的表。

  拆完再整体挪，挪的那一步是纯机械的。
- **`@fluxvita/batolin` 仍然没有 protocol 之外的运行时依赖。** 核心里现在用到的两个依赖都不放开，换掉：
  - **WebSocket**：不另写服务端，复用 `packages/local/src/websocket.ts` 的 `WebSocketConnection`。它已经过安全审查（#122），按客户端、服务端的角色区分掩码，帧头不合格立即拒绝，有长度上限，支持半关闭，本机网页界面的服务端已经在用。中枢还要它补上四样：
    - 收到 pong 时报给上层（现在直接丢掉）；
    - 能主动发 ping（中枢的心跳要用，5.10「连接」）；
    - 发送缓冲里积压了多少（中枢按它限流）；
    - 不经关闭握手、立即断开。
    
    升级握手现在写在本机网页界面的服务端里，抽出来共用。它解析的是局域网里任何设备都能发来的数据，所以和手写的 mDNS、证书一样配模糊测试。
  - **JWS 和 DPoP 的校验**：用 `node:crypto` 手写，只认 ES256，见下面的核对清单。`jose` 留作开发依赖：测试里用它交叉校验同一批向量，合法的两边都通过，篡改过的两边都拒，结论必须一致，让手写的部分有一个独立的参照。
  - `oauth4webapi`、`@simplewebauthn/server` 只在公网部署里用，留在 `packages/cloud`。
- **手写 JWS 的核对清单。** 用到的地方：DPoP 证明（带 `jwk` 头）、续期断言、提案（`proposal.submit`），以及算 JWK 指纹。访问令牌是不透明的，不涉及 JWS。`hub.moved` 是对 JCS 字节的签名，不是 JWS，签名编码同样是 `r‖s`（5.11）。每一处都要：
  - 头：
    - `alg` 恰好是 `ES256`，别的一律拒绝（包括 `none`、`HS*`、别的曲线）；
    - `typ` 恰好是这一处的：DPoP 是 `dpop+jwt`，提案是 `batolin-proposal+jwt`，续期断言是 `JWT`；
    - 有 `crit` 一律拒绝；
    - `kid`、`jku`、`x5u`、`x5c` 出现就拒绝；
    - `jwk` 只在 DPoP 和提案里出现，必须是 `kty` 为 `EC`、`crv` 为 `P-256`、不带 `d`。
  - JWK 的 `x`、`y` 必须是规范的 43 个字符：解码正好 32 字节，再编码回去一模一样。这一条是必须的：改掉 `x` 末尾字符里没用到的填充位，`createPublicKey` 照样接受、签名照样通过，但 RFC 7638 指纹变了，同一把私钥就能换出一个新的设备标识，绕开「吊销过的指纹不能再登记」（5.10）。
  - 编码：
    - base64url 严格解码，拒绝 `+`、`/`、`=` 和空白（`Buffer.from` 会把它们吞掉）；
    - 头和载荷的 JSON 用 protocol 的严格解析，拒绝重复的键；
    - 签名正好 64 字节，按 `ieee-p1363`（`r‖s`）校验，不按 DER 解析。
  - 载荷按 5.10 逐项核对：
    - DPoP：`htm`，`htu` 的规范形式，`iat` 在 ±60 秒内，`jti` 的长度和防重放，`ath`；
    - 续期断言：`iss` 和 `sub` 都等于设备标识（JWK 指纹），`aud` 是字符串，`exp` 减 `iat` 不超过 60 秒，`jti` 只能用一次；
    - 提案：`aud`、`iat`、`exp`、`jti`。
- **发布检查（`scripts/release-check.ts`）新写一项扫描**：扫整个 `packages/local/src`，不只 `hub/`。这里的文件只能引用 `node:` 模块、本包里的文件和 `@fluxvita/batolin-protocol`。扫描覆盖静态 `import`、`export … from`、`import type` 和动态 `import()`。理由：`ws`、`jose` 是开发依赖，误写一个 import 能通过类型检查和测试，要装成包之后才坏。「`@fluxvita/batolin` 没有 protocol 之外的运行时依赖」照旧检查 `package.json`。
- **装包后的冒烟测试（`pnpm smoke:install`）加上中枢**：在它自己的临时目录里执行 `batolin hub start --listen 127.0.0.1:0 --admin <名字> --same-user --passphrase-file <临时目录里的文件>`。只听回环、随机端口，免得撞上本机已有的中枢或 7443；冒烟测试前面装过 hook、接入了账号，所以要 `--same-user`。然后 `hub status`（读出实际的端口）、`hub stop`，结束时不留进程。在会话里跑时，`hub` 的命令只给操作者，会被拒；这时这一段跳过并说明，CI 不在会话里，总会跑到。从 0.2.0 的第一步（中枢能起）实现之后开始要求。
- **`files` 不用改**：它是 `dist` 的白名单，`dist/hub/` 自然在内；没有新的 `bin`。
- **文档跟着改**：`RELEASING.md` 的包表里，`@fluxvita/batolin` 的说明加上局域网中枢，`@fluxvita/batolin-cloud` 的说明改成公网部署；0017 里「云端首次公开不发包」那一条加一句「局域网中枢见 0028」。

## 为什么这样定

**为什么不选 (b)：发布 cloud 包、让 batolin 依赖它。** cloud 现在依赖 batolin，要反过来，先得把 cloud 对 batolin 源码的依赖拆掉，拆完的形状其实就是这里的核心挪进 batolin。而且 cloud 包带着网页、登录和通行密钥的第三方依赖，batolin 依赖它，就把这些装进了每个用户的机器，违反 0017「只有 protocol 一个运行时依赖」。

**为什么不选 (c)：另装一个中枢包。** 用户要多装、多升级一个包，还要两个包的版本一致；中枢那台机器同时也是一台成员设备，本来就装着 batolin。多一个包换不来任何好处。

**为什么核心挪进 local 包，而不是 protocol 包。** protocol 是纯协议模块，第三方的适配器和客户端会依赖它，要保持小、不带存储和网络服务。中枢的核心是一个服务，用到 SQLite、文件、锁，这些本来就在 local 包里。

**为什么不放开 `ws`、`jose`。** 放开一个成熟的、自己没有依赖的库，也说得过去。但 0017 的「没有第三方运行时依赖」是一条简单、能自动检查的规矩，开了口子以后每一个都要讨论。WebSocket 这一侧已经有过了安全审查的实现，服务端复用它。JWS 只要一种算法，范围小，核对清单写死，用 `jose` 在测试里做独立的参照。风险在解析不可信的输入和签名校验，分别用长度上限加模糊测试、交叉校验兜住。
