import AppKit
import Foundation

@MainActor
final class PreferencesWindowController: NSObject {
  private var window: NSWindow?
  private let modePopup = NSPopUpButton(frame: .zero, pullsDown: false)
  private let customUrlField = NSTextField()
  private let quietCheck = NSButton(
    checkboxWithTitle: L10n.tr("Quiet mode (P0 urgent alerts only)", "开启勿扰模式（仅保留 P0 紧急告警）"),
    target: nil,
    action: nil
  )
  private let smartSilenceCheck = NSButton(
    checkboxWithTitle: L10n.tr("Focus-aware silence while workspace window is active", "主工作台在前台时自动静默悬浮提醒"),
    target: nil,
    action: nil
  )
  private let notifyCheck = NSButton(
    checkboxWithTitle: L10n.tr("Desktop alerts when new items need attention in background", "后台出现新的待处理项时发送桌面提醒"),
    target: nil,
    action: nil
  )
  private let lightCheck = NSButton(
    checkboxWithTitle: L10n.tr("Paper-light fused titlebar matching board canvas", "融合标题栏使用浅色纸面外观"),
    target: nil,
    action: nil
  )
  private let startMinCheck = NSButton(
    checkboxWithTitle: L10n.tr("Start minimized in Menu Bar on launch", "启动时直接常驻菜单栏（不自动弹出主窗口）"),
    target: nil,
    action: nil
  )
  private let runtimeInfoLabel = NSTextField(wrappingLabelWithString: "")
  private let notifyStatusLabel = NSTextField(wrappingLabelWithString: "")
  private let hotkeyStatusLabel = NSTextField(wrappingLabelWithString: "")

  var onApplyMode: ((ConnectionMode, String?) -> Void)?
  var onSettingsChanged: (() -> Void)?
  var onInstallCliShims: (() -> Void)?

  func show(
    runtimeSummary: String,
    notifySummary: String,
    hotkeySummary: String
  ) {
    if window == nil {
      buildWindow()
    }
    loadCurrentValues()
    runtimeInfoLabel.stringValue = runtimeSummary
    notifyStatusLabel.stringValue = notifySummary
    hotkeyStatusLabel.stringValue = hotkeySummary
    NSApp.activate(ignoringOtherApps: true)
    window?.center()
    window?.makeKeyAndOrderFront(nil)
  }

  func updateStatus(runtimeSummary: String, notifySummary: String) {
    guard window != nil else { return }
    runtimeInfoLabel.stringValue = runtimeSummary
    notifyStatusLabel.stringValue = notifySummary
  }

  private func buildWindow() {
    let win = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 560, height: 480),
      styleMask: [.titled, .closable],
      backing: .buffered,
      defer: false
    )
    win.title = L10n.tr("Batolin Preferences", "Batolin 偏好设置")
    win.isReleasedWhenClosed = false

    let root = NSStackView()
    root.orientation = .vertical
    root.alignment = .leading
    root.spacing = 12
    root.edgeInsets = NSEdgeInsets(top: 20, left: 22, bottom: 20, right: 22)
    root.translatesAutoresizingMaskIntoConstraints = false

    root.addArrangedSubview(sectionLabel(L10n.tr("Runtime & Local Connection", "运行时与本机连接")))

    modePopup.removeAllItems()
    for m in ConnectionMode.allCases {
      modePopup.addItem(withTitle: m.title)
      modePopup.lastItem?.representedObject = m.rawValue
    }
    root.addArrangedSubview(labeledRow(L10n.tr("Mode", "连接策略"), control: modePopup))

    customUrlField.placeholderString = "http://127.0.0.1:4701/"
    customUrlField.translatesAutoresizingMaskIntoConstraints = false
    customUrlField.widthAnchor.constraint(equalToConstant: 350).isActive = true
    root.addArrangedSubview(labeledRow(L10n.tr("Custom URL", "自定义地址"), control: customUrlField))

    runtimeInfoLabel.font = NSFont.systemFont(ofSize: 11.5)
    runtimeInfoLabel.textColor = .secondaryLabelColor
    runtimeInfoLabel.preferredMaxLayoutWidth = 510
    root.addArrangedSubview(runtimeInfoLabel)

    let applyBtn = NSButton(
      title: L10n.tr("Apply & Reconnect", "应用并重新连接"),
      target: self,
      action: #selector(handleApply)
    )
    applyBtn.bezelStyle = .rounded
    applyBtn.keyEquivalent = "\r"

    let cliBtn = NSButton(
      title: L10n.tr("Install `batolin` / `btl` CLI to ~/.local/bin", "安装内置 `batolin` / `btl` 到 ~/.local/bin"),
      target: self,
      action: #selector(handleInstallCli)
    )
    cliBtn.bezelStyle = .rounded

    let btnRow = NSStackView(views: [applyBtn, cliBtn])
    btnRow.orientation = .horizontal
    btnRow.spacing = 10
    root.addArrangedSubview(btnRow)

    root.addArrangedSubview(separator())

    root.addArrangedSubview(sectionLabel(L10n.tr("Desktop Behavior", "桌面行为与提醒")))
    for cb in [quietCheck, smartSilenceCheck, notifyCheck, lightCheck, startMinCheck] {
      cb.target = self
      cb.action = #selector(handleToggleChanged)
      root.addArrangedSubview(cb)
    }

    notifyStatusLabel.font = NSFont.systemFont(ofSize: 11)
    notifyStatusLabel.textColor = .secondaryLabelColor
    notifyStatusLabel.preferredMaxLayoutWidth = 510
    root.addArrangedSubview(notifyStatusLabel)

    root.addArrangedSubview(separator())

    root.addArrangedSubview(sectionLabel(L10n.tr("Global Shortcuts & Security", "全局快捷键与安全边界")))
    hotkeyStatusLabel.font = NSFont.monospacedSystemFont(ofSize: 11, weight: .regular)
    hotkeyStatusLabel.textColor = .labelColor
    root.addArrangedSubview(hotkeyStatusLabel)

    let sec = NSTextField(wrappingLabelWithString: L10n.tr(
      "Security (0022 / 0034 / 0048): Strict whitelist JS-Native bridge (`batolinDesktop` & `batolinOverlay`). Loopback-only navigation; external HTTPS links open in your default browser; zero arbitrary shell execution.",
      "安全边界（对齐 0022 / 0034 / 0048）：JS ↔ Native 采用严格白名单桥接，仅限本机 Loopback 会话，外部链接交由系统默认浏览器打开，零任意 shell 执行权限。"
    ))
    sec.font = NSFont.systemFont(ofSize: 11)
    sec.textColor = .secondaryLabelColor
    sec.preferredMaxLayoutWidth = 510
    root.addArrangedSubview(sec)

    let content = NSView()
    content.addSubview(root)
    NSLayoutConstraint.activate([
      root.leadingAnchor.constraint(equalTo: content.leadingAnchor),
      root.trailingAnchor.constraint(equalTo: content.trailingAnchor),
      root.topAnchor.constraint(equalTo: content.topAnchor),
      root.bottomAnchor.constraint(equalTo: content.bottomAnchor),
    ])
    win.contentView = content
    window = win
  }

  private func loadCurrentValues() {
    let prefs = DesktopPreferences.shared
    for idx in 0..<modePopup.numberOfItems {
      if let raw = modePopup.item(at: idx)?.representedObject as? String,
         raw == prefs.connectionMode.rawValue
      {
        modePopup.selectItem(at: idx)
        break
      }
    }
    customUrlField.stringValue = prefs.customUrl
    quietCheck.state = prefs.quietMode ? .on : .off
    smartSilenceCheck.state = prefs.smartSilence ? .on : .off
    notifyCheck.state = prefs.notificationsEnabled ? .on : .off
    lightCheck.state = prefs.matchCanvasLight ? .on : .off
    startMinCheck.state = prefs.startMinimized ? .on : .off
  }

  private func sectionLabel(_ title: String) -> NSTextField {
    let lbl = NSTextField(labelWithString: title)
    lbl.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
    return lbl
  }

  private func labeledRow(_ label: String, control: NSView) -> NSStackView {
    let lbl = NSTextField(labelWithString: label)
    lbl.font = NSFont.systemFont(ofSize: 12)
    lbl.alignment = .right
    lbl.translatesAutoresizingMaskIntoConstraints = false
    lbl.widthAnchor.constraint(equalToConstant: 86).isActive = true
    let row = NSStackView(views: [lbl, control])
    row.orientation = .horizontal
    row.alignment = .centerY
    row.spacing = 10
    return row
  }

  private func separator() -> NSBox {
    let box = NSBox()
    box.boxType = .separator
    box.translatesAutoresizingMaskIntoConstraints = false
    box.widthAnchor.constraint(equalToConstant: 510).isActive = true
    return box
  }

  @objc private func handleToggleChanged() {
    let prefs = DesktopPreferences.shared
    prefs.quietMode = (quietCheck.state == .on)
    prefs.smartSilence = (smartSilenceCheck.state == .on)
    prefs.notificationsEnabled = (notifyCheck.state == .on)
    prefs.matchCanvasLight = (lightCheck.state == .on)
    prefs.startMinimized = (startMinCheck.state == .on)
    onSettingsChanged?()
  }

  @objc private func handleApply() {
    let prefs = DesktopPreferences.shared
    let custom = customUrlField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    prefs.customUrl = custom
    if let raw = modePopup.selectedItem?.representedObject as? String,
       let mode = ConnectionMode(rawValue: raw)
    {
      prefs.connectionMode = mode
      onApplyMode?(mode, custom.isEmpty ? nil : custom)
    }
  }

  @objc private func handleInstallCli() {
    onInstallCliShims?()
  }
}
