import AppKit
import BatolinDesktopCore
import Foundation
import WebKit

// Minimal WKWebView subclass refusing Finder file drops so dropping a file never navigates to `file://`.
final class DesktopWebView: WKWebView {
  private(set) var lastMouseDownEvent: NSEvent?

  override var mouseDownCanMoveWindow: Bool { false }

  override func mouseDown(with event: NSEvent) {
    lastMouseDownEvent = event
    super.mouseDown(with: event)
  }

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { [] }
  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { [] }
  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool { false }
}

@MainActor
final class MainWindowController: NSObject,
  NSWindowDelegate,
  WKNavigationDelegate,
  WKUIDelegate,
  WKScriptMessageHandler
{
  let window: NSWindow
  let dataDirectory: DataDirectoryResolution

  private let rootView = NSView()
  private let dataDirBanner = NSView()
  private let dataDirLabel = NSTextField(labelWithString: "")
  private var webView: DesktopWebView!
  private let noticeCard = NSView()
  private let noticeTitle = NSTextField(labelWithString: "")
  private let noticeSub = NSTextField(labelWithString: "")
  private var noticeDismissWorkItem: DispatchWorkItem?

  private var health: ConnectionHealth = .idle
  private var activeSessionPolicy: SessionOriginPolicy?
  private var isOfflinePlaceholderLoaded = false
  private var webReady = false
  private var receivedNativeBridgeBadge = false
  private var suppressResizeSave = false
  private var isShowingOpenPanel = false
  private(set) var badgeState = DesktopBadgeState()

  var onQuietModeFromWeb: ((Bool) -> Void)?
  var onBadgeUpdated: ((DesktopBadgeState) -> Void)?
  var onHealthChanged: ((ConnectionHealth) -> Void)?
  var onNotifyRequest: ((SanitizedNotification) -> Void)?
  var onRestartRequested: (() -> Void)?

  init(dataDirectory: DataDirectoryResolution) {
    self.dataDirectory = dataDirectory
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
    configureDataDirBannerIfNeeded()
    configureWebView()
    configureNoticeCard()
    applyZoom(DesktopPreferences.shared.pageZoom)
    ensureFrameOnScreen()
  }

  private func configureWindow() {
    window.title = dataDirectory.isNonDefault
      ? "Batolin — \(dataDirectory.path)"
      : "Batolin"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.titlebarSeparatorStyle = .none
    window.isMovableByWindowBackground = false
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 960, height: 620)
    window.tabbingMode = .disallowed
    window.delegate = self
    window.collectionBehavior = [.fullScreenPrimary]
    window.appearance = NSAppearance(named: .aqua)
    window.backgroundColor = NSColor(calibratedRed: 0.969, green: 0.965, blue: 0.949, alpha: 1.0)
    rootView.wantsLayer = true
    window.contentView = rootView
    alignTrafficLights()
  }

  /// Spec 4.13: Whenever the data directory is not `~/.batolin`, display its path persistently in
  /// the window at all times so the person never types a passphrase into an unexpected directory.
  private func configureDataDirBannerIfNeeded() {
    guard dataDirectory.isNonDefault else { return }
    dataDirBanner.wantsLayer = true
    dataDirBanner.layer?.backgroundColor = NSColor(calibratedRed: 0.965, green: 0.918, blue: 0.788, alpha: 1.0).cgColor
    dataDirBanner.translatesAutoresizingMaskIntoConstraints = false

    let border = NSView()
    border.wantsLayer = true
    border.layer?.backgroundColor = NSColor(calibratedRed: 0.76, green: 0.54, blue: 0.08, alpha: 0.32).cgColor
    border.translatesAutoresizingMaskIntoConstraints = false

    dataDirLabel.stringValue = dataDirectory.bannerDisplayText
    dataDirLabel.font = NSFont.monospacedSystemFont(ofSize: 11.5, weight: .medium)
    dataDirLabel.textColor = NSColor(calibratedRed: 0.34, green: 0.22, blue: 0.02, alpha: 1.0)
    dataDirLabel.lineBreakMode = .byTruncatingMiddle
    dataDirLabel.translatesAutoresizingMaskIntoConstraints = false

    dataDirBanner.addSubview(dataDirLabel)
    dataDirBanner.addSubview(border)
    rootView.addSubview(dataDirBanner)

    NSLayoutConstraint.activate([
      dataDirBanner.leadingAnchor.constraint(equalTo: rootView.leadingAnchor),
      dataDirBanner.trailingAnchor.constraint(equalTo: rootView.trailingAnchor),
      dataDirBanner.topAnchor.constraint(equalTo: rootView.topAnchor),
      dataDirBanner.heightAnchor.constraint(equalToConstant: 32),

      dataDirLabel.leadingAnchor.constraint(equalTo: dataDirBanner.leadingAnchor, constant: 84),
      dataDirLabel.trailingAnchor.constraint(lessThanOrEqualTo: dataDirBanner.trailingAnchor, constant: -16),
      dataDirLabel.centerYAnchor.constraint(equalTo: dataDirBanner.centerYAnchor),

      border.leadingAnchor.constraint(equalTo: dataDirBanner.leadingAnchor),
      border.trailingAnchor.constraint(equalTo: dataDirBanner.trailingAnchor),
      border.bottomAnchor.constraint(equalTo: dataDirBanner.bottomAnchor),
      border.heightAnchor.constraint(equalToConstant: 1),
    ])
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
    let targetCenterFromTop: CGFloat = dataDirectory.isNonDefault ? 16.0 : 20.0
    let desiredY = titlebarH - targetCenterFromTop - (btnH / 2.0)
    let clampedY = max(0, min(titlebarH - btnH, round(desiredY)))
    let xs: [CGFloat] = [14, 34, 54]
    for (btn, x) in zip([closeBtn, miniBtn, zoomBtn], xs) {
      var f = btn.frame
      f.origin.x = x
      f.origin.y = clampedY
      btn.setFrameOrigin(f.origin)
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

  // MARK: - WKWebView (`batolinDesktop`, non-persistent store, Release Web Inspector off)

  private func configureWebView() {
    let profile = DesktopWebViewSecurityProfile.current
    let ucc = WKUserContentController()
    ucc.add(self, name: "batolinDesktop")

    let surfaceBootScript = WKUserScript(
      source: "document.documentElement.dataset.batolinSurface = 'desktop';",
      injectionTime: .atDocumentStart,
      forMainFrameOnly: true
    )
    ucc.addUserScript(surfaceBootScript)

    let compatScript = WKUserScript(
      source: Self.buildCompatUserScript(hasTopBanner: dataDirectory.isNonDefault),
      injectionTime: .atDocumentEnd,
      forMainFrameOnly: true
    )
    ucc.addUserScript(compatScript)

    let cfg = WKWebViewConfiguration()
    cfg.userContentController = ucc
    cfg.websiteDataStore = profile.usesNonPersistentDataStore ? .nonPersistent() : .default()
    cfg.preferences.setValue(profile.developerExtrasEnabled, forKey: "developerExtrasEnabled")

    webView = DesktopWebView(frame: .zero, configuration: cfg)
    webView.translatesAutoresizingMaskIntoConstraints = false
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = false
    webView.allowsMagnification = profile.allowsMagnification
    if #available(macOS 13.3, *) {
      webView.isInspectable = profile.webInspectorEnabled
    }

    rootView.addSubview(webView)
    let topAnchor = dataDirectory.isNonDefault ? dataDirBanner.bottomAnchor : rootView.topAnchor
    NSLayoutConstraint.activate([
      webView.leadingAnchor.constraint(equalTo: rootView.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: rootView.trailingAnchor),
      webView.topAnchor.constraint(equalTo: topAnchor),
      webView.bottomAnchor.constraint(equalTo: rootView.bottomAnchor),
    ])
  }

  // Strictly emits only numbers, booleans, and fixed words matching DesktopBridgeParser (0060).
  private static func buildCompatUserScript(hasTopBanner: Bool) -> String {
    let dragGuard = hasTopBanner ? "if (true) return;" : "if (e.button !== 0 || e.clientY > 42) return;"
    return """
    (() => {
      if (window.__batolinDesktop) return;
      const bridge = () => window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.batolinDesktop;
      const post = (payload) => {
        try { const b = bridge(); if (b) b.postMessage(payload); } catch (_) {}
      };

      let lastFallbackSig = "";
      let mo = null;
      let pollId = 0;
      function stopFallbackPolling() {
        if (mo) {
          mo.disconnect();
          mo = null;
        }
        if (pollId) {
          clearInterval(pollId);
          pollId = 0;
        }
      }
      function fallbackRead() {
        if (window.__batolinNativeBadgeDriven) {
          stopFallbackPolling();
          return;
        }
        if (!document.getElementById("status") && !document.querySelector("header.top")) return;
        const title = String(document.title || "");
        let pending = 0;
        let hasAlert = false;
        const alertMatch = title.match(/\\((\\d+)\\s+(alert|pending)\\)/i);
        if (alertMatch) {
          pending = Math.min(9999, parseInt(alertMatch[1], 10) || 0);
          hasAlert = /alert|🔴/i.test(title);
        }
        const statusEl = document.getElementById("status");
        const statusClass = statusEl ? String(statusEl.className || "") : "";
        const offline = statusClass.includes("off") || statusClass.includes("err");
        const quietEl = document.getElementById("quiet-toggle-btn");
        const quietMode = !!(quietEl && quietEl.getAttribute("aria-pressed") === "true");

        const payload = {
          type: "badge",
          pending,
          working: 0,
          hasAlert,
          offline,
          quietMode,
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
          } else if (cmd === "sync") {
            lastFallbackSig = "";
            fallbackRead();
          }
        }
      };

      document.addEventListener("pointerdown", (e) => {
        \(dragGuard)
        const target = e.target instanceof Element ? e.target : null;
        if (
          target &&
          target.closest(
            "button, a, input, select, textarea, [role='button'], [role='menuitem'], [role='option'], [role='dialog'], .top-left, .top-left-group, .views, .top-right, .triage-dock, .cmd-palette, .seat-drawer, .board-threads-drawer, .proposal-sheet, .seat-sheet, .ui-menu, .avatar-popover, .bg-popover, .history-popover, .notify-popover, .hours-popover, .canvas-view-popover"
          )
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        post({ type: "windowAction", action: "startDrag" });
      }, true);

      const start = () => {
        if (window.__batolinNativeBadgeDriven) return;
        mo = new MutationObserver(() => fallbackRead());
        mo.observe(document.documentElement, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["class", "hidden", "aria-pressed"],
        });
        fallbackRead();
        if (!window.__batolinNativeBadgeDriven) {
          pollId = setInterval(fallbackRead, 1500);
        }
      };
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start, { once: true });
      } else {
        start();
      }
    })();
    """
  }

  // MARK: - In-Window Fallback Notice Card (Lock-screen-safe copy only)

  private func configureNoticeCard() {
    noticeCard.wantsLayer = true
    noticeCard.layer?.backgroundColor = NSColor(calibratedRed: 0.99, green: 0.985, blue: 0.97, alpha: 0.96).cgColor
    noticeCard.layer?.borderColor = NSColor(calibratedWhite: 0.1, alpha: 0.14).cgColor
    noticeCard.layer?.borderWidth = 1
    noticeCard.layer?.cornerRadius = 12
    noticeCard.layer?.shadowColor = NSColor.black.cgColor
    noticeCard.layer?.shadowOpacity = 0.14
    noticeCard.layer?.shadowRadius = 12
    noticeCard.layer?.shadowOffset = CGSize(width: 0, height: -4)
    noticeCard.translatesAutoresizingMaskIntoConstraints = false
    noticeCard.isHidden = true

    noticeTitle.font = NSFont.systemFont(ofSize: 12.5, weight: .semibold)
    noticeTitle.textColor = .labelColor
    noticeSub.font = NSFont.systemFont(ofSize: 11.5, weight: .regular)
    noticeSub.textColor = .secondaryLabelColor

    let closeBtn = NSButton(
      image: NSImage(systemSymbolName: "xmark", accessibilityDescription: "Close")!,
      target: self,
      action: #selector(hideNoticeCard)
    )
    closeBtn.isBordered = false
    closeBtn.controlSize = .small

    let textStack = NSStackView(views: [noticeTitle, noticeSub])
    textStack.orientation = .vertical
    textStack.alignment = .leading
    textStack.spacing = 2

    let row = NSStackView(views: [textStack, closeBtn])
    row.orientation = .horizontal
    row.alignment = .centerY
    row.spacing = 12
    row.edgeInsets = NSEdgeInsets(top: 10, left: 14, bottom: 10, right: 12)
    row.translatesAutoresizingMaskIntoConstraints = false

    noticeCard.addSubview(row)
    rootView.addSubview(noticeCard)
    NSLayoutConstraint.activate([
      row.leadingAnchor.constraint(equalTo: noticeCard.leadingAnchor),
      row.trailingAnchor.constraint(equalTo: noticeCard.trailingAnchor),
      row.topAnchor.constraint(equalTo: noticeCard.topAnchor),
      row.bottomAnchor.constraint(equalTo: noticeCard.bottomAnchor),
      noticeCard.centerXAnchor.constraint(equalTo: rootView.centerXAnchor),
      noticeCard.bottomAnchor.constraint(equalTo: rootView.bottomAnchor, constant: -22),
      noticeCard.widthAnchor.constraint(lessThanOrEqualToConstant: 520),
    ])
  }

  func showNativeNotice(title: String, subtitle: String) {
    noticeTitle.stringValue = title
    noticeSub.stringValue = subtitle
    noticeDismissWorkItem?.cancel()
    noticeCard.isHidden = false
    let work = DispatchWorkItem { [weak self] in
      self?.noticeCard.isHidden = true
    }
    noticeDismissWorkItem = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 4.5, execute: work)
  }

  @objc private func hideNoticeCard() {
    noticeDismissWorkItem?.cancel()
    noticeCard.isHidden = true
  }

  // MARK: - Window Show / Hide / Close-to-Menu-Bar

  func showWindow() {
    NSApp.activate(ignoringOtherApps: true)
    window.makeKeyAndOrderFront(nil)
    alignTrafficLights()
    syncWebOcclusionState(forceOccluded: false)
  }

  func hideWindow() {
    DesktopPreferences.shared.saveWindowFrame(window.frame)
    window.orderOut(nil)
    syncWebOcclusionState(forceOccluded: true)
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
    syncWebOcclusionState()
  }

  func windowDidMiniaturize(_ notification: Notification) {
    syncWebOcclusionState(forceOccluded: true)
  }

  func windowDidDeminiaturize(_ notification: Notification) {
    syncWebOcclusionState(forceOccluded: false)
  }

  func windowDidChangeOcclusionState(_ notification: Notification) {
    syncWebOcclusionState()
  }

  func syncWebOcclusionState(forceOccluded: Bool? = nil) {
    guard webReady && !isOfflinePlaceholderLoaded else { return }
    let occluded: Bool
    if let forced = forceOccluded {
      occluded = forced
    } else if !window.isVisible || window.isMiniaturized || NSApp.isHidden {
      occluded = true
    } else {
      occluded = !window.occlusionState.contains(.visible)
    }
    let val = occluded ? "1" : "0"
    let js = """
    (() => {
      if (document.documentElement.dataset.batolinOccluded !== '\(val)') {
        document.documentElement.dataset.batolinOccluded = '\(val)';
        window.dispatchEvent(new Event('batolin:visibility'));
      }
    })();
    """
    webView.evaluateJavaScript(js, completionHandler: nil)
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

  // MARK: - Session Connection (Strictly locked to our launched `batolin ui --app` port + prefix)

  func connectToLaunchedSession(url: URL, policy: SessionOriginPolicy) {
    guard policy.allowsNavigation(to: url) else {
      showConnectionError(
        title: L10n.tr("Refused untrusted UI address", "已拒绝不可信的本机界面地址"),
        detail: AppUiHandshakeError.invalidLaunchURL.userMessage()
      )
      return
    }
    activeSessionPolicy = policy
    webReady = false
    receivedNativeBridgeBadge = false
    isOfflinePlaceholderLoaded = false
    setHealth(.connecting)
    var req = URLRequest(url: url)
    req.cachePolicy = .reloadIgnoringLocalCacheData
    webView.load(req)
  }

  func showRuntimeStarting(binaryPath: String) {
    activeSessionPolicy = nil
    webReady = false
    receivedNativeBridgeBadge = false
    setHealth(.connecting)
    loadPlaceholderHTML(
      OfflinePageHTML.render(
        title: L10n.tr("Starting local Batolin UI…", "正在启动本机 Batolin 界面…"),
        subtitle: L10n.tr(
          "Running `batolin ui --app` and locking this window to its one-time session.",
          "正在运行 `batolin ui --app`，并将窗口锁定到本次一次性会话端口与前缀。"
        ),
        statusLabel: "Batolin",
        detail: binaryPath,
        isConnecting: true
      )
    )
  }

  func showNotInstalledGuide() {
    activeSessionPolicy = nil
    webReady = false
    receivedNativeBridgeBadge = false
    setHealth(.notInstalled)
    loadPlaceholderHTML(OfflinePageHTML.renderNotInstalled(dataDirectory: dataDirectory))
  }

  func showContractMismatch(_ error: AppUiHandshakeError) {
    activeSessionPolicy = nil
    webReady = false
    receivedNativeBridgeBadge = false
    setHealth(.contractMismatch)
    loadPlaceholderHTML(OfflinePageHTML.renderContractMismatch(error: error))
  }

  func showConnectionError(title: String, detail: String) {
    activeSessionPolicy = nil
    webReady = false
    setHealth(.offline)
    loadPlaceholderHTML(
      OfflinePageHTML.render(
        title: title,
        subtitle: L10n.tr(
          "Batolin remains in your menu bar. Click Retry to start `batolin ui --app` again.",
          "应用保持常驻菜单栏。你可以点击「重新启动」再次拉起 `batolin ui --app`。"
        ),
        statusLabel: "Batolin",
        detail: detail,
        isConnecting: false
      )
    )
  }

  private func loadPlaceholderHTML(_ html: String) {
    isOfflinePlaceholderLoaded = true
    webView.loadHTMLString(html, baseURL: nil)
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

  // MARK: - WKNavigationDelegate & WKUIDelegate (Spec 4.13 Strict Origin & External Link Gates)

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
  ) {
    if navigationAction.shouldPerformDownload {
      decisionHandler(.cancel)
      return
    }
    guard let url = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }

    let scheme = url.scheme?.lowercased() ?? ""
    if isOfflinePlaceholderLoaded && activeSessionPolicy == nil && scheme == "about" {
      decisionHandler(.allow)
      return
    }

    if let policy = activeSessionPolicy, policy.allowsNavigation(to: url) {
      decisionHandler(.allow)
      return
    }

    // Refuse every other address in this window (including other local ports/prefixes and external links).
    decisionHandler(.cancel)
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void
  ) {
    // Spec 4.13: refuse downloads cleanly.
    guard navigationResponse.canShowMIMEType else {
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if isOfflinePlaceholderLoaded {
      webReady = false
      return
    }
    webReady = true
    setHealth(.live)
    syncFullscreenDataset(window.styleMask.contains(.fullScreen))
    syncWebOcclusionState()
    sendWebCommand("sync")
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if isOfflinePlaceholderLoaded { return }
    let nsErr = error as NSError
    if nsErr.code == NSURLErrorCancelled { return }
    showConnectionError(
      title: L10n.tr("Failed to load workspace", "工作台页面加载失败"),
      detail: error.localizedDescription
    )
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webReady = false
    setHealth(.offline)
    onRestartRequested?()
  }

  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    // Spec 4.13: External links go strictly via new-window open after page confirmation —
    // main frame ONLY, user click ONLY (never script window.open), non-download ONLY, https ONLY.
    if SecurityGuards.allowsNewWindowExternalLink(
      url: navigationAction.request.url,
      isMainFrame: navigationAction.sourceFrame.isMainFrame,
      isUserActivated: navigationAction.navigationType == .linkActivated,
      isDownload: navigationAction.shouldPerformDownload
    ), let url = navigationAction.request.url {
      NSWorkspace.shared.open(url)
    }
    return nil
  }

  func webView(
    _ webView: WKWebView,
    runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void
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

  // MARK: - Strict Page -> App Bridge (`batolinDesktop`, Decision 0060 / Spec 4.13)

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame,
          let body = message.body as? [String: Any]
    else { return }

    if let type = body["type"] as? String, type == "offlineAction" {
      guard isOfflinePlaceholderLoaded,
            activeSessionPolicy == nil,
            message.frameInfo.securityOrigin.host.isEmpty,
            body.count == 2,
            let action = body["action"] as? String,
            SecurityGuards.isAllowedOfflineAction(action)
      else { return }
      if action == "retry" {
        onRestartRequested?()
      }
      return
    }

    guard let policy = activeSessionPolicy,
          policy.allowsBridgeMessage(
            frameURL: message.frameInfo.request.url,
            originHost: message.frameInfo.securityOrigin.host,
            originPort: message.frameInfo.securityOrigin.port,
            isMainFrame: message.frameInfo.isMainFrame
          ),
          let parsed = DesktopBridgeParser.parse(body)
    else {
      return
    }

    switch parsed {
    case .badge(let next):
      if !receivedNativeBridgeBadge {
        receivedNativeBridgeBadge = true
        webView.evaluateJavaScript("window.__batolinNativeBadgeDriven = true;", completionHandler: nil)
      }
      let prev = badgeState
      badgeState = next
      setHealth(next.offline ? .offline : .live)
      onBadgeUpdated?(next)

      if next.pending > prev.pending && !NSApp.isActive && (!next.quietMode || next.hasAlert) {
        let kind: DesktopNotificationKind = next.hasAlert ? .alert : .attention
        if let safe = NotificationSanitizer.build(kind: kind, count: next.pending, urgent: next.hasAlert) {
          onNotifyRequest?(safe)
        }
      }

    case .quietMode(let enabled):
      onQuietModeFromWeb?(enabled)

    case .notify(let kind, let count, let urgent):
      if let safe = NotificationSanitizer.build(kind: kind, count: count, urgent: urgent) {
        onNotifyRequest?(safe)
      }

    case .windowAction(let action):
      switch action {
      case .startDrag:
        if let downEv = webView.lastMouseDownEvent,
           abs(ProcessInfo.processInfo.systemUptime - downEv.timestamp) < 0.35
        {
          if downEv.clickCount >= 2 {
            window.performZoom(nil)
          } else if (NSEvent.pressedMouseButtons & 1) != 0 {
            window.performDrag(with: downEv)
          }
        }
      case .zoomMain:
        window.performZoom(nil)
      case .focusMain:
        showWindow()
      case .hideMain:
        hideWindow()
      }
    }
  }
}
