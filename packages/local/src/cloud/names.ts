// Names on the lines this device takes part in (5.0, 5.10 name.register): which this device
// holds, and registering one with the control plane.
//
// Which names this device holds goes by the cache of the cloud's lines (sync.pull's names whose
// device is this one): the control plane's copy is the authority, and no other is kept. Between
// a name.register or name.unregister answered and a pull begun after the answer landing, the
// answer is kept in memory over the cache; a pull begun before it that lands late does not
// replace it (its snapshot may not show the change). (A restart in that gap, offline, loses
// it: a seat registered for the moment keeps working by its local record; a declared seat
// waits for the next connection.)
//
// Registering needs the control plane to judge that the name is unique on the line: offline, it
// is refused with `offline`, not queued (5.0 "离线时登记"). A name already this device's is
// answered with its holder, unchanged (5.10). Taken by another device, it is refused with
// `name_taken` (4.14), naming the device when it is the same user's (5.0). Not allowed by the
// rules, it is refused with `not_allowed`.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { CloudLines } from "../local/store/cloud-lines.ts";
import { ConnectionLost } from "./connection.ts";
import type { Upstream } from "./deployment.ts";
import type { HubOp } from "./line-names.ts";

export type NameKind = "seat" | "source";

export interface CloudNamesOptions {
  /** What this device is joined to, as a person is told (deployment.ts); absent: the cloud. */
  upstream?: () => Upstream;
  lines: CloudLines;
  /** This device's id on the cloud (cloud.json's device_id), or null when not joined. */
  deviceId(): string | null;
  /** A request on the connection (CloudLink.request): rejects with offline when unanswered. */
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The process's, when it has more than one of these; absent: its own. */
  locks?: NameLocks;
}

/**
 * One registration or unregistration of a name at a time, by line and name: what comes next
 * waits for what is going (seat.register, seat.unregister and the declared seats share it). One for
 * the whole process, whatever hubs it is on: a line joins one, or goes to another, while a name of
 * it is being claimed, and what its new hub does with the name waits for that all the same.
 */
export class NameLocks {
  private readonly going = new Map<string, Promise<void>>();

  async run<T>(line: string, name: string, fn: () => Promise<T>): Promise<T> {
    const key = `${line}\0${name}`;
    for (let g = this.going.get(key); g !== undefined; g = this.going.get(key)) await g;
    let finished!: () => void;
    this.going.set(
      key,
      new Promise<void>((r) => {
        finished = r;
      }),
    );
    try {
      return await fn();
    } finally {
      this.going.delete(key);
      finished();
    }
  }
}

export class CloudNames {
  /** Shared by everything that registers or unregisters a name on this device. */
  readonly locks: NameLocks;
  private readonly o: CloudNamesOptions;

  /** What this device is joined to, as a person is told. */
  private up(): Upstream {
    return this.o.upstream?.() ?? "the cloud";
  }
  /**
   * Names registered (answered) not yet pulled, by device and line, each with the last pull
   * begun when answered (CloudLines.lastPullBegun): another device (cloud.json naming another)
   * does not inherit them.
   */
  private readonly answered = new Map<string, Map<string, number>>();
  /** Names unregistered not yet pulled, likewise. */
  private readonly released = new Map<string, Map<string, number>>();
  /** The holder name.register answered, by device, line and name (read while answered). */
  private readonly holders = new Map<string, number>();

  constructor(o: CloudNamesOptions) {
    this.o = o;
    this.locks = o.locks ?? new NameLocks();
  }

  /** Whether `line` is one this device takes part in on the cloud. */
  isJoined(line: string): boolean {
    return this.o.lines.isJoined(line);
  }

  /** Whether this device holds `name` (of `kind`) on `line`, as far as it knows. */
  holds(line: string, kind: NameKind, name: string): boolean {
    const device = this.o.deviceId();
    if (device === null) return false;
    const cached = this.o.lines.get(line);
    if (cached === null) return false;
    // Unregistered and not pulled since: no longer this device's, whatever the cache says.
    if (this.standing(this.released, device, line, `${kind}:${name}`)) return false;
    if (cached.names.some((n) => n.kind === kind && n.name === name && n.device === device)) {
      return true;
    }
    return this.standing(this.answered, device, line, `${kind}:${name}`);
  }

  /**
   * The control plane's current holder of `name` on `line` for this device (4.14 `from` as of
   * !227: a new instance's name carries it): the one name.register answered, until a pull
   * begun after brings it; else the cache's; null when this device does not hold the name.
   */
  holderOf(line: string, kind: NameKind, name: string): number | null {
    const device = this.o.deviceId();
    if (device === null || !this.holds(line, kind, name)) return null;
    if (this.standing(this.answered, device, line, `${kind}:${name}`)) {
      const h = this.holders.get(`${device}\0${line}\0${kind}:${name}`);
      if (h !== undefined) return h;
    }
    const cached = this.o.lines
      .get(line)
      ?.names.find((n) => n.kind === kind && n.name === name && n.device === device);
    return cached?.holder ?? null;
  }

  /**
   * Whether `name` (of `kind`) is a name on `line`, any device's, as far as this device knows:
   * one it holds (answers not pulled yet included), or another device's in the cache. One the
   * cache shows as this device's but it no longer holds (unregistered, not pulled since) is not.
   */
  named(line: string, kind: NameKind, name: string): boolean {
    if (this.holds(line, kind, name)) return true;
    const device = this.o.deviceId();
    const cached = this.o.lines.get(line)?.names.find((n) => n.kind === kind && n.name === name);
    return cached !== undefined && cached.device !== device;
  }

  /**
   * Registers `name` with the control plane (5.10 name.register); its holder. Throws
   * ProtocolError: offline (not connected), name_taken (another device's), not_allowed (the
   * rules), internal (anything else the cloud answers).
   */
  async register(line: string, kind: NameKind, name: string): Promise<number> {
    let reply: Record<string, unknown>;
    try {
      reply = await this.o.request("name.register", { line, kind, name });
    } catch (err) {
      // CloudLink.request says offline (sent or not); a raw ConnectionLost likewise.
      if (
        err instanceof ConnectionLost ||
        (err instanceof ProtocolError && err.code === "offline")
      ) {
        throw new ProtocolError(
          "offline",
          `registering ${name} on line ${line} needs ${this.up()}: ${err.message}`,
          err instanceof ProtocolError ? err.extra : {},
        );
      }
      throw err;
    }
    if (reply["ok"] === true) {
      const result = (reply["result"] ?? {}) as Record<string, unknown>;
      const holder = result["holder"];
      if (typeof holder !== "number" || !Number.isSafeInteger(holder) || holder < 1) {
        throw new ProtocolError("internal", `${this.up()}'s answer to name.register has no holder`);
      }
      this.note(this.answered, line, `${kind}:${name}`);
      this.holders.set(`${this.o.deviceId()}\0${line}\0${kind}:${name}`, holder);
      this.released.get(`${this.o.deviceId()}\0${line}`)?.delete(`${kind}:${name}`);
      return holder;
    }
    const error = (reply["error"] ?? {}) as Record<string, unknown>;
    const code = typeof error["code"] === "string" ? error["code"] : "internal";
    const message = typeof error["message"] === "string" ? error["message"] : code;
    if (code === "name_taken") {
      // 4.14 name_taken; 5.0: the device is named only when it is the same user's (the cloud
      // gives it then).
      const device = typeof error["device"] === "string" ? deviceName(error["device"]) : null;
      throw new ProtocolError(
        "name_taken",
        device === null
          ? `${name} is taken on line ${line}`
          : `${name} is taken on line ${line} by your device ${device}`,
        device === null ? {} : { device },
      );
    }
    if (code === "not_allowed") throw new ProtocolError("not_allowed", message);
    // 4.14 has no code for the cloud's own (not_joined, …): internal, with the cloud's code.
    throw new ProtocolError("internal", `${this.up()} refused name.register: ${code}: ${message}`, {
      cloud_code: code,
    });
  }

  /**
   * Unregisters `name` with the control plane (5.10 name.unregister). A name that is no longer
   * this device's (not_owner) counts as done. Throws ProtocolError offline when not connected,
   * internal for anything else the cloud answers.
   */
  async unregister(line: string, kind: NameKind, name: string): Promise<void> {
    let reply: Record<string, unknown>;
    try {
      reply = await this.o.request("name.unregister", { line, kind, name });
    } catch (err) {
      if (
        err instanceof ConnectionLost ||
        (err instanceof ProtocolError && err.code === "offline")
      ) {
        throw new ProtocolError(
          "offline",
          `unregistering ${name} on line ${line} needs ${this.up()}: ${err.message}`,
          err instanceof ProtocolError ? err.extra : {},
        );
      }
      throw err;
    }
    this.answered.get(`${this.o.deviceId()}\0${line}`)?.delete(`${kind}:${name}`);
    const error = (reply["error"] ?? {}) as Record<string, unknown>;
    const code = typeof error["code"] === "string" ? error["code"] : "internal";
    if (reply["ok"] === true || code === "not_owner") {
      this.note(this.released, line, `${kind}:${name}`);
      return;
    }
    const message = typeof error["message"] === "string" ? error["message"] : code;
    throw new ProtocolError(
      "internal",
      `${this.up()} refused name.unregister: ${code}: ${message}`,
      {
        cloud_code: code,
      },
    );
  }

  /** Whether `key` stands in `overlay` for this device's `line`: no pull begun since landed. */
  private standing(
    overlay: Map<string, Map<string, number>>,
    device: string,
    line: string,
    key: string,
  ): boolean {
    const mark = overlay.get(`${device}\0${line}`)?.get(key);
    return mark !== undefined && !this.o.lines.pulledSince(line, mark);
  }

  /** Keeps an answer over the cache until a pull begun after it lands. */
  private note(overlay: Map<string, Map<string, number>>, line: string, key: string): void {
    const k = `${this.o.deviceId()}\0${line}`;
    let m = overlay.get(k);
    if (m === undefined) {
      m = new Map();
      overlay.set(k, m);
    }
    // Entries a later pull has shown go first, so the overlay does not grow without end.
    for (const [n, mark] of m) if (this.o.lines.pulledSince(line, mark)) m.delete(n);
    m.set(key, this.o.lines.lastPullBegun());
  }
}

/**
 * A device name from the cloud, for a message and an error field: control and bidirectional
 * characters removed, at most 64 characters (5.10: a device name is at most 64 bytes).
 */
function deviceName(value: string): string {
  const unwanted = (c: number) =>
    c <= 0x1f ||
    (c >= 0x7f && c <= 0x9f) ||
    c === 0x200e ||
    c === 0x200f ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2066 && c <= 0x2069);
  return [...value]
    .filter((ch) => !unwanted(ch.codePointAt(0) ?? 0))
    .slice(0, 64)
    .join("");
}
