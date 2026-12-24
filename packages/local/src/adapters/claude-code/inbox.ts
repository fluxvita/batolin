// Writing a `deliver` event into a session's inbox socket (specification 4.11;
// research/claude-code-probes §1, §3, §5a, §10.4, §10.5).
//
// One JSON line per batch: `{"type":"user","message":{"role":"user","content":<text>}}`.
// - `now`: no `priority` field. Wakes an idle session; mid-turn it goes in between two tool calls.
// - `turn`: `"priority":"later"`. Wakes an idle session; mid-turn it waits for the turn to end.
//   Only on probed host versions (version.ts).
// - Never a sender address: neither the line's `from` field nor the host's
//   `<cross-session-message>` wrapping. With one, the session replies straight to that address with
//   the host's own tool, around the local process's rules, limits and log (§10.5).
// - No auth line: it is optional on macOS and Linux (§1), and the token belongs to the session.
//
// The socket gives no receipt. Success means every byte was accepted by the operating system's
// socket, which is the moment the local process counts as handed over (4.14, "收件的各步").

import { lstatSync, realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import type { DeliveryMode } from "./types.ts";

/** Where the host puts its sessions' inbox sockets (§5a): `<dir>/<pid>.sock`. */
export const DEFAULT_SOCKET_DIR = "/tmp/cc-socks";

export function inboxSocketPath(pid: number, dir: string = DEFAULT_SOCKET_DIR): string {
  return join(dir, `${pid}.sock`);
}

export type InboxFailure =
  /** The mode cannot go through the socket at all (`passive`, `hold`). */
  | "mode_not_pushable"
  /** `turn` was asked for on a host version where `"priority":"later"` was not probed. */
  | "turn_unsupported"
  /** The socket directory or the socket is not what the host would have made (see checkSocket). */
  | "socket_untrusted"
  /** There is no socket for this pid: the session is gone. */
  | "no_socket"
  /** Nothing listens on the socket: a leftover of a killed session (§8.3). */
  | "refused"
  | "timeout"
  | "io_error";

/**
 * The outcome of writing one batch:
 * - `written`: every byte was accepted by the socket.
 * - `failed`: nothing was written (the batch was refused, or the connection never opened). The
 *   batch definitely did not enter the session: report `inbox.ack` with stage `failed`.
 * - `uncertain`: the connection opened and writing started, then something went wrong. Some or all
 *   of the line may have reached the host, so this is not a definite failure (4.14, "收件的各步");
 *   do not ack `failed`, leave the messages handed.
 */
export type InboxResult =
  | { status: "written" }
  | { status: "failed"; reason: InboxFailure; detail: string }
  | { status: "uncertain"; reason: "timeout" | "io_error"; detail: string };

/** Failures of a session that cannot take a batch now, and may later (4.14 `can_retry`). */
export const CAN_RETRY: ReadonlySet<InboxFailure> = new Set(["no_socket", "refused", "timeout"]);

type Failed = Extract<InboxResult, { status: "failed" }>;

function failed(reason: InboxFailure, detail: string): Failed {
  return { status: "failed", reason, detail };
}

/**
 * The line to write for one batch, or the reason it cannot be written. Ends with a newline.
 */
export function encodeInboxLine(
  mode: DeliveryMode,
  text: string,
  turnSupported: boolean,
): { ok: true; line: string } | ({ ok: false } & Failed) {
  const line: Record<string, unknown> = {
    type: "user",
    message: { role: "user", content: text },
  };
  if (mode === "turn") {
    if (!turnSupported) {
      return {
        ok: false,
        ...failed(
          "turn_unsupported",
          "this host version is not in the table of versions probed for turn",
        ),
      };
    }
    line["priority"] = "later";
  } else if (mode !== "now") {
    return {
      ok: false,
      ...failed("mode_not_pushable", `${mode} cannot be pushed through the inbox socket`),
    };
  }
  return { ok: true, line: `${JSON.stringify(line)}\n` };
}

/**
 * Checks that the socket is one the host made for this user: the socket directory (symbolic links
 * resolved) is a directory owned by this user with no group or other permissions, as the host
 * creates it (§10.5), and the socket is a socket owned by this user. Otherwise another user could
 * have placed a listener there first and collect the messages. This is a guardrail against a
 * planted path, not a boundary: within one operating system user nothing is (specification 8.1).
 * Returns null when the socket may be used. Never throws.
 */
export function checkSocket(path: string, dir: string, uid: number): Failed | null {
  let d: ReturnType<typeof lstatSync>;
  let realDir: string;
  try {
    realDir = realpathSync(dir);
    d = lstatSync(realDir);
  } catch (error) {
    return failed("no_socket", `${dir}: ${(error as Error).message}`);
  }
  if (!d.isDirectory() || d.uid !== uid || (d.mode & 0o077) !== 0) {
    return failed(
      "socket_untrusted",
      `${realDir} must be a directory owned by uid ${uid} with mode 0700`,
    );
  }
  let s: ReturnType<typeof lstatSync>;
  try {
    s = lstatSync(path);
  } catch (error) {
    return failed("no_socket", `${path}: ${(error as Error).message}`);
  }
  if (!s.isSocket() || s.uid !== uid) {
    return failed("socket_untrusted", `${path} must be a socket owned by uid ${uid}`);
  }
  return null;
}

export interface WriteInboxOptions {
  pid: number;
  mode: DeliveryMode;
  text: string;
  turnSupported: boolean;
  socketDir?: string;
  timeoutMs?: number;
  /** The user the socket must belong to; defaults to this process's user. */
  uid?: number;
}

/**
 * Writes one batch into the session's inbox socket. Never rejects: resolves `written` once every
 * byte has been accepted by the socket, `failed` when nothing was written, and `uncertain` when
 * writing started and then broke off (see InboxResult).
 */
export function writeInbox(options: WriteInboxOptions): Promise<InboxResult> {
  const encoded = encodeInboxLine(options.mode, options.text, options.turnSupported);
  if (!encoded.ok) return Promise.resolve(failed(encoded.reason, encoded.detail));
  const dir = options.socketDir ?? DEFAULT_SOCKET_DIR;
  const path = inboxSocketPath(options.pid, dir);
  const uid = options.uid ?? process.getuid?.() ?? -1;
  const refused = checkSocket(path, dir, uid);
  if (refused) return Promise.resolve(refused);

  return new Promise((resolve) => {
    let settled = false;
    // Set once the connection is open and the line is handed to the socket: from then on an error
    // no longer proves that nothing reached the host.
    let writing = false;
    const settle = (result: InboxResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const socket = createConnection({ path });
    const timer = setTimeout(() => {
      const detail = `${path}: no completion in time`;
      settle(
        writing ? { status: "uncertain", reason: "timeout", detail } : failed("timeout", detail),
      );
    }, options.timeoutMs ?? 5_000);
    socket.on("error", (error: NodeJS.ErrnoException) => {
      const detail = `${path}: ${error.message}`;
      if (writing) {
        settle({ status: "uncertain", reason: "io_error", detail });
        return;
      }
      const reason: InboxFailure =
        error.code === "ENOENT"
          ? "no_socket"
          : error.code === "ECONNREFUSED"
            ? "refused"
            : "io_error";
      settle(failed(reason, detail));
    });
    socket.on("connect", () => {
      writing = true;
      // The end callback runs once the data has been handed to the operating system, or with the
      // error when the connection broke off first (the peer closed it after reading part).
      socket.end(encoded.line, (error?: Error | null) =>
        settle(
          error
            ? { status: "uncertain", reason: "io_error", detail: `${path}: ${error.message}` }
            : { status: "written" },
        ),
      );
    });
  });
}
