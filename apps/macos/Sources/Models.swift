import AppKit
import Foundation

// MARK: - Bilingual UI Strings (Decision 0054: English & Chinese)

enum L10n {
  static let isChinese: Bool = {
    guard let first = Locale.preferredLanguages.first?.lowercased() else { return false }
    return first.hasPrefix("zh")
  }()

  static func tr(_ en: String, _ zh: String) -> String {
    isChinese ? zh : en
  }
}

// MARK: - Connection Mode

enum ConnectionMode: String, CaseIterable, Codable {
  case auto = "auto"
  case bundledRuntime = "bundledRuntime"
  case customUrl = "customUrl"

  var title: String {
    switch self {
    case .auto:
      return L10n.tr(
        "Auto (Active local workbench, else bundled Batolin)",
        "自动（优先连接本机活跃工作台，未运行时自启内置守护进程）"
      )
    case .bundledRuntime:
      return L10n.tr(
        "Bundled Batolin runtime only (self-contained)",
        "仅使用 App 内置自包含 Batolin 运行时"
      )
    case .customUrl:
      return L10n.tr(
        "Advanced: Custom loopback URL",
        "高级：自定义本机 Loopback 地址"
      )
    }
  }

  var shortLabel: String {
    switch self {
    case .auto: return L10n.tr("Local Auto", "本机自动")
    case .bundledRuntime: return L10n.tr("Bundled Runtime", "内置运行时")
    case .customUrl: return L10n.tr("Custom Loopback", "自定义地址")
    }
  }
}

enum ConnectionHealth: String {
  case idle = "idle"
  case connecting = "connecting"
  case live = "live"
  case reconnecting = "reconnecting"
  case offline = "offline"

  var label: String {
    switch self {
    case .idle: return L10n.tr("Idle", "未就绪")
    case .connecting: return L10n.tr("Connecting…", "正在同步本机状态…")
    case .live: return L10n.tr("Live", "本机在线")
    case .reconnecting: return L10n.tr("Reconnecting…", "正在恢复连接…")
    case .offline: return L10n.tr("Offline", "本机未连接")
    }
  }

  var color: NSColor {
    switch self {
    case .idle:
      return .secondaryLabelColor
    case .connecting, .reconnecting:
      return NSColor(calibratedRed: 0.898, green: 0.631, blue: 0.098, alpha: 1.0)
    case .live:
      return NSColor(calibratedRed: 0.055, green: 0.647, blue: 0.451, alpha: 1.0)
    case .offline:
      return NSColor(calibratedRed: 0.882, green: 0.114, blue: 0.282, alpha: 1.0)
    }
  }
}

// MARK: - Synced Read-Only Telemetry

struct DesktopTelemetry: Equatable {
  var pending: Int = 0
  var working: Int = 0
  var seatsCount: Int = 0
  var forYouCount: Int = 0
  var hasAlert: Bool = false
  var quietMode: Bool = false
  var constellationOn: Bool = false
  var lineName: String = ""
  var activeView: String = "now"
  var connText: String = ""
  var connTone: String = ""
  var title: String = "batolin"
}

// MARK: - Dropped File Metadata (Read-Only, Zero Shell Execution)

struct DroppedItemMetadata: Equatable {
  let name: String
  let path: String
  let sizeBytes: Int64
  let ext: String
  let isImage: Bool
  let isDirectory: Bool

  var formattedSize: String {
    if isDirectory { return L10n.tr("Folder", "文件夹") }
    let fmt = ByteCountFormatter()
    fmt.allowedUnits = [.useBytes, .useKB, .useMB, .useGB]
    fmt.countStyle = .file
    return fmt.string(fromByteCount: sizeBytes)
  }

  func toSafeJSObject() -> [String: Any] {
    [
      "name": String(name.prefix(160)),
      "ext": String(ext.prefix(16)),
      "size": sizeBytes,
      "sizeLabel": formattedSize,
      "isImage": isImage,
      "isDirectory": isDirectory,
    ]
  }
}

// MARK: - Persistent Preferences (`UserDefaults`)

final class DesktopPreferences {
  static let shared = DesktopPreferences()
  private let defaults = UserDefaults.standard

  private enum Key {
    static let connectionMode = "batolin.desktop.connectionMode"
    static let workbenchPort = "batolin.desktop.workbenchPort"
    static let customUrl = "batolin.desktop.customUrl"
    static let windowFrame = "batolin.desktop.mainWindowFrame"
    static let pageZoom = "batolin.desktop.pageZoom"
    static let quietMode = "batolin.desktop.quietMode"
    static let smartSilence = "batolin.desktop.smartSilence"
    static let notificationsEnabled = "batolin.desktop.notificationsEnabled"
    static let startMinimized = "batolin.desktop.startMinimized"
    static let matchCanvasLight = "batolin.desktop.matchCanvasLight"
    static let managedUiPort = "batolin.desktop.managedUiPort"
  }

  var connectionMode: ConnectionMode {
    get {
      guard let raw = defaults.string(forKey: Key.connectionMode),
            let mode = ConnectionMode(rawValue: raw)
      else { return .auto }
      return mode
    }
    set { defaults.set(newValue.rawValue, forKey: Key.connectionMode) }
  }

  var workbenchPort: Int {
    get {
      let v = defaults.integer(forKey: Key.workbenchPort)
      return (1024...65535).contains(v) ? v : 4701
    }
    set { defaults.set(newValue, forKey: Key.workbenchPort) }
  }

  var customUrl: String {
    get { defaults.string(forKey: Key.customUrl) ?? "" }
    set { defaults.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: Key.customUrl) }
  }

  var pageZoom: CGFloat {
    get {
      let v = defaults.double(forKey: Key.pageZoom)
      return v >= 0.5 && v <= 2.5 ? CGFloat(v) : 1.0
    }
    set { defaults.set(Double(min(2.5, max(0.5, newValue))), forKey: Key.pageZoom) }
  }

  var quietMode: Bool {
    get { defaults.bool(forKey: Key.quietMode) }
    set { defaults.set(newValue, forKey: Key.quietMode) }
  }

  var smartSilence: Bool {
    get {
      if defaults.object(forKey: Key.smartSilence) == nil { return true }
      return defaults.bool(forKey: Key.smartSilence)
    }
    set { defaults.set(newValue, forKey: Key.smartSilence) }
  }

  var notificationsEnabled: Bool {
    get {
      if defaults.object(forKey: Key.notificationsEnabled) == nil { return true }
      return defaults.bool(forKey: Key.notificationsEnabled)
    }
    set { defaults.set(newValue, forKey: Key.notificationsEnabled) }
  }

  var startMinimized: Bool {
    get { defaults.bool(forKey: Key.startMinimized) }
    set { defaults.set(newValue, forKey: Key.startMinimized) }
  }

  var matchCanvasLight: Bool {
    get {
      if defaults.object(forKey: Key.matchCanvasLight) == nil { return true }
      return defaults.bool(forKey: Key.matchCanvasLight)
    }
    set { defaults.set(newValue, forKey: Key.matchCanvasLight) }
  }

  var managedUiPort: Int {
    get {
      let v = defaults.integer(forKey: Key.managedUiPort)
      return (v == 0 || (1024...65535).contains(v)) ? v : 0
    }
    set { defaults.set(newValue, forKey: Key.managedUiPort) }
  }

  func saveWindowFrame(_ frame: NSRect) {
    defaults.set(NSStringFromRect(frame), forKey: Key.windowFrame)
  }

  func loadWindowFrame() -> NSRect? {
    guard let raw = defaults.string(forKey: Key.windowFrame) else { return nil }
    let rect = NSRectFromString(raw)
    guard rect.width >= 600, rect.height >= 400 else { return nil }
    return rect
  }
}

// MARK: - Strict Security & Whitelist Guards (Decisions 0022, 0034, 0048)

enum SecurityGuards {
  static let maxCopyBytes = 64 * 1024
  static let maxStringLen = 160

  static func clampText(_ raw: Any?, maxLen: Int = maxStringLen) -> String {
    guard let s = raw as? String else { return "" }
    let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.count <= maxLen { return trimmed }
    return String(trimmed.prefix(maxLen))
  }

  static func clampInt(_ raw: Any?, min lo: Int = 0, max hi: Int = 9999) -> Int {
    if let i = raw as? Int { return Swift.max(lo, Swift.min(hi, i)) }
    if let d = raw as? Double, d.isFinite { return Swift.max(lo, Swift.min(hi, Int(d))) }
    return lo
  }

  static func isLoopbackURL(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
    guard let host = url.host?.lowercased() else { return false }
    return host == "127.0.0.1" || host == "localhost"
  }

  static func isSafeExternalURL(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
    guard let host = url.host?.lowercased(), !host.isEmpty else { return false }
    return true
  }

  static func jsonLiteral(_ object: Any) -> String? {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed]),
          let text = String(data: data, encoding: .utf8)
    else { return nil }
    return text
  }

  static func escapeHTML(_ text: String) -> String {
    text
      .replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
      .replacingOccurrences(of: "\"", with: "&quot;")
      .replacingOccurrences(of: "'", with: "&#39;")
  }

  static func validateOriginHost(_ host: String?) -> Bool {
    guard let host = host?.lowercased() else { return false }
    return host == "127.0.0.1" || host == "localhost"
  }
}
