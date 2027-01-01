import BatolinDesktopCore
import Foundation

// Zero-dependency Decision 0060 security & subprocess test suite runnable with Command Line Tools
// alone (`swift run BatolinDesktopTestRunner`).
private struct TestFailure: Error, CustomStringConvertible {
  let description: String
}

private func expect(_ condition: Bool, _ message: String, file: String = #fileID, line: Int = #line) throws {
  if !condition {
    throw TestFailure(description: "\(file):\(line): \(message)")
  }
}

private func requireURL(_ raw: String, file: String = #fileID, line: Int = #line) throws -> URL {
  guard let u = URL(string: raw) else {
    throw TestFailure(description: "\(file):\(line): invalid URL \(raw)")
  }
  return u
}

private func withTempDir(_ body: (URL) throws -> Void) throws {
  let dir = FileManager.default.temporaryDirectory
    .appendingPathComponent("batolin-0060-test-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: dir) }
  try body(dir)
}

private func writeExecutableStub(in dataDir: URL, script: String) throws -> URL {
  let binDir = dataDir.appendingPathComponent("bin", isDirectory: true)
  try FileManager.default.createDirectory(at: binDir, withIntermediateDirectories: true)
  let exe = binDir.appendingPathComponent("batolin")
  try script.write(to: exe, atomically: true, encoding: .utf8)
  try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: exe.path)
  return exe
}

@MainActor
private func waitForRunLoop(timeout: TimeInterval = 4.0, until predicate: () -> Bool) -> Bool {
  let deadline = Date().addingTimeInterval(timeout)
  while Date() < deadline {
    if predicate() { return true }
    RunLoop.main.run(until: Date().addingTimeInterval(0.02))
  }
  return predicate()
}

// MARK: - 1. Data directory resolution & non-default BATOLIN_HOME

private func testDataDirectoryResolution() throws {
  let def = DataDirectoryResolution.resolve(environment: [:], homeDirectory: "/Users/alice")
  try expect(def.path == "/Users/alice/.batolin", "default path")
  try expect(def.isNonDefault == false, "default isNonDefault must be false")
  try expect(def.batolinBinaryPath == "/Users/alice/.batolin/bin/batolin", "fixed launcher path")

  let sameExplicit = DataDirectoryResolution.resolve(
    environment: ["BATOLIN_HOME": "/Users/alice/.batolin/"],
    homeDirectory: "/Users/alice"
  )
  try expect(sameExplicit.isNonDefault == false, "explicit default path is still default")

  let custom = DataDirectoryResolution.resolve(
    environment: ["BATOLIN_HOME": "/tmp/custom-batolin-data/"],
    homeDirectory: "/Users/alice"
  )
  try expect(custom.path == "/tmp/custom-batolin-data", "custom path standardized")
  try expect(custom.isNonDefault == true, "non-default BATOLIN_HOME must flag isNonDefault")
  try expect(custom.batolinBinaryPath == "/tmp/custom-batolin-data/bin/batolin", "custom launcher path")

  let customSock = DataDirectoryResolution.resolve(
    environment: ["BATOLIN_SOCKET": "/tmp/other/batolin.sock"],
    homeDirectory: "/Users/alice"
  )
  try expect(customSock.isNonDefault == true && customSock.customSocket == "/tmp/other/batolin.sock", "BATOLIN_SOCKET flags non-default")
}

// MARK: - 2. Exact 127.0.0.1 + port + path prefix origin lock

private func testSessionOriginLocksPortAndPrefix() throws {
  let launched = try requireURL("http://127.0.0.1:54321/AbCdEf0123456789_-ab/#token=OneTimeTok123456")
  guard let policy = SessionOriginPolicy.parse(launchedURL: launched, requireToken: true) else {
    throw TestFailure(description: "failed to parse valid launched URL")
  }
  try expect(policy.host == "127.0.0.1" && policy.port == 54321 && policy.prefix == "AbCdEf0123456789_-ab", "exact parts")

  try expect(policy.allowsNavigation(to: try requireURL("http://127.0.0.1:54321/AbCdEf0123456789_-ab/")), "root under prefix")
  try expect(policy.allowsNavigation(to: try requireURL("http://127.0.0.1:54321/AbCdEf0123456789_-ab/app.js")), "script under prefix")

  try expect(!policy.allowsNavigation(to: try requireURL("http://127.0.0.1:4701/AbCdEf0123456789_-ab/")), "other port refused")
  try expect(!policy.allowsNavigation(to: try requireURL("http://localhost:54321/AbCdEf0123456789_-ab/")), "localhost refused")
  try expect(!policy.allowsNavigation(to: try requireURL("http://127.0.0.1:54321/")), "root without prefix refused")
  try expect(!policy.allowsNavigation(to: try requireURL("http://127.0.0.1:54321/OtherPrefix99999999/")), "other prefix refused")
  try expect(!policy.allowsNavigation(to: try requireURL("http://127.0.0.1:54321/AbCdEf0123456789_-abEVIL/")), "prefix spoof refused")
  try expect(!policy.allowsNavigation(to: try requireURL("http://127.0.0.1:54321/AbCdEf0123456789_-ab/../other/")), "dotdot refused")
  try expect(!policy.allowsNavigation(to: try requireURL("http://127.0.0.1:54321/AbCdEf0123456789_-ab/%2e%2e/other")), "encoded dotdot refused")
  try expect(!policy.allowsNavigation(to: try requireURL("http://127.0.0.1:54321/AbCdEf0123456789_-ab/%2fother")), "encoded slash refused")
  try expect(!policy.allowsNavigation(to: try requireURL("https://example.com/")), "external refused in webview")
  try expect(!policy.allowsNavigation(to: try requireURL("file:///etc/passwd")), "file URL refused")

  let goodFrame = try requireURL("http://127.0.0.1:54321/AbCdEf0123456789_-ab/")
  let otherPrefixFrame = try requireURL("http://127.0.0.1:54321/OtherPrefix99999999/")
  try expect(policy.allowsBridgeMessage(frameURL: goodFrame, originHost: "127.0.0.1", originPort: 54321, isMainFrame: true), "main frame exact match")
  try expect(!policy.allowsBridgeMessage(frameURL: goodFrame, originHost: "127.0.0.1", originPort: 54321, isMainFrame: false), "subframe refused")
  try expect(!policy.allowsBridgeMessage(frameURL: goodFrame, originHost: "127.0.0.1", originPort: 4701, isMainFrame: true), "other port refused")
  try expect(!policy.allowsBridgeMessage(frameURL: otherPrefixFrame, originHost: "127.0.0.1", originPort: 54321, isMainFrame: true), "other prefix refused")
  try expect(!policy.allowsBridgeMessage(frameURL: nil, originHost: "127.0.0.1", originPort: 54321, isMainFrame: true), "nil frameURL refused")
}

// MARK: - 3. `ui --app` JSON handshake & contract negotiation

private func testAppUiHandshakeAndContractMismatch() throws {
  let ok = AppUiHandshake.parse(
    line: #"{"url":"http://127.0.0.1:51234/RandomPrefix123456/#token=SecretTok999999","version":"0.6.0","contract":1}"#
  )
  guard case .success(let hs) = ok else {
    throw TestFailure(description: "expected valid handshake, got \(ok)")
  }
  try expect(hs.contract == 1 && hs.version == "0.6.0" && hs.policy.port == 51234, "handshake fields")

  let newer = AppUiHandshake.parse(
    line: #"{"url":"http://127.0.0.1:51234/RandomPrefix123456/#token=SecretTok999999","version":"0.9.0","contract":2}"#
  )
  guard case .failure(.upgradeAppRequired(let found, let supported)) = newer else {
    throw TestFailure(description: "expected upgradeAppRequired, got \(newer)")
  }
  try expect(found == 2 && supported == 1, "newer contract")
  let upgradeAppMsg = AppUiHandshakeError.upgradeAppRequired(foundContract: found, supportedContract: supported).userMessage(isChinese: false)
  try expect(upgradeAppMsg.contains("upgrade Batolin.app"), "must direct user to upgrade app")
  try expect(!upgradeAppMsg.contains("SecretTok999999"), "must never leak token in error")

  let older = AppUiHandshake.parse(
    line: #"{"url":"http://127.0.0.1:51234/RandomPrefix123456/#token=SecretTok999999","version":"0.4.0","contract":0}"#
  )
  guard case .failure(.upgradeBatolinRequired) = older else {
    throw TestFailure(description: "expected upgradeBatolinRequired, got \(older)")
  }
  let upgradeCliMsg = AppUiHandshakeError.upgradeBatolinRequired(foundContract: 0, supportedContract: 1).userMessage(isChinese: false)
  try expect(upgradeCliMsg.contains("upgrade `batolin`"), "must direct user to upgrade batolin")

  let noToken = AppUiHandshake.parse(
    line: #"{"url":"http://127.0.0.1:51234/RandomPrefix123456/","version":"0.6.0","contract":1}"#
  )
  guard case .failure(.invalidLaunchURL) = noToken else {
    throw TestFailure(description: "missing token must fail with invalidLaunchURL")
  }
}

// MARK: - 4. Strict bridge whitelist (numbers, booleans, fixed words only — drop on extras/free text)

private func testStrictBridgeWhitelist() throws {
  // Valid messages
  let badge = DesktopBridgeParser.parse([
    "type": "badge",
    "pending": 3,
    "working": 2,
    "hasAlert": true,
    "offline": false,
    "quietMode": false,
  ])
  try expect(
    badge == .badge(DesktopBadgeState(pending: 3, working: 2, hasAlert: true, offline: false, quietMode: false)),
    "valid badge parsed"
  )

  let notify = DesktopBridgeParser.parse([
    "type": "notify",
    "kind": "question",
    "count": 2,
    "urgent": false,
  ])
  try expect(notify == .notify(kind: .question, count: 2, urgent: false), "valid notify parsed")

  try expect(DesktopBridgeParser.parse(["type": "quietMode", "enabled": true]) == .quietMode(enabled: true), "valid quietMode")
  try expect(DesktopBridgeParser.parse(["type": "windowAction", "action": "startDrag"]) == .windowAction(.startDrag), "valid startDrag")
  try expect(DesktopBridgeParser.parse(["type": "windowAction", "action": "zoomMain"]) == .windowAction(.zoomMain), "valid zoomMain")
  try expect(DesktopBridgeParser.parse(["type": "windowAction", "action": "focusMain"]) == .windowAction(.focusMain), "valid focusMain")
  try expect(DesktopBridgeParser.parse(["type": "windowAction", "action": "hideMain"]) == .windowAction(.hideMain), "valid hideMain")

  // Rejected: ANY free-text or extra keys must drop the ENTIRE message!
  try expect(DesktopBridgeParser.parse([
    "type": "notify",
    "kind": "question",
    "count": 1,
    "urgent": false,
    "body": "SECRET_SESSION_PROSE",
  ]) == nil, "notify with body must be dropped entirely")
  try expect(DesktopBridgeParser.parse([
    "type": "notify",
    "kind": "question",
    "count": 1,
    "urgent": false,
    "seat": "lead",
  ]) == nil, "notify with seat name must be dropped entirely")
  try expect(DesktopBridgeParser.parse([
    "type": "notify",
    "kind": "question",
    "count": 0,
    "urgent": false,
  ]) == nil, "notify with count=0 must be dropped")
  try expect(DesktopBridgeParser.parse([
    "type": "badge",
    "pending": 1,
    "working": 0,
    "hasAlert": false,
    "offline": false,
    "quietMode": false,
    "title": "free text",
  ]) == nil, "badge with free-text title must be dropped entirely")

  // Rejected: clipboard, openExternal, revealFile, overlay, arbitrary commands
  try expect(DesktopBridgeParser.parse(["type": "copy", "text": "hello"]) == nil, "copy removed from bridge")
  try expect(DesktopBridgeParser.parse(["type": "revealFile", "path": "/etc/passwd"]) == nil, "revealFile removed from bridge")
  try expect(DesktopBridgeParser.parse(["type": "windowAction", "action": "openExternal", "url": "https://example.com"]) == nil, "openExternal removed from bridge")
  try expect(DesktopBridgeParser.parse(["type": "windowAction", "action": "openExternal"]) == nil, "openExternal action rejected")
  try expect(DesktopBridgeParser.parse(["type": "windowAction", "action": "toggleOverlay"]) == nil, "toggleOverlay rejected")
  try expect(DesktopBridgeParser.parse(["type": "reconnect", "reason": "ws_closed"]) == nil, "free-text reconnect rejected")

  // Rejected: type confusion (bool passed as int or int passed as bool)
  try expect(DesktopBridgeParser.parse(["type": "quietMode", "enabled": 1]) == nil, "int 1 must not coerce to bool")
  try expect(DesktopBridgeParser.parse(["type": "notify", "kind": "question", "count": true, "urgent": false]) == nil, "bool true must not coerce to int")
}

// MARK: - 5. External links: main-frame + user-clicked + non-download + https ONLY

private func testExternalLinkNewWindowGate() throws {
  let httpsUrl = try requireURL("https://github.com/fluxvita/batolin")
  try expect(
    SecurityGuards.allowsNewWindowExternalLink(url: httpsUrl, isMainFrame: true, isUserActivated: true, isDownload: false),
    "main-frame user-clicked https allowed"
  )
  try expect(
    !SecurityGuards.allowsNewWindowExternalLink(url: httpsUrl, isMainFrame: false, isUserActivated: true, isDownload: false),
    "subframe rejected"
  )
  try expect(
    !SecurityGuards.allowsNewWindowExternalLink(url: httpsUrl, isMainFrame: true, isUserActivated: false, isDownload: false),
    "script window.open rejected"
  )
  try expect(
    !SecurityGuards.allowsNewWindowExternalLink(url: httpsUrl, isMainFrame: true, isUserActivated: true, isDownload: true),
    "download rejected"
  )
  try expect(
    !SecurityGuards.allowsNewWindowExternalLink(url: try requireURL("http://example.com"), isMainFrame: true, isUserActivated: true, isDownload: false),
    "plaintext http rejected"
  )
  try expect(
    !SecurityGuards.allowsNewWindowExternalLink(url: try requireURL("https://127.0.0.1:51234/"), isMainFrame: true, isUserActivated: true, isDownload: false),
    "loopback rejected"
  )
  try expect(
    !SecurityGuards.allowsNewWindowExternalLink(url: try requireURL("file:///etc/passwd"), isMainFrame: true, isUserActivated: true, isDownload: false),
    "file scheme rejected"
  )
  try expect(
    !SecurityGuards.allowsNewWindowExternalLink(url: try requireURL("javascript:alert(1)"), isMainFrame: true, isUserActivated: true, isDownload: false),
    "javascript scheme rejected"
  )
}

// MARK: - 6. Lock-screen-safe notifications & WebView profile

private func testLockScreenNotificationsAndWebViewProfile() throws {
  guard let q1 = NotificationSanitizer.build(kind: .question, count: 1, urgent: false, isChinese: false) else {
    throw TestFailure(description: "expected question notification")
  }
  try expect(q1.title == "Batolin" && q1.body == "1 question waiting for your reply", "fixed en question copy")

  guard let a2 = NotificationSanitizer.build(kind: .alert, count: 2, urgent: true, isChinese: true) else {
    throw TestFailure(description: "expected alert notification")
  }
  try expect(a2.title == "Batolin" && a2.body == "2 条紧急告警，请打开查看" && a2.urgent == true, "fixed zh alert copy")
  try expect(NotificationSanitizer.build(kind: .attention, count: 0, urgent: false) == nil, "zero count returns nil")

  let rel = DesktopWebViewSecurityProfile.forBuild(isDebug: false)
  try expect(rel.usesNonPersistentDataStore == true && rel.webInspectorEnabled == false && rel.developerExtrasEnabled == false, "release profile")
  let dbg = DesktopWebViewSecurityProfile.forBuild(isDebug: true)
  try expect(dbg.usesNonPersistentDataStore == true && dbg.webInspectorEnabled == true && dbg.developerExtrasEnabled == true, "debug profile")
}

// MARK: - 7. Real subprocess mock tests for `<dataDir>/bin/batolin ui --app`

@MainActor
private func testSubprocessHandshakeEnvPassthroughAndStdinEOF() throws {
  try withTempDir { dir in
    let markerFile = dir.appendingPathComponent("seen-args-and-env.txt")
    let eofFile = dir.appendingPathComponent("exited-on-stdin-eof.txt")

    // Sentinel env var proves environment is inherited unchanged.
    setenv("BATOLIN_0060_TEST_SENTINEL", "keep-unchanged-123", 1)
    defer { unsetenv("BATOLIN_0060_TEST_SENTINEL") }

    _ = try writeExecutableStub(in: dir, script: """
    #!/bin/sh
    printf '%s|%s' "$*" "$BATOLIN_0060_TEST_SENTINEL" > "\(markerFile.path)"
    printf '{"url":"http://127.0.0.1:59123/MockPrefix12345678/#token=MockToken98765432","version":"0.6.1","contract":1}\\n'
    # Block until parent closes stdin pipe, then exit cleanly.
    cat >/dev/null
    printf 'eof' > "\(eofFile.path)"
    exit 0
    """)

    let dataDir = DataDirectoryResolution(path: dir.path, defaultPath: "/nonexistent/.batolin", isNonDefault: true)
    let mgr = InstalledRuntimeManager(dataDirectory: dataDir)
    mgr.start()

    let reachedRunning = waitForRunLoop(timeout: 5.0) {
      if case .running = mgr.state { return true }
      return false
    }
    try expect(reachedRunning, "manager should reach .running from stub stdout JSON")
    guard case .running(let hs, _, _) = mgr.state else {
      throw TestFailure(description: "unexpected state \(mgr.state)")
    }
    try expect(hs.version == "0.6.1" && hs.contract == 1 && hs.policy.port == 59123, "parsed handshake from subprocess")

    let seen = try String(contentsOf: markerFile, encoding: .utf8)
    try expect(seen == "ui --app|keep-unchanged-123", "expected exact 'ui --app' argv and unchanged env, got: \(seen)")

    // Closing stdin via stopSynchronously must cause the stub to exit cleanly on EOF.
    mgr.stopSynchronously()
    try expect(FileManager.default.fileExists(atPath: eofFile.path), "stub must exit cleanly when stdin pipe closes")
  }
}

@MainActor
private func testSubprocessContractMismatchAndStderrAndMissingLauncher() throws {
  // A. Missing `<dataDir>/bin/batolin` -> .notInstalled (never falls back to PATH!)
  try withTempDir { emptyDir in
    let dataDir = DataDirectoryResolution(path: emptyDir.path, defaultPath: emptyDir.path, isNonDefault: false)
    let mgr = InstalledRuntimeManager(dataDirectory: dataDir)
    mgr.start()
    guard case .notInstalled = mgr.state else {
      throw TestFailure(description: "missing launcher must emit .notInstalled, got \(mgr.state)")
    }
    let html = OfflinePageHTML.renderNotInstalled(dataDirectory: dataDir)
    try expect(html.contains(dataDir.batolinBinaryPath), "install guide names exact expected launcher path")
    try expect(html.contains("batolin start"), "install guide instructs running batolin start")
  }

  // B. Contract > 1 -> .contractMismatch(.upgradeAppRequired) and ends child via stdin EOF
  try withTempDir { dir in
    let eofFile = dir.appendingPathComponent("contract-eof.txt")
    _ = try writeExecutableStub(in: dir, script: """
    #!/bin/sh
    printf '{"url":"http://127.0.0.1:59124/MockPrefix12345678/#token=MockToken98765432","version":"0.9.0","contract":2}\\n'
    cat >/dev/null
    printf 'eof' > "\(eofFile.path)"
    exit 0
    """)
    let dataDir = DataDirectoryResolution(path: dir.path, defaultPath: dir.path, isNonDefault: false)
    let mgr = InstalledRuntimeManager(dataDirectory: dataDir)
    mgr.start()
    let gotMismatch = waitForRunLoop(timeout: 5.0) {
      if case .contractMismatch = mgr.state { return true }
      return false
    }
    try expect(gotMismatch, "contract 2 must emit .contractMismatch")
    guard case .contractMismatch(.upgradeAppRequired(let found, let supported)) = mgr.state else {
      throw TestFailure(description: "expected upgradeAppRequired, got \(mgr.state)")
    }
    try expect(found == 2 && supported == 1, "mismatch contract values")
    let closedCleanly = waitForRunLoop(timeout: 3.0) {
      FileManager.default.fileExists(atPath: eofFile.path)
    }
    try expect(closedCleanly, "child must receive stdin EOF after contract mismatch")
  }

  // C. Pre-handshake non-zero exit preserves verbatim stderr
  try withTempDir { dir in
    _ = try writeExecutableStub(in: dir, script: """
    #!/bin/sh
    printf 'not_allowed: batolin ui is for operators, not sessions\\n' >&2
    exit 1
    """)
    let dataDir = DataDirectoryResolution(path: dir.path, defaultPath: dir.path, isNonDefault: false)
    let mgr = InstalledRuntimeManager(dataDirectory: dataDir)
    mgr.start()
    let gotFail = waitForRunLoop(timeout: 5.0) {
      if case .failed = mgr.state { return true }
      return false
    }
    try expect(gotFail, "pre-handshake error exit must emit .failed")
    guard case .failed(let message) = mgr.state else {
      throw TestFailure(description: "expected .failed, got \(mgr.state)")
    }
    try expect(message.contains("not_allowed: batolin ui is for operators"), "must preserve verbatim stderr, got: \(message)")
  }
}

@MainActor
private func runAll() {
  let tests: [(String, () throws -> Void)] = [
    ("dataDirectoryResolution", testDataDirectoryResolution),
    ("sessionOriginLocksPortAndPrefix", testSessionOriginLocksPortAndPrefix),
    ("appUiHandshakeAndContractMismatch", testAppUiHandshakeAndContractMismatch),
    ("strictBridgeWhitelist", testStrictBridgeWhitelist),
    ("externalLinkNewWindowGate", testExternalLinkNewWindowGate),
    ("lockScreenNotificationsAndWebViewProfile", testLockScreenNotificationsAndWebViewProfile),
    ("subprocessHandshakeEnvPassthroughAndStdinEOF", testSubprocessHandshakeEnvPassthroughAndStdinEOF),
    ("subprocessContractMismatchAndStderrAndMissingLauncher", testSubprocessContractMismatchAndStderrAndMissingLauncher),
  ]

  var passed = 0
  var failed = 0
  for (name, fn) in tests {
    do {
      try fn()
      print("PASS \(name)")
      passed += 1
    } catch {
      fputs("FAIL \(name): \(error)\n", stderr)
      failed += 1
    }
  }
  print("BatolinDesktopTestRunner (0060): \(passed)/\(tests.count) passed, \(failed) failed")
  exit(failed == 0 ? 0 : 1)
}

runAll()
