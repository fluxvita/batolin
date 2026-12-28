import AppKit
import Foundation
import UserNotifications

// Native macOS notification dispatcher with automatic graceful fallback to Menu Bar pulse & Dock
// bounce when running ad-hoc without a Developer ID notification entitlement.
@MainActor
final class NotificationManager: NSObject, UNUserNotificationCenterDelegate {
  enum DeliveryMode: String {
    case checking = "checking"
    case systemBanner = "systemBanner"
    case fallbackPulse = "fallbackPulse"
  }

  private(set) var deliveryMode: DeliveryMode = .checking
  private(set) var statusSummary: String = L10n.tr("Checking notification permissions…", "正在检测系统通知权限…")
  private var center: UNUserNotificationCenter?
  private var lastNotifyAt: [String: Date] = [:]

  var onFallbackAlert: ((String, String, Bool) -> Void)?
  var onNotificationClicked: (() -> Void)?

  func configure() {
    guard let bid = Bundle.main.bundleIdentifier, !bid.isEmpty,
          Bundle.main.bundleURL.pathExtension == "app"
    else {
      deliveryMode = .fallbackPulse
      statusSummary = L10n.tr("Menu bar pulse & Dock attention fallback active.", "已启用菜单栏脉冲与 Dock 提醒降级。")
      return
    }

    let c = UNUserNotificationCenter.current()
    c.delegate = self
    center = c

    c.getNotificationSettings { [weak self] settings in
      DispatchQueue.main.async {
        guard let self else { return }
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral:
          self.deliveryMode = .systemBanner
          self.statusSummary = L10n.tr("macOS Notifications authorized.", "macOS 系统通知已就绪。")
        case .denied:
          self.deliveryMode = .fallbackPulse
          self.statusSummary = L10n.tr(
            "System notifications disabled; using menu bar pulse fallback.",
            "系统通知未开启，已自动降级为菜单栏脉冲与 Dock 提醒。"
          )
        case .notDetermined:
          self.deliveryMode = .fallbackPulse
          self.requestAuthorizationIfAllowed()
        @unknown default:
          self.deliveryMode = .fallbackPulse
        }
      }
    }
  }

  private func requestAuthorizationIfAllowed() {
    guard let center else { return }
    center.requestAuthorization(options: [.alert, .sound, .badge]) { [weak self] granted, err in
      DispatchQueue.main.async {
        guard let self else { return }
        if granted && err == nil {
          self.deliveryMode = .systemBanner
          self.statusSummary = L10n.tr("macOS Notifications authorized.", "macOS 系统通知已授权。")
        } else {
          self.deliveryMode = .fallbackPulse
          self.statusSummary = L10n.tr(
            "Ad-hoc bundle fallback: menu bar pulse & Dock bounce (Developer ID signing unlocks native banners).",
            "当前为本地自签包，已优雅降级为菜单栏脉冲与 Dock 轻弹（Developer ID 正式签名后自动解锁系统通知横幅）。"
          )
        }
      }
    }
  }

  func notify(title: String, body: String, urgent: Bool, dedupeKey: String) {
    let cleanTitle = SecurityGuards.clampText(title, maxLen: 80)
    let cleanBody = SecurityGuards.clampText(body, maxLen: 200)
    guard !cleanTitle.isEmpty else { return }

    let now = Date()
    if let prev = lastNotifyAt[dedupeKey], now.timeIntervalSince(prev) < 30.0 {
      return
    }
    lastNotifyAt[dedupeKey] = now

    if deliveryMode == .systemBanner, let center {
      let content = UNMutableNotificationContent()
      content.title = cleanTitle
      content.body = cleanBody
      content.sound = urgent ? .defaultCritical : .default
      let req = UNNotificationRequest(
        identifier: "batolin.desktop.\(UUID().uuidString)",
        content: content,
        trigger: nil
      )
      center.add(req) { [weak self] err in
        if err != nil {
          DispatchQueue.main.async {
            self?.deliveryMode = .fallbackPulse
            self?.onFallbackAlert?(cleanTitle, cleanBody, urgent)
          }
        }
      }
    } else {
      onFallbackAlert?(cleanTitle, cleanBody, urgent)
    }

    if !NSApp.isActive {
      NSApp.requestUserAttention(urgent ? .criticalRequest : .informationalRequest)
    }
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .sound])
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    DispatchQueue.main.async { [weak self] in
      self?.onNotificationClicked?()
    }
    completionHandler()
  }
}
