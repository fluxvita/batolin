// The lines on the cloud this device is leaving (4.13 `device lines remove`, 5.10
// device.lines.leave; decision record 0035): left here at once, the hub told when it can be. Kept
// in `<data directory>/leaving.json` (`{version: 1, device_id, lines: [...]}`, opened as 4.2 says,
// written to a temporary file then renamed), so a restart before the hub has it does not undo the
// leave. Until the hub answers, what it says of the line (hello, sync.pull, lines.changed) does
// not take the device back to it (sync.ts), and a message of it from the relay is refused
// (inbox.ts). The leaves are this device's (`device_id`, cloud.json's): after reset-key, or once
// joined anew, they are another device's and nothing is sent for them. A file that cannot be read
// is reported (local.status, doctor) and holds the device to the lines it takes part in already.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { readOwnFile, replaceOwnFile } from "../files.ts";
import type { HubOp } from "./line-names.ts";

export const LEAVING_FILE = "leaving.json";

/** What sending a leave needs of the connection (SyncPort.request). */
export interface LeavePort {
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
}

type Read =
  | { kind: "read"; deviceId: string | null; lines: string[] }
  | { kind: "unreadable"; problem: string };

export class LeavingLines {
  private readonly home: string;
  private readonly log: (line: string) => void;
  private readonly device: () => string | null;
  private cached: Read | null = null;

  /** `device`: this device's id on the cloud now (cloud.json's), null when it has none. */
  constructor(home: string, log: (line: string) => void, device: () => string | null) {
    this.home = home;
    this.log = log;
    this.device = device;
  }

  /** The lines this device is leaving, by name; none when leaving.json cannot be read. */
  lines(): string[] {
    const r = this.state();
    if (r.kind !== "read") return [];
    const device = this.device();
    return device !== null && r.deviceId === device ? [...r.lines] : [];
  }

  has(line: string): boolean {
    return this.lines().includes(line);
  }

  /**
   * Why the leaves cannot be known now, a sentence, or null: leaving.json cannot be read, or it
   * holds leaves while this device's id cannot be read from cloud.json (they wait until it can).
   * Meanwhile no line is newly taken part in (sync.ts) and no leave is recorded: a leave not told
   * yet is never dropped silently. local.status gives it (cloud.leaving_problem), doctor too.
   */
  problem(): string | null {
    const r = this.state();
    if (r.kind === "unreadable") return `${LEAVING_FILE} cannot be read: ${r.problem}`;
    if (r.deviceId !== null && r.lines.length > 0 && this.device() === null) {
      return (
        `the leaves in ${LEAVING_FILE} (${r.lines.join(", ")}) wait: this device's id cannot ` +
        "be read from cloud.json now"
      );
    }
    return null;
  }

  /** Records that `line` is being left (before anything else is done of it). */
  add(line: string): void {
    const problem = this.problem();
    if (problem !== null) throw new Error(problem);
    const device = this.device();
    if (device === null) {
      throw new Error(
        "this device's id cannot be read from cloud.json now (it has not joined a hub, or " +
          "cloud.json cannot be used): the leave is not recorded",
      );
    }
    const lines = this.lines();
    if (lines.includes(line)) return;
    this.write(device, [...lines, line].sort());
  }

  /** The hub has it: the record goes. */
  remove(line: string): void {
    const lines = this.lines();
    if (!lines.includes(line)) return;
    this.write(
      this.device(),
      lines.filter((l) => l !== line),
    );
  }

  /** The device was revoked: nothing is left to tell the hub. The file is read afresh. */
  clear(): void {
    this.cached = null;
    const r = this.state();
    if (r.kind === "unreadable" || r.lines.length > 0) this.write(null, []);
  }

  /**
   * Tells the hub of every line being left (device.lines.leave), each record going once it
   * answers. Stops at the first that could not be sent (offline): the next connection sends
   * them. A hub that does not know the request (an earlier version) keeps them waiting.
   */
  async send(port: LeavePort): Promise<void> {
    for (const line of this.lines()) {
      let reply: Record<string, unknown>;
      try {
        reply = await port.request("device.lines.leave", { line });
      } catch (err) {
        this.log(`cloud: device.lines.leave ${line}: ${(err as Error).message}`);
        return;
      }
      if (reply["ok"] === true) {
        this.remove(line);
        this.log(`cloud: the hub has this device's leave of line ${line}`);
        continue;
      }
      const code = String((reply["error"] as Record<string, unknown> | undefined)?.["code"] ?? "?");
      this.log(`cloud: device.lines.leave ${line} refused: ${code}; tried again next connection`);
    }
  }

  /** Read once; a file that could not be read is read again each time (it may be fixed). */
  private state(): Read {
    if (this.cached === null || this.cached.kind === "unreadable") {
      const before = this.cached;
      this.cached = this.read();
      if (this.cached.kind === "unreadable" && before?.kind !== "unreadable") {
        this.log(
          `${LEAVING_FILE}: ${this.cached.problem}; no line is newly taken part in until it is fixed`,
        );
      }
    }
    return this.cached;
  }

  private read(): Read {
    let text: string | null;
    try {
      text = readOwnFile(`${this.home}/${LEAVING_FILE}`);
    } catch (err) {
      return { kind: "unreadable", problem: `not read: ${(err as Error).message}` };
    }
    if (text === null) return { kind: "read", deviceId: null, lines: [] };
    try {
      const doc = JSON.parse(text) as { version?: unknown; device_id?: unknown; lines?: unknown };
      if (doc.version !== 1 || !Array.isArray(doc.lines)) throw new Error("not version 1");
      if (doc.device_id !== null && typeof doc.device_id !== "string") {
        throw new Error("device_id is not a string");
      }
      if (!doc.lines.every((l) => isName(l))) throw new Error("lines are not all line names");
      return { kind: "read", deviceId: doc.device_id, lines: doc.lines as string[] };
    } catch (err) {
      return { kind: "unreadable", problem: (err as Error).message };
    }
  }

  private write(deviceId: string | null, lines: string[]): void {
    replaceOwnFile(
      this.home,
      LEAVING_FILE,
      `${JSON.stringify({ version: 1, device_id: deviceId, lines }, null, 2)}\n`,
    );
    this.cached = { kind: "read", deviceId, lines };
  }
}
