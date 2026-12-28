// Whether a sandboxed seat's session, or one with batolin's tool alone, reaches batolin (4.11 "沙箱里的席位怎么回消息", 4.14, decision
// 0044): on an endpoint of its launch's own, or not at all, and why. A message is a way out for
// what the session can read, so by default not on a line with other people on it.

import { shared } from "../cloud/parties.ts";
import type { SeatEndpoints } from "./seat-endpoints.ts";
import type { CloudLines } from "./store/cloud-lines.ts";

/** Why such a session cannot reach batolin (4.14 `reply_blocked`). */
export type ReplyBlocked =
  | "declared"
  | "collaborators"
  | "line_pending"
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
  /** Whether it is for batolin's tool, and no sandbox has to let it through (4.14). */
  forTool?(host: string): boolean;
  /** Whether other people are on the line; null when that is not known yet. */
  others(line: string): boolean | null;
  platform?: NodeJS.Platform;
  /** One that was open is closed: other people are on its line now. */
  onClosed(l: SandboxedLaunch, why: ReplyBlocked): void;
  /** Nobody else is on its line any more: from its next batch on it reaches batolin again. */
  onReopened(l: SandboxedLaunch): void;
  /**
   * Whether seats of this host reach batolin is not what it was: its adapter, which starts a
   * session's next batch as it was told last, is to be told anew.
   */
  onChanged(host: string): void;
  /** One could not be made (`socket_failed`), and why. */
  onFailed(l: SandboxedLaunch, cause: string): void;
}

export interface Access {
  socket: string | null;
  blocked: ReplyBlocked | null;
}

/**
 * Whether a seat in this mode needs an endpoint of its own, by its host's `seat_socket_modes`. With
 * no mode written it is in the host's `usual` one; that not known, it is taken for one of them.
 */
export function needsEndpoint(
  modes: readonly string[] | undefined,
  mode: string | null,
  usual: string | undefined,
): boolean {
  const runsIn = mode ?? usual;
  return runsIn === undefined ? (modes ?? []).length > 0 : (modes ?? []).includes(runsIn);
}

/**
 * Whether other people take part in a line: not in one only here, nor in one on the cloud that says
 * whose it is and has no collaborators. Null for one that does not say, as one not pulled yet, and
 * for one that was on another cloud or hub, while this one has not said which lines it has here.
 */
export function othersOn(
  lines: Pick<CloudLines, "isJoined" | "isUnheard" | "get">,
  line: string,
): boolean | null {
  if (!lines.isJoined(line)) return lines.isUnheard(line) ? null : false;
  if (lines.get(line)?.owner == null) return null;
  return shared({ lines: lines as CloudLines }, line);
}

/** What became of a launch that needs an endpoint. */
interface Known {
  l: SandboxedLaunch;
  blocked: ReplyBlocked | null;
  /** Blocked only until it is known who is on its line. */
  unsure: boolean;
  /** Its session has had one: it is told when it is taken away for good. */
  had: boolean;
}

export class SeatAccess {
  private readonly o: SeatAccessOptions;
  /** By launch: those that need an endpoint, and what became of it. */
  private readonly known = new Map<string, Known>();

  constructor(o: SeatAccessOptions) {
    this.o = o;
  }

  /** Whether such a seat reaches batolin by an endpoint of its own or not at all. */
  needs(host: string, mode: string | null): boolean {
    return this.o.needs(host, mode);
  }

  /**
   * The endpoint of a launch, opened now unless it is; null when this seat has no use for one. One
   * once refused stays so until the next launch, but for who is on its line (recheck).
   */
  open(l: SandboxedLaunch): Access | null {
    if (!this.o.needs(l.kind, l.permission_mode)) return null;
    const k = this.known.get(l.launch) ?? { l, blocked: null, unsure: false, had: false };
    this.known.set(l.launch, k);
    const path = this.o.endpoints.path(l.launch);
    if (path !== null) return { socket: path, blocked: null };
    // What was not known is judged again once the line changes (recheck).
    if (k.blocked === null) this.judge(k);
    if (k.blocked !== null) return { socket: null, blocked: k.blocked };
    const got = this.o.endpoints.start(l.launch);
    if ("path" in got) {
      k.had = true;
      return { socket: got.path, blocked: null };
    }
    k.blocked = got.blocked;
    if ("cause" in got) this.o.onFailed(l, got.cause);
    return { socket: null, blocked: k.blocked };
  }

  /** Why a launch's session cannot reach batolin; null when it can, or needs nothing for it. */
  blocked(launch: string): ReplyBlocked | null {
    return this.known.get(launch)?.blocked ?? null;
  }

  /** Whether a launch's endpoint is open. */
  has(launch: string): boolean {
    return this.o.endpoints.path(launch) !== null;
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

  /**
   * The people on a line may have changed: what is open there and may not be is closed at once.
   * While it is not known who is there (a line joined, not pulled yet) nothing is said of it; one's
   * own after all, there is an endpoint again from the next batch on. The same once the others have
   * left, and only when it is known that nobody else is there: until then it stays as it is.
   */
  recheck(line: string): void {
    const changed = new Set<string>();
    for (const k of this.known.values()) {
      if (k.l.line !== line) continue;
      const before = k.blocked;
      if (before === "collaborators") {
        if (this.o.others(line) !== false) continue;
      } else if (before !== null && !k.unsure) continue;
      this.judge(k);
      if (k.blocked !== before) changed.add(k.l.kind);
      if (k.blocked === null) {
        if (before === "collaborators") {
          // Told that it can, one that never had any too: it is told when it cannot again.
          k.had = true;
          this.o.onReopened(k.l);
        }
        continue;
      }
      this.o.endpoints.stop(k.l.launch);
      if (!k.unsure && k.had) this.o.onClosed(k.l, k.blocked);
    }
    for (const host of changed) this.o.onChanged(host);
  }

  private judge(k: Known): void {
    const others = this.o.others(k.l.line);
    k.unsure = false;
    // Only macOS's sandbox has been seen to let one socket through and no other (4.11); where there
    // is no sandbox, any system that has such sockets does.
    const system = this.o.platform ?? process.platform;
    const can = this.o.forTool?.(k.l.kind) === true ? system !== "win32" : system === "darwin";
    const said = k.l.options[SOCKET_OPTION];
    if (!can) k.blocked = "platform";
    else if (said === "deny") k.blocked = "declared";
    else if (said === "allow" || others === false) k.blocked = null;
    else {
      k.unsure = others === null;
      k.blocked = k.unsure ? "line_pending" : "collaborators";
    }
  }
}
