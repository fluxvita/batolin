# 在本机界面里用通行密钥确认提案

> 状态：调研和建议，方案由维护者和用户定。读取日期：2026-12-14。
>
> 核对方式：外部的部分读一手来源（W3C 规范、浏览器厂商的文档和缺陷记录），经网页抓取，引文是转述后的。「未找到」表示在读过的一手来源里没找到，没有推测。batolin 自己的部分对照规格 4.13（`batolin ui`）、5.1、5.10、5.11。还没有在真机上试过，文末列出要实测的几项。

## 问题

决定记录 0030 定了：要人亲自做的事，在 `batolin ui` 里做。局域网中枢上，人在场现在靠每台设备上的确认密钥：私钥用口令加密存在数据目录里，每次确认都在终端里输口令（5.11「人在场」）。用户希望在界面里确认，用通行密钥（WebAuthn；在 Mac 上就是 Touch ID），不再每次输口令。

要回答的是：

- 本机界面只听 `127.0.0.1`，能不能用 WebAuthn；
- 中枢怎么核验，怎么绑定到提案；
- 和公网部署已有的通行密钥怎么统一；
- 会话能不能冒充浏览器绕过；
- 通行密钥怎么登记、丢了怎么办；
- 没有图形界面时怎么办。

## 结论

- **能用，但地址要换成 `http://localhost:<端口>`，依赖方标识（RP ID）是 `localhost`。** IP 地址不能做依赖方标识，`http://127.0.0.1` 上浏览器直接拒绝。`localhost` 是 WebAuthn 规范里明写的例外：不要 HTTPS 就能用，端口不限。
- **中枢核验断言的办法和公网部署相同，挑战取 5.11「人在场」现在签的那个哈希。** 绑定提案内容、随机数、网络、确认还是拒绝的办法都不变，只是签名的东西从确认密钥换成了通行密钥。
- **对同一个操作系统用户之下的会话，它仍是护栏，不是边界。** 但它比口令强一截：
  - 口令被截下一次，会话就能拿着 `confirm-key.json` 以后想签什么签什么；
  - 通行密钥的私钥不在磁盘上，每一次确认都要人按一下。
- **比公网部署弱的一点**：`localhost` 这个依赖方标识，本机上任何一个网页（任何端口）都能用。会话可以自己起一个页面，弹出一模一样的 Touch ID 框骗人按下去。所以通行密钥放在手机上，在这里也不是边界（公网部署里是，5.1）。
- **建议两者并存。**
  - 通行密钥为主：在界面里确认。
  - 确认密钥加口令保留，用在三处：没有图形界面的机器（ssh、Linux 服务器）；登记第一把通行密钥；通行密钥全丢了之后的恢复。
- **Linux 是弱项。** 没有系统自带的平台认证器：Chrome 存在 Google 密码管理器里（要 Google 账号），Firefox 只认 USB 安全钥匙。这些机器上退回口令。

## 外部事实

### 依赖方标识和安全上下文

来源：WebAuthn Level 3，https://www.w3.org/TR/webauthn-3/ （§5.1.3、§5.1.4、§13.4.8、§13.4.9）；Secure Contexts，https://w3c.github.io/webappsec-secure-contexts/ （§3.1）；MDN，https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts 。

- 依赖方标识默认是页面来源的域名部分，「不含协议和端口」。自己指定时，必须等于来源的域名、或是它可注册的后缀，并且满足两条之一：来源的协议是 `https`；或者来源的主机是 `localhost`、协议是 `http`。规范里的例子就有 `http://localhost:8000`。
- 只接受域名形式的主机：来源的主机是 IP 地址时，浏览器抛 `SecurityError`，不到认证器那一步。所以 `http://127.0.0.1` 用不了。
- WebAuthn 只在安全上下文里提供。`127.0.0.0/8`、`::1` 算「可能可信」；`localhost` 在保证解析到回环时也算。
- 三种浏览器各自是否把 `http://localhost` 当安全上下文：浏览器自己的文档里未找到，只有规范的规则。
- `*.localhost`（例如 `batolin.localhost`）能不能做依赖方标识：规范的例外只写了「主机是 `localhost`」，未找到明确说法。

### 端口和来源

- 凭据按依赖方标识认，不按端口：换了端口，通行密钥照样能用。
- `clientDataJSON.origin` 带端口。依赖方必须核对它，「不能接受意外的值」（§13.4.9）。

### 挑战，以及给人看确认的是什么

- 挑战是依赖方给的任意字节：至少 16 字节，要足够难猜（§13.4.3）。断言签的是它，没找到长度上限。
- 让浏览器替依赖方显示「你在确认什么」的扩展（`txAuthSimple`）已经不在规范里：没有浏览器实现，Level 2 删掉了（https://groups.google.com/a/fidoalliance.org/g/fido-dev/c/IN48MRHj4yg ）。
- 唯一由浏览器显示交易内容的是 Secure Payment Confirmation（https://www.w3.org/TR/2025/CRD-secure-payment-confirmation-20251209/ ），只用于支付；原文说普通的 WebAuthn「挑战里的信息没有规定的显示方式」。
- 所以确认页上写的什么，全由页面自己显示。人按 Touch ID 时，浏览器的框里只有依赖方标识（这里是 `localhost`），没有提案内容。

### 各浏览器（macOS）

- Chrome 118 起，在 macOS 13.5 及更新的版本上能把通行密钥存进 iCloud 钥匙串，没登 iCloud 时存在 Chrome 的配置文件里（https://developer.chrome.com/en/blog/passkeys-on-icloud-keychain/ ）。依赖方标识为 `localhost` 时的表现：未找到。
- Safari：没找到它对 `localhost` 要 HTTPS 的说法。有一个还开着的缺陷：`navigator.credentials.get()`、`create()` 的 Promise 不返回，或者不弹框，在 macOS 14.4.1 和 15.0.1 上都有报告，`localhost` 和正式站点都有（https://bugs.webkit.org/show_bug.cgi?id=273712 ）。
- Firefox：有偏好项 `security.webauthn.enable_macos_passkeys`，123 起在自动填充里显示 iCloud 钥匙串的条目（https://bugzilla.mozilla.org/show_bug.cgi?id=1865379 ）。默认值和从哪个版本起默认开启：未找到。
- 依赖方标识为 `localhost` 的通行密钥会不会同步进 iCloud 钥匙串：Apple 的文档里未找到。

### Linux

- Chrome：Linux 上支持通行密钥，存在 Google 密码管理器里（https://developers.google.com/identity/passkeys/supported-environments ）。没有安卓设备的人要设一个密码管理器的 PIN（只读到搜索摘要，没读全文）。也可以扫码，用手机上的通行密钥（跨设备认证）。
- Firefox：Linux 上「没有平台的通行密钥提供方」，只支持 USB 安全钥匙（Mozilla 员工的说法，https://connect.mozilla.org/t5/ideas/support-webauthn-passkeys/idc-p/80517 ）。

### 自动化

- Chrome DevTools 协议的 `WebAuthn` 域可以建虚拟认证器：人在场、用户验证都由控制方设成「通过」，还能导入任意私钥（https://github.com/ChromeDevTools/devtools-protocol ）。WebDriver 也有对应的扩展（WebAuthn Level 3 §11）。
- 虚拟认证器只用它自己建的、或者被导入的凭据。没找到能让它用真实的 Touch ID、iCloud 钥匙串里那把凭据的办法。所以脚本签不出已经用真实认证器登记过的那把，除非它能自己登记一把新的。
- 没有 attestation 时（默认 `none`），依赖方分不出虚拟认证器和真实的：AAGUID 是自报的，BE、BS 标志也能随意设。UV 只说明认证器自称验过了用户。

### 签名

- 依赖方验的是：对 `authenticatorData ‖ SHA-256(clientDataJSON)` 的签名；以及 `rpIdHash`、标志位、挑战、来源（§7.2）。通常是 ES256。
- 不实现计数的认证器，签名计数一直是 0。两边都是 0 时不比较（§6.1.1）。

## 对 batolin 来说

### 界面的地址

- 4.13 现在规定界面只在 `http://127.0.0.1:<端口>` 上，`Host` 和 `Origin` 都按这个核对，不听 `localhost`。要用通行密钥，地址要改成 `http://localhost:<端口>`。监听的套接字仍可以只在 `127.0.0.1` 上，只是页面的来源和 `Host`、`Origin` 的核对改成 `localhost:<端口>`。
- 这样改的代价：
  - `localhost` 要靠解析到回环，正常的系统里 `/etc/hosts` 写死，改它要管理员权限。
  - 4.13 防 DNS rebinding 靠核对 `Host`，换成核对 `localhost:<端口>` 照样成立。
  - 会话凭据本来就不放 Cookie（4.13 的理由：同一个主机上不同端口的服务互为同站），这一条不受影响。
- 端口：凭据不绑端口，所以端口变了不用重新登记。但页面的来源带端口，而中枢不知道这台设备的界面在哪个端口，所以中枢只能接受 `http://localhost` 加任意端口（见下面「核验」）。

### 中枢怎么核验，怎么绑定到提案

- 挑战就用 5.11「人在场」现在确认密钥签的那个哈希：`SHA-256(域串 ‖ 0x00 ‖ network_id ‖ 内容的 SHA-256 ‖ 随机数)`。随机数仍由 `proposal.challenge` 发、和提案和这条连接绑定，只能用一次。域串照旧分确认（`batolin-lan-confirm-v1`）和拒绝（`batolin-lan-reject-v1`），所以确认的断言拿去拒绝不行，反过来也不行。
- `proposal.confirm`、`proposal.reject` 多一种证明：`webauthn: {credential_id, authenticator_data, client_data_json, signature}`，和现在的 `signature`（确认密钥的）二选一。中枢按 5.10「通行密钥」的验证照做，只把常量换掉：
  - `type` 是 `webauthn.get`；
  - 挑战等于中枢按这份提案、这个随机数自己算出的哈希；
  - `rpIdHash` 是 `SHA-256("localhost")`；
  - `origin` 是 `http://localhost:<任意端口>`；
  - UP、UV 都在；
  - 凭据属于有权确认的账号；
  - 签名计数照 5.10。
- 照 5.11 的顺序检查确认人（`may_confirm`）。`hub.handover` 的第二次确认只能从目标设备的连接上来，这一条按连接认，和用哪种证明无关。
- 设备自己算哈希，不用中枢给的：页面从本机进程拿到提案内容，本机进程按 JCS 算哈希，再交给浏览器做挑战。被攻破的中枢换不掉显示的东西（同 5.11）。

### 和公网部署统一

- 公网部署（5.10）的依赖方标识是云端的域名，确认页由云端自己提供；局域网的依赖方标识是 `localhost`，确认页由每台设备自己的 `batolin ui` 提供，经本机进程转给中枢。
- 能统一的：登记和验证的步骤、存下的字段（凭据标识、COSE 公钥、`alg`、AAGUID、BE、BS、`transports`）、签名计数的处理、`passkey.add` 这种提案。实现上可以是同一个核验函数，参数是（依赖方标识，接受的来源）。
- 挑战的绑定方式不同：
  - 公网是云端给的、绑定到页面内容的随机数；
  - 局域网是上面那个设备自己算的哈希。

  局域网不能照搬公网：页面不在中枢上，内容是设备显示的，只有设备自己算哈希，才能保证显示的就是签的。

### 会话能不能冒充浏览器绕过

- **拿界面的凭据**：一次性令牌只在地址的片段和一个 `0600` 的临时文件里，会话凭据在那个标签页的 `sessionStorage` 里（4.13）。会话以同一个用户运行，读得到那个临时文件，可以抢先换走会话；4.13 已经把这种情况写成护栏（令牌被用第二次时作废全部会话并提示）。
- **但拿到界面的会话凭据也确认不了**：确认要一个通行密钥的断言，而断言只有浏览器在人按下 Touch ID 之后才给。这和现在「拿到设备私钥也确认不了，要口令」是同一个结构。
- **CSRF**：界面核对 `Origin` 和 `Host`，不用 Cookie，别的网页发不出带凭据的请求（4.13）。
- **真正的缺口是骗人按下去**：
  - `localhost` 这个依赖方标识，本机上任何端口的任何页面都能用。会话可以起一个自己的页面，用它拿到的挑战调 `navigator.credentials.get()`。它能拿到挑战，是因为它读得到设备私钥、能以这台设备的身份连中枢，然后弹出和 batolin 一模一样的 Touch ID 框。
  - 框里只写着 `localhost`，看不出是哪个页面、要确认什么。
  - 中枢核对 `origin` 的端口挡不住它：中枢不知道哪个端口才是真界面，会话也可以在界面没开的时候占用那个端口。
  - 公网部署没有这个缺口：依赖方标识是云端的域名，别的来源的页面要不到那把凭据的断言。
- **自动化**：会话可以开一个带调试端口的浏览器、装虚拟认证器，但签不出人用 Touch ID 登记的那一把（上面「自动化」）。它能做的是登记一把自己的，所以**登记新通行密钥必须走已有的确认**（下面）。
- **和口令比**：两者对会话都是护栏，但失守的方式不同。
  - 口令：会话换掉 `PATH` 上的 `batolin`、截下一次口令，就能带走确认密钥，之后不再需要人。
  - 通行密钥：私钥在安全芯片或钥匙串里，不在磁盘上。会话每一次都得骗人按一次，人每次都看得到有一个框弹出来。

  所以通行密钥对会话的护栏更强，对别的设备、网络上的人、被攻破的中枢同样是边界。

### 登记和丢失

- **第一把**：在界面里交 `passkey.add`（照 5.10 那个种类），用这个账号已有的确认密钥加口令确认。不能「登记了就算」，否则会话用虚拟认证器登记一把，就有了自己的确认手段。
- **再加一把**：用已有的通行密钥或确认密钥确认。
- **在哪里提示**：照 5.10「首次信任」之后的做法，加了一把就给这个账号的所有设备推通知（`passkey.added`），`batolin doctor` 报出。
- **丢了一把**：用别的通行密钥或确认密钥确认 `passkey.remove`。
- **全丢了**：退回确认密钥加口令；口令也忘了，照现在的 5.11「忘了口令」重设，管理员的重设（`hub user reset --local`）一并作废这个账号全部的通行密钥。
- **同步**：存在 iCloud 钥匙串里的通行密钥会到这个人的别的 Mac 上（`localhost` 的会不会同步，未找到），在那些 Mac 的界面里也能确认，这符合「同一个账号的任何一台设备都能确认」（5.11）。

### 没有图形界面时

- 命令行的 `batolin confirm` 加口令照旧（0030：命令行保留同样的功能）。
- Linux 桌面上，有 Chrome 和 Google 账号就能用通行密钥，否则界面里退回口令：页面里输口令，经本机进程用确认密钥签。口令不出本机，和终端里输一样。

## 建议

1. **签名模型：两者并存。** 通行密钥为主，确认密钥加口令作后备：没有图形界面时、登记第一把通行密钥时、恢复时。`proposal.confirm`、`proposal.reject` 接受两种证明之一，挑战是同一个哈希。这要一份决定记录（局域网的确认方式和本机协议的改动）。
2. **界面的地址改成 `http://localhost:<端口>`**，依赖方标识是 `localhost`，随 0.2.1。
3. **规格写明强度**：对其他设备、网络、被攻破的中枢是边界；对同一个用户之下的会话是护栏，而且因为依赖方标识是 `localhost`，放在手机上也不是边界（这一点和公网部署不同）。
4. **先实测再定稿**，在 Mac 上：
   - Chrome、Safari、Firefox 在 `http://localhost:<端口>` 上能不能登记和使用依赖方标识为 `localhost` 的通行密钥，用不用得了 Touch ID 和 iCloud 钥匙串；
   - Safari 那个缺陷碰不碰得到；
   - 存进 iCloud 钥匙串的会不会同步到另一台 Mac；
   - 不同端口上能不能用同一把。

   这些要人按 Touch ID，要用户在真机上配合，步骤见下面「实测步骤」。

## 实测步骤

用 [`passkey-probe.html`](passkey-probe.html)：一个独立的页面，依赖方标识是 `localhost`，登记、签名之后把结果显示在页面上，什么都不发出去。在一台 Mac 上，人按 Touch ID 配合。

1. 在放这个文件的目录里起两个本机的静态服务，端口不同：

   ```sh
   cd docs/zh-CN/research
   python3 -m http.server 8000 --bind 127.0.0.1
   python3 -m http.server 8001 --bind 127.0.0.1   # 另一个终端
   ```

2. 对 Chrome、Safari、Firefox 各做一遍，每一步把页面下方的结果整段复制下来：
   1. 打开 `http://localhost:8000/passkey-probe.html`，点「1. Register」，按系统的提示用 Touch ID（如果问存在哪里，选 iCloud 钥匙串，记下选了什么）。
   2. 点「2. Sign with it」，再按一次 Touch ID。
   3. 点「3. Sign without naming it」，看系统列不列出刚才那把。
   4. 打开 `http://localhost:8001/passkey-probe.html`，把 8000 上的凭据标识粘进输入框，点「2. Sign with it」：看换了端口能不能用同一把。
   5. 打开 `http://127.0.0.1:8000/passkey-probe.html`，点「1. Register」：预期报 `SecurityError`。
3. 有第二台用同一个 Apple 账号的 Mac 时：在那台上用同一个浏览器打开 `http://localhost:8000/passkey-probe.html`（同样起服务），点「3. Sign without naming it」：看 iCloud 钥匙串里的那把同步过去没有。
4. 记下 macOS 和各浏览器的版本。

要回答的问题，和结果里看的字段：

| 问题 | 看什么 |
|---|---|
| `http://localhost` 上能不能登记、能不能用 | 每一步的 `ok`、`error` |
| 用的是不是 Touch ID、存在哪里 | `attachment`（`platform` 是本机的）、`transports`、`aaguid`（iCloud 钥匙串全为 0，Chrome 配置文件是 `adce0002-…`） |
| 会不会同步 | `BE`、`BS`，以及第 3 步 |
| 用户验证有没有 | `UV` |
| 来源和依赖方标识 | `clientData.origin` 带不带端口，`rpIdHashMatches` |
| 签名计数 | `signCount`，是不是一直为 0 |
| Safari 的缺陷（https://bugs.webkit.org/show_bug.cgi?id=273712 ）碰不碰得到 | Safari 上点了按钮之后有没有弹框、有没有结果 |
