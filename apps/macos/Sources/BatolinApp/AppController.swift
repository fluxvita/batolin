import AppKit
import BatolinDesktopCore
import Foundation

// Decision 0060 v1 macOS desktop shell: Main Window + Menu Bar badge + Lock-screen-safe Notifications.
// No floating deck, no global shortcuts, no file dropping, no CLI arguments in release builds.
@MainActor
final class AppController: NSObject, NSApplicationDelegate {
  private let dataDirectory = DataDirectoryResolution.resolve()
  private var statusItem: NSStatusItem!
  private var mainWindowCtrl: MainWindowController!
  private lazy var runtimeMgr = InstalledRuntimeManager(dataDirectory: dataDirectory)
  private let notifications = NotificationManager()

  private var installedVersion: String = ""
  private var mutedMode = false
  private var notificationsEnabled = true
  private var health: ConnectionHealth = .idle

  private var sigtermSource: DispatchSourceSignal?
  private var pulseTimer: Timer?
  private var pulsePhase = false
  private var pulseTicksRemaining = 0
  private var lastStatusVisualKey = ""
  private var glyphCache: [String: NSImage] = [:]

  private var pendingCount = 0
  private var workingCount = 0
  private var hasAlert = false

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.regular)
    NSApp.applicationIconImage = AppIconRenderer.makeDockIcon()

    mutedMode = DesktopPreferences.shared.quietMode
    notificationsEnabled = DesktopPreferences.shared.notificationsEnabled

    setupMenus()
    setupStatusItem()
    setupControllers()
    setupSystemObservers()
    setupSignalHandler()

    notifications.onFallbackAlert = { [weak self] note in
      self?.triggerFallbackPulse(note)
    }
    notifications.onNotificationClicked = { [weak self] in
      self?.mainWindowCtrl.showWindow()
    }
    notifications.configure()

    startSession()
    mainWindowCtrl.showWindow()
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
    NotificationCenter.default.removeObserver(self)
    runtimeMgr.stopSynchronously()
  }

  // MARK: - Wire Controllers

  private func setupControllers() {
    mainWindowCtrl = MainWindowController(dataDirectory: dataDirectory)

    mainWindowCtrl.onRestartRequested = { [weak self] in
      self?.startSession()
    }
    mainWindowCtrl.onQuietModeFromWeb = { [weak self] enabled in
      guard let self, self.mutedMode != enabled else { return }
      self.setQuietMode(enabled)
    }
    mainWindowCtrl.onBadgeUpdated = { [weak self] badge in
      guard let self else { return }
      self.pendingCount = badge.pending
      self.workingCount = badge.working
      self.hasAlert = badge.hasAlert
      if self.mutedMode != badge.quietMode {
        self.mutedMode = badge.quietMode
        DesktopPreferences.shared.quietMode = badge.quietMode
      }
      self.updateStatusAndDockBadges()
    }
    mainWindowCtrl.onHealthChanged = { [weak self] next in
      guard let self else { return }
      self.health = next
      self.updateStatusAndDockBadges()
    }
    mainWindowCtrl.onNotifyRequest = { [weak self] note in
      guard let self, self.notificationsEnabled else { return }
      if self.mutedMode && !note.urgent { return }
      self.notifications.notify(note)
    }

    runtimeMgr.onVersionChanged = { [weak self] prev, next in
      self?.mainWindowCtrl.showNativeNotice(
        title: L10n.tr("Batolin updated", "本机 Batolin 已更新"),
        subtitle: "v\(prev) -> v\(next)"
      )
    }

    runtimeMgr.onStateChanged = { [weak self] state in
      guard let self else { return }
      switch state {
      case .stopped:
        break
      case .starting(let binaryPath):
        self.mainWindowCtrl.showRuntimeStarting(binaryPath: binaryPath)
      case .running(let handshake, _, _):
        self.installedVersion = handshake.version
        self.mainWindowCtrl.connectToLaunchedSession(url: handshake.url, policy: handshake.policy)
      case .notInstalled:
        self.installedVersion = ""
        self.mainWindowCtrl.showNotInstalledGuide()
      case .contractMismatch(let err):
        self.mainWindowCtrl.showContractMismatch(err)
      case .failed(let message):
        self.mainWindowCtrl.showConnectionError(
          title: L10n.tr("Batolin UI exited", "本机 Batolin 界面未能启动"),
          detail: message
        )
      }
    }
  }

  private func startSession() {
    pendingCount = 0
    workingCount = 0
    hasAlert = false
    updateStatusAndDockBadges()

    #if DEBUG
    let args = CommandLine.arguments
    if let idx = args.firstIndex(of: "--dev-url"), idx + 1 < args.count,
       let url = URL(string: args[idx + 1]),
       let policy = SessionOriginPolicy.parse(launchedURL: url, requireToken: false)
    {
      mainWindowCtrl.connectToLaunchedSession(url: url, policy: policy)
      return
    }
    #endif

    runtimeMgr.start()
  }

  // MARK: - Single Menu Bar Dot & Dock Badge

  private func setQuietMode(_ enabled: Bool) {
    mutedMode = enabled
    DesktopPreferences.shared.quietMode = enabled
    updateStatusAndDockBadges()
  }

  private func triggerFallbackPulse(_ note: SanitizedNotification) {
    mainWindowCtrl.showNativeNotice(title: note.title, subtitle: note.body)
    pulseTicksRemaining = note.urgent ? 10 : 6
    pulseTimer?.invalidate()
    pulseTimer = Timer.scheduledTimer(
      timeInterval: 0.45,
      target: self,
      selector: #selector(handlePulseTick),
      userInfo: nil,
      repeats: true
    )
  }

  @objc private func handlePulseTick() {
    pulsePhase.toggle()
    pulseTicksRemaining -= 1
    lastStatusVisualKey = ""
    updateStatusAndDockBadges()
    if pulseTicksRemaining <= 0 {
      pulseTimer?.invalidate()
      pulseTimer = nil
      pulsePhase = false
      lastStatusVisualKey = ""
      updateStatusAndDockBadges()
    }
  }

  private func updateStatusAndDockBadges() {
    NSApp.dockTile.badgeLabel = pendingCount > 0 ? String(pendingCount) : nil

    let offline = (health == .offline || health == .notInstalled || health == .contractMismatch)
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
      "Batolin (Left-click: Workspace · Right-click: Menu)",
      "Batolin（左键主工作台 · 右键菜单）"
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
      mainWindowCtrl.toggleWindow()
      return
    }

    let menu = NSMenu()
    let mainItem = NSMenuItem(
      title: mainWindowCtrl.window.isVisible
        ? L10n.tr("Hide Workspace Window", "隐藏主工作台")
        : L10n.tr("Open Workspace Window", "打开主工作台"),
      action: #selector(menuToggleMainWindow),
      keyEquivalent: ""
    )
    mainItem.target = self
    menu.addItem(mainItem)

    menu.addItem(.separator())

    let summaryText = pendingCount > 0
      ? L10n.tr(
          "Needs you: \(pendingCount) · Working: \(workingCount)",
          "当前：待处理 \(pendingCount)\(hasAlert ? "（含告警）" : "") · 运行中 \(workingCount)"
        )
      : L10n.tr("\(health.label) · Working: \(workingCount)", "当前：\(health.label) · 运行中 \(workingCount)")
    let summaryItem = NSMenuItem(title: summaryText, action: nil, keyEquivalent: "")
    summaryItem.isEnabled = false
    menu.addItem(summaryItem)

    if dataDirectory.isNonDefault {
      let dirItem = NSMenuItem(
        title: L10n.tr("Data dir: \(dataDirectory.path)", "数据目录：\(dataDirectory.path)"),
        action: nil,
        keyEquivalent: ""
      )
      dirItem.isEnabled = false
      menu.addItem(dirItem)
    }

    let dndItem = NSMenuItem(
      title: L10n.tr("Quiet Mode (urgent alerts only)", "勿扰模式（仅保留紧急告警）"),
      action: #selector(menuToggleQuiet),
      keyEquivalent: ""
    )
    dndItem.target = self
    dndItem.state = mutedMode ? .on : .off
    menu.addItem(dndItem)

    let notifyItem = NSMenuItem(
      title: L10n.tr("Desktop Notifications (lock-screen safe)", "桌面通知（锁屏安全，仅种类与件数）"),
      action: #selector(menuToggleNotifications),
      keyEquivalent: ""
    )
    notifyItem.target = self
    notifyItem.state = notificationsEnabled ? .on : .off
    menu.addItem(notifyItem)

    menu.addItem(.separator())

    let reloadItem = NSMenuItem(
      title: L10n.tr("Restart Local UI", "重启本机界面"),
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
    viewMenu.addItem(.separator())
    let reload = NSMenuItem(title: L10n.tr("Restart Local UI", "重启本机界面"), action: #selector(menuReload), keyEquivalent: "r")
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

  private func setupSystemObservers() {
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleAppVisibilityChange),
      name: NSApplication.didHideNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleAppVisibilityChange),
      name: NSApplication.didUnhideNotification,
      object: nil
    )
  }

  @objc private func handleAppVisibilityChange() {
    mainWindowCtrl.syncWebOcclusionState()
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
  @objc private func menuToggleQuiet() {
    setQuietMode(!mutedMode)
    mainWindowCtrl.sendWebCommand("toggleQuiet")
  }
  @objc private func menuToggleNotifications() {
    notificationsEnabled.toggle()
    DesktopPreferences.shared.notificationsEnabled = notificationsEnabled
  }
  @objc private func menuReload() { startSession() }
  @objc private func menuZoomIn() { mainWindowCtrl.zoomIn() }
  @objc private func menuZoomOut() { mainWindowCtrl.zoomOut() }
  @objc private func menuZoomReset() { mainWindowCtrl.zoomReset() }
  @objc private func menuQuit() { NSApp.terminate(nil) }
  @objc private func menuAbout() {
    let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.5.0"
    let cliInfo = installedVersion.isEmpty ? dataDirectory.batolinBinaryPath : "batolin \(installedVersion)"
    let alert = NSAlert()
    alert.messageText = "Batolin \(version)"
    alert.informativeText = L10n.tr(
      """
      Native macOS desktop shell wrapping `batolin ui --app` (decision 0060).
      CLI: \(cliInfo) · Data directory: \(dataDirectory.path)

      • Main window + Menu Bar badge + lock-screen-safe notifications
      • Exact port + path-prefix lock, non-persistent store, no CLI arguments
      • Numbers/booleans/fixed-word bridge only; https-only confirmed links
      """,
      """
      原生 macOS 桌面壳，直接包裹 `<数据目录>/bin/batolin ui --app`（决定记录 0060）。
      CLI：\(cliInfo) · 数据目录：\(dataDirectory.path)

      • 主工作台窗口 + 菜单栏角标 + 锁屏安全通知
      • 精确端口与前缀锁定、存储不落盘、无命令行入口
      • 通道仅接受数字/布尔/固定词；外链仅限页面确认后的 https
      """
    )
    alert.icon = NSApp.applicationIconImage
    alert.addButton(withTitle: L10n.tr("OK", "好"))
    alert.runModal()
  }
}
