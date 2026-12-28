import AppKit
import Foundation

@main
struct BatolinDesktopMain {
  static func main() {
    let args = CommandLine.arguments
    if let idx = args.firstIndex(of: "--export-iconset"), idx + 1 < args.count {
      var sourcePng: String? = nil
      if let sIdx = args.firstIndex(of: "--source-png"), sIdx + 1 < args.count {
        sourcePng = args[sIdx + 1]
      }
      do {
        try AppIconRenderer.exportIconset(to: args[idx + 1], sourcePngPath: sourcePng)
        exit(0)
      } catch {
        fputs("Failed to export iconset: \(error)\n", stderr)
        exit(1)
      }
    }

    let app = NSApplication.shared
    let delegate = AppController()
    app.delegate = delegate
    app.run()
  }
}
