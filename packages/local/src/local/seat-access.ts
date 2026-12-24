// Whether a sandboxed seat's session reaches batolin (4.11 "沙箱里的席位怎么回消息", 4.14, decision
// 0044): on an endpoint of its launch's own, or not at all, and why. A message is a way out for
// what the session can read, so by default not on a line with other people on it.

import { shared } from "../cloud/parties.ts";
import type { SeatEndpoints } from "./seat-endpoints.ts";
import type { CloudLines } from "./store/cloud-lines.ts";

/** Why such a session cannot reach batolin (4.14 `reply_blocked`). */
export type ReplyBlocked =
  | "declared"
  | "collaborators"
  | "platform"
  | "socket_path"
  | "socket_failed";

/** `start.options.batolin_socket` (4.11): over the default, either way. */
export const SOCKET_OPTION = "batolin_socket";

/** A launch, or an instance of ours that runs on. */
export interface SandboxedLaunch {
  launch: string;
  line: string;
  seat: string;
  kind: string;
  permission_mode: string | null;
  options: Readonly<Record<string, string>>;
}

export interface SeatAccessOptions {
  endpoints: Pick<SeatEndpoints, "start" | "stop" | "path">;
  /** Whether this host's sandbox keeps a session in this mode from batolin's own endpoint. */
  needs(host: string, mode: string | null): boolean;
  /** Whether only this user's devices are on the line; false too when that is not known. */
  ownOnly(line: string): boolean;
  platform?: NodeJS.Platform;
  /** One that was open is closed: other people are on its line now. */
  onClosed(l: SandboxedLaunch, why: ReplyBlocked): void;
  /** One could not be made (`socket_failed`), and why. */
  onFailed(l: SandboxedLaunch, cause: string): void;
}

export interface Access {
  socket: string | null;
  blocked: ReplyBlocked | null;
}

/**
 * Whether a seat in this mode needs an endpoint of its own, by its host's `seat_socket_modes`. With
 * no mode written it is in the host's own default, which is not known here: taken for one of them.
 */
export function needsEndpoint(modes: readonly string[] | undefined, mode: string | null): boolean {
  return mode === null ? (modes ?? []).length > 0 : (modes ?? []).includes(mode);
}

/**
 * Whether only this user's devices are on a line: one only here, or one on the cloud that says
 * whose it is and has no collaborators. One not pulled yet says nothing: not known, so no.
 */
export function ownOnly(lines: Pick<CloudLines, "isJoined" | "get">, line: string): boolean {
  if (!lines.isJoined(line)) return true;
  return lines.get(line)?.owner != null && !shared({ lines: lines as CloudLines }, line);
}

export class SeatAccess {
  private readonly o: SeatAccessOptions;
  /** By launch: those that need an endpoint, and what became of it. */
  private readonly known = new Map<string, { l: SandboxedLaunch; blocked: ReplyBlocked | null }>();

  constructor(o: SeatAccessOptions) {
    this.o = o;
  }

  /**
   * The endpoint of a launch, opened now unless it is; null when this seat has no use for one. One
   * once refused stays so until the next launch.
   */
  open(l: SandboxedLaunch): Access | null {
    if (!this.o.needs(l.kind, l.permission_mode)) return null;
    const had = this.known.get(l.launch);
    const path = this.o.endpoints.path(l.launch);
    if (had !== undefined && (had.blocked !== null || path !== null)) {
      return { socket: path, blocked: had.blocked };
    }
    const policy = this.refusal(l);
    const r = policy === null ? this.o.endpoints.start(l.launch) : { blocked: policy };
    const blocked = "path" in r ? null : r.blocked;
    if ("cause" in r) this.o.onFailed(l, r.cause);
    this.known.set(l.launch, { l, blocked });
    return { socket: "path" in r ? r.path : null, blocked };
  }

  /** Why a launch's session cannot reach batolin; null when it can, or needs nothing for it. */
  blocked(launch: string): ReplyBlocked | null {
    return this.known.get(launch)?.blocked ?? null;
  }

  /** Closes what belongs to none of these launches: over, failed or replaced. */
  keep(launches: Iterable<string>): void {
    const live = new Set(launches);
    for (const launch of [...this.known.keys()]) {
      if (live.has(launch)) continue;
      this.known.delete(launch);
      this.o.endpoints.stop(launch);
    }
  }

  /** The people on a line may have changed: what is open there and may not be is closed at once. */
  recheck(line: string): void {
    for (const k of this.known.values()) {
      if (k.l.line !== line || k.blocked !== null) continue;
      const why = this.refusal(k.l);
      if (why === null) continue;
      k.blocked = why;
      this.o.endpoints.stop(k.l.launch);
      this.o.onClosed(k.l, why);
    }
  }

  private refusal(l: SandboxedLaunch): ReplyBlocked | null {
    // Only macOS's sandbox has been seen to let one socket through and no other (4.11).
    if ((this.o.platform ?? process.platform) !== "darwin") return "platform";
    const said = l.options[SOCKET_OPTION];
    if (said === "deny") return "declared";
    if (said === "allow") return null;
    return this.o.ownOnly(l.line) ? null : "collaborators";
  }
}
