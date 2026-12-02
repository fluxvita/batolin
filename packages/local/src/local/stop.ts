import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { checkOwnSocket } from "../files.ts";
import { checkHome, pathsFor } from "../home.ts";
import { encodeFrame } from "../protocol/frame.ts";
import { PROTOCOL_VERSION } from "../protocol/placeholder.ts";
import { liveLockHolder } from "./lock.ts";

/** How long to wait for the answering process to say its pid. */
const PID_TIMEOUT_MS = 1000;
const STOP_WAIT_MS = 3000;

export type StopResult =
  | { stopped: true; pid: number }
  | { stopped: false; pid: number | null; reason: "not_running" | "timeout" };

/**
 * Checks the data directory and its socket as a client does, then stops the local process of
 * `home` with SIGTERM and waits for it to exit. The process that
 * answers on the socket is the one to stop, so it is asked for its pid (local.pid may be gone);
 * the pid file is the fallback for one that holds the lock but is not listening yet, used only
 * while the lock is live: a stale pid file may name an unrelated process that reused the pid.
 */
export async function stopLocalProcess(home: string): Promise<StopResult> {
  // The same checks as a client: a pid reported over a socket someone else controls must
  // never be signalled. Throws UnsafeHomeError (or UnsafeFileError for the socket).
  if (!existsSync(resolve(home))) return { stopped: false, pid: null, reason: "not_running" };
  const paths = pathsFor(checkHome(home).path);
  checkOwnSocket(paths.socket);
  const pid = (await answeringPid(paths.socket)) ?? (await liveLockHolder(paths));
  try {
    if (pid === null) throw new Error("no local process");
    process.kill(pid, "SIGTERM");
  } catch {
    return { stopped: false, pid, reason: "not_running" };
  }
  const deadline = Date.now() + STOP_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return { stopped: true, pid };
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  return { stopped: false, pid, reason: "timeout" };
}

/**
 * Asks the process answering on the socket for its pid, giving up after PID_TIMEOUT_MS: a
 * stuck process (stopped, hung) still accepts connections but never answers, and that is when
 * stopping it is needed most.
 */
function answeringPid(socketPath: string): Promise<number | null> {
  return new Promise((resolve) => {
    const socket = createConnection(socketPath);
    const done = (pid: number | null) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(pid);
    };
    const timer = setTimeout(() => done(null), PID_TIMEOUT_MS);
    socket.on("error", () => done(null));
    socket.on("close", () => done(null)); // closed without an answer: fall back at once
    socket.on("connect", () => {
      socket.write(encodeFrame({ type: "hello", rid: 1, v: PROTOCOL_VERSION }));
      socket.write(encodeFrame({ type: "ping", rid: 2 }));
    });
    let buffer = "";
    socket.on("data", (d: Buffer) => {
      buffer += d.toString("utf8");
      for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
        const frame = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        try {
          const reply = JSON.parse(frame) as Record<string, unknown>;
          if (reply["rid"] !== 2) continue;
          const pid = reply["pid"];
          return done(Number.isInteger(pid) && (pid as number) > 0 ? (pid as number) : null);
        } catch {
          return done(null);
        }
      }
      if (buffer.length > 1 << 20) done(null);
    });
  });
}
