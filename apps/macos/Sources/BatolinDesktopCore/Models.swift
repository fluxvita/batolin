import AppKit
import CoreFoundation
import Foundation

// MARK: - Bilingual UI Strings (Decision 0054: English & Chinese)

public enum L10n {
  public static let isChinese: Bool = {
    guard let first = Locale.preferredLanguages.first?.lowercased() else { return false }
    return first.hasPrefix("zh")
  }()

  public static func tr(_ en: String, _ zh: String) -> String {
    isChinese ? zh : en
  }
}

// MARK: - Data Directory Resolution (Decision 0060 & Spec 4.2 / 4.13)

/// Resolves `<data directory>` strictly from `BATOLIN_HOME` (or `~/.batolin` when unset/empty),
/// derives the fixed launcher path `<data directory>/bin/batolin`, and detects when a non-default
/// data directory is active so the window always displays it persistently.
public struct DataDirectoryResolution: Equatable, Sendable {
  public let path: String
  public let defaultPath: String
  public let customSocket: String?
  public let isNonDefault: Bool

  public init(path: String, defaultPath: String, customSocket: String? = nil, isNonDefault: Bool) {
    self.path = path
    self.defaultPath = defaultPath
    self.customSocket = customSocket
    self.isNonDefault = isNonDefault
  }

  public var batolinBinaryPath: String {
    (path as NSString).appendingPathComponent("bin/batolin")
  }

  public var bannerDisplayText: String {
    if let sock = customSocket, !sock.isEmpty {
      return L10n.tr(
        "Data directory: \(path) · Socket: \(sock)",
        "数据目录：\(path) · 端点：\(sock)"
      )
    }
    return L10n.tr(
      "Data directory: \(path)",
      "数据目录：\(path)"
    )
  }

  public static func resolve(
    environment: [String: String] = ProcessInfo.processInfo.environment,
    homeDirectory: String = NSHomeDirectory(),
    currentDirectory: String = FileManager.default.currentDirectoryPath
  ) -> DataDirectoryResolution {
    let defaultDir = standardizePath((homeDirectory as NSString).appendingPathComponent(".batolin"))
    let rawHome = environment["BATOLIN_HOME"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let rawSocket = environment["BATOLIN_SOCKET"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let socketVal: String? = rawSocket.isEmpty ? nil : resolveAbsolute(rawSocket, relativeTo: currentDirectory)

    if rawHome.isEmpty {
      return DataDirectoryResolution(
        path: defaultDir,
        defaultPath: defaultDir,
        customSocket: socketVal,
        isNonDefault: socketVal != nil
      )
    }
    let resolved = resolveAbsolute(rawHome, relativeTo: currentDirectory)
    return DataDirectoryResolution(
      path: resolved,
      defaultPath: defaultDir,
      customSocket: socketVal,
      isNonDefault: resolved != defaultDir || socketVal != nil
    )
  }

  private static func resolveAbsolute(_ raw: String, relativeTo cwd: String) -> String {
    if raw.hasPrefix("/") {
      return standardizePath(raw)
    }
    let base = URL(fileURLWithPath: cwd, isDirectory: true)
    return standardizePath(URL(fileURLWithPath: raw, relativeTo: base).standardizedFileURL.path)
  }

  private static func standardizePath(_ raw: String) -> String {
    let std = (raw as NSString).standardizingPath
    if std.count > 1 && std.hasSuffix("/") {
      return String(std.dropLast())
    }
    return std
  }
}

// MARK: - Connection Health & Telemetry

public enum ConnectionHealth: String, Sendable {
  case idle = "idle"
  case connecting = "connecting"
  case live = "live"
  case offline = "offline"
  case notInstalled = "notInstalled"
  case contractMismatch = "contractMismatch"

  public var label: String {
    switch self {
    case .idle: return L10n.tr("Idle", "未就绪")
    case .connecting: return L10n.tr("Starting local UI…", "正在启动本机界面…")
    case .live: return L10n.tr("Live", "本机在线")
    case .offline: return L10n.tr("Offline", "本机未连接")
    case .notInstalled: return L10n.tr("Batolin not installed", "未检测到 batolin")
    case .contractMismatch: return L10n.tr("Upgrade required", "需要升级")
    }
  }
}

public struct DesktopBadgeState: Equatable, Sendable {
  public var pending: Int = 0
  public var working: Int = 0
  public var hasAlert: Bool = false
  public var offline: Bool = false
  public var quietMode: Bool = false

  public init(
    pending: Int = 0,
    working: Int = 0,
    hasAlert: Bool = false,
    offline: Bool = false,
    quietMode: Bool = false
  ) {
    self.pending = pending
    self.working = working
    self.hasAlert = hasAlert
    self.offline = offline
    self.quietMode = quietMode
  }
}

// MARK: - Persistent UI Preferences (No URL, port, or runtime overrides)

@MainActor
public final class DesktopPreferences {
  public static let shared = DesktopPreferences()
  private let defaults = UserDefaults.standard

  private enum Key {
    static let windowFrame = "batolin.desktop.mainWindowFrame"
    static let pageZoom = "batolin.desktop.pageZoom"
    static let quietMode = "batolin.desktop.quietMode"
    static let notificationsEnabled = "batolin.desktop.notificationsEnabled"
  }

  private init() {}

  public var pageZoom: CGFloat {
    get {
      let v = defaults.double(forKey: Key.pageZoom)
      return v >= 0.5 && v <= 2.5 ? CGFloat(v) : 1.0
    }
    set { defaults.set(Double(min(2.5, max(0.5, newValue))), forKey: Key.pageZoom) }
  }

  public var quietMode: Bool {
    get { defaults.bool(forKey: Key.quietMode) }
    set { defaults.set(newValue, forKey: Key.quietMode) }
  }

  public var notificationsEnabled: Bool {
    get {
      if defaults.object(forKey: Key.notificationsEnabled) == nil { return true }
      return defaults.bool(forKey: Key.notificationsEnabled)
    }
    set { defaults.set(newValue, forKey: Key.notificationsEnabled) }
  }

  public func saveWindowFrame(_ frame: NSRect) {
    defaults.set(NSStringFromRect(frame), forKey: Key.windowFrame)
  }

  public func loadWindowFrame() -> NSRect? {
    guard let raw = defaults.string(forKey: Key.windowFrame) else { return nil }
    let rect = NSRectFromString(raw)
    guard rect.width >= 600, rect.height >= 400 else { return nil }
    return rect
  }
}

// MARK: - Strict Session Origin Lock (exact 127.0.0.1 + port + random path prefix)

/// Locks the desktop WKWebView and its JS bridge strictly to the single `batolin ui --app` instance
/// launched by this app: exact host (`127.0.0.1`), exact ephemeral port, and exact random `/<prefix>/`.
public struct SessionOriginPolicy: Equatable, Sendable {
  public let host: String
  public let port: Int
  public let prefix: String

  public init?(host: String, port: Int, prefix: String) {
    let lowerHost = host.lowercased()
    guard lowerHost == "127.0.0.1", (1024...65535).contains(port) else { return nil }
    guard Self.isValidPrefix(prefix) else { return nil }
    self.host = lowerHost
    self.port = port
    self.prefix = prefix
  }

  public static func isValidPrefix(_ segment: String) -> Bool {
    guard segment.count >= 8, segment.count <= 128 else { return false }
    return segment.unicodeScalars.allSatisfy { sc in
      (sc >= "A" && sc <= "Z") ||
        (sc >= "a" && sc <= "z") ||
        (sc >= "0" && sc <= "9") ||
        sc == "-" || sc == "_"
    }
  }

  public static func parse(launchedURL url: URL, requireToken: Bool = true) -> SessionOriginPolicy? {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" else { return nil }
    guard let host = url.host?.lowercased(), host == "127.0.0.1" else { return nil }
    guard url.user == nil, url.password == nil else { return nil }
    guard let port = url.port, (1024...65535).contains(port) else { return nil }
    guard let prefix = Self.extractSafeFirstSegment(from: url) else { return nil }

    if requireToken {
      guard let frag = url.fragment, Self.hasNonEmptyToken(inFragment: frag) else {
        return nil
      }
    }

    return SessionOriginPolicy(host: host, port: port, prefix: prefix)
  }

  public func allowsNavigation(to url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" else { return false }
    guard let urlHost = url.host?.lowercased(), urlHost == host else { return false }
    guard url.user == nil, url.password == nil else { return false }
    guard let urlPort = url.port, urlPort == port else { return false }
    guard let firstSegment = Self.extractSafeFirstSegment(from: url) else { return false }
    return firstSegment == prefix
  }

  public func allowsBridgeMessage(
    frameURL: URL?,
    originHost: String,
    originPort: Int,
    isMainFrame: Bool
  ) -> Bool {
    guard isMainFrame else { return false }
    guard originHost.lowercased() == host, originPort == port else { return false }
    guard let frameURL else { return false }
    return allowsNavigation(to: frameURL)
  }

  private static func hasNonEmptyToken(inFragment fragment: String) -> Bool {
    for part in fragment.split(separator: "&") {
      if part.hasPrefix("token=") {
        let value = part.dropFirst("token=".count)
        return value.count >= 8 && !value.contains(where: { $0.isWhitespace })
      }
    }
    return false
  }

  private static func extractSafeFirstSegment(from url: URL) -> String? {
    guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
    let rawPath = comps.percentEncodedPath
    guard rawPath.hasPrefix("/") else { return nil }
    let lowerRaw = rawPath.lowercased()
    if lowerRaw.contains("%2e") || lowerRaw.contains("%2f") || lowerRaw.contains("%5c") || rawPath.contains("\\") {
      return nil
    }
    if rawPath.contains("//") {
      return nil
    }
    let segments = rawPath.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
    guard let first = segments.first, isValidPrefix(first) else { return nil }
    if segments.contains(".") || segments.contains("..") {
      return nil
    }
    return first
  }
}

// MARK: - `batolin ui --app` Single-Line JSON Handshake (Decision 0060 / Spec 4.13)

public enum AppUiHandshakeError: Error, Equatable, Sendable {
  case invalidJSON
  case missingOrInvalidContract
  case upgradeAppRequired(foundContract: Int, supportedContract: Int)
  case upgradeBatolinRequired(foundContract: Int, supportedContract: Int)
  case invalidLaunchURL

  /// Never includes the one-time token or URL in user/diagnostic messages.
  public func userMessage(isChinese: Bool = L10n.isChinese) -> String {
    switch self {
    case .invalidJSON:
      return isChinese
        ? "无法解析本机 `batolin ui --app` 返回的启动握手数据。"
        : "Could not read the startup handshake from `batolin ui --app`."
    case .missingOrInvalidContract:
      return isChinese
        ? "本机 `batolin` 版本过旧，未提供协议版本号，请升级 `batolin` 后重试。"
        : "Your installed `batolin` did not report a supported app contract. Upgrade `batolin` and try again."
    case .upgradeAppRequired(let found, let supported):
      return isChinese
        ? "本机安装的 `batolin` 使用更新的桌面约定（contract \(found)），当前桌面应用仅支持 contract \(supported)。请升级 Batolin.app。"
        : "Your installed `batolin` uses a newer desktop contract (\(found)) than this Batolin.app supports (\(supported)). Please upgrade Batolin.app."
    case .upgradeBatolinRequired(let found, let supported):
      return isChinese
        ? "本机安装的 `batolin` 桌面约定过旧（contract \(found)），当前应用需要 contract \(supported)。请升级 `batolin` 并重新运行 `batolin start`。"
        : "Your installed `batolin` uses an older desktop contract (\(found)); this app requires contract \(supported). Please upgrade `batolin` and run `batolin start`."
    case .invalidLaunchURL:
      return isChinese
        ? "启动握手中的本机地址不符合 127.0.0.1 端口、随机前缀与一次性令牌要求，已拒绝打开。"
        : "The URL from `batolin ui --app` did not satisfy the required 127.0.0.1 port, random prefix, and one-time token format."
    }
  }
}

public struct AppUiHandshake: Equatable, Sendable {
  public static let supportedContractVersion = 1

  public let url: URL
  public let policy: SessionOriginPolicy
  public let version: String
  public let contract: Int

  public static func parse(line: String) -> Result<AppUiHandshake, AppUiHandshakeError> {
    guard let data = line.data(using: .utf8),
          let raw = try? JSONSerialization.jsonObject(with: data, options: []),
          let dict = raw as? [String: Any]
    else {
      return .failure(.invalidJSON)
    }

    guard let contract = strictInt(dict["contract"]) else {
      return .failure(.missingOrInvalidContract)
    }

    if contract > supportedContractVersion {
      return .failure(.upgradeAppRequired(foundContract: contract, supportedContract: supportedContractVersion))
    }
    if contract < supportedContractVersion {
      return .failure(.upgradeBatolinRequired(foundContract: contract, supportedContract: supportedContractVersion))
    }

    guard let urlStr = dict["url"] as? String,
          let url = URL(string: urlStr),
          let policy = SessionOriginPolicy.parse(launchedURL: url, requireToken: true)
    else {
      return .failure(.invalidLaunchURL)
    }

    let version = (dict["version"] as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let safeVersion = String(version.prefix(48))

    return .success(AppUiHandshake(url: url, policy: policy, version: safeVersion, contract: contract))
  }

  fileprivate static func strictInt(_ raw: Any?) -> Int? {
    guard let num = raw as? NSNumber else { return nil }
    if CFGetTypeID(num) == CFBooleanGetTypeID() { return nil }
    let dbl = num.doubleValue
    guard dbl.isFinite, dbl == floor(dbl), dbl >= Double(Int.min), dbl <= Double(Int.max) else {
      return nil
    }
    return Int(dbl)
  }

  fileprivate static func strictBool(_ raw: Any?) -> Bool? {
    guard let num = raw as? NSNumber else { return nil }
    guard CFGetTypeID(num) == CFBooleanGetTypeID() else { return nil }
    return num.boolValue
  }
}

// MARK: - WebView Security Profile (Non-persistent store + Release Web Inspector off)

public struct DesktopWebViewSecurityProfile: Equatable, Sendable {
  public let usesNonPersistentDataStore: Bool
  public let webInspectorEnabled: Bool
  public let developerExtrasEnabled: Bool
  public let allowsMagnification: Bool

  public static func forBuild(isDebug: Bool) -> DesktopWebViewSecurityProfile {
    DesktopWebViewSecurityProfile(
      usesNonPersistentDataStore: true,
      webInspectorEnabled: isDebug,
      developerExtrasEnabled: isDebug,
      allowsMagnification: false
    )
  }

  public static var current: DesktopWebViewSecurityProfile {
    #if DEBUG
    return forBuild(isDebug: true)
    #else
    return forBuild(isDebug: false)
    #endif
  }
}

// MARK: - Strict Page -> App Bridge Whitelist (Numbers, Booleans, and Fixed Words Only — Spec 4.13)

public enum DesktopNotificationKind: String, CaseIterable, Sendable {
  case question = "question"
  case permission = "permission"
  case proposal = "proposal"
  case join = "join"
  case alert = "alert"
  case attention = "attention"
}

public enum DesktopWindowAction: String, CaseIterable, Sendable {
  case startDrag = "startDrag"
  case zoomMain = "zoomMain"
  case focusMain = "focusMain"
  case hideMain = "hideMain"
}

public enum DesktopBridgeMessage: Equatable, Sendable {
  case badge(DesktopBadgeState)
  case notify(kind: DesktopNotificationKind, count: Int, urgent: Bool)
  case quietMode(enabled: Bool)
  case windowAction(DesktopWindowAction)
}

/// Strictly parses `batolinDesktop` bridge messages per spec 4.13:
/// - Only numbers, booleans, and fixed enum words are accepted.
/// - Any unknown key, free-text field, clipboard write, file reveal, or `openExternal` causes the
///   entire message to be dropped (`nil`).
public enum DesktopBridgeParser {
  private static let badgeKeys: Set<String> = ["type", "pending", "working", "hasAlert", "offline", "quietMode"]
  private static let notifyKeys: Set<String> = ["type", "kind", "count", "urgent"]
  private static let quietKeys: Set<String> = ["type", "enabled"]
  private static let windowKeys: Set<String> = ["type", "action"]

  public static func parse(_ body: [String: Any]) -> DesktopBridgeMessage? {
    guard let type = body["type"] as? String else { return nil }
    let keys = Set(body.keys)

    switch type {
    case "badge":
      guard keys == badgeKeys else { return nil }
      guard let pending = AppUiHandshake.strictInt(body["pending"]),
            let working = AppUiHandshake.strictInt(body["working"]),
            let hasAlert = AppUiHandshake.strictBool(body["hasAlert"]),
            let offline = AppUiHandshake.strictBool(body["offline"]),
            let quietMode = AppUiHandshake.strictBool(body["quietMode"]),
            (0...9999).contains(pending),
            (0...9999).contains(working)
      else { return nil }
      return .badge(DesktopBadgeState(
        pending: pending,
        working: working,
        hasAlert: hasAlert,
        offline: offline,
        quietMode: quietMode
      ))

    case "notify":
      guard keys == notifyKeys else { return nil }
      guard let rawKind = body["kind"] as? String,
            let kind = DesktopNotificationKind(rawValue: rawKind),
            let count = AppUiHandshake.strictInt(body["count"]),
            let urgent = AppUiHandshake.strictBool(body["urgent"]),
            (1...9999).contains(count)
      else { return nil }
      return .notify(kind: kind, count: count, urgent: urgent)

    case "quietMode":
      guard keys == quietKeys else { return nil }
      guard let enabled = AppUiHandshake.strictBool(body["enabled"]) else { return nil }
      return .quietMode(enabled: enabled)

    case "windowAction":
      guard keys == windowKeys else { return nil }
      guard let rawAction = body["action"] as? String,
            let action = DesktopWindowAction(rawValue: rawAction)
      else { return nil }
      return .windowAction(action)

    default:
      return nil
    }
  }
}

// MARK: - Lock-Screen-Safe Desktop Notification Copy (Decision 0055 & Spec 4.13)

public struct SanitizedNotification: Equatable, Sendable {
  public let kind: DesktopNotificationKind
  public let count: Int
  public let title: String
  public let body: String
  public let urgent: Bool
  public let dedupeKey: String
}

/// Generates fixed lock-screen-safe sentences carrying only event kind and count.
/// Never carries session prose, seat names, or line names (decision 0055 & spec 4.13).
public enum NotificationSanitizer {
  public static func build(
    kind: DesktopNotificationKind,
    count: Int,
    urgent: Bool,
    isChinese: Bool = L10n.isChinese
  ) -> SanitizedNotification? {
    guard (1...9999).contains(count) else { return nil }
    let title = "Batolin"
    let body: String
    switch kind {
    case .question:
      if isChinese {
        body = "\(count) 条提问等你答复"
      } else {
        body = count == 1 ? "1 question waiting for your reply" : "\(count) questions waiting for your reply"
      }
    case .permission:
      if isChinese {
        body = "\(count) 项权限请求待确认"
      } else {
        body = count == 1 ? "1 permission request waiting" : "\(count) permission requests waiting"
      }
    case .proposal:
      if isChinese {
        body = "\(count) 项变更提案待确认"
      } else {
        body = count == 1 ? "1 proposal waiting for confirmation" : "\(count) proposals waiting for confirmation"
      }
    case .join:
      if isChinese {
        body = "\(count) 台设备请求加入"
      } else {
        body = count == 1 ? "1 device waiting to join" : "\(count) devices waiting to join"
      }
    case .alert:
      if isChinese {
        body = "\(count) 条紧急告警，请打开查看"
      } else {
        body = count == 1 ? "1 urgent alert — open Batolin to review" : "\(count) urgent alerts — open Batolin to review"
      }
    case .attention:
      if isChinese {
        body = "\(count) 项待处理事项"
      } else {
        body = count == 1 ? "1 item needs your attention" : "\(count) items need your attention"
      }
    }

    return SanitizedNotification(
      kind: kind,
      count: count,
      title: title,
      body: body,
      urgent: urgent,
      dedupeKey: "\(kind.rawValue):\(count):\(urgent)"
    )
  }
}

// MARK: - Strict Security Helpers

public enum SecurityGuards {
  /// External links opened in the user's browser must be `https` only (no `http`, `file`,
  /// `javascript`, `data`, custom schemes, embedded credentials, or loopback hosts).
  public static func isSafeExternalURL(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "https" else { return false }
    guard url.user == nil, url.password == nil else { return false }
    guard let host = url.host?.lowercased(), !host.isEmpty else { return false }
    if host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]" || host == "0.0.0.0" {
      return false
    }
    return true
  }

  /// New-window external link gate (spec 4.13): main frame ONLY, user click ONLY (not script
  /// `window.open`), non-download ONLY, `https` non-loopback ONLY.
  public static func allowsNewWindowExternalLink(
    url: URL?,
    isMainFrame: Bool,
    isUserActivated: Bool,
    isDownload: Bool
  ) -> Bool {
    guard isMainFrame, isUserActivated, !isDownload, let url else { return false }
    return isSafeExternalURL(url)
  }

  public static func isAllowedOfflineAction(_ action: String) -> Bool {
    action == "retry"
  }

  public static func jsonLiteral(_ object: Any) -> String? {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed]),
          let text = String(data: data, encoding: .utf8)
    else { return nil }
    return text
  }

  public static func escapeHTML(_ text: String) -> String {
    text
      .replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
      .replacingOccurrences(of: "\"", with: "&quot;")
      .replacingOccurrences(of: "'", with: "&#39;")
  }
}
