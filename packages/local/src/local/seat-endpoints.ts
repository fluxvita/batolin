// The endpoints of sandboxed seats (4.14 "席位专用的端点", decision 0044): one unix socket for each
// launch, `<data directory>/s/<random>.sock`, which the host's sandbox lets the session reach in
// place of batolin's own. Which one a connection came in on says whose it is, and nothing else.

import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

/** The directory of them, in the data directory. */
export const SEAT_SOCKETS = "s";

/** The longest path a unix socket may have, in bytes (sun_path, less its end). */
export const SOCKET_PATH_MAX = process.platform === "darwin" ? 103 : 107;

export interface SeatEndpointsOptions {
  /** The data directory. */
  home: string;
  /** A connection on the endpoint of `launch`. */
  accept(socket: Socket, launch: string): void;
  /** The endpoint of `launch` is closed next, and the connections on it with it. */
  ending?(launch: string): void;
  log(line: string): void;
  /** For tests. */
  pathMax?: number;
}

/** Why there is no endpoint (4.14 `reply_blocked`). */
export type NoEndpoint = { blocked: "socket_path" } | { blocked: "socket_failed"; cause: string };

interface Endpoint {
  path: string;
  server: Server;
  sockets: Set<Socket>;
}

export class SeatEndpoints {
  private readonly open = new Map<string, Endpoint>();
  private readonly o: SeatEndpointsOptions;

  constructor(o: SeatEndpointsOptions) {
    this.o = o;
  }

  /**
   * Opens the endpoint of a launch; its real path, as a sandbox compares it, or why there is none:
   * the path would be too long, or it could not be made, with the cause.
   */
  start(launch: string): { path: string } | NoEndpoint {
    this.stop(launch);
    let path: string;
    try {
      path = join(this.dir(), `${randomBytes(9).toString("hex")}.sock`);
    } catch (error) {
      return { blocked: "socket_failed", cause: (error as Error).message };
    }
    if (Buffer.byteLength(path) > (this.o.pathMax ?? SOCKET_PATH_MAX)) {
      return { blocked: "socket_path" };
    }
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      // One that came in as the endpoint was closed is nobody's.
      if (this.open.get(launch)?.server !== server) return void socket.destroy();
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      this.o.accept(socket, launch);
    });
    server.on("error", (error) => this.o.log(`seat endpoint: ${error.message}`));
    // Bound within the call: only an error is told later.
    server.listen(path);
    try {
      if (!server.listening) throw new Error("it could not be bound");
      chmodSync(path, 0o600);
    } catch (error) {
      server.close();
      return { blocked: "socket_failed", cause: (error as Error).message };
    }
    this.open.set(launch, { path, server, sockets });
    return { path };
  }

  /** The path of a launch's endpoint; null when it has none. */
  path(launch: string): string | null {
    return this.open.get(launch)?.path ?? null;
  }

  /** Closes and removes a launch's endpoint, and ends the connections on it. */
  stop(launch: string): void {
    const e = this.open.get(launch);
    if (e === undefined) return;
    this.open.delete(launch);
    // Its file goes with it.
    e.server.close();
    this.o.ending?.(launch);
    for (const s of e.sockets) s.destroySoon();
  }

  stopAll(): void {
    for (const launch of [...this.open.keys()]) this.stop(launch);
  }

  /** Removes what an earlier local process left: none of it is anybody's any more. */
  clean(): void {
    try {
      const dir = this.dir();
      for (const name of readdirSync(dir)) {
        if (name.endsWith(".sock") && lstatSync(join(dir, name)).isSocket()) {
          unlinkSync(join(dir, name));
        }
      }
    } catch (error) {
      this.o.log(`seat endpoint: ${(error as Error).message}`);
    }
  }

  /**
   * The directory, made for its owner only. One that is there and is a link, another's, or open to
   * others is neither used nor changed: whoever made it so may have something in it.
   */
  private dir(): string {
    const dir = join(realpathSync.native(this.o.home), SEAT_SOCKETS);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.uid !== process.getuid?.()) {
      throw new Error(`${dir} is not a directory of this user`);
    }
    if ((st.mode & 0o777) !== 0o700) {
      throw new Error(`${dir} has mode ${(st.mode & 0o777).toString(8)}, not 700`);
    }
    return dir;
  }
}
