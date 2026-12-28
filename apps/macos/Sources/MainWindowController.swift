import AppKit
import Foundation
import WebKit

// Subclass intercepting Finder file drops so WKWebView never navigates away to `file://`.
final class DesktopWebView: WKWebView {
  var onDragHoverChanged: ((Bool) -> Void)?
  var onFilesDropped: (([DroppedItemMetadata]) -> Void)?
  private(set) var lastMouseDownEvent: NSEvent?

  override var mouseDownCanMoveWindow: Bool { false }

  override func mouseDown(with event: NSEvent) {
    lastMouseDownEvent = event
    super.mouseDown(with: event)
  }

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    if hasSupportedDragItems(sender) {
      onDragHoverChanged?(true)
      return .copy
    }
    return super.draggingEntered(sender)
  }

  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
    if hasSupportedDragItems(sender) {
      return .copy
    }
    return super.draggingUpdated(sender)
  }

  override func draggingExited(_ sender: NSDraggingInfo?) {
    onDragHoverChanged?(false)
    super.draggingExited(sender)
  }

  override func draggingEnded(_ sender: NSDraggingInfo) {
    onDragHoverChanged?(false)
    super.draggingEnded(sender)
  }

  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    defer { onDragHoverChanged?(false) }
    guard let items = extractDroppedItems(from: sender), !items.isEmpty else {
      return super.performDragOperation(sender)
    }
    onFilesDropped?(items)
    return true
  }

  private func hasSupportedDragItems(_ sender: NSDraggingInfo) -> Bool {
    sender.draggingPasteboard.canReadObject(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
  }

  private func extractDroppedItems(from sender: NSDraggingInfo) -> [DroppedItemMetadata]? {
    let pb = sender.draggingPasteboard
    guard let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
          !urls.isEmpty
    else { return nil }
    let imgExts: Set<String> = ["png", "jpg", "jpeg", "webp", "gif", "heic", "svg", "tiff", "bmp"]
    let fm = FileManager.default
    return urls.prefix(12).map { url in
      var isDir: ObjCBool = false
      let exists = fm.fileExists(atPath: url.path, isDirectory: &isDir)
      var size: Int64 = 0
      if exists && !isDir.boolValue,
         let attrs = try? fm.attributesOfItem(atPath: url.path),
         let num = attrs[.size] as? NSNumber
      {
        size = num.int64Value
      }
      let ext = url.pathExtension.lowercased()
      return DroppedItemMetadata(
        name: url.lastPathComponent,
        path: url.path,
        sizeBytes: size,
        ext: ext,
        isImage: imgExts.contains(ext),
        isDirectory: isDir.boolValue
      )
    }
  }
}

@MainActor
final class MainWindowController: NSObject,
  NSWindowDelegate,
  WKNavigationDelegate,
  WKUIDelegate,
  WKScriptMessageHandler
{
  let window: NSWindow
  private let rootView = NSView()
  private var webView: DesktopWebView!
  private let dropOverlay = NSView()
  private let dropLabel = NSTextField(labelWithString: "")
  private let toastCard = NSView()
  private let toastTitle = NSTextField(labelWithString: "")
  private let toastSub = NSTextField(labelWithString: "")
  private var toastRevealBtn: NSButton!
  private var toastCopyBtn: NSButton!
  private var toastDismissWorkItem: DispatchWorkItem?

  private var health: ConnectionHealth = .idle
  private var connectGeneration: Int = 0
  private var reconnectDelay: TimeInterval = 1.0
  private var reconnectTimer: DispatchWorkItem?
  private var autoHealWorkItem: DispatchWorkItem?
  private var lastReconnectAt: TimeInterval = 0
  private var isOfflinePlaceholderLoaded = false
  private var webReady = false
  private var receivedNativeBridgeBadge = false
  private var lastDroppedItem: DroppedItemMetadata?
  private var droppedFileWhitelist: Set<String> = []
  private var suppressResizeSave = false
  private var isShowingOpenPanel = false
  private var loggedTrafficLightGeometry = false
  private(set) var telemetry = DesktopTelemetry()

  var onToggleOverlay: (() -> Void)?
  var onOpenPrefs: (() -> Void)?
  var onStartBundledRequested: (() -> Void)?
  var onQuietModeFromWeb: ((Bool) -> Void)?
  var onTelemetryUpdated: ((DesktopTelemetry) -> Void)?
  var onHealthChanged: ((ConnectionHealth) -> Void)?
  var onNotifyRequest: ((String, String, Bool, String) -> Void)?
  var onWindowVisibilityChanged: ((Bool) -> Void)?
  var onReloadRequested: (() -> Void)?

  override init() {
    let defaultFrame = NSRect(x: 120, y: 100, width: 1340, height: 840)
    let savedFrame = DesktopPreferences.shared.loadWindowFrame() ?? defaultFrame
    window = NSWindow(
      contentRect: savedFrame,
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered,
      defer: false
    )
    super.init()
    configureWindow()
    configureWebView()
    configureDropUI()
    applyAppearancePreference()
    applyZoom(DesktopPreferences.shared.pageZoom)
    ensureFrameOnScreen()
  }

  private func configureWindow() {
    window.title = "Batolin"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.titlebarSeparatorStyle = .none
    window.isMovableByWindowBackground = false
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 960, height: 620)
    window.tabbingMode = .disallowed
    window.delegate = self
    window.collectionBehavior = [.fullScreenPrimary]
    rootView.wantsLayer = true
    window.contentView = rootView
    alignTrafficLights()
  }

  private func alignTrafficLights() {
    guard !window.styleMask.contains(.fullScreen) else { return }
    guard let closeBtn = window.standardWindowButton(.closeButton),
          let miniBtn = window.standardWindowButton(.miniaturizeButton),
          let zoomBtn = window.standardWindowButton(.zoomButton),
          let superview = closeBtn.superview
    else { return }
    let titlebarH = superview.bounds.height
    let btnH = closeBtn.frame.height
    guard titlebarH > 0, btnH > 0 else { return }
    // Align traffic-light centers with the 40pt desktop top bar (vertical center = 20pt from top),
    // clamped inside the native titlebar bounds so macOS never clips the circles.
    let targetCenterFromTop: CGFloat = 20.0
    let desiredY = titlebarH - targetCenterFromTop - (btnH / 2.0)
    let clampedY = max(0, min(titlebarH - btnH, round(desiredY)))
    let xs: [CGFloat] = [14, 34, 54]
    for (btn, x) in zip([closeBtn, miniBtn, zoomBtn], xs) {
      var f = btn.frame
      f.origin.x = x
      f.origin.y = clampedY
      btn.setFrameOrigin(f.origin)
    }
    if !loggedTrafficLightGeometry {
      loggedTrafficLightGeometry = true
      fputs("[Batolin] TitlebarH=\(Int(titlebarH))pt trafficLight=\(NSStringFromRect(closeBtn.frame))\n", stderr)
    }
  }

  func applyAppearancePreference() {
    if DesktopPreferences.shared.matchCanvasLight {
      window.appearance = NSAppearance(named: .aqua)
      window.backgroundColor = NSColor(calibratedRed: 0.969, green: 0.965, blue: 0.949, alpha: 1.0)
    } else {
      window.appearance = nil
      window.backgroundColor = .windowBackgroundColor
    }
  }

  private func ensureFrameOnScreen() {
    guard let screen = NSScreen.screens.first(where: { $0.visibleFrame.intersects(window.frame) }) ?? NSScreen.main else { return }
    let vf = screen.visibleFrame
    var f = window.frame
    if f.width > vf.width { f.size.width = vf.width - 20 }
    if f.height > vf.height { f.size.height = vf.height - 20 }
    if f.minX < vf.minX || f.maxX > vf.maxX { f.origin.x = vf.midX - f.width / 2 }
    if f.minY < vf.minY || f.maxY > vf.maxY { f.origin.y = vf.midY - f.height / 2 }
    suppressResizeSave = true
    window.setFrame(f, display: false)
    suppressResizeSave = false
  }

  // MARK: - WKWebView (`batolinDesktop` handler — distinct from `batolinOverlay`)

  private func configureWebView() {
    let ucc = WKUserContentController()
    ucc.add(self, name: "batolinDesktop")

    let surfaceBootScript = WKUserScript(
      source: "document.documentElement.dataset.batolinSurface = 'desktop';",
      injectionTime: .atDocumentStart,
      forMainFrameOnly: true
    )
    ucc.addUserScript(surfaceBootScript)

    let compatObserverScript = WKUserScript(
      source: Self.buildCompatUserScript(),
      injectionTime: .atDocumentEnd,
      forMainFrameOnly: true
    )
    ucc.addUserScript(compatObserverScript)

    let cfg = WKWebViewConfiguration()
    cfg.userContentController = ucc
    cfg.websiteDataStore = .default()
    cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")

    webView = DesktopWebView(frame: .zero, configuration: cfg)
    webView.translatesAutoresizingMaskIntoConstraints = false
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = false
    // Keep native magnification off so WebKit forwards trackpad pinch as DOM gesture* events
    // directly to canvas-camera.js and bindDrawerPinchGesture without zooming the page frame.
    webView.allowsMagnification = false
    if #available(macOS 13.3, *) {
      webView.isInspectable = true
    }

    webView.onDragHoverChanged = { [weak self] hovering in
      self?.dropOverlay.isHidden = !hovering
    }
    webView.onFilesDropped = { [weak self] items in
      self?.handleDroppedFiles(items)
    }

    rootView.addSubview(webView)
    // Full-bleed to y=0 so the warm dot/gradient canvas flows seamlessly behind the traffic lights.
    NSLayoutConstraint.activate([
      webView.leadingAnchor.constraint(equalTo: rootView.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: rootView.trailingAnchor),
      webView.topAnchor.constraint(equalTo: rootView.topAnchor),
      webView.bottomAnchor.constraint(equalTo: rootView.bottomAnchor),
    ])
  }

  // Zero inline-style mutations (100% CSP `style-src 'self'` compliant).
  // Provides command dispatch (`toggleQuiet`, `sync`) and a backwards-compatible fallback observer
  // when connected to an older local UI process that predates `host-bridge.js`.
  private static func buildCompatUserScript() -> String {
    """
    (() => {
      if (window.__batolinDesktop) return;
      const bridge = () => window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.batolinDesktop;
      const post = (payload) => {
        try { const b = bridge(); if (b) b.postMessage(payload); } catch (_) {}
      };
      const clamp = (s, n) => String(s || "").replace(/\\s+/g, " ").trim().slice(0, n || 120);
      const parseFirstInt = (s) => {
        const m = String(s || "").match(/\\d+/);
        return m ? Math.min(9999, parseInt(m[0], 10)) : 0;
      };

      let lastFallbackSig = "";
      function fallbackRead() {
        if (window.__batolinNativeBadgeDriven) return;
        if (!document.getElementById("status") && !document.querySelector("header.top")) return;
        const title = clamp(document.title || "batolin", 120);
        let pending = 0;
        let hasAlert = false;
        const alertMatch = title.match(/\\((\\d+)\\s+(alert|pending)\\)/i);
        if (alertMatch) {
          pending = Math.min(9999, parseInt(alertMatch[1], 10) || 0);
          hasAlert = /alert|🔴/i.test(title);
        }
        const fyEl = document.getElementById("for-you-pill");
        const forYouCount = (fyEl && !fyEl.hidden) ? parseFirstInt(fyEl.textContent) : 0;
        const lineEl = document.getElementById("line-picker-label");
        const lineName = lineEl ? clamp(lineEl.textContent, 60) : "";
        const statusEl = document.getElementById("status");
        const connText = statusEl ? clamp(statusEl.textContent, 80) : "";
        const connTone = statusEl ? clamp(statusEl.className, 40) : "";
        const quietEl = document.getElementById("quiet-toggle-btn");
        const quietMode = !!(quietEl && quietEl.getAttribute("aria-pressed") === "true");

        const payload = {
          type: "fallbackBadge",
          title,
          pending,
          working: 0,
          seatsCount: 0,
          forYouCount,
          hasAlert,
          quietMode,
          constellationOn: false,
          lineName,
          activeView: "now",
          connText,
          connTone,
        };
        const sig = JSON.stringify(payload);
        if (sig !== lastFallbackSig) {
          lastFallbackSig = sig;
          post(payload);
        }
      }

      window.__batolinDesktop = {
        onCommand(cmd) {
          if (cmd === "toggleQuiet") {
            const qb = document.getElementById("quiet-toggle-btn");
            if (qb) qb.click();
          } else if (cmd === "switchBoard") {
            const btn = document.querySelector('nav.views button[data-view="now"]');
            if (btn) btn.click();
          } else if (cmd === "switchOps") {
            const btn = document.querySelector('nav.views button[data-view="dev"]');
            if (btn) btn.click();
          } else if (cmd === "toggleBoardThreads") {
            const nowView = document.getElementById("view-now");
            if (nowView && nowView.hidden) {
              const boardBtn = document.querySelector('nav.views button[data-view="now"]');
              if (boardBtn) boardBtn.click();
            }
            const tBtn = document.getElementById("board-threads-btn");
            if (tBtn) tBtn.click();
          } else if (cmd === "sync") {
            lastFallbackSig = "";
            fallbackRead();
          }
        }
      };

      // Native frameless top-bar drag & double-click-to-zoom on empty space in the top 42px strip.
      document.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || e.clientY > 42) return;
        const target = e.target instanceof Element ? e.target : null;
        if (
          target &&
          target.closest(
            "button, a, input, select, textarea, [role='button'], [role='menuitem'], [role='option'], [role='dialog'], .top-left, .top-left-group, .views, .top-right, .triage-dock, .cmd-palette, .seat-drawer, .board-threads-drawer, .proposal-sheet, .seat-sheet, .ui-menu, .avatar-popover, .bg-popover, .history-popover, .notify-popover"
          )
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (e.detail >= 2) {
          post({ type: "windowAction", action: "zoomMain" });
        } else {
          post({ type: "windowAction", action: "startDrag" });
        }
      }, true);

      const start = () => {
        const mo = new MutationObserver(() => fallbackRead());
        mo.observe(document.documentElement, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["class", "hidden", "aria-pressed"],
        });
        fallbackRead();
        setInterval(fallbackRead, 1500);
      };
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start, { once: true });
      } else {
        start();
      }
    })();
    """
  }

  // MARK: - Native Drop Halo & File Metadata Toast Card

  private func configureDropUI() {
    dropOverlay.wantsLayer = true
    dropOverlay.layer?.backgroundColor = NSColor(calibratedRed: 0.008, green: 0.518, blue: 0.780, alpha: 0.12).cgColor
    dropOverlay.layer?.borderColor = NSColor(calibratedRed: 0.008, green: 0.518, blue: 0.780, alpha: 0.72).cgColor
    dropOverlay.layer?.borderWidth = 3
    dropOverlay.layer?.cornerRadius = 14
    dropOverlay.translatesAutoresizingMaskIntoConstraints = false
    dropOverlay.isHidden = true

    dropLabel.stringValue = L10n.tr(
      "Drop to inspect file metadata safely (read-only)",
      "松开以安全读取文件信息（只读，不跳离工作台）"
    )
    dropLabel.font = NSFont.systemFont(ofSize: 15, weight: .semibold)
    dropLabel.textColor = NSColor(calibratedRed: 0.006, green: 0.36, blue: 0.56, alpha: 1.0)
    dropLabel.alignment = .center
    dropLabel.translatesAutoresizingMaskIntoConstraints = false
    dropOverlay.addSubview(dropLabel)

    rootView.addSubview(dropOverlay)
    NSLayoutConstraint.activate([
      dropOverlay.leadingAnchor.constraint(equalTo: rootView.leadingAnchor, constant: 16),
      dropOverlay.trailingAnchor.constraint(equalTo: rootView.trailingAnchor, constant: -16),
      dropOverlay.topAnchor.constraint(equalTo: webView.topAnchor, constant: 16),
      dropOverlay.bottomAnchor.constraint(equalTo: rootView.bottomAnchor, constant: -16),
      dropLabel.centerXAnchor.constraint(equalTo: dropOverlay.centerXAnchor),
      dropLabel.centerYAnchor.constraint(equalTo: dropOverlay.centerYAnchor),
    ])

    toastCard.wantsLayer = true
    toastCard.layer?.backgroundColor = NSColor(calibratedRed: 0.99, green: 0.985, blue: 0.97, alpha: 0.96).cgColor
    toastCard.layer?.borderColor = NSColor(calibratedWhite: 0.1, alpha: 0.14).cgColor
    toastCard.layer?.borderWidth = 1
    toastCard.layer?.cornerRadius = 12
    toastCard.layer?.shadowColor = NSColor.black.cgColor
    toastCard.layer?.shadowOpacity = 0.14
    toastCard.layer?.shadowRadius = 12
    toastCard.layer?.shadowOffset = CGSize(width: 0, height: -4)
    toastCard.translatesAutoresizingMaskIntoConstraints = false
    toastCard.isHidden = true

    toastTitle.font = NSFont.systemFont(ofSize: 12.5, weight: .semibold)
    toastTitle.textColor = .labelColor
    toastTitle.lineBreakMode = .byTruncatingMiddle

    toastSub.font = NSFont.systemFont(ofSize: 11, weight: .regular)
    toastSub.textColor = .secondaryLabelColor

    toastRevealBtn = NSButton(
      title: L10n.tr("Reveal in Finder", "在 Finder 中显示"),
      target: self,
      action: #selector(handleToastReveal)
    )
    toastRevealBtn.bezelStyle = .rounded
    toastRevealBtn.controlSize = .small

    toastCopyBtn = NSButton(
      title: L10n.tr("Copy Name", "复制名称"),
      target: self,
      action: #selector(handleToastCopy)
    )
    toastCopyBtn.bezelStyle = .rounded
    toastCopyBtn.controlSize = .small

    let closeBtn = NSButton(
      image: NSImage(systemSymbolName: "xmark", accessibilityDescription: "Close")!,
      target: self,
      action: #selector(hideToastCard)
    )
    closeBtn.isBordered = false
    closeBtn.controlSize = .small

    let textStack = NSStackView(views: [toastTitle, toastSub])
    textStack.orientation = .vertical
    textStack.alignment = .leading
    textStack.spacing = 2

    let row = NSStackView(views: [textStack, toastRevealBtn, toastCopyBtn, closeBtn])
    row.orientation = .horizontal
    row.alignment = .centerY
    row.spacing = 10
    row.edgeInsets = NSEdgeInsets(top: 10, left: 14, bottom: 10, right: 12)
    row.translatesAutoresizingMaskIntoConstraints = false

    toastCard.addSubview(row)
    rootView.addSubview(toastCard)
    NSLayoutConstraint.activate([
      row.leadingAnchor.constraint(equalTo: toastCard.leadingAnchor),
      row.trailingAnchor.constraint(equalTo: toastCard.trailingAnchor),
      row.topAnchor.constraint(equalTo: toastCard.topAnchor),
      row.bottomAnchor.constraint(equalTo: toastCard.bottomAnchor),
      toastCard.centerXAnchor.constraint(equalTo: rootView.centerXAnchor),
      toastCard.bottomAnchor.constraint(equalTo: rootView.bottomAnchor, constant: -22),
      toastCard.widthAnchor.constraint(lessThanOrEqualToConstant: 560),
    ])
  }

  private func handleDroppedFiles(_ items: [DroppedItemMetadata]) {
    guard let first = items.first else { return }
    for item in items {
      droppedFileWhitelist.insert(item.path)
    }
    lastDroppedItem = first
    toastTitle.stringValue = items.count > 1
      ? L10n.tr("Dropped \(items.count) files: \(first.name)", "已接收 \(items.count) 个文件：\(first.name)")
      : L10n.tr("Dropped file: \(first.name)", "已接收文件：\(first.name)")
    toastSub.stringValue = "\(first.formattedSize) · \(L10n.tr("Read-only metadata", "只读元数据"))"
    toastRevealBtn.isHidden = false
    toastCopyBtn.isHidden = false
    showToastCard(autoHideAfter: 8.0)
  }

  func showNativeNotice(title: String, subtitle: String) {
    lastDroppedItem = nil
    toastTitle.stringValue = SecurityGuards.clampText(title, maxLen: 80)
    toastSub.stringValue = SecurityGuards.clampText(subtitle, maxLen: 140)
    toastRevealBtn.isHidden = true
    toastCopyBtn.isHidden = true
    showToastCard(autoHideAfter: 4.5)
  }

  private func showToastCard(autoHideAfter seconds: TimeInterval) {
    toastDismissWorkItem?.cancel()
    toastCard.isHidden = false
    let work = DispatchWorkItem { [weak self] in
      self?.toastCard.isHidden = true
    }
    toastDismissWorkItem = work
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
  }

  @objc private func hideToastCard() {
    toastDismissWorkItem?.cancel()
    toastCard.isHidden = true
  }

  @objc private func handleToastReveal() {
    guard let item = lastDroppedItem, droppedFileWhitelist.contains(item.path) else { return }
    let url = URL(fileURLWithPath: item.path)
    if FileManager.default.fileExists(atPath: url.path) {
      NSWorkspace.shared.activateFileViewerSelecting([url])
    }
  }

  @objc private func handleToastCopy() {
    guard let item = lastDroppedItem else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(item.name, forType: .string)
    showNativeNotice(title: L10n.tr("Copied filename", "已复制文件名"), subtitle: item.name)
  }

  // MARK: - Window Show / Hide / Close-to-Menu-Bar

  func showWindow() {
    NSApp.activate(ignoringOtherApps: true)
    window.makeKeyAndOrderFront(nil)
    alignTrafficLights()
    onWindowVisibilityChanged?(true)
  }

  func hideWindow() {
    DesktopPreferences.shared.saveWindowFrame(window.frame)
    window.orderOut(nil)
    onWindowVisibilityChanged?(false)
  }

  func toggleWindow() {
    if window.isVisible && window.isKeyWindow && NSApp.isActive {
      hideWindow()
    } else {
      showWindow()
    }
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    hideWindow()
    return false
  }

  func windowDidResize(_ notification: Notification) {
    alignTrafficLights()
    if !suppressResizeSave {
      DesktopPreferences.shared.saveWindowFrame(window.frame)
    }
  }

  func windowDidEndLiveResize(_ notification: Notification) {
    alignTrafficLights()
  }

  func windowDidMove(_ notification: Notification) {
    if !suppressResizeSave {
      DesktopPreferences.shared.saveWindowFrame(window.frame)
    }
  }

  func windowDidBecomeKey(_ notification: Notification) {
    alignTrafficLights()
    onWindowVisibilityChanged?(true)
  }

  func windowWillEnterFullScreen(_ notification: Notification) {
    syncFullscreenDataset(true)
  }

  func windowDidEnterFullScreen(_ notification: Notification) {
    syncFullscreenDataset(true)
  }

  func windowWillExitFullScreen(_ notification: Notification) {
    syncFullscreenDataset(false)
  }

  func windowDidExitFullScreen(_ notification: Notification) {
    syncFullscreenDataset(false)
    alignTrafficLights()
  }

  private func syncFullscreenDataset(_ isFull: Bool) {
    guard webReady && !isOfflinePlaceholderLoaded else { return }
    let val = isFull ? "1" : "0"
    webView.evaluateJavaScript("document.documentElement.dataset.batolinFullscreen = '\(val)';", completionHandler: nil)
  }

  // MARK: - Session Connection

  func connectToLauncherPort(_ port: Int) {
    cancelPendingReconnect()
    connectGeneration += 1
    let gen = connectGeneration
    reconnectDelay = 1.0
    webReady = false
    receivedNativeBridgeBadge = false
    setHealth(.connecting)
    loadOfflinePlaceholder(
      title: L10n.tr("Opening Batolin workspace…", "正在打开本机 Batolin 工作台…"),
      subtitle: L10n.tr("Synchronizing local seats, lines, and pending items.", "正在同步本机席位、线程与待处理事项。"),
      isConnecting: true
    )
    fetchDirectUrlAndLoad(port: port, generation: gen)
  }

  func connectToDirectURL(_ url: URL, allowDirectUrlProbe: Bool = false) {
    cancelPendingReconnect()
    connectGeneration += 1
    let gen = connectGeneration
    reconnectDelay = 1.0
    webReady = false
    receivedNativeBridgeBadge = false
    setHealth(.connecting)

    if allowDirectUrlProbe,
       (url.fragment == nil || !(url.fragment?.contains("token=") ?? false)),
       let port = url.port,
       url.path == "/" || url.path.isEmpty
    {
      fetchDirectUrlAndLoad(port: port, generation: gen, fallbackURL: url)
      return
    }

    isOfflinePlaceholderLoaded = false
    var req = URLRequest(url: url)
    req.cachePolicy = .reloadIgnoringLocalCacheData
    webView.load(req)
  }

  func showBundledRuntimeStarting() {
    cancelPendingReconnect()
    connectGeneration += 1
    webReady = false
    receivedNativeBridgeBadge = false
    setHealth(.connecting)
    loadOfflinePlaceholder(
      title: L10n.tr("Starting Batolin runtime…", "正在启动内置 Batolin 运行时…"),
      subtitle: L10n.tr(
        "Launching self-contained Node 24 + batolin ui inside Batolin.app.",
        "正在拉起内置于 Batolin.app 的自包含运行时，退出应用时自动回收。"
      ),
      isConnecting: true
    )
  }

  func showConnectionError(title: String, detail: String) {
    cancelPendingReconnect()
    webReady = false
    setHealth(.offline)
    loadOfflinePlaceholder(
      title: title,
      subtitle: L10n.tr(
        "Batolin remains resident in your menu bar. Reconnect or switch mode in Preferences.",
        "桌面端保持菜单栏常驻。你可以点击重连，或拉起内置运行时。"
      ),
      detail: detail,
      isConnecting: false
    )
  }

  private func fetchDirectUrlAndLoad(port: Int, generation: Int, fallbackURL: URL? = nil) {
    guard let endpoint = URL(string: "http://127.0.0.1:\(port)/direct-url") else { return }
    var req = URLRequest(url: endpoint)
    req.cachePolicy = .reloadIgnoringLocalCacheData
    req.timeoutInterval = 3.5

    URLSession.shared.dataTask(with: req) { [weak self] data, response, err in
      let httpCode = (response as? HTTPURLResponse)?.statusCode ?? 0
      if err == nil, httpCode == 200,
         let data,
         let raw = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
         let targetURL = URL(string: raw),
         SecurityGuards.isLoopbackURL(targetURL)
      {
        DispatchQueue.main.async {
          guard let self, self.connectGeneration == generation else { return }
          self.reconnectDelay = 1.0
          self.isOfflinePlaceholderLoaded = false
          var webReq = URLRequest(url: targetURL)
          webReq.cachePolicy = .reloadIgnoringLocalCacheData
          self.webView.load(webReq)
        }
        return
      }

      DispatchQueue.main.async {
        guard let self, self.connectGeneration == generation else { return }
        if let fallbackURL, httpCode == 404 {
          self.isOfflinePlaceholderLoaded = false
          self.webView.load(URLRequest(url: fallbackURL))
          return
        }
        let delay = self.reconnectDelay
        self.reconnectDelay = min(10.0, self.reconnectDelay * 1.8)
        let reason = err?.localizedDescription ?? "HTTP \(httpCode)"
        self.setHealth(.offline)
        self.loadOfflinePlaceholder(
          title: L10n.tr("Local workbench not responding", "本机工作台暂未响应"),
          subtitle: L10n.tr(
            "Retrying automatically, or start the bundled Batolin runtime below.",
            "正在自动重连，也可直接启动内置 Batolin 运行时。"
          ),
          detail: reason,
          isConnecting: false,
          retryInSeconds: Int(round(delay))
        )
        let work = DispatchWorkItem { [weak self] in
          guard let self, self.connectGeneration == generation else { return }
          self.setHealth(.reconnecting)
          self.fetchDirectUrlAndLoad(port: port, generation: generation)
        }
        self.reconnectTimer = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
      }
    }.resume()
  }

  private func loadOfflinePlaceholder(
    title: String,
    subtitle: String,
    detail: String = "",
    isConnecting: Bool,
    retryInSeconds: Int? = nil
  ) {
    isOfflinePlaceholderLoaded = true
    let html = OfflinePageHTML.render(
      title: title,
      subtitle: subtitle,
      statusLabel: "Batolin",
      detail: detail,
      isConnecting: isConnecting,
      retryInSeconds: retryInSeconds
    )
    webView.loadHTMLString(html, baseURL: nil)
  }

  private func cancelPendingReconnect() {
    reconnectTimer?.cancel()
    reconnectTimer = nil
    autoHealWorkItem?.cancel()
    autoHealWorkItem = nil
  }

  private func setHealth(_ next: ConnectionHealth) {
    if health == next { return }
    health = next
    onHealthChanged?(next)
  }

  // MARK: - In-App Commands & Zoom

  func sendWebCommand(_ cmd: String) {
    guard webReady && !isOfflinePlaceholderLoaded else { return }
    guard let literal = SecurityGuards.jsonLiteral([cmd]) else { return }
    let js = "window.__batolinDesktop && window.__batolinDesktop.onCommand(\(literal)[0]);"
    webView.evaluateJavaScript(js, completionHandler: nil)
  }

  func applyZoom(_ zoom: CGFloat) {
    let clamped = min(2.5, max(0.5, zoom))
    DesktopPreferences.shared.pageZoom = clamped
    webView.pageZoom = clamped
  }

  func zoomIn() { applyZoom(webView.pageZoom + 0.1) }
  func zoomOut() { applyZoom(webView.pageZoom - 0.1) }
  func zoomReset() { applyZoom(1.0) }

  // MARK: - WKNavigationDelegate & WKUIDelegate

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }
    let scheme = url.scheme?.lowercased() ?? ""
    if scheme == "about" || scheme == "data" {
      decisionHandler(.allow)
      return
    }
    if scheme == "http" || scheme == "https" {
      if SecurityGuards.isLoopbackURL(url) {
        decisionHandler(.allow)
        return
      }
      if navigationAction.navigationType == .linkActivated && SecurityGuards.isSafeExternalURL(url) {
        NSWorkspace.shared.open(url)
      }
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.cancel)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if isOfflinePlaceholderLoaded {
      webReady = false
      return
    }
    webReady = true
    reconnectDelay = 1.0
    setHealth(.live)
    syncFullscreenDataset(window.styleMask.contains(.fullScreen))
    sendWebCommand("sync")
    fputs("[Batolin] MainWindow didFinish: \(webView.url?.host ?? ""):\(webView.url?.port ?? 0)\n", stderr)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if isOfflinePlaceholderLoaded { return }
    let nsErr = error as NSError
    if nsErr.code == NSURLErrorCancelled { return }
    setHealth(.offline)
    loadOfflinePlaceholder(
      title: L10n.tr("Failed to load workspace", "工作台页面加载失败"),
      subtitle: L10n.tr("Could not connect to local Batolin UI process.", "无法建立与本机 Batolin 服务的连接。"),
      detail: error.localizedDescription,
      isConnecting: false
    )
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webReady = false
    setHealth(.reconnecting)
    onReloadRequested?()
  }

  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = navigationAction.request.url, SecurityGuards.isSafeExternalURL(url) {
      NSWorkspace.shared.open(url)
    }
    return nil
  }

  func webView(
    _ webView: WKWebView,
    runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping ([URL]?) -> Void
  ) {
    isShowingOpenPanel = true
    let panel = NSOpenPanel()
    panel.canChooseFiles = true
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.beginSheetModal(for: window) { [weak self] resp in
      self?.isShowingOpenPanel = false
      completionHandler(resp == .OK ? panel.urls : nil)
    }
  }

  // MARK: - Whitelisted JS -> Native Bridge (`batolinDesktop`)

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame,
          let body = message.body as? [String: Any],
          let type = body["type"] as? String
    else { return }

    if type == "offlineAction" {
      guard isOfflinePlaceholderLoaded,
            message.frameInfo.securityOrigin.host.isEmpty,
            let action = body["action"] as? String
      else { return }
      switch action {
      case "retry": onReloadRequested?()
      case "startBundled": onStartBundledRequested?()
      case "openPrefs": onOpenPrefs?()
      default: break
      }
      return
    }

    guard SecurityGuards.validateOriginHost(message.frameInfo.securityOrigin.host) else {
      return
    }

    switch type {
    case "badge":
      // Authoritative structured push from `host-bridge.js`
      if !receivedNativeBridgeBadge {
        receivedNativeBridgeBadge = true
        webView.evaluateJavaScript("window.__batolinNativeBadgeDriven = true;", completionHandler: nil)
      }
      applyTelemetryPayload(body)

    case "fallbackBadge":
      guard !receivedNativeBridgeBadge else { return }
      applyTelemetryPayload(body)

    case "quietMode":
      if let enabled = body["enabled"] as? Bool {
        onQuietModeFromWeb?(enabled)
      }

    case "notify":
      let title = SecurityGuards.clampText(body["title"], maxLen: 80)
      let msg = SecurityGuards.clampText(body["body"], maxLen: 200)
      let urgent = (body["urgent"] as? Bool) ?? false
      let key = SecurityGuards.clampText(body["key"], maxLen: 120)
      if !title.isEmpty {
        onNotifyRequest?(title, msg, urgent, key.isEmpty ? "js:\(title)" : key)
      }

    case "reconnect":
      let now = Date().timeIntervalSinceReferenceDate
      guard now - lastReconnectAt >= 2.0 else { return }
      lastReconnectAt = now
      onReloadRequested?()

    case "windowAction":
      let action = SecurityGuards.clampText(body["action"], maxLen: 32)
      switch action {
      case "startDrag":
        if (NSEvent.pressedMouseButtons & 1) != 0,
           let downEv = webView.lastMouseDownEvent,
           abs(ProcessInfo.processInfo.systemUptime - downEv.timestamp) < 0.35
        {
          window.performDrag(with: downEv)
        }
      case "zoomMain":
        window.performZoom(nil)
      case "focusMain": showWindow()
      case "hideMain": hideWindow()
      case "toggleOverlay": onToggleOverlay?()
      case "openPrefs": onOpenPrefs?()
      case "openExternal":
        if let raw = body["url"] as? String,
           let url = URL(string: raw),
           SecurityGuards.isSafeExternalURL(url)
        {
          NSWorkspace.shared.open(url)
        }
      default: break
      }

    case "copy":
      if let text = body["text"] as? String, text.utf8.count <= SecurityGuards.maxCopyBytes {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
      }

    case "revealFile":
      if let path = body["path"] as? String,
         droppedFileWhitelist.contains(path),
         FileManager.default.fileExists(atPath: path)
      {
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
      }

    default:
      break
    }
  }

  private func applyTelemetryPayload(_ body: [String: Any]) {
    var next = telemetry
    next.title = SecurityGuards.clampText(body["title"], maxLen: 120)
    next.pending = SecurityGuards.clampInt(body["pending"])
    next.working = SecurityGuards.clampInt(body["working"])
    next.seatsCount = SecurityGuards.clampInt(body["seatsCount"])
    next.forYouCount = SecurityGuards.clampInt(body["forYouCount"])
    next.hasAlert = (body["hasAlert"] as? Bool) ?? false
    next.quietMode = (body["quietMode"] as? Bool) ?? false
    next.constellationOn = (body["constellationOn"] as? Bool) ?? false
    next.lineName = SecurityGuards.clampText(body["lineName"], maxLen: 80)
    next.activeView = SecurityGuards.clampText(body["activeView"], maxLen: 24)
    next.connText = SecurityGuards.clampText(body["connText"], maxLen: 80)
    next.connTone = SecurityGuards.clampText(body["connTone"], maxLen: 40)

    let prev = telemetry
    telemetry = next

    if next.connTone.contains("off") || next.connTone.contains("err") {
      setHealth(.offline)
      scheduleAutoHealReconnect()
    } else if !next.connText.isEmpty {
      autoHealWorkItem?.cancel()
      autoHealWorkItem = nil
      setHealth(.live)
    }

    if !receivedNativeBridgeBadge && next.pending > prev.pending && !NSApp.isActive {
      let urgent = next.hasAlert
      if !next.quietMode || urgent {
        let title = urgent
          ? L10n.tr("Batolin alert (\(next.pending))", "Batolin 发现告警（\(next.pending)）")
          : L10n.tr("Batolin needs attention (\(next.pending))", "Batolin 有新的待处理项（\(next.pending)）")
        let bodyText = next.lineName.isEmpty
          ? L10n.tr("Press ⌥B or ⌘⇧B to review.", "按 ⌥B 或 ⌘⇧B 查看处理。")
          : "Line: \(next.lineName)"
        onNotifyRequest?(title, bodyText, urgent, "pending:\(next.pending):\(urgent)")
      }
    }

    onTelemetryUpdated?(next)
  }

  private func scheduleAutoHealReconnect() {
    guard autoHealWorkItem == nil, !isOfflinePlaceholderLoaded else { return }
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.autoHealWorkItem = nil
      if self.health == .offline {
        self.onReloadRequested?()
      }
    }
    autoHealWorkItem = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.0, execute: work)
  }
}
