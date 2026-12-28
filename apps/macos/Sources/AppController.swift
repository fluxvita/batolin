import AppKit
import Carbon.HIToolbox
import Foundation

private let BATOLIN_HOTKEY_SIGNATURE: OSType = 0x4254_4C44 // 'BTLD'
private let HOTKEY_ID_MAIN_WINDOW: UInt32 = 1     // ⌘⇧B
private let HOTKEY_ID_MINI_OVERLAY: UInt32 = 2    // ⌥B
private let HOTKEY_ID_MINI_OVERLAY_ALT: UInt32 = 3 // ⌥⇧B

@MainActor
final class AppController: NSObject, NSApplicationDelegate {
  static var shared: AppController?

  private var statusItem: NSStatusItem!
  private var mainWindowCtrl: MainWindowController!
  private var overlayCtrl: OverlayPanelController!
  private let prefsCtrl = PreferencesWindowController()
  private let runtimeMgr = BundledRuntimeManager()
  private let overlayRuntimeMgr = BundledRuntimeManager()
  private let notifications = NotificationManager()

  private var hotKeyMainRef: EventHotKeyRef?
  private var hotKeyOverlayRef: EventHotKeyRef?
  private var hotKeyOverlayAltRef: EventHotKeyRef?
  private var hotkeyStatusText = ""

  private var activeMode: ConnectionMode = .auto
  private var activeBackendLabel: String = "Batolin"
  private var explicitUrlArg: String?
  private var startPortOverride: Int?
  private var forceBundledArg = false
  private var startMinimizedArg = false
  private var mutedMode = false
  private var health: ConnectionHealth = .idle
  private var overlayMetricsReady = false

  private var sigtermSource: DispatchSourceSignal?
  private var pulseTimer: Timer?
  private var pulsePhase = false
  private var pulseTicksRemaining = 0
  private var lastStatusVisualKey = ""
  private var glyphCache: [String: NSImage] = [:]

  private var pendingCount = 0
  private var workingCount = 0
  private var hasAlert = false

  override init() {
    super.init()
    let args = CommandLine.arguments
    var i = 1
    while i < args.count {
      if args[i] == "--port", i + 1 < args.count, let p = Int(args[i + 1]) {
        startPortOverride = p
        i += 2
      } else if args[i] == "--url", i + 1 < args.count {
        explicitUrlArg = args[i + 1]
        i += 2
      } else if args[i] == "--bundled" {
        forceBundledArg = true
        i += 1
      } else if args[i] == "--minimized" {
        startMinimizedArg = true
        i += 1
      } else {
        i += 1
      }
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    AppController.shared = self
    NSApp.setActivationPolicy(.regular)
    NSApp.applicationIconImage = AppIconRenderer.makeDockIcon()

    mutedMode = DesktopPreferences.shared.quietMode

    setupMenus()
    setupStatusItem()
    setupControllers()
    registerGlobalHotKeys()
    setupSystemObservers()
    setupSignalHandler()

    notifications.onFallbackAlert = { [weak self] title, body, urgent in
      self?.triggerFallbackPulse(title: title, body: body, urgent: urgent)
    }
    notifications.onNotificationClicked = { [weak self] in
      self?.mainWindowCtrl.showWindow()
    }
    notifications.configure()

    let resolvedRuntimeKind: String
    if let rt = BundledRuntimeManager.resolveRuntime() {
      resolvedRuntimeKind = rt.isBundledInApp ? "bundled" : "system"
    } else {
      resolvedRuntimeKind = "none"
    }
    fputs("[Batolin] Launched (Bundle: \(Bundle.main.bundleIdentifier ?? "unbundled"), Runtime: \(resolvedRuntimeKind))\n", stderr)

    if forceBundledArg {
      connect(mode: .bundledRuntime, persistPreference: false)
    } else if let urlStr = explicitUrlArg, let url = URL(string: urlStr), SecurityGuards.isLoopbackURL(url) {
      connect(mode: .customUrl, customUrl: urlStr, persistPreference: false)
    } else if let port = startPortOverride {
      DesktopPreferences.shared.workbenchPort = port
      connect(mode: .auto, persistPreference: false)
    } else {
      connect(mode: DesktopPreferences.shared.connectionMode, customUrl: DesktopPreferences.shared.customUrl, persistPreference: false)
    }

    if !(startMinimizedArg || DesktopPreferences.shared.startMinimized) {
      mainWindowCtrl.showWindow()
    }
    updateStatusAndDockBadges()
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag {
      mainWindowCtrl.showWindow()
    }
    return true
  }

  func applicationWillTerminate(_ notification: Notification) {
    pulseTimer?.invalidate()
    pulseTimer = nil
    runtimeMgr.stopSynchronously()
    overlayRuntimeMgr.stopSynchronously()
    overlayCtrl?.cleanup()
    if let r1 = hotKeyMainRef { UnregisterEventHotKey(r1); hotKeyMainRef = nil }
    if let r2 = hotKeyOverlayRef { UnregisterEventHotKey(r2); hotKeyOverlayRef = nil }
    if let r3 = hotKeyOverlayAltRef { UnregisterEventHotKey(r3); hotKeyOverlayAltRef = nil }
    NSWorkspace.shared.notificationCenter.removeObserver(self)
    NotificationCenter.default.removeObserver(self)
  }

  // MARK: - Wire Controllers

  private func setupControllers() {
    mainWindowCtrl = MainWindowController()
    overlayCtrl = OverlayPanelController()

    overlayCtrl.setMuted(mutedMode)
    overlayCtrl.setSmartSilence(DesktopPreferences.shared.smartSilence)

    mainWindowCtrl.onToggleOverlay = { [weak self] in
      self?.overlayCtrl.toggleOverlay()
    }
    mainWindowCtrl.onOpenPrefs = { [weak self] in
      self?.openPreferences()
    }
    mainWindowCtrl.onStartBundledRequested = { [weak self] in
      self?.connect(mode: .bundledRuntime)
    }
    mainWindowCtrl.onReloadRequested = { [weak self] in
      self?.reconnectCurrent()
    }
    mainWindowCtrl.onQuietModeFromWeb = { [weak self] enabled in
      guard let self, self.mutedMode != enabled else { return }
      self.setQuietMode(enabled)
    }
    mainWindowCtrl.onTelemetryUpdated = { [weak self] tel in
      guard let self else { return }
      if !self.overlayMetricsReady {
        self.pendingCount = tel.pending
        self.workingCount = tel.working
        self.hasAlert = tel.hasAlert
      }
      if self.mutedMode != tel.quietMode {
        self.mutedMode = tel.quietMode
        DesktopPreferences.shared.quietMode = tel.quietMode
        self.overlayCtrl.setMuted(tel.quietMode)
      }
      self.overlayCtrl.updateFromTelemetry(tel, sourceLabel: self.activeBackendLabel)
      self.updateStatusAndDockBadges()
    }
    mainWindowCtrl.onHealthChanged = { [weak self] next in
      guard let self else { return }
      self.health = next
      self.updateStatusAndDockBadges()
    }
    mainWindowCtrl.onNotifyRequest = { [weak self] title, body, urgent, key in
      guard let self, DesktopPreferences.shared.notificationsEnabled else { return }
      self.notifications.notify(title: title, body: body, urgent: urgent, dedupeKey: key)
    }
    mainWindowCtrl.onWindowVisibilityChanged = { [weak self] visible in
      self?.overlayCtrl.setMainWindowFocused(visible && NSApp.isActive)
    }

    overlayCtrl.onOpenMainWindow = { [weak self] in
      self?.mainWindowCtrl.showWindow()
    }
    overlayCtrl.onOverlayStateChanged = { [weak self] pending, working, alert in
      guard let self else { return }
      self.overlayMetricsReady = true
      self.pendingCount = pending
      self.workingCount = working
      self.hasAlert = alert
      self.updateStatusAndDockBadges()
    }
    overlayCtrl.onQuietModeChanged = { [weak self] muted in
      self?.setQuietMode(muted)
    }
    overlayCtrl.onOverlayReconnectRequested = { [weak self] in
      guard let self else { return }
      if self.activeMode == .bundledRuntime || self.activeMode == .auto {
        self.overlayRuntimeMgr.start(port: 0)
      }
    }

    prefsCtrl.onApplyMode = { [weak self] mode, customUrl in
      self?.connect(mode: mode, customUrl: customUrl, persistPreference: true)
    }
    prefsCtrl.onSettingsChanged = { [weak self] in
      guard let self else { return }
      self.setQuietMode(DesktopPreferences.shared.quietMode)
      self.overlayCtrl.setSmartSilence(DesktopPreferences.shared.smartSilence)
      self.mainWindowCtrl.applyAppearancePreference()
    }
    prefsCtrl.onInstallCliShims = { [weak self] in
      self?.installCliShims()
    }

    runtimeMgr.onStateChanged = { [weak self] state in
      guard let self else { return }
      self.refreshPrefsStatus()
      switch state {
      case .stopped:
        break
      case .starting:
        self.mainWindowCtrl.showBundledRuntimeStarting()
      case .running(let url, let pid, let isBundled):
        self.activeBackendLabel = isBundled
          ? L10n.tr("Bundled Batolin (PID \(pid))", "内置运行时 (PID \(pid))")
          : L10n.tr("Local Batolin CLI (PID \(pid))", "本机 CLI (PID \(pid))")
        self.mainWindowCtrl.connectToDirectURL(url)
        if case .stopped = self.overlayRuntimeMgr.state {
          self.overlayRuntimeMgr.start(port: 0)
        }
        let backendKind = isBundled ? "bundled" : "cli"
        fputs("[Batolin] Runtime ready: \(backendKind) (PID \(pid)) -> \(url.host ?? "127.0.0.1"):\(url.port ?? 0)\n", stderr)
      case .failed(let message):
        self.mainWindowCtrl.showConnectionError(
          title: L10n.tr("Batolin runtime exited", "Batolin 运行时未能启动"),
          detail: message
        )
      }
    }

    overlayRuntimeMgr.onStateChanged = { [weak self] state in
      guard let self else { return }
      switch state {
      case .running(let url, let pid, _):
        self.overlayCtrl.configureForDirectURL(url)
        fputs("[Batolin] Overlay runtime ready (PID \(pid)) -> \(url.host ?? "127.0.0.1"):\(url.port ?? 0)\n", stderr)
      case .failed(let message):
        fputs("[Batolin] Overlay runtime failed: \(message)\n", stderr)
        self.overlayCtrl.configureNativeMirror(sourceLabel: self.activeBackendLabel)
      case .stopped, .starting:
        break
      }
    }
  }

  // MARK: - Hybrid Auto-Connect & Bundled Runtime Boot

  private func connect(mode: ConnectionMode, customUrl: String? = nil, persistPreference: Bool = false) {
    activeMode = mode
    if persistPreference {
      DesktopPreferences.shared.connectionMode = mode
    }
    pendingCount = 0
    workingCount = 0
    hasAlert = false
    overlayMetricsReady = false
    updateStatusAndDockBadges()

    switch mode {
    case .auto:
      let port = DesktopPreferences.shared.workbenchPort
      BundledRuntimeManager.probeActiveWorkbench(port: port) { [weak self] workbenchAlive in
        guard let self, self.activeMode == .auto else { return }
        if workbenchAlive {
          fputs("[Batolin] Auto-detected active local workbench on :\(port)\n", stderr)
          self.runtimeMgr.stop()
          self.overlayRuntimeMgr.stop()
          self.activeBackendLabel = L10n.tr("Local Workbench", "本机活跃工作台")
          self.mainWindowCtrl.connectToLauncherPort(port)
          self.overlayCtrl.configureForPort(port)
          self.refreshPrefsStatus()
        } else {
          fputs("[Batolin] No active workbench on :\(port); booting bundled self-contained Batolin runtime\n", stderr)
          self.bootBundledRuntime()
        }
      }

    case .bundledRuntime:
      bootBundledRuntime()

    case .customUrl:
      runtimeMgr.stop()
      overlayRuntimeMgr.stop()
      let raw = (customUrl ?? DesktopPreferences.shared.customUrl).trimmingCharacters(in: .whitespacesAndNewlines)
      guard !raw.isEmpty, let url = URL(string: raw), SecurityGuards.isLoopbackURL(url) else {
        mainWindowCtrl.showConnectionError(
          title: L10n.tr("Invalid loopback URL", "自定义本机地址无效"),
          detail: L10n.tr("Only 127.0.0.1 or localhost URLs are permitted.", "仅允许连接 127.0.0.1 或 localhost 本机地址。")
        )
        overlayCtrl.configureNativeMirror(sourceLabel: L10n.tr("Custom URL (disconnected)", "自定义地址（未连接）"))
        return
      }
      activeBackendLabel = "Custom (\(url.host ?? "127.0.0.1"):\(url.port ?? 0))"
      mainWindowCtrl.connectToDirectURL(url, allowDirectUrlProbe: true)
      overlayCtrl.configureNativeMirror(sourceLabel: activeBackendLabel)
      refreshPrefsStatus()
    }
  }

  private func bootBundledRuntime() {
    overlayMetricsReady = false
    mainWindowCtrl.showBundledRuntimeStarting()
    overlayCtrl.configureNativeMirror(sourceLabel: L10n.tr("Bundled Batolin (starting…)", "内置运行时（启动中…）"))
    runtimeMgr.start(port: DesktopPreferences.shared.managedUiPort)
    overlayRuntimeMgr.start(port: 0)
    refreshPrefsStatus()
  }

  private func reconnectCurrent() {
    connect(mode: activeMode, customUrl: DesktopPreferences.shared.customUrl)
  }

  private func installCliShims() {
    let alert = NSAlert()
    do {
      let dir = try BundledRuntimeManager.installCliShimsToLocalBin()
      alert.messageText = L10n.tr("Installed `batolin` and `btl`", "已安装 `batolin` 与 `btl` 命令行")
      alert.informativeText = L10n.tr(
        "Shims linked to Batolin.app's bundled Node 24 runtime were written to \(dir).",
        "已写入 \(dir)/batolin 与 \(dir)/btl（直接复用 App 内置的 Node 24 + Batolin 运行时）。"
      )
    } catch {
      alert.alertStyle = .warning
      alert.messageText = L10n.tr("Could not install CLI shims", "安装命令行入口失败")
      alert.informativeText = error.localizedDescription
    }
    alert.addButton(withTitle: L10n.tr("OK", "好"))
    alert.runModal()
  }

  // MARK: - Single Menu Bar Dot & Dock Badge

  private func setQuietMode(_ enabled: Bool) {
    mutedMode = enabled
    DesktopPreferences.shared.quietMode = enabled
    overlayCtrl.setMuted(enabled)
    updateStatusAndDockBadges()
  }

  private func triggerFallbackPulse(title: String, body: String, urgent: Bool) {
    mainWindowCtrl.showNativeNotice(title: title, subtitle: body)
    pulseTicksRemaining = urgent ? 10 : 6
    pulseTimer?.invalidate()
    pulseTimer = Timer.scheduledTimer(withTimeInterval: 0.45, repeats: true) { [weak self] t in
      DispatchQueue.main.async {
        guard let self else { t.invalidate(); return }
        self.pulsePhase.toggle()
        self.pulseTicksRemaining -= 1
        self.lastStatusVisualKey = ""
        self.updateStatusAndDockBadges()
        if self.pulseTicksRemaining <= 0 {
          t.invalidate()
          self.pulseTimer = nil
          self.pulsePhase = false
          self.lastStatusVisualKey = ""
          self.updateStatusAndDockBadges()
        }
      }
    }
  }

  private func updateStatusAndDockBadges() {
    NSApp.dockTile.badgeLabel = pendingCount > 0 ? String(pendingCount) : nil

    let offline = (health == .offline)
    let key = "\(pendingCount):\(workingCount):\(hasAlert ? 1 : 0):\(mutedMode ? 1 : 0):\(offline ? 1 : 0):\(pulsePhase ? 1 : 0)"
    if key == lastStatusVisualKey { return }
    lastStatusVisualKey = key

    guard let btn = statusItem?.button else { return }
    let glyphState = offline ? "o" : (hasAlert ? "a" : (pendingCount > 0 ? "p" : (workingCount > 0 ? "w" : "i")))
    let glyphKey = "\(glyphState):\(mutedMode ? 1 : 0):\(pulsePhase ? 1 : 0)"
    if let cached = glyphCache[glyphKey] {
      btn.image = cached
    } else {
      let img = AppIconRenderer.makeStatusGlyph(
        pending: pendingCount,
        working: workingCount,
        hasAlert: hasAlert,
        muted: mutedMode,
        offline: offline,
        pulse: pulsePhase
      )
      glyphCache[glyphKey] = img
      btn.image = img
    }
    btn.imagePosition = .imageLeading
    btn.toolTip = L10n.tr(
      "Batolin (Left-click / ⌥B: Floating Deck · Right-click: Menu · ⌘⇧B: Workspace)",
      "Batolin（左键 / ⌥B 唤起悬浮面板 · 右键菜单 · ⌘⇧B 主工作台）"
    )

    if pendingCount > 0 {
      let color = hasAlert
        ? NSColor(calibratedRed: 0.882, green: 0.114, blue: 0.282, alpha: 1.0)
        : NSColor(calibratedRed: 0.77, green: 0.51, blue: 0.03, alpha: 1.0)
      btn.attributedTitle = NSAttributedString(
        string: " \(pendingCount)",
        attributes: [
          .font: NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: .bold),
          .foregroundColor: (mutedMode && !hasAlert) ? NSColor.secondaryLabelColor : color,
        ]
      )
    } else if workingCount > 0 {
      btn.attributedTitle = NSAttributedString(
        string: " \(workingCount)",
        attributes: [
          .font: NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: .semibold),
          .foregroundColor: NSColor(calibratedRed: 0.008, green: 0.518, blue: 0.780, alpha: 1.0),
        ]
      )
    } else {
      btn.attributedTitle = NSAttributedString(string: "")
    }
  }

  private func setupStatusItem() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    if let btn = statusItem.button {
      btn.target = self
      btn.action = #selector(handleStatusItemClick)
      btn.sendAction(on: [.leftMouseUp, .rightMouseUp])
    }
    updateStatusAndDockBadges()
  }

  @objc private func handleStatusItemClick() {
    let event = NSApp.currentEvent
    let isRightClick = event?.type == .rightMouseUp || (event?.modifierFlags.contains(.control) ?? false)
    if !isRightClick {
      overlayCtrl.toggleOverlay()
      return
    }

    let menu = NSMenu()
    let ovItem = NSMenuItem(
      title: L10n.tr("Toggle Floating Deck (⌥B)", "唤起 / 收起悬浮面板 (⌥B)"),
      action: #selector(menuToggleOverlay),
      keyEquivalent: ""
    )
    ovItem.target = self
    menu.addItem(ovItem)

    let mainItem = NSMenuItem(
      title: mainWindowCtrl.window.isVisible
        ? L10n.tr("Hide Workspace Window (⌘⇧B)", "隐藏主工作台 (⌘⇧B)")
        : L10n.tr("Open Workspace Window (⌘⇧B)", "打开主工作台 (⌘⇧B)"),
      action: #selector(menuToggleMainWindow),
      keyEquivalent: ""
    )
    mainItem.target = self
    menu.addItem(mainItem)

    menu.addItem(.separator())

    let summaryText = pendingCount > 0
      ? L10n.tr("Needs you: \(pendingCount) · Working: \(workingCount)", "当前：待处理 \(pendingCount)\(hasAlert ? "（含告警）" : "") · 运行中 \(workingCount)")
      : L10n.tr("\(health.label) · Working: \(workingCount)", "当前：\(health.label) · 运行中 \(workingCount)")
    let summaryItem = NSMenuItem(title: summaryText, action: nil, keyEquivalent: "")
    summaryItem.isEnabled = false
    menu.addItem(summaryItem)

    let dndItem = NSMenuItem(
      title: L10n.tr("Quiet Mode (P0 alerts only)", "勿扰模式（仅保留 P0 告警）"),
      action: #selector(menuToggleQuiet),
      keyEquivalent: ""
    )
    dndItem.target = self
    dndItem.state = mutedMode ? .on : .off
    menu.addItem(dndItem)

    menu.addItem(.separator())

    let prefsItem = NSMenuItem(
      title: L10n.tr("Preferences…", "偏好设置…"),
      action: #selector(menuOpenPrefs),
      keyEquivalent: ","
    )
    prefsItem.target = self
    menu.addItem(prefsItem)

    let reloadItem = NSMenuItem(
      title: L10n.tr("Reconnect", "重新同步本机状态"),
      action: #selector(menuReload),
      keyEquivalent: "r"
    )
    reloadItem.target = self
    menu.addItem(reloadItem)

    menu.addItem(.separator())

    let quitItem = NSMenuItem(
      title: L10n.tr("Quit Batolin", "退出 Batolin"),
      action: #selector(menuQuit),
      keyEquivalent: "q"
    )
    quitItem.target = self
    menu.addItem(quitItem)

    statusItem.menu = menu
    statusItem.button?.performClick(nil)
    statusItem.menu = nil
  }

  // MARK: - Application Menu Bar

  private func setupMenus() {
    let mainMenu = NSMenu()

    let appRoot = NSMenuItem()
    let appMenu = NSMenu()
    let aboutItem = NSMenuItem(title: L10n.tr("About Batolin", "关于 Batolin"), action: #selector(menuAbout), keyEquivalent: "")
    aboutItem.target = self
    appMenu.addItem(aboutItem)
    appMenu.addItem(.separator())
    let prefsItem = NSMenuItem(title: L10n.tr("Preferences…", "偏好设置…"), action: #selector(menuOpenPrefs), keyEquivalent: ",")
    prefsItem.target = self
    appMenu.addItem(prefsItem)
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: L10n.tr("Hide Batolin", "隐藏 Batolin"), action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    let quitItem = NSMenuItem(title: L10n.tr("Quit Batolin", "退出 Batolin"), action: #selector(menuQuit), keyEquivalent: "q")
    quitItem.target = self
    appMenu.addItem(quitItem)
    appRoot.submenu = appMenu
    mainMenu.addItem(appRoot)

    let editRoot = NSMenuItem()
    let editMenu = NSMenu(title: L10n.tr("Edit", "编辑"))
    editMenu.addItem(withTitle: L10n.tr("Undo", "撤销"), action: Selector(("undo:")), keyEquivalent: "z")
    let redo = NSMenuItem(title: L10n.tr("Redo", "重做"), action: Selector(("redo:")), keyEquivalent: "Z")
    redo.keyEquivalentModifierMask = [.command, .shift]
    editMenu.addItem(redo)
    editMenu.addItem(.separator())
    editMenu.addItem(withTitle: L10n.tr("Cut", "剪切"), action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    editMenu.addItem(withTitle: L10n.tr("Copy", "复制"), action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    editMenu.addItem(withTitle: L10n.tr("Paste", "粘贴"), action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    editMenu.addItem(withTitle: L10n.tr("Select All", "全选"), action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editRoot.submenu = editMenu
    mainMenu.addItem(editRoot)

    let viewRoot = NSMenuItem()
    let viewMenu = NSMenu(title: L10n.tr("View", "视图"))
    let boardItem = NSMenuItem(title: L10n.tr("Board", "画板 (Board)"), action: #selector(menuShowBoard), keyEquivalent: "1")
    boardItem.target = self
    viewMenu.addItem(boardItem)
    let opsItem = NSMenuItem(title: L10n.tr("Ops", "运维 (Ops)"), action: #selector(menuShowOps), keyEquivalent: "2")
    opsItem.target = self
    viewMenu.addItem(opsItem)
    let threadsItem = NSMenuItem(title: L10n.tr("Toggle Board Threads", "展开 / 收起 Threads 抽屉"), action: #selector(menuToggleBoardThreads), keyEquivalent: "t")
    threadsItem.keyEquivalentModifierMask = [.command, .shift]
    threadsItem.target = self
    viewMenu.addItem(threadsItem)
    viewMenu.addItem(.separator())
    let ovItem = NSMenuItem(title: L10n.tr("Toggle Floating Deck", "切换悬浮面板"), action: #selector(menuToggleOverlay), keyEquivalent: "b")
    ovItem.keyEquivalentModifierMask = [.option]
    ovItem.target = self
    viewMenu.addItem(ovItem)
    let quietItem = NSMenuItem(title: L10n.tr("Toggle Quiet Mode", "切换勿扰模式"), action: #selector(menuToggleQuiet), keyEquivalent: "m")
    quietItem.keyEquivalentModifierMask = [.command, .shift]
    quietItem.target = self
    viewMenu.addItem(quietItem)
    viewMenu.addItem(.separator())
    let reload = NSMenuItem(title: L10n.tr("Reload", "刷新 / 重新连接"), action: #selector(menuReload), keyEquivalent: "r")
    reload.target = self
    viewMenu.addItem(reload)
    viewMenu.addItem(.separator())
    let zIn = NSMenuItem(title: L10n.tr("Zoom In", "放大"), action: #selector(menuZoomIn), keyEquivalent: "+"); zIn.target = self
    let zEq = NSMenuItem(title: L10n.tr("Zoom In", "放大"), action: #selector(menuZoomIn), keyEquivalent: "="); zEq.isHidden = true; zEq.target = self
    let zOut = NSMenuItem(title: L10n.tr("Zoom Out", "缩小"), action: #selector(menuZoomOut), keyEquivalent: "-"); zOut.target = self
    let zReset = NSMenuItem(title: L10n.tr("Actual Size", "实际大小"), action: #selector(menuZoomReset), keyEquivalent: "0"); zReset.target = self
    viewMenu.addItem(zIn); viewMenu.addItem(zEq); viewMenu.addItem(zOut); viewMenu.addItem(zReset)
    viewRoot.submenu = viewMenu
    mainMenu.addItem(viewRoot)

    let winRoot = NSMenuItem()
    let winMenu = NSMenu(title: L10n.tr("Window", "窗口"))
    let closeToTray = NSMenuItem(title: L10n.tr("Hide to Menu Bar", "隐藏到菜单栏常驻"), action: #selector(menuHideMainWindow), keyEquivalent: "w")
    closeToTray.target = self
    let showMain = NSMenuItem(title: L10n.tr("Show Workspace Window", "打开主工作台"), action: #selector(menuShowMainWindow), keyEquivalent: "")
    showMain.target = self
    winMenu.addItem(closeToTray)
    winMenu.addItem(showMain)
    winMenu.addItem(withTitle: L10n.tr("Minimize", "最小化"), action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    winRoot.submenu = winMenu
    mainMenu.addItem(winRoot)

    NSApp.mainMenu = mainMenu
  }

  // MARK: - Carbon Global Hotkeys (`⌥B` Floating Deck + `⌘⇧B` Workspace Window)

  private func registerGlobalHotKeys() {
    var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(
      GetApplicationEventTarget(),
      { _, eventRef, _ -> OSStatus in
        var hkID = EventHotKeyID()
        let err = GetEventParameter(
          eventRef,
          EventParamName(kEventParamDirectObject),
          EventParamType(typeEventHotKeyID),
          nil,
          MemoryLayout<EventHotKeyID>.size,
          nil,
          &hkID
        )
        if err == noErr && hkID.signature == BATOLIN_HOTKEY_SIGNATURE {
          DispatchQueue.main.async {
            if hkID.id == HOTKEY_ID_MAIN_WINDOW {
              AppController.shared?.mainWindowCtrl.toggleWindow()
            } else if hkID.id == HOTKEY_ID_MINI_OVERLAY || hkID.id == HOTKEY_ID_MINI_OVERLAY_ALT {
              AppController.shared?.overlayCtrl.toggleOverlay()
            }
          }
        }
        return noErr
      },
      1,
      &spec,
      nil,
      nil
    )

    let s1 = RegisterEventHotKey(
      UInt32(kVK_ANSI_B),
      UInt32(cmdKey | shiftKey),
      EventHotKeyID(signature: BATOLIN_HOTKEY_SIGNATURE, id: HOTKEY_ID_MAIN_WINDOW),
      GetApplicationEventTarget(),
      0,
      &hotKeyMainRef
    )
    let s2 = RegisterEventHotKey(
      UInt32(kVK_ANSI_B),
      UInt32(optionKey),
      EventHotKeyID(signature: BATOLIN_HOTKEY_SIGNATURE, id: HOTKEY_ID_MINI_OVERLAY),
      GetApplicationEventTarget(),
      0,
      &hotKeyOverlayRef
    )
    let s3 = RegisterEventHotKey(
      UInt32(kVK_ANSI_B),
      UInt32(optionKey | shiftKey),
      EventHotKeyID(signature: BATOLIN_HOTKEY_SIGNATURE, id: HOTKEY_ID_MINI_OVERLAY_ALT),
      GetApplicationEventTarget(),
      0,
      &hotKeyOverlayAltRef
    )

    var lines: [String] = []
    lines.append("⌥B    \(L10n.tr("Floating Deck", "唤起 / 收起悬浮面板"))  [\(s2 == noErr ? "OK" : "err \(s2)")]")
    lines.append("⌘⇧B  \(L10n.tr("Workspace Window", "显隐主工作台窗口"))    [\(s1 == noErr ? "OK" : "err \(s1)")]")
    if s3 == noErr {
      lines.append("⌥⇧B  \(L10n.tr("Floating Deck (Alt)", "悬浮面板备用热键"))    [OK]")
    }
    hotkeyStatusText = lines.joined(separator: "\n")
  }

  private func setupSystemObservers() {
    let ws = NSWorkspace.shared.notificationCenter
    ws.addObserver(self, selector: #selector(handleActiveAppChange), name: NSWorkspace.didActivateApplicationNotification, object: nil)
    ws.addObserver(self, selector: #selector(handleSystemDidWake), name: NSWorkspace.didWakeNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(handleScreenChange), name: NSApplication.didChangeScreenParametersNotification, object: nil)
  }

  private func setupSignalHandler() {
    signal(SIGTERM, SIG_IGN)
    let src = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    src.setEventHandler {
      NSApp.terminate(nil)
    }
    src.resume()
    sigtermSource = src
  }

  @objc private func handleActiveAppChange() {
    overlayCtrl.setMainWindowFocused(NSApp.isActive && mainWindowCtrl.window.isVisible)
  }

  @objc private func handleSystemDidWake() {
    overlayCtrl.handleSystemDidWake()
  }

  @objc private func handleScreenChange() {
    overlayCtrl.handleScreenChange()
  }

  private func runtimeSummaryString() -> String {
    let bundled = BundledRuntimeManager.resolveRuntime()?.versionLabel ?? L10n.tr("Not found", "未找到")
    return "\(bundled) · \(L10n.tr("Active backend", "当前连接")): \(activeBackendLabel)"
  }

  private func openPreferences() {
    prefsCtrl.show(
      runtimeSummary: runtimeSummaryString(),
      notifySummary: notifications.statusSummary,
      hotkeySummary: hotkeyStatusText
    )
  }

  private func refreshPrefsStatus() {
    prefsCtrl.updateStatus(
      runtimeSummary: runtimeSummaryString(),
      notifySummary: notifications.statusSummary
    )
  }

  @objc private func menuToggleMainWindow() { mainWindowCtrl.toggleWindow() }
  @objc private func menuShowMainWindow() { mainWindowCtrl.showWindow() }
  @objc private func menuHideMainWindow() { mainWindowCtrl.hideWindow() }
  @objc private func menuShowBoard() {
    mainWindowCtrl.showWindow()
    mainWindowCtrl.sendWebCommand("switchBoard")
  }
  @objc private func menuShowOps() {
    mainWindowCtrl.showWindow()
    mainWindowCtrl.sendWebCommand("switchOps")
  }
  @objc private func menuToggleBoardThreads() {
    mainWindowCtrl.showWindow()
    mainWindowCtrl.sendWebCommand("toggleBoardThreads")
  }
  @objc private func menuToggleOverlay() { overlayCtrl.toggleOverlay() }
  @objc private func menuToggleQuiet() {
    setQuietMode(!mutedMode)
    mainWindowCtrl.sendWebCommand("toggleQuiet")
  }
  @objc private func menuOpenPrefs() { openPreferences() }
  @objc private func menuReload() { reconnectCurrent() }
  @objc private func menuZoomIn() { mainWindowCtrl.zoomIn() }
  @objc private func menuZoomOut() { mainWindowCtrl.zoomOut() }
  @objc private func menuZoomReset() { mainWindowCtrl.zoomReset() }
  @objc private func menuQuit() { NSApp.terminate(nil) }
  @objc private func menuAbout() {
    let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.4.2"
    let runtime = BundledRuntimeManager.resolveRuntime()?.versionLabel ?? "unbundled"
    let alert = NSAlert()
    alert.messageText = "Batolin \(version)"
    alert.informativeText = L10n.tr(
      """
      Self-contained macOS desktop app (\(runtime))

      • Single Menu Bar dot + ⌥B Floating Deck + ⌘⇧B Workspace Window
      • Shared UI page with host-bridge.js (`surface="desktop" | "overlay"`)
      • Strict whitelist bridge (0022 / 0034 / 0048), zero shell exec
      """,
      """
      自包含原生 macOS 桌面应用（\(runtime)）

      • 菜单栏唯一圆点 + ⌥B 悬浮面板 + ⌘⇧B 主工作台
      • 与 Web 共用同一套前端源码（host-bridge.js 宿主适配层）
      • 严格白名单桥接（对齐 0022 / 0034 / 0048），无任意 shell 执行能力
      """
    )
    alert.icon = NSApp.applicationIconImage
    alert.addButton(withTitle: L10n.tr("OK", "好"))
    alert.runModal()
  }
}
