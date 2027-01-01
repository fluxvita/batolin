import Foundation
import Testing
@testable import BatolinDesktopCore

@Suite("BatolinDesktopCore Decision 0060 boundaries")
struct SecurityAndPolicyTests {
  @Test("DataDirectoryResolution detects default vs non-default BATOLIN_HOME")
  func dataDirectoryResolution() {
    let def = DataDirectoryResolution.resolve(environment: [:], homeDirectory: "/Users/alice")
    #expect(def.path == "/Users/alice/.batolin")
    #expect(def.isNonDefault == false)
    #expect(def.batolinBinaryPath == "/Users/alice/.batolin/bin/batolin")

    let custom = DataDirectoryResolution.resolve(
      environment: ["BATOLIN_HOME": "/tmp/custom-batolin-data/"],
      homeDirectory: "/Users/alice"
    )
    #expect(custom.path == "/tmp/custom-batolin-data")
    #expect(custom.isNonDefault == true)
    #expect(custom.batolinBinaryPath == "/tmp/custom-batolin-data/bin/batolin")
  }

  @Test("SessionOriginPolicy locks exact 127.0.0.1 port and path prefix")
  func sessionOriginLocksPortAndPrefix() throws {
    let launched = try #require(URL(string: "http://127.0.0.1:54321/AbCdEf0123456789_-ab/#token=OneTimeTok123456"))
    let policy = try #require(SessionOriginPolicy.parse(launchedURL: launched, requireToken: true))

    #expect(policy.allowsNavigation(to: try #require(URL(string: "http://127.0.0.1:54321/AbCdEf0123456789_-ab/"))))
    #expect(!policy.allowsNavigation(to: try #require(URL(string: "http://127.0.0.1:4701/AbCdEf0123456789_-ab/"))))
    #expect(!policy.allowsNavigation(to: try #require(URL(string: "http://127.0.0.1:54321/OtherPrefix99999999/"))))
    #expect(!policy.allowsNavigation(to: try #require(URL(string: "http://127.0.0.1:54321/AbCdEf0123456789_-ab/%2e%2e/other"))))

    let goodFrame = try #require(URL(string: "http://127.0.0.1:54321/AbCdEf0123456789_-ab/"))
    #expect(policy.allowsBridgeMessage(frameURL: goodFrame, originHost: "127.0.0.1", originPort: 54321, isMainFrame: true))
    #expect(!policy.allowsBridgeMessage(frameURL: goodFrame, originHost: "127.0.0.1", originPort: 54321, isMainFrame: false))
    #expect(!policy.allowsBridgeMessage(frameURL: goodFrame, originHost: "127.0.0.1", originPort: 4701, isMainFrame: true))
  }

  @Test("AppUiHandshake validates contract version and never leaks tokens in errors")
  func appUiHandshakeValidation() {
    let ok = AppUiHandshake.parse(
      line: #"{"url":"http://127.0.0.1:51234/RandomPrefix123456/#token=SecretTok999999","version":"0.6.0","contract":1}"#
    )
    if case .success(let hs) = ok {
      #expect(hs.contract == 1)
      #expect(hs.version == "0.6.0")
    } else {
      Issue.record("Expected valid handshake")
    }

    let newer = AppUiHandshake.parse(
      line: #"{"url":"http://127.0.0.1:51234/RandomPrefix123456/#token=SecretTok999999","version":"0.9.0","contract":2}"#
    )
    #expect(newer == .failure(.upgradeAppRequired(foundContract: 2, supportedContract: 1)))

    let older = AppUiHandshake.parse(
      line: #"{"url":"http://127.0.0.1:51234/RandomPrefix123456/#token=SecretTok999999","version":"0.4.0","contract":0}"#
    )
    #expect(older == .failure(.upgradeBatolinRequired(foundContract: 0, supportedContract: 1)))
  }

  @Test("DesktopBridgeParser drops any free-text, extra keys, clipboard, openExternal, or revealFile")
  func strictBridgeWhitelist() {
    #expect(DesktopBridgeParser.parse([
      "type": "notify",
      "kind": "question",
      "count": 2,
      "urgent": false,
    ]) == .notify(kind: .question, count: 2, urgent: false))

    #expect(DesktopBridgeParser.parse([
      "type": "notify",
      "kind": "question",
      "count": 1,
      "urgent": false,
      "body": "SECRET_SESSION_PROSE",
    ]) == nil)
    #expect(DesktopBridgeParser.parse([
      "type": "notify",
      "kind": "question",
      "count": 1,
      "urgent": false,
      "seat": "lead",
    ]) == nil)
    #expect(DesktopBridgeParser.parse(["type": "copy", "text": "x"]) == nil)
    #expect(DesktopBridgeParser.parse(["type": "revealFile", "path": "/etc/passwd"]) == nil)
    #expect(DesktopBridgeParser.parse(["type": "windowAction", "action": "openExternal"]) == nil)
    #expect(DesktopBridgeParser.parse(["type": "windowAction", "action": "toggleOverlay"]) == nil)
  }

  @Test("External links require main frame, user click, non-download, and https non-loopback")
  func externalLinksRequireMainFrameUserClickHttps() throws {
    let httpsUrl = try #require(URL(string: "https://github.com/fluxvita/batolin"))
    #expect(SecurityGuards.allowsNewWindowExternalLink(url: httpsUrl, isMainFrame: true, isUserActivated: true, isDownload: false))
    #expect(!SecurityGuards.allowsNewWindowExternalLink(url: httpsUrl, isMainFrame: false, isUserActivated: true, isDownload: false))
    #expect(!SecurityGuards.allowsNewWindowExternalLink(url: httpsUrl, isMainFrame: true, isUserActivated: false, isDownload: false))
    #expect(!SecurityGuards.allowsNewWindowExternalLink(url: httpsUrl, isMainFrame: true, isUserActivated: true, isDownload: true))
    #expect(!SecurityGuards.allowsNewWindowExternalLink(url: try #require(URL(string: "http://example.com")), isMainFrame: true, isUserActivated: true, isDownload: false))
  }

  @Test("Notifications carry only fixed kind+count copy and release WebView disables inspector and persistence")
  func lockScreenSafeNotificationsAndProfile() {
    let q = NotificationSanitizer.build(kind: .question, count: 1, urgent: false, isChinese: false)
    #expect(q?.title == "Batolin")
    #expect(q?.body == "1 question waiting for your reply")

    let rel = DesktopWebViewSecurityProfile.forBuild(isDebug: false)
    #expect(rel.usesNonPersistentDataStore == true)
    #expect(rel.webInspectorEnabled == false)
    #expect(rel.developerExtrasEnabled == false)
  }
}
