import { type BigIntStats, chmodSync, lstatSync } from "node:fs";
import { checkOwnSocket } from "../files.ts";
import {
  type CheckedHome,
  type Paths,
  pathsFor,
  prepareHome,
  SOCKET_NAME,
  testHooks,
  UnsafeHomeError,
} from "../home.ts";
import { LocalLog } from "../log.ts";
import {
  PROTOCOL_VERSION,
  ProtocolError,
  type Reply,
  type Request,
} from "../protocol/placeholder.ts";
import { VERSION } from "../version.ts";
import { type Conn, Connections } from "./connections.ts";
import { acquireLock, releaseLock, socketAlive, tryUnlink } from "./lock.ts";

/** The local process: owns the socket and the lock of one data directory. */
export class LocalProcess {
  private readonly paths: Paths;
  private readonly log: LocalLog;
  private readonly net: Connections;

  constructor(paths: Paths, log: LocalLog) {
    this.paths = paths;
    this.log = log;
    this.net = new Connections(log, {
      dispatch: (conn, req) => dispatch(conn, req),
      closed: () => {},
    });
  }

  /**
   * Binds the socket inside the checked data directory (specification 4.2). The process
   * enters the directory and binds a relative name, so the directory bound in is the one
   * whose identity is compared, not whatever the path resolves to at bind time. Afterwards
   * the directory (by its path too, which clients use) and the socket are checked again,
   * so a replacement between check and bind is caught. Throws UnsafeHomeError on a mismatch.
   */
  async start(checked: CheckedHome): Promise<void> {
    process.chdir(this.paths.home);
    sameDirectory(".", checked, "after entering it");
    tryUnlink(SOCKET_NAME); // a leftover socket, removed only inside the checked directory
    await this.net.listen(SOCKET_NAME);
    try {
      testHooks.afterBind?.(this.paths.home);
      sameDirectory(".", checked, "after creating the socket");
      sameDirectory(this.paths.home, checked, "after creating the socket");
      // A socket, ours, one link (relative name: the checked directory this process is in).
      if (!checkOwnSocket(SOCKET_NAME)) {
        throw new UnsafeHomeError(`${this.paths.socket} is gone right after it was created`);
      }
      chmodSync(SOCKET_NAME, 0o600);
    } catch (err) {
      this.net.close();
      throw err;
    }
    this.log.write(`local process ${VERSION} started (pid ${process.pid})`);
  }

  stop(): void {
    this.net.close();
    tryUnlink(SOCKET_NAME); // relative: the directory this process bound in
    releaseLock(this.paths);
    this.log.write("local process stopped");
  }
}

// PLACEHOLDER: `hello` and `ping` only, until the specification defines the local protocol.
function dispatch(conn: Conn, req: Request): Reply {
  if (req.type === "hello") {
    if (req["v"] !== PROTOCOL_VERSION) {
      throw new ProtocolError(
        "unsupported_version",
        `protocol version ${JSON.stringify(req["v"])} is not supported (this process speaks ${PROTOCOL_VERSION})`,
      );
    }
    conn.greeted = true;
    return { version: VERSION, protocol: PROTOCOL_VERSION };
  }
  if (!conn.greeted) throw new ProtocolError("bad_request", "send hello first");
  if (req.type === "ping") return { pid: process.pid };
  throw new ProtocolError("bad_request", `unknown request type ${JSON.stringify(req.type)}`);
}

function sameDirectory(path: string, checked: CheckedHome, when: string): void {
  let st: BigIntStats;
  try {
    st = lstatSync(path, { bigint: true });
  } catch (err) {
    throw new UnsafeHomeError(
      `the data directory is gone ${when}: ${(err as NodeJS.ErrnoException).code ?? err}`,
    );
  }
  if (!st.isDirectory() || st.dev !== checked.dev || st.ino !== checked.ino) {
    throw new UnsafeHomeError(`the data directory was replaced ${when} (${path})`);
  }
}

/**
 * Runs the local process for `home` in the foreground. Resolves with the running process, or
 * with null if another one already serves this data directory. Throws UnsafeHomeError if the
 * data directory fails its check (nothing is created inside it then), or turns out to have
 * been replaced once the socket is bound.
 */
export async function runLocalProcess(home: string): Promise<LocalProcess | null> {
  process.umask(0o077);
  const checked = prepareHome(home);
  const paths = pathsFor(checked.path);
  // Nothing is written in the data directory (the log included) before the lock is ours.
  if (!(await acquireLock(paths))) {
    process.stderr.write("batolin: another local process holds local.pid; exiting\n");
    return null;
  }
  const log = new LocalLog(paths.log);
  let serving: boolean;
  try {
    // Throws for a socket that is not ours: that is a refusal to start, never a reason to
    // give way to it.
    serving = await socketAlive(paths.socket);
  } catch (err) {
    releaseLock(paths);
    if (err instanceof UnsafeHomeError) log.write(`refusing to start: ${err.message}`);
    throw err;
  }
  if (serving) {
    // A local process that lost its pid file is still serving: leave it be.
    tryUnlink(paths.pid);
    log.write("another local process is already listening; exiting");
    return null;
  }
  const local = new LocalProcess(paths, log);
  try {
    await local.start(checked);
  } catch (err) {
    releaseLock(paths);
    if (err instanceof UnsafeHomeError) log.write(`refusing to start: ${err.message}`);
    throw err;
  }
  return local;
}
