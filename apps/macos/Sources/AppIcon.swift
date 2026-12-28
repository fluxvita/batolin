import AppKit
import Foundation

// Vector icon renderer for AppIcon.icns generation, Dock tile, and single-dot Menu Bar glyph.
enum AppIconRenderer {
  static func makeDockIcon(size: CGFloat = 512) -> NSImage {
    if let url = Bundle.main.url(forResource: "AppIcon", withExtension: "icns"),
       let bundled = NSImage(contentsOf: url)
    {
      bundled.size = NSSize(width: size, height: size)
      bundled.isTemplate = false
      return bundled
    }
    return drawFallbackDockIcon(size: size)
  }

  // Exact continuous superellipse squircle matching `AppIcon.svg`'s `#sq` clip path (n=5).
  private static func squirclePath(in rect: NSRect) -> NSBezierPath {
    let path = NSBezierPath()
    let cx = rect.midX
    let cy = rect.midY
    let rx = rect.width / 2.0
    let ry = rect.height / 2.0
    let steps = 180
    let n: CGFloat = 5.0
    for i in 0..<steps {
      let theta = (CGFloat(i) / CGFloat(steps)) * 2.0 * .pi
      let c = cos(theta)
      let s = sin(theta)
      let x = cx + rx * (c >= 0 ? 1 : -1) * pow(abs(c), 2.0 / n)
      let y = cy + ry * (s >= 0 ? 1 : -1) * pow(abs(s), 2.0 / n)
      if i == 0 {
        path.move(to: NSPoint(x: x, y: y))
      } else {
        path.line(to: NSPoint(x: x, y: y))
      }
    }
    path.close()
    return path
  }

  private static func composeSourceImage(_ src: NSImage, canvasPx: CGFloat) -> NSImage {
    let img = NSImage(size: NSSize(width: canvasPx, height: canvasPx))
    img.lockFocus()
    defer { img.unlockFocus() }

    // Clear canvas to pure transparency first.
    NSColor.clear.set()
    NSRect(x: 0, y: 0, width: canvasPx, height: canvasPx).fill()

    // Apple macOS HIG optical squircle framing: 824x824 icon centered inside 1024x1024 canvas
    // (100px transparent margin per side) with a curved squircle drop shadow (never square corners).
    let inset = canvasPx * (100.0 / 1024.0)
    let targetRect = NSRect(
      x: inset,
      y: inset,
      width: canvasPx - inset * 2.0,
      height: canvasPx - inset * 2.0
    )
    let clipShape = squirclePath(in: targetRect)

    // 1. Cast curved macOS Dock drop shadow strictly from the squircle silhouette.
    NSGraphicsContext.saveGraphicsState()
    if canvasPx >= 32 {
      let shadow = NSShadow()
      shadow.shadowColor = NSColor(calibratedWhite: 0.0, alpha: 0.28)
      shadow.shadowOffset = NSSize(width: 0, height: -canvasPx * 0.022)
      shadow.shadowBlurRadius = canvasPx * 0.044
      shadow.set()
    }
    NSColor(calibratedRed: 0.106, green: 0.118, blue: 0.141, alpha: 1.0).setFill()
    clipShape.fill()
    NSGraphicsContext.restoreGraphicsState()

    // 2. Clip strictly to the Apple macOS squircle (source is full-bleed dark with zero white corners).
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current?.imageInterpolation = .high
    clipShape.addClip()
    src.draw(in: targetRect, from: .zero, operation: .sourceOver, fraction: 1.0)
    NSGraphicsContext.restoreGraphicsState()

    // 3. Subtle 7% white inner rim matching the original SVG glass edge.
    NSGraphicsContext.saveGraphicsState()
    clipShape.addClip()
    clipShape.lineWidth = max(1.0, canvasPx * (6.0 / 1024.0))
    NSColor(calibratedWhite: 1.0, alpha: 0.08).setStroke()
    clipShape.stroke()
    NSGraphicsContext.restoreGraphicsState()

    img.isTemplate = false
    return img
  }

  private static func drawFallbackDockIcon(size: CGFloat = 512) -> NSImage {
    let img = NSImage(size: NSSize(width: size, height: size))
    img.lockFocus()
    defer { img.unlockFocus() }

    let inset = size * 0.08
    let rect = NSRect(x: inset, y: inset, width: size - inset * 2, height: size - inset * 2)
    let radius = rect.width * 0.225

    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowColor = NSColor(calibratedWhite: 0.0, alpha: 0.24)
    shadow.shadowOffset = NSSize(width: 0, height: -size * 0.024)
    shadow.shadowBlurRadius = size * 0.055
    shadow.set()

    let body = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
    let bgGrad = NSGradient(colors: [
      NSColor(calibratedRed: 0.985, green: 0.980, blue: 0.962, alpha: 1.0),
      NSColor(calibratedRed: 0.925, green: 0.916, blue: 0.888, alpha: 1.0),
    ])!
    bgGrad.draw(in: body, angle: -90)
    NSGraphicsContext.restoreGraphicsState()

    body.lineWidth = max(1.0, size * 0.008)
    NSColor(calibratedRed: 0.08, green: 0.10, blue: 0.14, alpha: 0.10).setStroke()
    body.stroke()

    let cx = size * 0.5
    let cy = size * 0.5
    let orbitR = size * 0.245

    let orbit = NSBezierPath(ovalIn: NSRect(x: cx - orbitR, y: cy - orbitR, width: orbitR * 2, height: orbitR * 2))
    orbit.lineWidth = max(1.2, size * 0.036)
    NSColor(calibratedRed: 0.008, green: 0.518, blue: 0.780, alpha: 0.18).setStroke()
    orbit.stroke()

    let arc = NSBezierPath()
    arc.appendArc(withCenter: NSPoint(x: cx, y: cy), radius: orbitR, startAngle: -25, endAngle: 205, clockwise: false)
    arc.lineWidth = max(1.5, size * 0.042)
    arc.lineCapStyle = .round
    NSColor(calibratedRed: 0.008, green: 0.518, blue: 0.780, alpha: 1.0).setStroke()
    arc.stroke()

    let goldAngle = CGFloat.pi * 0.22
    let gx = cx + cos(goldAngle) * orbitR
    let gy = cy + sin(goldAngle) * orbitR
    let haloR = size * 0.082
    NSColor(calibratedRed: 0.898, green: 0.631, blue: 0.098, alpha: 0.25).setFill()
    NSBezierPath(ovalIn: NSRect(x: gx - haloR, y: gy - haloR, width: haloR * 2, height: haloR * 2)).fill()
    let dotR = size * 0.048
    NSColor(calibratedRed: 0.898, green: 0.631, blue: 0.098, alpha: 1.0).setFill()
    NSBezierPath(ovalIn: NSRect(x: gx - dotR, y: gy - dotR, width: dotR * 2, height: dotR * 2)).fill()

    let centerR = size * 0.092
    NSColor(calibratedRed: 0.075, green: 0.088, blue: 0.115, alpha: 1.0).setFill()
    NSBezierPath(ovalIn: NSRect(x: cx - centerR, y: cy - centerR, width: centerR * 2, height: centerR * 2)).fill()

    let innerR = size * 0.030
    NSColor(calibratedRed: 0.985, green: 0.980, blue: 0.962, alpha: 0.92).setFill()
    NSBezierPath(ovalIn: NSRect(x: cx - innerR - size * 0.02, y: cy - innerR + size * 0.02, width: innerR * 2, height: innerR * 2)).fill()

    img.isTemplate = false
    return img
  }

  // Exports a standard `.iconset` directory for `iconutil -c icns` during bundle packaging.
  static func exportIconset(to dirPath: String, sourcePngPath: String? = nil) throws {
    let dirURL = URL(fileURLWithPath: dirPath, isDirectory: true)
    try FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
    let sourceImg: NSImage? = sourcePngPath.flatMap { NSImage(contentsOfFile: $0) }
    let specs: [(String, Int)] = [
      ("icon_16x16.png", 16),
      ("icon_16x16@2x.png", 32),
      ("icon_32x32.png", 32),
      ("icon_32x32@2x.png", 64),
      ("icon_128x128.png", 128),
      ("icon_128x128@2x.png", 256),
      ("icon_256x256.png", 256),
      ("icon_256x256@2x.png", 512),
      ("icon_512x512.png", 512),
      ("icon_512x512@2x.png", 1024),
    ]
    for (filename, px) in specs {
      guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: px,
        pixelsHigh: px,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .calibratedRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
      ) else { continue }
      rep.size = NSSize(width: px, height: px)
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
      NSGraphicsContext.current?.imageInterpolation = .high
      let rendered = sourceImg != nil
        ? composeSourceImage(sourceImg!, canvasPx: CGFloat(px))
        : drawFallbackDockIcon(size: CGFloat(px))
      rendered.draw(in: NSRect(x: 0, y: 0, width: px, height: px))
      NSGraphicsContext.restoreGraphicsState()
      if let pngData = rep.representation(using: .png, properties: [:]) {
        try pngData.write(to: dirURL.appendingPathComponent(filename))
      }
    }
  }

  static func makeStatusGlyph(
    pending: Int,
    working: Int,
    hasAlert: Bool,
    muted: Bool,
    offline: Bool,
    pulse: Bool = false
  ) -> NSImage {
    let size = NSSize(width: 18, height: 18)
    let img = NSImage(size: size)
    img.lockFocus()
    defer { img.unlockFocus() }

    let darkInk = NSColor(calibratedRed: 0.067, green: 0.075, blue: 0.094, alpha: 0.90)
    let cerulean = NSColor(calibratedRed: 0.008, green: 0.518, blue: 0.780, alpha: 1.0)
    let gold = NSColor(calibratedRed: 0.898, green: 0.631, blue: 0.098, alpha: 1.0)
    let crimson = NSColor(calibratedRed: 0.882, green: 0.114, blue: 0.282, alpha: 1.0)
    let mutedSlate = NSColor(calibratedRed: 0.52, green: 0.54, blue: 0.59, alpha: 0.85)

    let outerHalo: CGFloat = pulse ? 14.2 : 12.2
    let outerXY = (18.0 - outerHalo) / 2.0

    if offline {
      mutedSlate.withAlphaComponent(0.26).setFill()
      NSBezierPath(ovalIn: NSRect(x: 4.2, y: 4.2, width: 9.6, height: 9.6)).fill()
      mutedSlate.setFill()
      NSBezierPath(ovalIn: NSRect(x: 6.2, y: 6.2, width: 5.6, height: 5.6)).fill()
    } else if hasAlert && (!muted || pending > 0) {
      crimson.withAlphaComponent(pulse ? 0.38 : 0.24).setFill()
      NSBezierPath(ovalIn: NSRect(x: outerXY, y: outerXY, width: outerHalo, height: outerHalo)).fill()
      crimson.setFill()
      NSBezierPath(ovalIn: NSRect(x: 5.7, y: 5.7, width: 6.6, height: 6.6)).fill()
    } else if pending > 0 && !muted {
      gold.withAlphaComponent(pulse ? 0.40 : 0.26).setFill()
      NSBezierPath(ovalIn: NSRect(x: outerXY, y: outerXY, width: outerHalo, height: outerHalo)).fill()
      gold.setFill()
      NSBezierPath(ovalIn: NSRect(x: 5.7, y: 5.7, width: 6.6, height: 6.6)).fill()
    } else if working > 0 && !muted {
      let ring = NSBezierPath(ovalIn: NSRect(x: 4.5, y: 4.5, width: 9.0, height: 9.0))
      ring.lineWidth = 1.9
      cerulean.setStroke()
      ring.stroke()
      cerulean.withAlphaComponent(0.32).setFill()
      NSBezierPath(ovalIn: NSRect(x: 7.4, y: 7.4, width: 3.2, height: 3.2)).fill()
    } else {
      let core = muted ? mutedSlate : darkInk
      core.setFill()
      NSBezierPath(ovalIn: NSRect(x: 6.0, y: 6.0, width: 6.0, height: 6.0)).fill()
    }

    img.isTemplate = false
    return img
  }
}
