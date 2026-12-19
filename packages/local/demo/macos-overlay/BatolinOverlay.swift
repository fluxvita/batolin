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

@MainActor
final class OverlayAppController: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
  static var shared: OverlayAppController?

  private var statusItem: NSStatusItem!
  private var panel: OverlayPanel!
  private var webView: WKWebView!
  private var hotKeyRef: EventHotKeyRef?
  private var globalClickMonitor: Any?

  private var demoPort: Int = 4700
  private var explicitUrl: String?
  private var currentMode: String = "hidden"
  private var topGap: CGFloat = 0
  private var pendingCount: Int = 0
  private var workingCount: Int = 0
  private var mutedNudges: Bool = false
  private var targetWidth: CGFloat = 484
  private var targetHeight: CGFloat = 82
  private var webLoaded: Bool = false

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

    setupStatusItem()
    setupPanelAndWebView()
    registerOptionBHotKey()
    setupGlobalClickMonitor()
    connectOverlaySession()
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
  }

  func applicationDidResignActive(_ notification: Notification) {
    if currentMode == "expanded" {
      sendWebCommand("collapse")
    }
  }

  // MARK: - Menu Bar Status Item (Cerulean Healthy <-> Sunlit Gold Pending)

  private func setupStatusItem() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    if let btn = statusItem.button {
      btn.target = self
      btn.action = #selector(handleStatusClick(_:))
      btn.sendAction(on: [.leftMouseUp, .rightMouseUp])
      btn.toolTip = "Batolin 悬浮指挥台 (⌥B 唤起 · 右键菜单)"
    }
    updateStatusItemVisual()
  }

  private func updateStatusItemVisual() {
    guard let btn = statusItem.button else { return }
    btn.image = makeStatusGlyph(pending: pendingCount, muted: mutedNudges)
    btn.imagePosition = .imageLeading
    if pendingCount > 0 {
      let attrs: [NSAttributedString.Key: Any] = [
        .font: NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: .bold),
        .foregroundColor: mutedNudges
          ? NSColor.secondaryLabelColor
          : NSColor(calibratedRed: 0.78, green: 0.48, blue: 0.02, alpha: 1.0),
      ]
      btn.attributedTitle = NSAttributedString(string: " \(pendingCount)", attributes: attrs)
    } else if workingCount > 0 {
      let attrs: [NSAttributedString.Key: Any] = [
        .font: NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: .semibold),
        .foregroundColor: NSColor(calibratedRed: 0.05, green: 0.56, blue: 0.84, alpha: 1.0),
      ]
      btn.attributedTitle = NSAttributedString(string: " \(workingCount)", attributes: attrs)
    } else {
      btn.attributedTitle = NSAttributedString(string: "")
    }
  }

  private func makeStatusGlyph(pending: Int, muted: Bool) -> NSImage {
    let size = NSSize(width: 17, height: 17)
    let img = NSImage(size: size)
    img.lockFocus()
    defer { img.unlockFocus() }

    let cerulean = NSColor(calibratedRed: 0.055, green: 0.647, blue: 0.914, alpha: 1.0)
    let gold = NSColor(calibratedRed: 0.961, green: 0.722, blue: 0.180, alpha: 1.0)
    let mutedSlate = NSColor(calibratedRed: 0.54, green: 0.62, blue: 0.72, alpha: 0.85)

    let outer = NSBezierPath(ovalIn: NSRect(x: 2.0, y: 2.0, width: 13.0, height: 13.0))
    outer.lineWidth = 1.6
    let strokeColor = muted ? mutedSlate : (pending > 0 ? gold : cerulean)
    strokeColor.setStroke()
    strokeColor.withAlphaComponent(0.14).setFill()
    outer.fill()
    outer.stroke()

    let core = NSBezierPath(ovalIn: NSRect(x: 5.7, y: 5.7, width: 5.6, height: 5.6))
    (muted ? mutedSlate : (pending > 0 ? gold : cerulean)).setFill()
    core.fill()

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
      title: "触发演示卡点 (L1 顶部轻浮岛)",
      action: #selector(menuSimulateBlocker),
      keyEquivalent: "",
    )
    simItem.target = self
    menu.addItem(simItem)

    let muteItem = NSMenuItem(
      title: "静音自动轻浮岛（仅留菜单栏角标）",
      action: #selector(menuToggleMute),
      keyEquivalent: "",
    )
    muteItem.target = self
    muteItem.state = mutedNudges ? .on : .off
    menu.addItem(muteItem)

    menu.addItem(.separator())

    let openItem = NSMenuItem(
      title: "打开完整 Batolin 画布",
      action: #selector(menuOpenFull),
      keyEquivalent: "",
    )
    openItem.target = self
    menu.addItem(openItem)

    let reloadItem = NSMenuItem(
      title: "重新连接本机 Demo",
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
  @objc private func menuToggleMute() {
    mutedNudges.toggle()
    if mutedNudges && currentMode == "pill" {
      sendWebCommand("collapse")
    }
    updateStatusItemVisual()
  }
  @objc private func menuOpenFull() { openFullConsoleInBrowser() }
  @objc private func menuReconnect() { connectOverlaySession() }
  @objc private func menuQuit() { NSApp.terminate(nil) }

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

    webView = WKWebView(frame: panel.contentView!.bounds, configuration: cfg)
    webView.autoresizingMask = [.width, .height]
    webView.navigationDelegate = self
    webView.setValue(false, forKey: "drawsBackground")
    if #available(macOS 13.3, *) {
      webView.isInspectable = true
    }

    panel.contentView?.addSubview(webView)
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

  private func applyPanelGeometry(animated: Bool) {
    let next = topCenterFrame(width: targetWidth, height: targetHeight)
    if animated && panel.isVisible {
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0.26
        ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
        panel.animator().setFrame(next, display: true)
      }
    } else {
      panel.setFrame(next, display: true)
    }
  }

  private func showPillNonActivating() {
    if mutedNudges { return }
    panel.allowKeyFocus = false
    applyPanelGeometry(animated: panel.isVisible)
    panel.orderFrontRegardless()
  }

  private func showExpandedFocused() {
    panel.allowKeyFocus = true
    applyPanelGeometry(animated: panel.isVisible)
    NSApp.activate(ignoringOtherApps: true)
    panel.makeKeyAndOrderFront(nil)
  }

  private func hidePanel() {
    panel.allowKeyFocus = false
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) { [weak self] in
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
        if ctrl.currentMode == "expanded" {
          ctrl.sendWebCommand("collapse")
        }
      }
    }
  }

  func handleHotKey() {
    if !webLoaded {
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

  private func sendWebCommand(_ cmd: String) {
    guard let data = try? JSONSerialization.data(withJSONObject: [cmd]),
          let arr = String(data: data, encoding: .utf8)
    else { return }
    let js = "window.__batolinOverlay && window.__batolinOverlay.onCommand(\(arr)[0]);"
    webView.evaluateJavaScript(js, completionHandler: nil)
  }

  // MARK: - Session Connection (Demo `/direct-url` or Explicit One-Time `--url`)

  private func connectOverlaySession() {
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
          self?.webView.load(URLRequest(url: targetUrl))
        }
      } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
          self?.connectOverlaySession()
        }
      }
    }.resume()
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    webLoaded = true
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
      if let w = dict["width"] as? Double { targetWidth = max(340, CGFloat(w)) }
      if let h = dict["height"] as? Double { targetHeight = max(72, CGFloat(h)) }
      if let p = dict["pending"] as? Int { pendingCount = p }
      if let wk = dict["working"] as? Int { workingCount = wk }
      updateStatusItemVisual()

      let prevMode = currentMode
      currentMode = nextMode
      if nextMode == "expanded" {
        if prevMode != "expanded" || !panel.isVisible {
          showExpandedFocused()
        } else {
          applyPanelGeometry(animated: true)
        }
      } else if nextMode == "pill" {
        if !mutedNudges {
          showPillNonActivating()
        } else {
          panel.orderOut(nil)
        }
      } else {
        hidePanel()
      }

    case "nudge":
      if !mutedNudges && currentMode != "expanded" {
        currentMode = "pill"
        showPillNonActivating()
      }

    case "expand":
      currentMode = "expanded"
      showExpandedFocused()

    case "collapse":
      currentMode = "hidden"
      hidePanel()

    case "openFull":
      openFullConsoleInBrowser()

    case "copy":
      if let text = dict["text"] as? String {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
      }

    case "enterSeat":
      if let cmd = dict["command"] as? String {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(cmd, forType: .string)
      }

    default:
      break
    }
  }

  private func openFullConsoleInBrowser() {
    if let url = URL(string: "http://127.0.0.1:\(demoPort)/") {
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
