import { spawn } from "node:child_process";
import { existsSync, lstatSync, unlinkSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { withoutSessionVariables } from "./env.ts";
import { checkOwnSocket, createOwnFile, readOwnFile, UnsafeFileError } from "./files.ts";
import {
  type CheckedHome,
  checkHome,
  HOME_ENV,
  type Paths,
  pathsFor,
  prepareHome,
} from "./home.ts";
import { encodeFrame, FrameDecoder } from "./protocol/frame.ts";
import { type ErrorCode, PROTOCOL_VERSION } from "./protocol/placeholder.ts";

// Replies can be large, so the client accepts frames far larger than the local process
// accepts from clients.
const MAX_INBOUND_FRAME_BYTES = 64 * 1024 * 1024;
const SPAWN_WAIT_MS = 5000;
const STALE_SPAWN_LOCK_MS = 10_000;

/** The local process answered a request with an error. */
export class RequestError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** The local process is not reachable (not running, or the connection dropped). */
export class LocalUnavailable extends Error {}

export type Push = Record<string, unknown> & { type: string };
type Response = Record<string, unknown> & { ok: boolean };

interface Pending {
  resolve: (r: Response) => void;
  reject: (e: Error) => void;
}

export interface ConnectOptions {
  /** Start the local process if nothing answers (default true). */
  autospawn?: boolean;
}

/** A connection to the local process: pairs replies with requests by `rid`. */
export class Client {
  private readonly socket: Socket;
  private readonly pending = new Map<number, Pending>();
  private nextRid = 1;
  private pushHandler: (push: Push) => void = () => {};
  private closeHandler: () => void = () => {};
  private closed = false;

  private constructor(socket: Socket) {
    this.socket = socket;
    const decoder = new FrameDecoder(
      MAX_INBOUND_FRAME_BYTES,
      (frame) => this.onFrame(frame),
      () => socket.destroy(),
    );
    socket.on("data", (data) => decoder.push(data));
    socket.on("error", () => {});
    socket.on("close", () => {
      this.closed = true;
      for (const p of this.pending.values())
        p.reject(new LocalUnavailable("connection to the local process lost"));
      this.pending.clear();
      this.closeHandler();
    });
  }

  /**
   * Connects to the local process of `home` and says hello. The data directory is checked
   * first, as the local process checks it (specification 4.2): a directory that fails is not
   * connected to, since another user could have prepared it, socket included, to collect what
   * clients send. Throws UnsafeHomeError then, before connecting or starting anything.
   */
  static async connect(home: string, options: ConnectOptions = {}): Promise<Client> {
    let checked: CheckedHome;
    if (options.autospawn === false) {
      if (!existsSync(resolve(home))) {
        throw new LocalUnavailable(`the local process is not running (no ${resolve(home)})`);
      }
      checked = checkHome(home);
    } else {
      checked = prepareHome(home);
    }
    const paths = pathsFor(checked.path);
    let socket: Socket;
    try {
      socket = await openSocket(paths.socket);
    } catch (err) {
      if (err instanceof UnsafeFileError) throw err;
      if (options.autospawn === false) {
        throw new LocalUnavailable(
          `the local process is not running (no answer on ${paths.socket})`,
        );
      }
      socket = await spawnAndConnect(paths);
    }
    const client = new Client(socket);
    // PLACEHOLDER handshake; see protocol/placeholder.ts.
    await client.request("hello", { v: PROTOCOL_VERSION });
    return client;
  }

  onPush(handler: (push: Push) => void): void {
    this.pushHandler = handler;
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  /** Resolves with the reply, or rejects with RequestError / LocalUnavailable. */
  request(type: string, payload: Record<string, unknown> = {}): Promise<Response> {
    if (this.closed) {
      return Promise.reject(new LocalUnavailable("connection to the local process lost"));
    }
    const rid = this.nextRid++;
    return new Promise((resolve, reject) => {
      this.pending.set(rid, { resolve, reject });
      this.socket.write(encodeFrame({ ...payload, rid, type }));
    });
  }

  close(): void {
    this.socket.end();
  }

  private onFrame(frame: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(frame) as Record<string, unknown>;
    } catch {
      return;
    }
    const rid = msg["rid"];
    if (typeof rid === "number" && this.pending.has(rid)) {
      const p = this.pending.get(rid) as Pending;
      this.pending.delete(rid);
      if (msg["ok"] === true) p.resolve(msg as Response);
      else
        p.reject(
          new RequestError(msg["code"] as ErrorCode, String(msg["message"] ?? "request failed")),
        );
      return;
    }
    if (typeof msg["type"] === "string") this.pushHandler(msg as Push);
  }
}

/**
 * Connects to the socket at `path` after checking it is ours (checkOwnSocket). Rejects with
 * UnsafeFileError for a socket that is not ours, and with the connect error otherwise.
 */
function openSocket(path: string): Promise<Socket> {
  try {
    if (!checkOwnSocket(path)) {
      return Promise.reject(Object.assign(new Error(`no socket at ${path}`), { code: "ENOENT" }));
    }
  } catch (err) {
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const s = createConnection(path);
    s.once("connect", () => {
      s.removeAllListeners("error");
      resolve(s);
    });
    s.once("error", reject);
  });
}

/**
 * Starts a detached local process unless another client is already doing so, then waits
 * until the socket answers. `local.spawn.lock` makes concurrent callers converge on one spawn.
 */
async function spawnAndConnect(paths: Paths): Promise<Socket> {
  const deadline = Date.now() + SPAWN_WAIT_MS;
  let spawned = false;
  while (Date.now() < deadline) {
    try {
      return await openSocket(paths.socket);
    } catch (err) {
      if (err instanceof UnsafeFileError) throw err;
      // Not up yet.
    }
    if (!spawned && takeSpawnLock(paths.spawnLock)) {
      try {
        try {
          return await openSocket(paths.socket);
        } catch (err) {
          if (err instanceof UnsafeFileError) throw err;
          // Still nobody; we spawn.
        }
        const child = startDetached(paths.home);
        spawned = true;
        try {
          const socket = await pollSocket(paths.socket, deadline, child);
          if (socket !== null) return socket;
        } finally {
          child.release();
        }
      } finally {
        tryUnlink(paths.spawnLock);
      }
    }
    await sleep(20);
  }
  throw new LocalUnavailable(`the local process did not come up within ${SPAWN_WAIT_MS} ms`);
}

async function pollSocket(path: string, deadline: number, child: Spawned): Promise<Socket | null> {
  while (Date.now() < deadline) {
    const refusal = child.refusal();
    if (refusal !== null) throw new LocalUnavailable(`the local process did not start: ${refusal}`);
    try {
      return await openSocket(path);
    } catch (err) {
      if (err instanceof UnsafeFileError) throw err;
      await sleep(15);
    }
  }
  return null;
}

function takeSpawnLock(path: string): boolean {
  if (createOwnFile(path, `${process.pid}\n`)) return true;
  if (spawnLockIsStale(path)) tryUnlink(path);
  return false;
}

/** True while some live process holds the spawn lock (a stale leftover does not count). */
export function spawnInProgress(path: string): boolean {
  return existsSync(path) && !spawnLockIsStale(path);
}

function spawnLockIsStale(path: string): boolean {
  try {
    if (Date.now() - lstatSync(path).mtimeMs > STALE_SPAWN_LOCK_MS) return true;
  } catch {
    return false; // gone meanwhile
  }
  const content = readOwnFile(path); // throws UnsafeFileError for a file that is not ours
  if (content === null) return false;
  const pid = Number.parseInt(content, 10);
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** The entry point next to this module: main.ts when run from source, main.js when built. */
export const LOCAL_MAIN = fileURLToPath(
  new URL(`./local/main${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`, import.meta.url),
);

interface Spawned {
  /** What the process said on stderr if it exited unsuccessfully; null while it runs. */
  refusal(): string | null;
  /** Stops listening to the process and lets this one exit without it. */
  release(): void;
}

/**
 * Starts the local process without the calling session's variables, detached from the
 * caller's process tree: `detached: true` makes Node call setsid(), so it leads a new session
 * and process group and is not taken for part of the calling session (specification 4.14). Its stderr is
 * read until the socket answers, so a refusal to start reaches the caller with its reason.
 */
function startDetached(home: string): Spawned {
  const env = withoutSessionVariables({ ...process.env, [HOME_ENV]: home });
  const child = spawn(process.execPath, [LOCAL_MAIN], {
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
    env,
  });
  let stderr = "";
  let failed: number | null = null;
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (d: string) => {
    if (stderr.length < 4096) stderr += d;
  });
  child.on("error", () => {
    failed = -1;
  });
  child.on("exit", (code) => {
    if (code !== 0) failed = code ?? -1;
  });
  return {
    refusal: () => {
      if (failed === null) return null;
      const text = stderr.trim().replace(/^batolin: (refusing to start: )?/, "");
      return text !== "" ? text : `exited with code ${failed}`;
    },
    release: () => {
      child.stderr?.destroy();
      child.unref();
    },
  };
}

function tryUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
