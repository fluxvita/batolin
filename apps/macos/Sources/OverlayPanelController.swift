import AppKit
import Foundation
import WebKit

// Top-center non-activating floating overlay panel (`⌥B`), synced with the single Menu Bar dot.
final class FloatingOverlayPanel: NSPanel {
  var allowKeyFocus: Bool = false
  override var canBecomeKey: Bool { allowKeyFocus }
  override var canBecomeMain: Bool { false }
}

final class OverlayDropView: NSView {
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

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { .copy }
  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { .copy }
  override func draggingExited(_ sender: NSDraggingInfo?) { onDragExit?() }

  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    let pb = sender.draggingPasteboard
    var files: [[String: Any]] = []
    if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] {
      let imgExts: Set<String> = ["png", "jpg", "jpeg", "webp", "gif", "heic", "svg"]
      for u in urls.prefix(8) {
        files.append([
          "name": u.lastPathComponent,
          "path": u.path,
          "isImage": imgExts.contains(u.pathExtension.lowercased()),
        ])
      }
    }
    var payload: [String: Any] = [:]
    if !files.isEmpty {
      payload["files"] = files
    } else if let urlStr = pb.string(forType: .URL), !urlStr.isEmpty {
      payload["url"] = urlStr
    } else if let txt = pb.string(forType: .string), !txt.isEmpty {
      payload["text"] = String(txt.prefix(500))
    }
    guard !payload.isEmpty else { return false }
    onDropReceived?(payload)
    return true
  }
}

@MainActor
final class OverlayPanelController: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
  enum Mode {
    case webOverlay(port: Int)
    case nativeMirror(sourceLabel: String)
  }

  private let panel: FloatingOverlayPanel
  private let dropRoot: OverlayDropView
  private let glassView: NSVisualEffectView
  private var webView: WKWebView!
  private let nativeCard = NSView()
  private let mirrorTitle = NSTextField(labelWithString: "Batolin")
  private let mirrorMeta = NSTextField(labelWithString: "")
  private let mirrorStats = NSTextField(labelWithString: "")
  private let mirrorQuietBtn = NSButton(title: "", target: nil, action: nil)

  private var mode: Mode = .webOverlay(port: 4701)
  private var connectGeneration: Int = 0
  private var reconnectDelay: TimeInterval = 1.0
  private var webLoaded = false
  private var pendingExpandAfterLoad = false
  private var currentUiMode = "hidden"
  private var topGap: CGFloat = 0
  private var targetWidth: CGFloat = 112
  private var targetHeight: CGFloat = 74
  private var vesselWidth: CGFloat = 44
  private var vesselHeight: CGFloat = 36
  private var bottomPad: CGFloat = 0
  private var sheetOpen = false
  private var lastPanelFrame: NSRect = .zero
  private var mutedNudges = false
  private var smartSilenceEnabled = true
  private var mainWindowFocused = false
  private var pendingCount = 0
  private var workingCount = 0
  private var hasAlert = false
  private var isShowingOpenPanel = false
  private var lastReconnectAt: TimeInterval = 0
  private var nativeMirrorVisible = false
  private var globalClickMonitor: Any?

  var onOpenMainWindow: (() -> Void)?
  var onOverlayStateChanged: ((Int, Int, Bool) -> Void)?
  var onQuietModeChanged: ((Bool) -> Void)?

  override init() {
    let initial = NSRect(x: 400, y: 700, width: 112, height: 74)
    panel = FloatingOverlayPanel(
      contentRect: initial,
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false
    )
    dropRoot = OverlayDropView(frame: NSRect(origin: .zero, size: initial.size))
    glassView = NSVisualEffectView(frame: .zero)
    super.init()

    setupPanel()
    setupNativeMirrorCard()
    setupGlobalClickMonitor()
  }

  func cleanup() {
    if let mon = globalClickMonitor {
      NSEvent.removeMonitor(mon)
      globalClickMonitor = nil
    }
  }

  private func setupPanel() {
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.ignoresMouseEvents = false

    dropRoot.wantsLayer = true
    dropRoot.onDropReceived = { [weak self] payload in
      guard let self else { return }
      if case .webOverlay = self.mode {
        self.showExpandedFocused()
        self.sendWebDropPayload(payload)
      } else {
        self.onOpenMainWindow?()
      }
    }
    dropRoot.onDragExit = { [weak self] in
      self?.sendWebDropHover(false)
    }
    panel.contentView = dropRoot

    glassView.material = .popover
    glassView.blendingMode = .behindWindow
    glassView.state = .active
    glassView.appearance = NSAppearance(named: .aqua)
    glassView.wantsLayer = true
    glassView.layer?.masksToBounds = true
    glassView.layer?.cornerRadius = 12
    glassView.layer?.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
    glassView.alphaValue = 0.94
    glassView.isHidden = true

    let ucc = WKUserContentController()
    ucc.add(self, name: "batolinOverlay")
    let bootScript = WKUserScript(
      source: "document.documentElement.dataset.batolinSurface = 'overlay';",
      injectionTime: .atDocumentStart,
      forMainFrameOnly: true
    )
    ucc.addUserScript(bootScript)

    let cfg = WKWebViewConfiguration()
    cfg.userContentController = ucc

    webView = WKWebView(frame: dropRoot.bounds, configuration: cfg)
    webView.translatesAutoresizingMaskIntoConstraints = false
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsMagnification = false
    webView.setValue(false, forKey: "drawsBackground")
    if #available(macOS 13.3, *) {
      webView.isInspectable = true
    }

    dropRoot.addSubview(glassView)
    dropRoot.addSubview(webView)
    NSLayoutConstraint.activate([
      webView.leadingAnchor.constraint(equalTo: dropRoot.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: dropRoot.trailingAnchor),
      webView.topAnchor.constraint(equalTo: dropRoot.topAnchor),
      webView.bottomAnchor.constraint(equalTo: dropRoot.bottomAnchor),
    ])
  }

  private func setupNativeMirrorCard() {
    nativeCard.wantsLayer = true
    nativeCard.layer?.backgroundColor = NSColor(calibratedRed: 0.985, green: 0.982, blue: 0.97, alpha: 0.96).cgColor
    nativeCard.layer?.borderColor = NSColor(calibratedWhite: 0.12, alpha: 0.14).cgColor
    nativeCard.layer?.borderWidth = 1
    nativeCard.layer?.cornerRadius = 14
    nativeCard.layer?.shadowColor = NSColor.black.cgColor
    nativeCard.layer?.shadowOpacity = 0.16
    nativeCard.layer?.shadowRadius = 14
    nativeCard.layer?.shadowOffset = CGSize(width: 0, height: -4)
    nativeCard.translatesAutoresizingMaskIntoConstraints = false
    nativeCard.isHidden = true

    mirrorTitle.font = NSFont.systemFont(ofSize: 13.5, weight: .semibold)
    mirrorTitle.textColor = .labelColor
    mirrorMeta.font = NSFont.systemFont(ofSize: 11, weight: .medium)
    mirrorMeta.textColor = .secondaryLabelColor
    mirrorStats.font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)
    mirrorStats.textColor = .labelColor

    let openBtn = NSButton(
      title: L10n.tr("Open Workspace", "打开主工作台"),
      target: self,
      action: #selector(handleMirrorOpenMain)
    )
    openBtn.bezelStyle = .rounded
    openBtn.controlSize = .small
    openBtn.keyEquivalent = "\r"

    mirrorQuietBtn.bezelStyle = .rounded
    mirrorQuietBtn.controlSize = .small
    mirrorQuietBtn.target = self
    mirrorQuietBtn.action = #selector(handleMirrorToggleQuiet)
    mirrorQuietBtn.title = L10n.tr("Quiet", "勿扰")

    let hideBtn = NSButton(
      title: L10n.tr("Close", "收起"),
      target: self,
      action: #selector(handleMirrorHide)
    )
    hideBtn.bezelStyle = .rounded
    hideBtn.controlSize = .small

    let btnRow = NSStackView(views: [openBtn, mirrorQuietBtn, hideBtn])
    btnRow.orientation = .horizontal
    btnRow.spacing = 8

    let stack = NSStackView(views: [mirrorTitle, mirrorMeta, mirrorStats, btnRow])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 8
    stack.edgeInsets = NSEdgeInsets(top: 14, left: 16, bottom: 14, right: 16)
    stack.translatesAutoresizingMaskIntoConstraints = false

    nativeCard.addSubview(stack)
    dropRoot.addSubview(nativeCard)
    NSLayoutConstraint.activate([
      nativeCard.leadingAnchor.constraint(equalTo: dropRoot.leadingAnchor, constant: 6),
      nativeCard.trailingAnchor.constraint(equalTo: dropRoot.trailingAnchor, constant: -6),
      nativeCard.topAnchor.constraint(equalTo: dropRoot.topAnchor, constant: 6),
      nativeCard.bottomAnchor.constraint(equalTo: dropRoot.bottomAnchor, constant: -6),
      stack.leadingAnchor.constraint(equalTo: nativeCard.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: nativeCard.trailingAnchor),
      stack.topAnchor.constraint(equalTo: nativeCard.topAnchor),
      stack.bottomAnchor.constraint(equalTo: nativeCard.bottomAnchor),
    ])
  }

  private func setupGlobalClickMonitor() {
    globalClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
      DispatchQueue.main.async {
        guard let self, !self.isShowingOpenPanel else { return }
        if case .webOverlay = self.mode {
          if self.currentUiMode == "expanded" {
            self.sendWebCommand("collapse")
          }
        } else if self.nativeMirrorVisible {
          self.hideNativeMirror()
        }
      }
    }
  }

  func configureForPort(_ port: Int) {
    mode = .webOverlay(port: port)
    nativeMirrorVisible = false
    nativeCard.isHidden = true
    webView.isHidden = false
    webLoaded = false
    reconnectDelay = 1.0
    currentUiMode = "hidden"
    panel.orderOut(nil)
    connectWebOverlay(port: port)
  }

  func configureNativeMirror(sourceLabel: String) {
    connectGeneration += 1
    mode = .nativeMirror(sourceLabel: sourceLabel)
    webLoaded = false
    currentUiMode = "hidden"
    webView.isHidden = true
    glassView.isHidden = true
    webView.loadHTMLString("", baseURL: nil)
    mirrorMeta.stringValue = sourceLabel
    panel.orderOut(nil)
  }

  func updateFromTelemetry(_ t: DesktopTelemetry, sourceLabel: String) {
    pendingCount = t.pending
    workingCount = t.working
    hasAlert = t.hasAlert
    mirrorTitle.stringValue = t.lineName.isEmpty ? "Batolin" : "Line · \(t.lineName)"
    mirrorMeta.stringValue = "\(sourceLabel) · \(t.connText.isEmpty ? "live" : t.connText)"
    mirrorStats.stringValue = L10n.tr(
      "Needs you: \(t.pending) · Working: \(t.working) · Seats: \(t.seatsCount) · For you: \(t.forYouCount)",
      "待处理 \(t.pending) · 运行中 \(t.working) · 席位 \(t.seatsCount) · For you \(t.forYouCount)"
    )
    mirrorQuietBtn.title = mutedNudges ? L10n.tr("Unmute", "取消勿扰") : L10n.tr("Quiet", "勿扰")
  }

  func setMuted(_ muted: Bool) {
    mutedNudges = muted
    mirrorQuietBtn.title = muted ? L10n.tr("Unmute", "取消勿扰") : L10n.tr("Quiet", "勿扰")
    if case .webOverlay = mode, muted && currentUiMode == "pill" && !hasAlert {
      sendWebCommand("forceHide")
    }
  }

  func setSmartSilence(_ enabled: Bool) {
    smartSilenceEnabled = enabled
    evaluateMainWindowFocusSilence()
  }

  func setMainWindowFocused(_ focused: Bool) {
    mainWindowFocused = focused
    evaluateMainWindowFocusSilence()
  }

  private func evaluateMainWindowFocusSilence() {
    guard case .webOverlay = mode else { return }
    if smartSilenceEnabled && mainWindowFocused && !hasAlert && currentUiMode == "pill" {
      panel.orderOut(nil)
    }
  }

  func toggleOverlay() {
    switch mode {
    case .nativeMirror:
      if nativeMirrorVisible { hideNativeMirror() } else { showNativeMirror() }
    case .webOverlay(let port):
      if !webLoaded {
        pendingExpandAfterLoad = true
        connectWebOverlay(port: port)
        return
      }
      if currentUiMode == "expanded" {
        sendWebCommand("collapse")
      } else {
        showExpandedFocused()
        sendWebCommand("expand")
      }
    }
  }

  private func showNativeMirror() {
    nativeMirrorVisible = true
    glassView.isHidden = true
    nativeCard.isHidden = false
    targetWidth = 420
    targetHeight = 132
    panel.allowKeyFocus = true
    applyPanelGeometry()
    NSApp.activate(ignoringOtherApps: true)
    panel.makeKeyAndOrderFront(nil)
  }

  private func hideNativeMirror() {
    nativeMirrorVisible = false
    panel.allowKeyFocus = false
    panel.orderOut(nil)
  }

  @objc private func handleMirrorOpenMain() {
    hideNativeMirror()
    onOpenMainWindow?()
  }

  @objc private func handleMirrorToggleQuiet() {
    let next = !mutedNudges
    setMuted(next)
    onQuietModeChanged?(next)
  }

  @objc private func handleMirrorHide() {
    hideNativeMirror()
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
    let changed =
      !panel.isVisible ||
      abs(next.origin.x - lastPanelFrame.origin.x) >= 0.5 ||
      abs(next.origin.y - lastPanelFrame.origin.y) >= 0.5 ||
      abs(next.size.width - lastPanelFrame.size.width) >= 0.5 ||
      abs(next.size.height - lastPanelFrame.size.height) >= 0.5
    if changed {
      lastPanelFrame = next
      panel.setFrame(next, display: true)
      panel.contentView?.layoutSubtreeIfNeeded()
      webView.needsDisplay = true
    }
    syncGlassLayer(for: next.size)
    if panel.hasShadow {
      panel.invalidateShadow()
      DispatchQueue.main.async { [weak self] in
        guard let self, self.panel.hasShadow else { return }
        self.panel.invalidateShadow()
      }
    }
  }

  private func syncGlassLayer(for panelSize: NSSize) {
    let show = currentUiMode == "expanded" && !nativeMirrorVisible
    glassView.isHidden = !show
    let useNativeShadow = show && bottomPad == 0
    if panel.hasShadow != useNativeShadow {
      panel.hasShadow = useNativeShadow
    }
    dropRoot.layer?.cornerRadius = useNativeShadow ? 12 : 0
    dropRoot.layer?.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
    dropRoot.layer?.masksToBounds = useNativeShadow
    if !show { return }
    let vw = min(vesselWidth, panelSize.width)
    let maxH = max(32, panelSize.height - bottomPad)
    let vh = min(vesselHeight, maxH)
    let gx = round((panelSize.width - vw) / 2)
    let gy = round(panelSize.height - vh)
    glassView.frame = NSRect(x: gx, y: gy, width: vw, height: vh)
    if useNativeShadow {
      panel.invalidateShadow()
    }
  }

  private func showFloatingNonActivating(breakthrough: Bool = false) {
    if mutedNudges && !hasAlert && !breakthrough { return }
    if smartSilenceEnabled && mainWindowFocused && !hasAlert && !breakthrough && currentUiMode != "drop" {
      panel.orderOut(nil)
      return
    }
    panel.allowKeyFocus = false
    glassView.isHidden = true
    nativeCard.isHidden = true
    applyPanelGeometry()
    panel.orderFrontRegardless()
  }

  private func showExpandedFocused() {
    nativeCard.isHidden = true
    panel.allowKeyFocus = true
    if targetWidth < 576 { targetWidth = 576 }
    if targetHeight < 200 { targetHeight = 240 }
    if vesselWidth < 576 { vesselWidth = 576 }
    if vesselHeight < 200 { vesselHeight = 240 }
    applyPanelGeometry()
    NSApp.activate(ignoringOtherApps: true)
    panel.makeKeyAndOrderFront(nil)
  }

  private func hidePanel() {
    panel.allowKeyFocus = false
    panel.hasShadow = false
    glassView.isHidden = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.30) { [weak self] in
      guard let self else { return }
      if (self.currentUiMode == "hidden" || self.currentUiMode == "bead") && !self.nativeMirrorVisible {
        self.panel.orderOut(nil)
      }
    }
  }

  func handleScreenChange() {
    if currentUiMode == "expanded" && panel.isVisible {
      lastPanelFrame = .zero
      applyPanelGeometry()
    }
  }

  func handleSystemDidWake() {
    guard case .webOverlay(let port) = mode else { return }
    let probe = "Boolean(window.__batolinOverlay && typeof window.__batolinOverlay.onCommand === 'function');"
    webView.evaluateJavaScript(probe) { [weak self] result, err in
      DispatchQueue.main.async {
        guard let self else { return }
        if err != nil || (result as? Bool) != true {
          self.webLoaded = false
          self.reconnectDelay = 1.0
          self.connectWebOverlay(port: port)
        }
      }
    }
  }

  private func connectWebOverlay(port: Int) {
    connectGeneration += 1
    let gen = connectGeneration
    guard let endpoint = URL(string: "http://127.0.0.1:\(port)/direct-url") else { return }
    var req = URLRequest(url: endpoint)
    req.cachePolicy = .reloadIgnoringLocalCacheData
    req.timeoutInterval = 3.0

    URLSession.shared.dataTask(with: req) { [weak self] data, _, err in
      if err == nil,
         let data,
         let raw = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
         let url = URL(string: raw),
         SecurityGuards.isLoopbackURL(url)
      {
        DispatchQueue.main.async {
          guard let self, self.connectGeneration == gen else { return }
          self.reconnectDelay = 1.0
          var wr = URLRequest(url: url)
          wr.cachePolicy = .reloadIgnoringLocalCacheData
          self.webView.load(wr)
        }
      } else {
        DispatchQueue.main.async {
          guard let self, self.connectGeneration == gen else { return }
          let delay = self.reconnectDelay
          self.reconnectDelay = min(10.0, self.reconnectDelay * 1.8)
          DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, self.connectGeneration == gen else { return }
            self.connectWebOverlay(port: port)
          }
        }
      }
    }.resume()
  }

  private func sendWebCommand(_ cmd: String) {
    guard case .webOverlay(let port) = mode else { return }
    guard let arr = SecurityGuards.jsonLiteral([cmd]) else { return }
    let js = "(() => { if (!window.__batolinOverlay || typeof window.__batolinOverlay.onCommand !== 'function') return false; window.__batolinOverlay.onCommand(\(arr)[0]); return true; })();"
    webView.evaluateJavaScript(js) { [weak self] result, err in
      DispatchQueue.main.async {
        guard let self else { return }
        if err != nil || (result as? Bool) != true {
          self.webLoaded = false
          if cmd == "expand" || cmd == "toggle" { self.pendingExpandAfterLoad = true }
          self.reconnectDelay = 1.0
          self.connectWebOverlay(port: port)
        }
      }
    }
  }

  private func sendWebDropHover(_ active: Bool) {
    guard case .webOverlay = mode else { return }
    let js = "window.__batolinOverlay && window.__batolinOverlay.onDropHover && window.__batolinOverlay.onDropHover(\(active ? "true" : "false"));"
    webView.evaluateJavaScript(js, completionHandler: nil)
  }

  private func sendWebDropPayload(_ payload: [String: Any]) {
    guard let json = SecurityGuards.jsonLiteral(payload) else { return }
    let js = "window.__batolinOverlay && window.__batolinOverlay.onDropPayload && window.__batolinOverlay.onDropPayload(\(json));"
    webView.evaluateJavaScript(js, completionHandler: nil)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if case .webOverlay = mode {
      webLoaded = true
      reconnectDelay = 1.0
      if pendingExpandAfterLoad {
        pendingExpandAfterLoad = false
        showExpandedFocused()
        sendWebCommand("expand")
      }
    }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    scheduleOverlayReconnect()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    scheduleOverlayReconnect()
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    scheduleOverlayReconnect()
  }

  private func scheduleOverlayReconnect() {
    guard case .webOverlay(let port) = mode else { return }
    webLoaded = false
    let gen = connectGeneration
    let delay = reconnectDelay
    reconnectDelay = min(10.0, reconnectDelay * 1.8)
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self, self.connectGeneration == gen else { return }
      self.connectWebOverlay(port: port)
    }
  }

  func webView(
    _ webView: WKWebView,
    runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping ([URL]?) -> Void
  ) {
    isShowingOpenPanel = true
    let openPanel = NSOpenPanel()
    openPanel.canChooseFiles = true
    openPanel.canChooseDirectories = parameters.allowsDirectories
    openPanel.allowsMultipleSelection = parameters.allowsMultipleSelection
    openPanel.level = .floating
    openPanel.begin { [weak self] resp in
      defer { self?.isShowingOpenPanel = false }
      completionHandler(resp == .OK ? openPanel.urls : nil)
    }
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame,
          SecurityGuards.validateOriginHost(message.frameInfo.securityOrigin.host),
          let dict = message.body as? [String: Any],
          let type = dict["type"] as? String
    else { return }

    switch type {
    case "state":
      let nextMode = SecurityGuards.clampText(dict["mode"], maxLen: 24)
      if let gap = dict["topGap"] as? Double { topGap = max(0, CGFloat(gap)) }
      if let w = dict["width"] as? Double { targetWidth = max(64, CGFloat(w)) }
      if let h = dict["height"] as? Double { targetHeight = max(48, CGFloat(h)) }
      if let vw = dict["vesselW"] as? Double { vesselWidth = max(40, CGFloat(vw)) }
      if let vh = dict["vesselH"] as? Double { vesselHeight = max(32, CGFloat(vh)) }
      if let bp = dict["bottomPad"] as? Double { bottomPad = max(0, CGFloat(bp)) }
      if let so = dict["sheetOpen"] as? Bool { sheetOpen = so }
      pendingCount = SecurityGuards.clampInt(dict["pending"])
      workingCount = SecurityGuards.clampInt(dict["working"])
      hasAlert = (dict["hasAlert"] as? Bool) ?? false
      onOverlayStateChanged?(pendingCount, workingCount, hasAlert)

      let prev = currentUiMode
      currentUiMode = nextMode.isEmpty ? prev : nextMode
      if pendingExpandAfterLoad {
        pendingExpandAfterLoad = false
        if currentUiMode != "expanded" {
          showExpandedFocused()
          sendWebCommand("expand")
          return
        }
      }
      if currentUiMode == "expanded" {
        if prev != "expanded" || !panel.isVisible {
          showExpandedFocused()
        } else {
          applyPanelGeometry()
        }
      } else if currentUiMode == "pill" || currentUiMode == "drop" {
        if !mutedNudges || hasAlert || currentUiMode == "drop" {
          showFloatingNonActivating(breakthrough: currentUiMode == "drop")
        } else {
          glassView.isHidden = true
          panel.orderOut(nil)
        }
      } else {
        // Resting "bead" and "hidden" stay cleanly tucked in the single Menu Bar dot.
        hidePanel()
      }

    case "nudge":
      let prio = SecurityGuards.clampText(dict["priority"], maxLen: 8)
      let nudgeMode = SecurityGuards.clampText(dict["mode"], maxLen: 16)
      if (!mutedNudges || prio == "P0") && currentUiMode != "expanded" && nudgeMode == "pill" {
        if prio == "P0" { hasAlert = true }
        currentUiMode = "pill"
        showFloatingNonActivating(breakthrough: prio == "P0")
      }

    case "quietMode":
      if let enabled = dict["enabled"] as? Bool {
        setMuted(enabled)
        onQuietModeChanged?(enabled)
      }

    case "expand":
      let wasExpanded = currentUiMode == "expanded" && panel.isVisible
      currentUiMode = "expanded"
      if !wasExpanded { showExpandedFocused() }

    case "collapse":
      currentUiMode = "hidden"
      hidePanel()

    case "reconnect":
      guard case .webOverlay(let port) = mode else { return }
      let now = Date().timeIntervalSinceReferenceDate
      if now - lastReconnectAt < 2.0 { return }
      lastReconnectAt = now
      if currentUiMode == "expanded" { pendingExpandAfterLoad = true }
      webLoaded = false
      reconnectDelay = 1.0
      connectWebOverlay(port: port)

    case "openFull":
      currentUiMode = "hidden"
      hidePanel()
      onOpenMainWindow?()

    case "copy":
      if let text = dict["text"] as? String, text.utf8.count <= SecurityGuards.maxCopyBytes {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
      }

    default:
      break
    }
  }
}
