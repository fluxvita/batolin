// Batolin Desktop Menu Bar + Top-Center Dynamic Floating Overlay (MVP)
//
// Zero-dependency native macOS AppKit shell:
//   - Menu Bar live cerulean/gold status icon + pending count (`NSStatusBar`)
//   - Global hotkey Option+B (`⌥B` via Carbon `RegisterEventHotKey`) across ALL apps & fullscreen Spaces
//   - Borderless transparent `NSPanel` pinned top-center below menu bar/notch:
//       * L0 Hidden (resident in Menu Bar only)
//       * L1 Dynamic Nudge Pill (`nonactivatingPanel`: never steals typing focus!)
//       * L2 Command & Triage Floating Card (smoothly morphs frame from top-center + key focus!)
//   - Reuses Batolin's exact WebApp UI in `?surface=overlay` mode via `WKWebView` + `WKUserScript`
//     (zero changes to UiServer auth, CSP, or backend whitelists).

import AppKit
import Carbon.HIToolbox
import Foundation
import WebKit

private let HOTKEY_SIGNATURE: OSType = 0x4254_4C4E // 'BTLN'
private let HOTKEY_ID: UInt32 = 1

final class OverlayPanel: NSPanel {
  var allowKeyFocus: Bool = false

  override var canBecomeKey: Bool { allowKeyFocus }
  override var canBecomeMain: Bool { false }
}

final class DropOverlayContentView: NSView {
  var onDropReceived: (([String: Any]) -> Void)?
  var onDragExit: (() -> Void)?

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    registerForDraggedTypes([.fileURL, .URL, .string])
  }

  required init?(coder: NSCoder) {
    super.init(coder: coder)
    registerForDraggedTypes([.fileURL, .URL, .string])
  }

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    .copy
  }

  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
    .copy
  }

  override func draggingExited(_ sender: NSDraggingInfo?) {
    onDragExit?()
  }

  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    let pb = sender.draggingPasteboard
    var files: [[String: Any]] = []
    if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] {
      for u in urls {
        let ext = u.pathExtension.lowercased()
        let isImg = ["png", "jpg", "jpeg", "webp", "gif", "heic", "svg"].contains(ext)
        files.append([
          "name": u.lastPathComponent,
          "path": u.path,
          "isImage": isImg,
        ])
      }
    }
    var payload: [String: Any] = [:]
    if !files.isEmpty {
      payload["files"] = files
    } else if let urlStr = pb.string(forType: .URL), !urlStr.isEmpty {
      payload["url"] = urlStr
    } else if let txt = pb.string(forType: .string), !txt.isEmpty {
      payload["text"] = txt
    }
    if payload.isEmpty { return false }
    onDropReceived?(payload)
    return true
  }
}

@MainActor
final class OverlayAppController: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
  static var shared: OverlayAppController?

  private var statusItem: NSStatusItem!
  private var panel: OverlayPanel!
  private var glassView: NSVisualEffectView!
  private var webView: WKWebView!
  private var hotKeyRef: EventHotKeyRef?
  private var globalClickMonitor: Any?
  private var globalDragMonitor: Any?

  private var demoPort: Int = 4700
  private var explicitUrl: String?
  private var reconnectDelay: TimeInterval = 1.0
  private var connectGeneration: Int = 0
  private var currentMode: String = "hidden"
  private var topGap: CGFloat = 0
  private var pendingCount: Int = 0
  private var workingCount: Int = 0
  private var hasAlert: Bool = false
  private var mutedNudges: Bool = false
  private var smartSilenceEnabled: Bool = true
  private var webAppInForeground: Bool = false
  private var openedBrowserBundleId: String?
  private var dropZoneActive: Bool = false
  private var lastIdleDragCount: Int = NSPasteboard(name: .drag).changeCount
  private var targetWidth: CGFloat = 112
  private var targetHeight: CGFloat = 74
  private var vesselWidth: CGFloat = 44
  private var vesselHeight: CGFloat = 36
  private var bottomPad: CGFloat = 20
  private var sheetOpen: Bool = false
  private var webLoaded: Bool = false
  private var pendingExpandAfterLoad: Bool = false
  private var lastReconnectRequestAt: TimeInterval = 0
  private var lastStatusVisualKey: String = ""
  private var lastPanelFrame: NSRect = .zero
  private var glyphCache: [String: NSImage] = [:]
  private var shrinkWorkItem: DispatchWorkItem?
  private var isShowingOpenPanel: Bool = false

  override init() {
    super.init()
    let args = CommandLine.arguments
    var i = 1
    while i < args.count {
      if args[i] == "--port", i + 1 < args.count, let p = Int(args[i + 1]) {
        demoPort = p
        i += 2
      } else if args[i] == "--url", i + 1 < args.count {
        explicitUrl = args[i + 1]
        i += 2
      } else {
        i += 1
      }
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    OverlayAppController.shared = self
    NSApp.setActivationPolicy(.accessory)

    setupEditMenu()
    setupStatusItem()
    setupPanelAndWebView()
    registerOptionBHotKey()
    setupGlobalClickMonitor()
    setupGlobalDragMonitor()
    setupWorkspaceAndScreenObservers()
    connectOverlaySession()
  }

  private func setupEditMenu() {
    let mainMenu = NSMenu()
    let editRoot = NSMenuItem()
    let editMenu = NSMenu(title: "Edit")
    editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    let redoItem = NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
    redoItem.keyEquivalentModifierMask = [.command, .shift]
    editMenu.addItem(redoItem)
    editMenu.addItem(.separator())
    editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editRoot.submenu = editMenu
    mainMenu.addItem(editRoot)
    NSApp.mainMenu = mainMenu
  }

  func applicationWillTerminate(_ notification: Notification) {
    if let ref = hotKeyRef {
      UnregisterEventHotKey(ref)
      hotKeyRef = nil
    }
    if let mon = globalClickMonitor {
      NSEvent.removeMonitor(mon)
      globalClickMonitor = nil
    }
    if let dmon = globalDragMonitor {
      NSEvent.removeMonitor(dmon)
      globalDragMonitor = nil
    }
    NSWorkspace.shared.notificationCenter.removeObserver(self)
    NotificationCenter.default.removeObserver(self)
  }

  func applicationDidResignActive(_ notification: Notification) {
    if isShowingOpenPanel { return }
    if currentMode == "expanded" {
      sendWebCommand("collapse")
    }
  }

  // MARK: - Menu Bar Status Item (Cerulean Healthy <-> Sunlit Gold Pending)

  private func activeSourceLabel() -> String {
    if explicitUrl != nil { return "自定义连接" }
    return demoPort == 4701 ? "本地实时桥接 (:4701)" : "Batolin Demo (:\(demoPort))"
  }

  private func updateStatusTooltip() {
    statusItem?.button?.toolTip = "Batolin 悬浮指挥台 · \(activeSourceLabel()) (⌥B 唤起 · 右键切换数据源)"
  }

  private func setupStatusItem() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    if let btn = statusItem.button {
      btn.target = self
      btn.action = #selector(handleStatusClick(_:))
      btn.sendAction(on: [.leftMouseUp, .rightMouseUp])
    }
    updateStatusTooltip()
    updateStatusItemVisual()
  }

  private func updateStatusItemVisual() {
    let key = "\(pendingCount):\(workingCount):\(hasAlert ? 1 : 0):\(mutedNudges ? 1 : 0)"
    if key == lastStatusVisualKey { return }
    lastStatusVisualKey = key
    guard let btn = statusItem.button else { return }
    let glyphState = hasAlert ? "a" : (pendingCount > 0 ? "p" : (workingCount > 0 ? "w" : "i"))
    let glyphKey = "\(glyphState):\(mutedNudges ? 1 : 0)"
    if let cached = glyphCache[glyphKey] {
      btn.image = cached
    } else {
      let img = makeStatusGlyph(
        pending: pendingCount,
        working: workingCount,
        hasAlert: hasAlert,
        muted: mutedNudges,
      )
      glyphCache[glyphKey] = img
      btn.image = img
    }
    btn.imagePosition = .imageLeading
    if pendingCount > 0 {
      let activeColor = hasAlert
        ? NSColor(calibratedRed: 0.882, green: 0.114, blue: 0.282, alpha: 1.0)
        : NSColor(calibratedRed: 0.77, green: 0.51, blue: 0.03, alpha: 1.0)
      let attrs: [NSAttributedString.Key: Any] = [
        .font: NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: .bold),
        .foregroundColor: (mutedNudges && !hasAlert) ? NSColor.secondaryLabelColor : activeColor,
      ]
      btn.attributedTitle = NSAttributedString(string: " \(pendingCount)", attributes: attrs)
    } else if workingCount > 0 {
      let attrs: [NSAttributedString.Key: Any] = [
        .font: NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: .semibold),
        .foregroundColor: NSColor(calibratedRed: 0.01, green: 0.52, blue: 0.78, alpha: 1.0),
      ]
      btn.attributedTitle = NSAttributedString(string: " \(workingCount)", attributes: attrs)
    } else {
      btn.attributedTitle = NSAttributedString(string: "")
    }
  }

  private func makeStatusGlyph(pending: Int, working: Int, hasAlert: Bool, muted: Bool) -> NSImage {
    let size = NSSize(width: 17, height: 17)
    let img = NSImage(size: size)
    img.lockFocus()
    defer { img.unlockFocus() }

    let obsidian = NSColor(calibratedRed: 0.067, green: 0.075, blue: 0.094, alpha: 0.88)
    let cerulean = NSColor(calibratedRed: 0.008, green: 0.518, blue: 0.780, alpha: 1.0)
    let gold = NSColor(calibratedRed: 0.898, green: 0.631, blue: 0.098, alpha: 1.0)
    let crimson = NSColor(calibratedRed: 0.882, green: 0.114, blue: 0.282, alpha: 1.0)
    let mutedSlate = NSColor(calibratedRed: 0.52, green: 0.54, blue: 0.59, alpha: 0.85)

    // Pure borderless optical dot / hollow ring signifier (zero outer box border)
    if hasAlert && (!muted || pending > 0) {
      crimson.withAlphaComponent(0.24).setFill()
      NSBezierPath(ovalIn: NSRect(x: 2.8, y: 2.8, width: 11.4, height: 11.4)).fill()
      crimson.setFill()
      NSBezierPath(ovalIn: NSRect(x: 5.2, y: 5.2, width: 6.6, height: 6.6)).fill()
    } else if pending > 0 && !muted {
      gold.withAlphaComponent(0.26).setFill()
      NSBezierPath(ovalIn: NSRect(x: 2.8, y: 2.8, width: 11.4, height: 11.4)).fill()
      gold.setFill()
      NSBezierPath(ovalIn: NSRect(x: 5.2, y: 5.2, width: 6.6, height: 6.6)).fill()
    } else if working > 0 && !muted {
      let ring = NSBezierPath(ovalIn: NSRect(x: 4.2, y: 4.2, width: 8.6, height: 8.6))
      ring.lineWidth = 1.85
      cerulean.setStroke()
      ring.stroke()
    } else {
      let coreColor = muted ? mutedSlate : obsidian
      coreColor.setFill()
      NSBezierPath(ovalIn: NSRect(x: 5.5, y: 5.5, width: 6.0, height: 6.0)).fill()
    }

    img.isTemplate = false
    return img
  }

  @objc private func handleStatusClick(_ sender: NSStatusBarButton) {
    let event = NSApp.currentEvent
    let isRightClick = event?.type == .rightMouseUp || (event?.modifierFlags.contains(.control) ?? false)
    if isRightClick {
      showStatusMenu()
    } else {
      handleHotKey()
    }
  }

  private func showStatusMenu() {
    let menu = NSMenu()

    let toggleItem = NSMenuItem(
      title: currentMode == "expanded" ? "收起悬浮指令台 (⌥B)" : "唤起悬浮指令台 (⌥B)",
      action: #selector(menuToggleOverlay),
      keyEquivalent: "",
    )
    toggleItem.target = self
    menu.addItem(toggleItem)

    let simItem = NSMenuItem(
      title: "演示：P1 提问雾白瓷滴 (方案 A)",
      action: #selector(menuSimulateBlocker),
      keyEquivalent: "",
    )
    simItem.target = self
    menu.addItem(simItem)

    let alertItem = NSMenuItem(
      title: "演示：P0 预警红线 (!)",
      action: #selector(menuSimulateAlert),
      keyEquivalent: "",
    )
    alertItem.target = self
    menu.addItem(alertItem)

    let doneItem = NSMenuItem(
      title: "演示：任务完成提示 (✓)",
      action: #selector(menuSimulateDone),
      keyEquivalent: "",
    )
    doneItem.target = self
    menu.addItem(doneItem)

    let muteItem = NSMenuItem(
      title: "静音自动提示（仅留菜单栏角标）",
      action: #selector(menuToggleMute),
      keyEquivalent: "",
    )
    muteItem.target = self
    muteItem.state = mutedNudges ? .on : .off
    menu.addItem(muteItem)

    let focusSilenceItem = NSMenuItem(
      title: "焦点感知静音（看画布时隐藏微珠）",
      action: #selector(menuToggleSmartSilence),
      keyEquivalent: "",
    )
    focusSilenceItem.target = self
    focusSilenceItem.state = smartSilenceEnabled ? .on : .off
    menu.addItem(focusSilenceItem)

    menu.addItem(.separator())

    let liveItem = NSMenuItem(
      title: "数据源：本地实时桥接 (:4701)",
      action: #selector(menuSwitchLocalBridge),
      keyEquivalent: "",
    )
    liveItem.target = self
    liveItem.state = (explicitUrl == nil && demoPort == 4701) ? .on : .off
    menu.addItem(liveItem)

    let demoItem = NSMenuItem(
      title: "数据源：Batolin Demo (:4700)",
      action: #selector(menuSwitchDemo),
      keyEquivalent: "",
    )
    demoItem.target = self
    demoItem.state = (explicitUrl == nil && demoPort == 4700) ? .on : .off
    menu.addItem(demoItem)

    menu.addItem(.separator())

    let openItem = NSMenuItem(
      title: "打开完整 Batolin 画布 (\(activeSourceLabel()))",
      action: #selector(menuOpenFull),
      keyEquivalent: "",
    )
    openItem.target = self
    menu.addItem(openItem)

    if explicitUrl == nil && demoPort == 4701 {
      let previewItem = NSMenuItem(
        title: "打开产物验收台 (L3 截图 / 视频 / 原型)",
        action: #selector(menuOpenPreview),
        keyEquivalent: "",
      )
      previewItem.target = self
      menu.addItem(previewItem)
    }

    let labItem = NSMenuItem(
      title: "打开水滴样式实验室 (/signal-lab)",
      action: #selector(menuOpenSignalLab),
      keyEquivalent: "",
    )
    labItem.target = self
    menu.addItem(labItem)

    let reloadItem = NSMenuItem(
      title: "重新连接当前数据源",
      action: #selector(menuReconnect),
      keyEquivalent: "",
    )
    reloadItem.target = self
    menu.addItem(reloadItem)

    menu.addItem(.separator())

    let quitItem = NSMenuItem(title: "退出 Batolin Overlay", action: #selector(menuQuit), keyEquivalent: "q")
    quitItem.target = self
    menu.addItem(quitItem)

    statusItem.menu = menu
    statusItem.button?.performClick(nil)
    statusItem.menu = nil
  }

  @objc private func menuToggleOverlay() { handleHotKey() }
  @objc private func menuSimulateBlocker() {
    mutedNudges = false
    sendWebCommand("simulateBlocker")
  }
  @objc private func menuSimulateAlert() {
    mutedNudges = false
    sendWebCommand("simulateAlert")
  }
  @objc private func menuSimulateDone() {
    mutedNudges = false
    sendWebCommand("simulateDone")
  }
  @objc private func menuToggleMute() {
    mutedNudges.toggle()
    if mutedNudges && (currentMode == "pill" || currentMode == "bead") {
      sendWebCommand("forceHide")
    }
    updateStatusItemVisual()
  }
  @objc private func menuToggleSmartSilence() {
    smartSilenceEnabled.toggle()
    evaluateForegroundFocusSilence()
  }
  @objc private func menuSwitchLocalBridge() { switchSourcePort(4701) }
  @objc private func menuSwitchDemo() { switchSourcePort(4700) }
  @objc private func menuOpenFull() { openFullConsoleInBrowser() }
  @objc private func menuOpenPreview() {
    if let url = URL(string: "http://127.0.0.1:\(demoPort)/preview") {
      NSWorkspace.shared.open(url)
    }
  }
  @objc private func menuOpenSignalLab() {
    if let url = URL(string: "http://127.0.0.1:\(demoPort)/signal-lab") {
      NSWorkspace.shared.open(url)
    }
  }
  @objc private func menuReconnect() {
    reconnectDelay = 1.0
    connectOverlaySession()
  }
  @objc private func menuQuit() { NSApp.terminate(nil) }

  private func switchSourcePort(_ port: Int) {
    explicitUrl = nil
    demoPort = port
    pendingCount = 0
    workingCount = 0
    hasAlert = false
    lastStatusVisualKey = ""
    reconnectDelay = 1.0
    webLoaded = false
    updateStatusTooltip()
    updateStatusItemVisual()
    connectOverlaySession()
  }

  // MARK: - Borderless Transparent Top-Center NSPanel + WKWebView

  private func setupPanelAndWebView() {
    let initialFrame = topCenterFrame(width: targetWidth, height: targetHeight)
    panel = OverlayPanel(
      contentRect: initialFrame,
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false,
    )
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.ignoresMouseEvents = false

    let contentController = WKUserContentController()
    contentController.add(self, name: "batolinOverlay")
    let bootScript = WKUserScript(
      source: "document.documentElement.dataset.batolinSurface = 'overlay';",
      injectionTime: .atDocumentStart,
      forMainFrameOnly: true,
    )
    contentController.addUserScript(bootScript)

    let cfg = WKWebViewConfiguration()
    cfg.userContentController = contentController

    let dropRoot = DropOverlayContentView(frame: NSRect(origin: .zero, size: initialFrame.size))
    dropRoot.wantsLayer = true
    dropRoot.onDropReceived = { [weak self] payload in
      guard let self else { return }
      self.dropZoneActive = false
      self.showExpandedFocused()
      self.sendWebDropPayload(payload)
    }
    dropRoot.onDragExit = { [weak self] in
      guard let self, self.dropZoneActive else { return }
      self.dropZoneActive = false
      self.sendWebDropHover(false)
    }
    panel.contentView = dropRoot
    let contentView: NSView = dropRoot

    // True macOS behind-window Liquid Glass vibrancy synced strictly to `.ov-vessel` layout bounds
    glassView = NSVisualEffectView(frame: .zero)
    glassView.material = .popover
    glassView.blendingMode = .behindWindow
    glassView.state = .active
    glassView.appearance = NSAppearance(named: .aqua)
    glassView.wantsLayer = true
    glassView.layer?.masksToBounds = true
    glassView.layer?.cornerRadius = 12
    glassView.layer?.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
    glassView.alphaValue = 0.92
    glassView.isHidden = true

    webView = WKWebView(frame: contentView.bounds, configuration: cfg)
    webView.translatesAutoresizingMaskIntoConstraints = false
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.setValue(false, forKey: "drawsBackground")
    if #available(macOS 13.3, *) {
      webView.isInspectable = true
    }

    contentView.addSubview(glassView)
    contentView.addSubview(webView)
    NSLayoutConstraint.activate([
      webView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
      webView.topAnchor.constraint(equalTo: contentView.topAnchor),
      webView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),
    ])
  }

  private func syncGlassLayer(for panelSize: NSSize) {
    // Only show behind-window vibrancy in L2 expanded mode; L0.5 bead & L1 pill use borderless
    // Frosted Alabaster ceramic translucency directly in WKWebView (zero glass-box flash on morph!).
    let show = currentMode == "expanded"
    glassView.isHidden = !show
    if !show { return }
    let vw = min(vesselWidth, panelSize.width)
    let maxGlassH = max(32, panelSize.height - (sheetOpen ? bottomPad : 0))
    let vh = min(vesselHeight, maxGlassH)
    let gx = round((panelSize.width - vw) / 2)
    let gy = round(panelSize.height - vh)
    glassView.layer?.cornerRadius = 12
    glassView.frame = NSRect(x: gx, y: gy, width: vw, height: vh)
  }

  private func activeScreen() -> NSScreen {
    let mouse = NSEvent.mouseLocation
    if let hit = NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }) {
      return hit
    }
    return NSScreen.main ?? NSScreen.screens.first!
  }

  private func topCenterFrame(width: CGFloat, height: CGFloat) -> NSRect {
    let vf = activeScreen().visibleFrame
    let w = min(width, vf.width - 24)
    let h = min(height, vf.height - 24)
    let x = round(vf.midX - w / 2)
    let y = round(vf.maxY - h - topGap)
    return NSRect(x: x, y: y, width: w, height: h)
  }

  private func applyPanelGeometry() {
    let next = topCenterFrame(width: targetWidth, height: targetHeight)
    let frameChanged =
      !panel.isVisible ||
      abs(next.origin.x - lastPanelFrame.origin.x) >= 0.5 ||
      abs(next.origin.y - lastPanelFrame.origin.y) >= 0.5 ||
      abs(next.size.width - lastPanelFrame.size.width) >= 0.5 ||
      abs(next.size.height - lastPanelFrame.size.height) >= 0.5
    if frameChanged {
      lastPanelFrame = next
      // Resize NSPanel synchronously so WKWebView's remote IOSurface never clips/shears behind glassView.
      panel.setFrame(next, display: true)
      panel.contentView?.layoutSubtreeIfNeeded()
      webView.needsDisplay = true
    }
    syncGlassLayer(for: next.size)
  }

  private func showFloatingNonActivating(deferShrink: Bool = false, breakthrough: Bool = false) {
    if mutedNudges && !hasAlert && !breakthrough { return }
    if smartSilenceEnabled && webAppInForeground && !hasAlert && !breakthrough && currentMode != "drop" {
      panel.orderOut(nil)
      return
    }
    shrinkWorkItem?.cancel()
    shrinkWorkItem = nil
    panel.allowKeyFocus = false
    glassView.isHidden = true

    let next = topCenterFrame(width: targetWidth, height: targetHeight)
    let isShrinking =
      deferShrink &&
      panel.isVisible &&
      (next.size.width < lastPanelFrame.size.width - 1 || next.size.height < lastPanelFrame.size.height - 1)
    if isShrinking {
      let item = DispatchWorkItem { [weak self] in
        guard let self else { return }
        if self.currentMode == "bead" {
          self.applyPanelGeometry()
        }
      }
      shrinkWorkItem = item
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.38, execute: item)
    } else {
      applyPanelGeometry()
    }
    panel.orderFrontRegardless()
  }

  private func showExpandedFocused() {
    shrinkWorkItem?.cancel()
    shrinkWorkItem = nil
    panel.allowKeyFocus = true
    if targetWidth < 580 { targetWidth = 600 }
    if targetHeight < 200 { targetHeight = 260 }
    applyPanelGeometry()
    NSApp.activate(ignoringOtherApps: true)
    panel.makeKeyAndOrderFront(nil)
  }

  private func hidePanel() {
    shrinkWorkItem?.cancel()
    shrinkWorkItem = nil
    panel.allowKeyFocus = false
    glassView.isHidden = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.36) { [weak self] in
      guard let self else { return }
      if self.currentMode == "hidden" {
        self.panel.orderOut(nil)
      }
    }
  }

  // MARK: - Global Hotkey Option+B (⌥B) & Outside Click Dismiss

  private func registerOptionBHotKey() {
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
          &hkID,
        )
        if err == noErr && hkID.signature == HOTKEY_SIGNATURE && hkID.id == HOTKEY_ID {
          DispatchQueue.main.async {
            OverlayAppController.shared?.handleHotKey()
          }
        }
        return noErr
      },
      1,
      &spec,
      nil,
      nil,
    )

    let id = EventHotKeyID(signature: HOTKEY_SIGNATURE, id: HOTKEY_ID)
    let status = RegisterEventHotKey(
      UInt32(kVK_ANSI_B),
      UInt32(optionKey),
      id,
      GetApplicationEventTarget(),
      0,
      &hotKeyRef,
    )
    if status != noErr {
      fputs("BatolinOverlay: RegisterEventHotKey(⌥B) returned \(status)\n", stderr)
    }
  }

  private func setupGlobalClickMonitor() {
    globalClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { _ in
      DispatchQueue.main.async {
        guard let ctrl = OverlayAppController.shared else { return }
        if ctrl.isShowingOpenPanel { return }
        if ctrl.currentMode == "expanded" {
          ctrl.sendWebCommand("collapse")
        }
      }
    }
  }

  func handleHotKey() {
    if !webLoaded {
      pendingExpandAfterLoad = true
      connectOverlaySession()
      return
    }
    if currentMode == "expanded" {
      sendWebCommand("collapse")
    } else {
      showExpandedFocused()
      sendWebCommand("expand")
    }
  }

  private func setupWorkspaceAndScreenObservers() {
    NSWorkspace.shared.notificationCenter.addObserver(
      self,
      selector: #selector(handleWorkspaceAppOrSpaceChange(_:)),
      name: NSWorkspace.didActivateApplicationNotification,
      object: nil,
    )
    NSWorkspace.shared.notificationCenter.addObserver(
      self,
      selector: #selector(handleWorkspaceAppOrSpaceChange(_:)),
      name: NSWorkspace.activeSpaceDidChangeNotification,
      object: nil,
    )
    NSWorkspace.shared.notificationCenter.addObserver(
      self,
      selector: #selector(handleSystemDidWake(_:)),
      name: NSWorkspace.didWakeNotification,
      object: nil,
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleScreenParamsChanged(_:)),
      name: NSApplication.didChangeScreenParametersNotification,
      object: nil,
    )
  }

  @objc private func handleSystemDidWake(_ note: Notification) {
    // After macOS sleep, WKWebView's WebContent process or local ephemeral session may be dead.
    let probe = "Boolean(window.__batolinOverlay && typeof window.__batolinOverlay.onCommand === 'function');"
    webView.evaluateJavaScript(probe) { [weak self] result, err in
      DispatchQueue.main.async {
        guard let self else { return }
        if err != nil || (result as? Bool) != true {
          self.webLoaded = false
          self.reconnectDelay = 1.0
          self.connectOverlaySession()
        }
      }
    }
  }

  @objc private func handleScreenParamsChanged(_ note: Notification) {
    if currentMode != "hidden" && panel.isVisible {
      lastPanelFrame = .zero
      applyPanelGeometry()
    }
  }

  @objc private func handleWorkspaceAppOrSpaceChange(_ note: Notification) {
    evaluateForegroundFocusSilence()
    if currentMode != "hidden" && panel.isVisible {
      lastPanelFrame = .zero
      applyPanelGeometry()
    }
  }

  private func isBatolinWebAppFrontmost() -> Bool {
    guard let front = NSWorkspace.shared.frontmostApplication else { return false }
    if front.bundleIdentifier == Bundle.main.bundleIdentifier { return false }

    // 1. Check active window title if accessible (matches dynamic Batolin titles)
    if let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
      for win in info {
        guard let pid = win[kCGWindowOwnerPID as String] as? pid_t,
              pid == front.processIdentifier,
              let layer = win[kCGWindowLayer as String] as? Int,
              layer == 0
        else { continue }
        if let name = win[kCGWindowName as String] as? String {
          let lower = name.lowercased()
          if lower.contains("batolin") || name.contains("待拍板") || name.contains("含预警") {
            return true
          }
        }
      }
    }

    // 2. Zero-permission fallback: if user just opened full WebApp via BatolinOverlay, stay silent
    // while that browser stays frontmost; clear the moment user switches away to IDE/Terminal/other app.
    if let bid = openedBrowserBundleId {
      if front.bundleIdentifier == bid { return true }
      openedBrowserBundleId = nil
    }
    return false
  }

  private func evaluateForegroundFocusSilence() {
    let frontIsWeb = isBatolinWebAppFrontmost()
    let prev = webAppInForeground
    webAppInForeground = frontIsWeb
    if !smartSilenceEnabled {
      if prev && (currentMode == "bead" || currentMode == "pill") && !mutedNudges {
        showFloatingNonActivating(deferShrink: false)
      }
      return
    }
    if frontIsWeb && !hasAlert && (currentMode == "bead" || currentMode == "pill") {
      panel.orderOut(nil)
    } else if !frontIsWeb && prev && (currentMode == "bead" || currentMode == "pill") && !mutedNudges {
      showFloatingNonActivating(deferShrink: false)
    }
  }

  private func setupGlobalDragMonitor() {
    globalDragMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDragged, .leftMouseUp]) { ev in
      DispatchQueue.main.async {
        guard let ctrl = OverlayAppController.shared else { return }
        if ev.type == .leftMouseUp {
          ctrl.lastIdleDragCount = NSPasteboard(name: .drag).changeCount
          if ctrl.dropZoneActive {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.16) { [weak ctrl] in
              guard let ctrl, ctrl.dropZoneActive else { return }
              ctrl.dropZoneActive = false
              ctrl.sendWebDropHover(false)
            }
          }
          return
        }
        guard ctrl.webLoaded, ctrl.currentMode != "expanded" else { return }
        let curDragCount = NSPasteboard(name: .drag).changeCount
        guard curDragCount != ctrl.lastIdleDragCount else { return }
        let mouse = NSEvent.mouseLocation
        let vf = ctrl.activeScreen().visibleFrame
        let nearTopCenter = mouse.y >= vf.maxY - 22 && abs(mouse.x - vf.midX) <= 185
        let farAway = mouse.y < vf.maxY - 120 || abs(mouse.x - vf.midX) > 260
        if nearTopCenter && !ctrl.dropZoneActive {
          ctrl.dropZoneActive = true
          ctrl.currentMode = "drop"
          ctrl.targetWidth = 396
          ctrl.targetHeight = 96
          ctrl.vesselWidth = 340
          ctrl.vesselHeight = 56
          ctrl.showFloatingNonActivating(deferShrink: false, breakthrough: true)
          ctrl.sendWebDropHover(true)
        } else if farAway && ctrl.dropZoneActive {
          ctrl.dropZoneActive = false
          ctrl.sendWebDropHover(false)
        }
      }
    }
  }

  private func sendWebDropHover(_ active: Bool) {
    let js = "window.__batolinOverlay && window.__batolinOverlay.onDropHover && window.__batolinOverlay.onDropHover(\(active ? "true" : "false"));"
    webView.evaluateJavaScript(js, completionHandler: nil)
  }

  private func sendWebDropPayload(_ payload: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
          let json = String(data: data, encoding: .utf8)
    else { return }
    let js = "window.__batolinOverlay && window.__batolinOverlay.onDropPayload && window.__batolinOverlay.onDropPayload(\(json));"
    webView.evaluateJavaScript(js, completionHandler: nil)
  }

  private func launchSafeTerminalCommand(_ cmd: String) {
    // Strict allowlist: only launch safe single-token `batolin attach|seat enter <seat>` commands.
    let pattern = "^batolin (attach|seat enter) [A-Za-z0-9._-]+$"
    guard cmd.range(of: pattern, options: .regularExpression) != nil else { return }
    let escaped = cmd.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    let script: String
    if NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.googlecode.iterm2") != nil {
      script = """
      tell application "iTerm"
        activate
        if (count of windows) = 0 then
          create window with default profile command "\(escaped)"
        else
          tell current window to create tab with default profile command "\(escaped)"
        end if
      end tell
      """
    } else {
      script = """
      tell application "Terminal"
        activate
        do script "\(escaped)"
      end tell
      """
    }
    if let appleScript = NSAppleScript(source: script) {
      var err: NSDictionary?
      appleScript.executeAndReturnError(&err)
    }
  }

  private func sendWebCommand(_ cmd: String) {
    guard let data = try? JSONSerialization.data(withJSONObject: [cmd]),
          let arr = String(data: data, encoding: .utf8)
    else { return }
    let js = "(() => { if (!window.__batolinOverlay || typeof window.__batolinOverlay.onCommand !== 'function') return false; window.__batolinOverlay.onCommand(\(arr)[0]); return true; })();"
    webView.evaluateJavaScript(js) { [weak self] result, err in
      DispatchQueue.main.async {
        guard let self else { return }
        if err != nil || (result as? Bool) != true {
          // WebView was blank/terminated or failed session boot; re-fetch a fresh one-time URL.
          self.webLoaded = false
          if cmd == "expand" || cmd == "toggle" {
            self.pendingExpandAfterLoad = true
          }
          self.reconnectDelay = 1.0
          self.connectOverlaySession()
        }
      }
    }
  }

  // MARK: - Session Connection (Demo `/direct-url` or Explicit One-Time `--url`)

  private func connectOverlaySession() {
    connectGeneration += 1
    let gen = connectGeneration
    if let urlStr = explicitUrl, let url = URL(string: urlStr) {
      webView.load(URLRequest(url: url))
      return
    }
    guard let endpoint = URL(string: "http://127.0.0.1:\(demoPort)/direct-url") else { return }
    var req = URLRequest(url: endpoint)
    req.cachePolicy = .reloadIgnoringLocalCacheData
    req.timeoutInterval = 3.0
    URLSession.shared.dataTask(with: req) { [weak self] data, _, err in
      if err == nil,
         let data,
         let raw = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
         let targetUrl = URL(string: raw),
         raw.hasPrefix("http://127.0.0.1:")
      {
        DispatchQueue.main.async {
          guard let self, self.connectGeneration == gen else { return }
          self.reconnectDelay = 1.0
          self.webView.load(URLRequest(url: targetUrl))
        }
      } else {
        DispatchQueue.main.async {
          guard let self, self.connectGeneration == gen else { return }
          let delay = self.reconnectDelay
          self.reconnectDelay = min(8.0, self.reconnectDelay * 1.8)
          DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, self.connectGeneration == gen else { return }
            self.connectOverlaySession()
          }
        }
      }
    }.resume()
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    webLoaded = true
    reconnectDelay = 1.0
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    scheduleReconnectAfterFailure()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    scheduleReconnectAfterFailure()
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webLoaded = false
    reconnectDelay = 1.0
    connectOverlaySession()
  }

  private func scheduleReconnectAfterFailure() {
    webLoaded = false
    let gen = connectGeneration
    let delay = reconnectDelay
    reconnectDelay = min(8.0, reconnectDelay * 1.8)
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self, self.connectGeneration == gen else { return }
      self.connectOverlaySession()
    }
  }

  // MARK: - WKUIDelegate (`<input type="file">` native chooser inside Overlay)

  func webView(
    _ webView: WKWebView,
    runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping ([URL]?) -> Void,
  ) {
    isShowingOpenPanel = true
    let openPanel = NSOpenPanel()
    openPanel.canChooseFiles = true
    openPanel.canChooseDirectories = parameters.allowsDirectories
    openPanel.allowsMultipleSelection = parameters.allowsMultipleSelection
    openPanel.level = .floating
    openPanel.begin { [weak self] response in
      defer { self?.isShowingOpenPanel = false }
      if response == .OK {
        completionHandler(openPanel.urls)
      } else {
        completionHandler(nil)
      }
    }
  }

  // MARK: - JS -> Native Bridge (`window.webkit.messageHandlers.batolinOverlay`)

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let dict = message.body as? [String: Any],
          let type = dict["type"] as? String
    else { return }

    switch type {
    case "state":
      let nextMode = (dict["mode"] as? String) ?? currentMode
      if let gap = dict["topGap"] as? Double { topGap = max(0, CGFloat(gap)) }
      if let w = dict["width"] as? Double { targetWidth = max(64, CGFloat(w)) }
      if let h = dict["height"] as? Double { targetHeight = max(48, CGFloat(h)) }
      if let vw = dict["vesselW"] as? Double { vesselWidth = max(40, CGFloat(vw)) }
      if let vh = dict["vesselH"] as? Double { vesselHeight = max(32, CGFloat(vh)) }
      if let bp = dict["bottomPad"] as? Double { bottomPad = max(0, CGFloat(bp)) }
      if let so = dict["sheetOpen"] as? Bool { sheetOpen = so }
      if let p = dict["pending"] as? Int { pendingCount = p }
      if let wk = dict["working"] as? Int { workingCount = wk }
      if let alert = dict["hasAlert"] as? Bool { hasAlert = alert }
      updateStatusItemVisual()

      let prevMode = currentMode
      currentMode = nextMode
      if pendingExpandAfterLoad {
        pendingExpandAfterLoad = false
        if nextMode != "expanded" {
          showExpandedFocused()
          sendWebCommand("expand")
          return
        }
      }
      if nextMode == "expanded" {
        if prevMode != "expanded" || !panel.isVisible {
          showExpandedFocused()
        } else {
          applyPanelGeometry()
        }
      } else if nextMode == "bead" || nextMode == "pill" || nextMode == "drop" {
        if !mutedNudges || hasAlert || nextMode == "drop" {
          let shouldDeferShrink =
            nextMode == "bead" && (prevMode == "pill" || prevMode == "expanded" || prevMode == "drop")
          showFloatingNonActivating(deferShrink: shouldDeferShrink, breakthrough: nextMode == "drop")
        } else {
          glassView.isHidden = true
          panel.orderOut(nil)
        }
      } else {
        hidePanel()
      }

    case "nudge":
      let prio = (dict["priority"] as? String) ?? "P1"
      let nudgeMode = (dict["mode"] as? String) ?? "bead"
      let allowBreakthrough = !mutedNudges || prio == "P0"
      if allowBreakthrough && currentMode != "expanded" {
        if prio == "P0" { hasAlert = true }
        currentMode = nudgeMode
        showFloatingNonActivating(deferShrink: false, breakthrough: prio == "P0")
      }

    case "quietMode":
      if let enabled = dict["enabled"] as? Bool {
        mutedNudges = enabled
        if mutedNudges && (currentMode == "pill" || currentMode == "bead") && !hasAlert {
          sendWebCommand("forceHide")
        }
        updateStatusItemVisual()
      }

    case "expand":
      let wasExpanded = currentMode == "expanded" && panel.isVisible
      currentMode = "expanded"
      if !wasExpanded { showExpandedFocused() }

    case "collapse":
      currentMode = "hidden"
      hidePanel()

    case "reconnect":
      let now = Date().timeIntervalSinceReferenceDate
      if now - lastReconnectRequestAt < 2.0 { return }
      lastReconnectRequestAt = now
      if currentMode == "expanded" {
        pendingExpandAfterLoad = true
      }
      webLoaded = false
      reconnectDelay = 1.0
      connectOverlaySession()

    case "openFull":
      openFullConsoleInBrowser()

    case "openPreview":
      if let raw = dict["url"] as? String,
         (raw.hasPrefix("http://127.0.0.1:") || raw.hasPrefix("http://localhost:")),
         let url = URL(string: raw)
      {
        NSWorkspace.shared.open(url)
      }

    case "copy":
      if let text = dict["text"] as? String {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
      }

    case "enterSeat":
      if let cmd = dict["command"] as? String {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(cmd, forType: .string)
        let isLive = (dict["live"] as? Bool) ?? false
        if isLive {
          launchSafeTerminalCommand(cmd)
        }
      }

    default:
      break
    }
  }

  private func openFullConsoleInBrowser() {
    if let url = URL(string: "http://127.0.0.1:\(demoPort)/") {
      if let appUrl = NSWorkspace.shared.urlForApplication(toOpen: url),
         let bundle = Bundle(url: appUrl)
      {
        openedBrowserBundleId = bundle.bundleIdentifier
      }
      NSWorkspace.shared.open(url)
    }
  }
}

@main
struct BatolinOverlayMain {
  static func main() {
    let app = NSApplication.shared
    let delegate = OverlayAppController()
    app.delegate = delegate
    app.run()
  }
}
