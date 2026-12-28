import Foundation

// Locates and supervises the self-contained Node 24 + `@fluxvita/batolin` runtime embedded inside
// `Batolin.app/Contents/Resources/runtime/`, with smart probing for an already-running local
// workbench (`:4701`) and zero-orphan cleanup on application exit.
@MainActor
final class BundledRuntimeManager {
  struct RuntimeDescriptor {
    let isBundledInApp: Bool
    let nodeBinary: String?
    let batolinEntrypoint: String
    let versionLabel: String
  }

  enum State: Equatable {
    case stopped
    case starting
    case running(url: URL, pid: Int32, isBundled: Bool)
    case failed(message: String)
  }

  private(set) var state: State = .stopped
  private var process: Process?
  private var stdoutPipe: Pipe?
  private var stderrPipe: Pipe?
  private var stdoutBuffer = ""
  private var stderrTail = ""
  private var didEmitUrl = false

  var onStateChanged: ((State) -> Void)?

  // Resolves the bundled runtime inside `Batolin.app/Contents/Resources/runtime/` first, falling
  // back to host CLI paths only when running an unbundled debug executable.
  static func resolveRuntime() -> RuntimeDescriptor? {
    let fm = FileManager.default
    if let resURL = Bundle.main.resourceURL {
      let runtimeDir = resURL.appendingPathComponent("runtime", isDirectory: true)
      let bundledNode = runtimeDir.appendingPathComponent("bin/node").path
      let bundledMain = runtimeDir
        .appendingPathComponent("lib/node_modules/@fluxvita/batolin/dist/cli/main.js").path
      let pkgJson = runtimeDir
        .appendingPathComponent("lib/node_modules/@fluxvita/batolin/package.json").path
      if fm.isExecutableFile(atPath: bundledNode) && fm.fileExists(atPath: bundledMain) {
        var ver = "bundled"
        if let data = try? Data(contentsOf: URL(fileURLWithPath: pkgJson)),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let v = obj["version"] as? String
        {
          ver = "v\(v)"
        }
        return RuntimeDescriptor(
          isBundledInApp: true,
          nodeBinary: bundledNode,
          batolinEntrypoint: bundledMain,
          versionLabel: L10n.tr("Bundled Node 24 + Batolin \(ver)", "内置 Node 24 + Batolin \(ver)")
        )
      }
    }

    let fallbackPaths = [
      NSString(string: "~/.local/bin/batolin").expandingTildeInPath,
      "/opt/homebrew/bin/batolin",
      "/usr/local/bin/batolin",
    ]
    for path in fallbackPaths where fm.isExecutableFile(atPath: path) {
      return RuntimeDescriptor(
        isBundledInApp: false,
        nodeBinary: nil,
        batolinEntrypoint: path,
        versionLabel: L10n.tr("System CLI (\(path))", "系统 CLI (\(path))")
      )
    }
    return nil
  }

  // Probes whether an active local workbench launcher (e.g. `:4701`) is listening and healthy.
  static func probeActiveWorkbench(port: Int, completion: @escaping (Bool) -> Void) {
    guard let url = URL(string: "http://127.0.0.1:\(port)/direct-url") else {
      completion(false)
      return
    }
    var req = URLRequest(url: url)
    req.cachePolicy = .reloadIgnoringLocalCacheData
    req.timeoutInterval = 1.2
    URLSession.shared.dataTask(with: req) { data, resp, err in
      let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
      let ok: Bool
      if err == nil, code == 200,
         let data,
         let raw = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
         let parsed = URL(string: raw),
         SecurityGuards.isLoopbackURL(parsed)
      {
        ok = true
      } else {
        ok = false
      }
      DispatchQueue.main.async {
        completion(ok)
      }
    }.resume()
  }

  // Optional user-triggered helper to expose the bundled `batolin` and `btl` shims in `~/.local/bin`.
  static func installCliShimsToLocalBin() throws -> String {
    guard let resURL = Bundle.main.resourceURL else {
      throw NSError(domain: "BatolinDesktop", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing app Resources directory"])
    }
    let runtimeDir = resURL.appendingPathComponent("runtime", isDirectory: true)
    let bundledNode = runtimeDir.appendingPathComponent("bin/node").path
    let bundledMain = runtimeDir
      .appendingPathComponent("lib/node_modules/@fluxvita/batolin/dist/cli/main.js").path
    let fm = FileManager.default
    guard fm.isExecutableFile(atPath: bundledNode), fm.fileExists(atPath: bundledMain) else {
      throw NSError(
        domain: "BatolinDesktop",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: L10n.tr("Bundled runtime not found in this app build.", "当前构建未包含内置运行时。")]
      )
    }

    let binDir = URL(fileURLWithPath: NSString(string: "~/.local/bin").expandingTildeInPath, isDirectory: true)
    try fm.createDirectory(at: binDir, withIntermediateDirectories: true)

    let shimBody = """
    #!/bin/sh
    exec "\(bundledNode)" "\(bundledMain)" "$@"
    """
    for name in ["batolin", "btl"] {
      let target = binDir.appendingPathComponent(name)
      if fm.fileExists(atPath: target.path) {
        try fm.removeItem(at: target)
      }
      try shimBody.write(to: target, atomically: true, encoding: .utf8)
      try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: target.path)
    }
    return binDir.path
  }

  func start(port: Int = 0) {
    stop()

    guard let desc = Self.resolveRuntime() else {
      updateState(.failed(message: L10n.tr(
        "No bundled or system batolin runtime found.",
        "未找到内置或系统安装的 batolin 运行时。"
      )))
      return
    }

    let proc = Process()
    var cliArgs = ["ui", "--no-open"]
    if (1024...65535).contains(port) {
      cliArgs += ["--port", String(port)]
    }

    if let nodeBin = desc.nodeBinary {
      proc.executableURL = URL(fileURLWithPath: nodeBin)
      proc.arguments = [desc.batolinEntrypoint] + cliArgs
    } else {
      proc.executableURL = URL(fileURLWithPath: desc.batolinEntrypoint)
      proc.arguments = cliArgs
    }

    var env = ProcessInfo.processInfo.environment
    var pathEntries: [String] = []
    if let nodeBin = desc.nodeBinary {
      pathEntries.append((nodeBin as NSString).deletingLastPathComponent)
    }
    pathEntries += [
      NSString(string: "~/.local/bin").expandingTildeInPath,
      "/opt/homebrew/bin",
      "/usr/local/bin",
      env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin",
    ]
    env["PATH"] = pathEntries.joined(separator: ":")
    proc.environment = env

    let outPipe = Pipe()
    let errPipe = Pipe()
    proc.standardOutput = outPipe
    proc.standardError = errPipe

    stdoutBuffer = ""
    stderrTail = ""
    didEmitUrl = false

    outPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      guard !data.isEmpty, let chunk = String(data: data, encoding: .utf8) else { return }
      DispatchQueue.main.async {
        self?.consumeStdout(chunk, isBundled: desc.isBundledInApp)
      }
    }

    errPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      guard !data.isEmpty, let chunk = String(data: data, encoding: .utf8) else { return }
      DispatchQueue.main.async {
        self?.consumeStderr(chunk)
      }
    }

    proc.terminationHandler = { [weak self] terminated in
      DispatchQueue.main.async {
        guard let self, self.process === terminated else { return }
        self.clearPipes()
        self.process = nil
        if case .stopped = self.state { return }
        let reason = self.stderrTail.trimmingCharacters(in: .whitespacesAndNewlines)
        if terminated.terminationStatus == 0 && self.didEmitUrl {
          self.updateState(.stopped)
        } else {
          let detail = reason.isEmpty ? "exit \(terminated.terminationStatus)" : String(reason.suffix(240))
          self.updateState(.failed(message: detail))
        }
      }
    }

    process = proc
    stdoutPipe = outPipe
    stderrPipe = errPipe
    updateState(.starting)

    do {
      try proc.run()
    } catch {
      clearPipes()
      process = nil
      updateState(.failed(message: error.localizedDescription))
      return
    }

    let captured = proc
    DispatchQueue.main.asyncAfter(deadline: .now() + 12.0) { [weak self] in
      guard let self, self.process === captured, !self.didEmitUrl else { return }
      let hint = self.stderrTail.trimmingCharacters(in: .whitespacesAndNewlines)
      let msg = hint.isEmpty
        ? L10n.tr("Timed out waiting for local UI address (12s).", "等待本机界面地址超时（12s）。")
        : String(hint.suffix(220))
      self.stop()
      self.updateState(.failed(message: msg))
    }
  }

  func stop() {
    clearPipes()
    guard let proc = process else {
      if case .starting = state { updateState(.stopped) }
      if case .running = state { updateState(.stopped) }
      return
    }
    let pid = proc.processIdentifier
    process = nil
    updateState(.stopped)
    if proc.isRunning {
      proc.terminate()
      DispatchQueue.global(qos: .utility).async {
        let deadline = Date().addingTimeInterval(1.5)
        while proc.isRunning && Date() < deadline {
          Thread.sleep(forTimeInterval: 0.05)
        }
        if proc.isRunning {
          kill(pid, SIGKILL)
        }
      }
    }
  }

  func stopSynchronously() {
    clearPipes()
    guard let proc = process else { return }
    let pid = proc.processIdentifier
    process = nil
    state = .stopped
    if proc.isRunning {
      proc.terminate()
      let deadline = Date().addingTimeInterval(1.0)
      while proc.isRunning && Date() < deadline {
        Thread.sleep(forTimeInterval: 0.04)
      }
      if proc.isRunning {
        kill(pid, SIGKILL)
      }
    }
  }

  private func clearPipes() {
    stdoutPipe?.fileHandleForReading.readabilityHandler = nil
    stderrPipe?.fileHandleForReading.readabilityHandler = nil
    stdoutPipe = nil
    stderrPipe = nil
  }

  private func consumeStdout(_ chunk: String, isBundled: Bool) {
    stdoutBuffer += chunk
    let lines = stdoutBuffer.components(separatedBy: .newlines)
    stdoutBuffer = stdoutBuffer.hasSuffix("\n") ? "" : (lines.last ?? "")
    for raw in lines {
      let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if line.isEmpty { continue }
      if !didEmitUrl, let url = extractLoopbackURL(from: line), let pid = process?.processIdentifier {
        didEmitUrl = true
        updateState(.running(url: url, pid: pid, isBundled: isBundled))
      }
    }
  }

  private func consumeStderr(_ chunk: String) {
    stderrTail += chunk
    if stderrTail.count > 1200 {
      stderrTail = String(stderrTail.suffix(1200))
    }
  }

  private func extractLoopbackURL(from line: String) -> URL? {
    guard let range = line.range(of: #"http://127\.0\.0\.1:\d+/\S+"#, options: .regularExpression) else {
      return nil
    }
    guard let url = URL(string: String(line[range])), SecurityGuards.isLoopbackURL(url) else {
      return nil
    }
    return url
  }

  private func updateState(_ next: State) {
    state = next
    onStateChanged?(next)
  }
}
