import AppKit
import Foundation

// Entrypoint for `Batolin.app` — reads zero command-line arguments in release builds (decision 0060).
@MainActor
@main
struct BatolinDesktopMain {
  static func main() {
    let app = NSApplication.shared
    let delegate = AppController()
    app.delegate = delegate
    app.run()
  }
}
