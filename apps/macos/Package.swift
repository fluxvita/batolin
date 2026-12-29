// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "BatolinDesktop",
  platforms: [
    .macOS(.v13),
  ],
  products: [
    .library(name: "BatolinDesktopCore", targets: ["BatolinDesktopCore"]),
    .executable(name: "Batolin", targets: ["BatolinApp"]),
  ],
  targets: [
    .target(
      name: "BatolinDesktopCore",
      linkerSettings: [
        .linkedFramework("AppKit"),
        .linkedFramework("WebKit"),
      ]
    ),
    .executableTarget(
      name: "BatolinApp",
      dependencies: ["BatolinDesktopCore"],
      linkerSettings: [
        .linkedFramework("AppKit"),
        .linkedFramework("WebKit"),
        .linkedFramework("UserNotifications"),
      ]
    ),
    .executableTarget(
      name: "BatolinIconGen",
      dependencies: ["BatolinDesktopCore"],
      linkerSettings: [
        .linkedFramework("AppKit"),
      ]
    ),
    .executableTarget(
      name: "BatolinDesktopTestRunner",
      dependencies: ["BatolinDesktopCore"]
    ),
    .testTarget(
      name: "BatolinDesktopCoreTests",
      dependencies: ["BatolinDesktopCore"]
    ),
  ]
)
