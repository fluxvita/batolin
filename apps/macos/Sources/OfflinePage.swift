import Foundation

// Warm stone/paper boot & offline placeholder HTML rendered natively before session handshake completes.
enum OfflinePageHTML {
  static func render(
    title: String,
    subtitle: String,
    statusLabel: String = "Batolin",
    detail: String = "",
    isConnecting: Bool = false,
    retryInSeconds: Int? = nil
  ) -> String {
    let eTitle = SecurityGuards.escapeHTML(title)
    let eSub = SecurityGuards.escapeHTML(subtitle)
    let eStatus = SecurityGuards.escapeHTML(statusLabel)
    let eDetail = SecurityGuards.escapeHTML(detail)
    let retryText = retryInSeconds.map { L10n.tr(" · retrying in \($0)s", " · \($0)s 后自动重试") } ?? ""
    let dotColor = isConnecting ? "#e5a119" : "#e11d48"
    let spinnerHTML = isConnecting ? "<span class=\"ring\"></span>" : "<span class=\"dot\"></span>"
    let detailHTML = eDetail.isEmpty ? "" : "<pre class=\"detail\">\(eDetail)</pre>"

    let retryLbl = SecurityGuards.escapeHTML(L10n.tr("Reconnect", "重新连接"))
    let bundledLbl = SecurityGuards.escapeHTML(L10n.tr("Start Bundled Batolin", "启动内置 Batolin 运行时"))
    let prefsLbl = SecurityGuards.escapeHTML(L10n.tr("Preferences (⌘,)", "偏好设置 (⌘,)"))
    let footLbl = SecurityGuards.escapeHTML(L10n.tr(
      "⌥B Floating Deck · ⌘⇧B Main Window · ⌘R Reconnect · ⌘, Preferences",
      "⌥B 悬浮面板 · ⌘⇧B 主工作台 · ⌘R 重新连接 · ⌘, 偏好设置"
    ))

    let actionsHTML = isConnecting
      ? ""
      : """
        <button class="btn primary" onclick="send('retry')">\(retryLbl)</button>
        <button class="btn" onclick="send('startBundled')">\(bundledLbl)</button>
        <button class="btn" onclick="send('openPrefs')">\(prefsLbl)</button>
        """

    return """
    <!doctype html>
    <html lang="en">
    <head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
    <style>
      :root { color-scheme: light; }
      * { box-sizing: border-box; }
      html, body {
        margin: 0; height: 100%;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
        background: #f5f3ee;
        color: #1c1f26;
        display: flex; align-items: center; justify-content: center;
      }
      .card {
        width: min(480px, 88vw);
        background: #fbfaf7;
        border: 1px solid rgba(28, 31, 38, 0.09);
        border-radius: 16px;
        padding: 30px 28px 26px;
        box-shadow: 0 12px 36px rgba(15, 23, 42, 0.06);
      }
      .eyebrow {
        display: inline-flex; align-items: center; gap: 8px;
        font-size: 12px; font-weight: 600;
        color: #5b616e;
        background: rgba(28, 31, 38, 0.045);
        padding: 4px 10px; border-radius: 999px;
        margin-bottom: 16px;
      }
      .dot { width: 8px; height: 8px; border-radius: 50%; background: \(dotColor); display: inline-block; }
      .ring {
        width: 11px; height: 11px; border-radius: 50%;
        border: 2px solid rgba(2, 132, 199, 0.22);
        border-top-color: #0284c7;
        display: inline-block;
        animation: spin 0.9s linear infinite;
      }
      @keyframes spin { to { transform: rotate(360deg); } }
      h1 { margin: 0 0 8px; font-size: 19px; font-weight: 650; letter-spacing: -0.02em; }
      p { margin: 0 0 18px; font-size: 13.5px; line-height: 1.55; color: #525866; }
      .detail {
        margin: 0 0 18px; padding: 10px 12px;
        background: #f0eee7; border: 1px solid rgba(28, 31, 38, 0.07);
        border-radius: 8px; font-size: 12px; color: #475569;
        white-space: pre-wrap; word-break: break-all;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .actions { display: flex; flex-wrap: wrap; gap: 8px; }
      .btn {
        appearance: none; border: 1px solid rgba(28, 31, 38, 0.14);
        background: #fff; color: #1c1f26;
        padding: 7px 14px; border-radius: 8px;
        font-size: 12.5px; font-weight: 500; cursor: pointer;
      }
      .btn:hover { background: #f2f0ea; }
      .btn.primary { background: #0284c7; color: #fff; border-color: #0284c7; }
      .btn.primary:hover { background: #0369a1; }
      .foot {
        margin-top: 18px; padding-top: 12px;
        border-top: 1px solid rgba(28, 31, 38, 0.07);
        font-size: 11.5px; color: #78808f;
      }
    </style>
    </head>
    <body>
      <main class="card">
        <div class="eyebrow">\(spinnerHTML)<span>\(eStatus)\(SecurityGuards.escapeHTML(retryText))</span></div>
        <h1>\(eTitle)</h1>
        <p>\(eSub)</p>
        \(detailHTML)
        <div class="actions">\(actionsHTML)</div>
        <div class="foot">\(footLbl)</div>
      </main>
      <script>
        function send(action) {
          try {
            window.webkit.messageHandlers.batolinDesktop.postMessage({ type: "offlineAction", action: action });
          } catch (_) {}
        }
      </script>
    </body>
    </html>
    """
  }
}
