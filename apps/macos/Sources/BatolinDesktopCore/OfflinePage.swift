import Foundation

// Warm stone/paper boot, install-guide, contract-mismatch, and stderr error HTML rendered natively.
// Zero clipboard writes or arbitrary bridge calls; only a single `retry` button is wired.
public enum OfflinePageHTML {
  public static let installStepsText = """
    npm install -g @fluxvita/batolin
    batolin start
    """

  public static func render(
    title: String,
    subtitle: String,
    statusLabel: String = "Batolin",
    detail: String = "",
    isConnecting: Bool = false,
    retryLabel: String? = nil
  ) -> String {
    let eTitle = SecurityGuards.escapeHTML(title)
    let eSub = SecurityGuards.escapeHTML(subtitle)
    let eStatus = SecurityGuards.escapeHTML(statusLabel)
    let eDetail = SecurityGuards.escapeHTML(detail)
    let dotColor = isConnecting ? "#e5a119" : "#e11d48"
    let spinnerHTML = isConnecting ? "<span class=\"ring\"></span>" : "<span class=\"dot\"></span>"
    let detailHTML = eDetail.isEmpty ? "" : "<pre class=\"detail\">\(eDetail)</pre>"
    let btnLabel = SecurityGuards.escapeHTML(retryLabel ?? L10n.tr("Retry", "重新启动"))

    let actionsHTML = isConnecting
      ? ""
      : "<button class=\"btn primary\" onclick=\"retry()\">\(btnLabel)</button>"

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
        width: min(520px, 88vw);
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
        border-radius: 8px; font-size: 12px; color: #1c1f26;
        white-space: pre-wrap; word-break: break-all; user-select: all;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .actions { display: flex; flex-wrap: wrap; gap: 8px; }
      .btn {
        appearance: none; border: 1px solid rgba(28, 31, 38, 0.14);
        background: #fff; color: #1c1f26;
        padding: 7px 14px; border-radius: 8px;
        font-size: 12.5px; font-weight: 500; cursor: pointer;
      }
      .btn.primary { background: #0284c7; color: #fff; border-color: #0284c7; }
      .btn.primary:hover { background: #0369a1; }
    </style>
    </head>
    <body>
      <main class="card">
        <div class="eyebrow">\(spinnerHTML)<span>\(eStatus)</span></div>
        <h1>\(eTitle)</h1>
        <p>\(eSub)</p>
        \(detailHTML)
        <div class="actions">\(actionsHTML)</div>
      </main>
      <script>
        function retry() {
          try {
            window.webkit.messageHandlers.batolinDesktop.postMessage({ type: "offlineAction", action: "retry" });
          } catch (_) {}
        }
      </script>
    </body>
    </html>
    """
  }

  public static func renderNotInstalled(dataDirectory: DataDirectoryResolution) -> String {
    render(
      title: L10n.tr("Install Batolin to continue", "请先安装并初始化本机 Batolin"),
      subtitle: L10n.tr(
        "Expected launcher at \(dataDirectory.batolinBinaryPath) was not found. Batolin.app uses only your installed batolin (requires Node 24+). Install batolin and run `batolin start` in Terminal, then click Check Again.",
        "未找到预期入口 \(dataDirectory.batolinBinaryPath)。Batolin.app 仅使用本机已安装的 batolin（需 Node 24+，不内置副本，也不去别处搜索）。请在终端安装并执行 `batolin start`，再点击「重新检测」。"
      ),
      statusLabel: L10n.tr("Batolin not found", "未找到 batolin"),
      detail: installStepsText,
      isConnecting: false,
      retryLabel: L10n.tr("Check Again", "重新检测")
    )
  }

  public static func renderContractMismatch(error: AppUiHandshakeError) -> String {
    render(
      title: L10n.tr("Incompatible desktop contract", "桌面端与本机 batolin 版本不兼容"),
      subtitle: error.userMessage(),
      statusLabel: L10n.tr("Upgrade required", "需要升级"),
      isConnecting: false,
      retryLabel: L10n.tr("Check Again", "重新检测")
    )
  }
}
