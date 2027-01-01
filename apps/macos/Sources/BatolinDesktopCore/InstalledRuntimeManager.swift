import Darwin
import Foundation

// Supervised launcher for `<data directory>/bin/batolin ui --app` (Decision 0060 / Spec 4.13).
// - Resolves ONLY `<BATOLIN_HOME or ~/.batolin>/bin/batolin`; never searches PATH or bundles Node.
// - Inherits the app's environment completely unchanged (decision 0022).
// - Keeps stdin open for the lifetime of the child, marks parent pipe FDs `FD_CLOEXEC` so no other
//   child inherits the stdin write end, and closes stdin on shutdown so `batolin ui --app` exits on EOF.
// - Parses the single stdout JSON handshake `{"url","version","contract"}` without logging the URL.
// - Preserves verbatim stderr if the process exits before completing the handshake.
@MainActor
public final class InstalledRuntimeManager {
  public enum State: Equatable {
    case stopped
    case starting(binaryPath: String)
    case running(handshake: AppUiHandshake, pid: Int32, binaryPath: String)
    case notInstalled(dataDirectory: DataDirectoryResolution)
    case contractMismatch(error: AppUiHandshakeError)
    case failed(message: String)
  }

  public let dataDirectory: DataDirectoryResolution
  public private(set) var state: State = .stopped
  public private(set) var lastKnownVersion: String?

  private var process: Process?
  private var stdinPipe: Pipe?
  private var stdoutPipe: Pipe?
  private var stderrPipe: Pipe?
  private var stdoutBuffer = ""
  private var stderrTail = ""
  private var didReceiveHandshake = false

  public var onStateChanged: ((State) -> Void)?
  public var onVersionChanged: ((String, String) -> Void)?

  public init(dataDirectory: DataDirectoryResolution = DataDirectoryResolution.resolve()) {
    self.dataDirectory = dataDirectory
  }

  public func start() {
    stop()

    let binaryPath = dataDirectory.batolinBinaryPath
    guard FileManager.default.isExecutableFile(atPath: binaryPath) else {
      updateState(.notInstalled(dataDirectory: dataDirectory))
      return
    }

    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: binaryPath)
    proc.arguments = ["ui", "--app"]
    // Leave `proc.environment` untouched (`nil`) so Foundation inherits this process's exact
    // environment unchanged (decision 0022 & 0060).

    let inPipe = Pipe()
    let outPipe = Pipe()
    let errPipe = Pipe()

    // Ensure our parent-side pipe ends are never inherited by any other child process.
    Self.setCloseOnExec(inPipe.fileHandleForWriting.fileDescriptor)
    Self.setCloseOnExec(outPipe.fileHandleForReading.fileDescriptor)
    Self.setCloseOnExec(errPipe.fileHandleForReading.fileDescriptor)

    proc.standardInput = inPipe
    proc.standardOutput = outPipe
    proc.standardError = errPipe

    stdoutBuffer = ""
    stderrTail = ""
    didReceiveHandshake = false

    outPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      guard !data.isEmpty, let chunk = String(data: data, encoding: .utf8) else { return }
      DispatchQueue.main.async {
        self?.consumeStdout(chunk, binaryPath: binaryPath)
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
        // Drain any remaining stderr bytes written right before exit.
        if let rem = try? errPipe.fileHandleForReading.readToEnd(),
           let text = String(data: rem, encoding: .utf8), !text.isEmpty
        {
          self.consumeStderr(text)
        }
        self.clearPipesAndCloseStdin()
        self.process = nil
        switch self.state {
        case .stopped, .contractMismatch:
          return
        case .starting, .running, .notInstalled, .failed:
          break
        }
        let reason = self.stderrTail.trimmingCharacters(in: .whitespacesAndNewlines)
        if self.didReceiveHandshake && terminated.terminationStatus == 0 {
          self.updateState(.stopped)
        } else {
          let detail = reason.isEmpty
            ? L10n.tr("`batolin ui --app` exited with status \(terminated.terminationStatus).", "`batolin ui --app` 意外退出（退出码 \(terminated.terminationStatus)）。")
            : reason
          self.updateState(.failed(message: detail))
        }
      }
    }

    process = proc
    stdinPipe = inPipe
    stdoutPipe = outPipe
    stderrPipe = errPipe
    updateState(.starting(binaryPath: binaryPath))

    do {
      try proc.run()
    } catch {
      clearPipesAndCloseStdin()
      process = nil
      updateState(.failed(message: error.localizedDescription))
      return
    }

    // Close the child-facing pipe ends in the parent process immediately after spawn so EOF on
    // `stdinPipe.fileHandleForWriting` is delivered cleanly the instant we close it.
    try? inPipe.fileHandleForReading.close()
    try? outPipe.fileHandleForWriting.close()
    try? errPipe.fileHandleForWriting.close()

    let captured = proc
    DispatchQueue.main.asyncAfter(deadline: .now() + 15.0) { [weak self] in
      guard let self, self.process === captured, !self.didReceiveHandshake else { return }
      let hint = self.stderrTail.trimmingCharacters(in: .whitespacesAndNewlines)
      let msg = hint.isEmpty
        ? L10n.tr("Timed out waiting for `batolin ui --app` handshake (15s).", "等待 `batolin ui --app` 启动握手超时（15s）。")
        : hint
      self.stop()
      self.updateState(.failed(message: msg))
    }
  }

  public func stop() {
    let proc = process
    process = nil
    clearPipesAndCloseStdin()
    switch state {
    case .starting, .running:
      updateState(.stopped)
    case .stopped, .notInstalled, .contractMismatch, .failed:
      break
    }
    guard let proc, proc.isRunning else { return }
    let pid = proc.processIdentifier
    // Stdin EOF was just closed; give `batolin ui --app` time to exit cleanly before SIGTERM/SIGKILL.
    DispatchQueue.global(qos: .utility).async {
      let eofDeadline = Date().addingTimeInterval(1.0)
      while proc.isRunning && Date() < eofDeadline {
        Thread.sleep(forTimeInterval: 0.04)
      }
      if proc.isRunning {
        proc.terminate()
        let termDeadline = Date().addingTimeInterval(1.0)
        while proc.isRunning && Date() < termDeadline {
          Thread.sleep(forTimeInterval: 0.04)
        }
      }
      if proc.isRunning {
        kill(pid, SIGKILL)
      }
    }
  }

  public func stopSynchronously() {
    let proc = process
    process = nil
    clearPipesAndCloseStdin()
    state = .stopped
    guard let proc, proc.isRunning else { return }
    let pid = proc.processIdentifier
    let eofDeadline = Date().addingTimeInterval(1.0)
    while proc.isRunning && Date() < eofDeadline {
      Thread.sleep(forTimeInterval: 0.03)
    }
    if proc.isRunning {
      proc.terminate()
      let termDeadline = Date().addingTimeInterval(0.8)
      while proc.isRunning && Date() < termDeadline {
        Thread.sleep(forTimeInterval: 0.03)
      }
    }
    if proc.isRunning {
      kill(pid, SIGKILL)
    }
  }

  private func clearPipesAndCloseStdin() {
    stdoutPipe?.fileHandleForReading.readabilityHandler = nil
    stderrPipe?.fileHandleForReading.readabilityHandler = nil
    if let inHandle = stdinPipe?.fileHandleForWriting {
      try? inHandle.close()
    }
    stdinPipe = nil
    stdoutPipe = nil
    stderrPipe = nil
  }

  private func consumeStdout(_ chunk: String, binaryPath: String) {
    guard !didReceiveHandshake else { return }
    stdoutBuffer += chunk
    guard let newlineRange = stdoutBuffer.range(of: "\n") else { return }
    let firstLine = String(stdoutBuffer[..<newlineRange.lowerBound])
      .trimmingCharacters(in: .whitespacesAndNewlines)
    stdoutBuffer = ""
    // Never log `firstLine` — it contains the one-time token.
    didReceiveHandshake = true
    stdoutPipe?.fileHandleForReading.readabilityHandler = nil

    switch AppUiHandshake.parse(line: firstLine) {
    case .success(let handshake):
      if let prev = lastKnownVersion, !prev.isEmpty, !handshake.version.isEmpty, prev != handshake.version {
        onVersionChanged?(prev, handshake.version)
      }
      if !handshake.version.isEmpty {
        lastKnownVersion = handshake.version
      }
      guard let pid = process?.processIdentifier else { return }
      updateState(.running(handshake: handshake, pid: pid, binaryPath: binaryPath))

    case .failure(let err):
      // Unknown contract or malformed handshake: refuse to open any page and end the child via stdin EOF.
      updateState(.contractMismatch(error: err))
      stop()
    }
  }

  private func consumeStderr(_ chunk: String) {
    stderrTail += chunk
    if stderrTail.count > 2400 {
      stderrTail = String(stderrTail.suffix(2400))
    }
  }

  private func updateState(_ next: State) {
    state = next
    onStateChanged?(next)
  }

  private static func setCloseOnExec(_ fd: Int32) {
    guard fd >= 0 else { return }
    let flags = fcntl(fd, F_GETFD)
    if flags != -1 {
      _ = fcntl(fd, F_SETFD, flags | FD_CLOEXEC)
    }
  }
}
