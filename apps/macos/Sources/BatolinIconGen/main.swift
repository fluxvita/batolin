import BatolinDesktopCore
import Foundation

// Build-time helper invoked by `apps/macos/build-app.sh` to render `AppIcon.iconset`.
// Kept out of `Batolin.app`'s binary so the desktop app itself accepts zero CLI arguments (0060).
let args = CommandLine.arguments
guard let outIdx = args.firstIndex(of: "--export-iconset"), outIdx + 1 < args.count else {
  fputs("Usage: BatolinIconGen --export-iconset <dir> [--source-png <png>]\n", stderr)
  exit(2)
}
let outDir = args[outIdx + 1]
var sourcePng: String? = nil
if let pngIdx = args.firstIndex(of: "--source-png"), pngIdx + 1 < args.count {
  sourcePng = args[pngIdx + 1]
}
do {
  try AppIconRenderer.exportIconset(to: outDir, sourcePngPath: sourcePng)
} catch {
  fputs("BatolinIconGen failed: \(error)\n", stderr)
  exit(1)
}
