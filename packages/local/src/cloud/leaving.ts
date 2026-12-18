// The lines on the cloud this device is leaving (4.13 `device lines remove`, 5.10
// device.lines.leave; decision record 0035): left here at once, the hub told when it can be. Kept
// in `<data directory>/leaving.json` (`{version: 1, lines: [...]}`, opened as 4.2 says, written
// to a temporary file then renamed), so a restart before the hub has it does not undo the leave.
// Until the hub answers, what it says of the line (hello, sync.pull, lines.changed) does not take
// the device back to it (sync.ts), and a message of it from the relay is refused (inbox.ts).

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { readOwnFile, replaceOwnFile } from "../files.ts";

export const LEAVING_FILE = "leaving.json";

/** What sending a leave needs of the connection (SyncPort.request). */
export interface LeavePort {
  request(op: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export class LeavingLines {
  private readonly home: string;
  private readonly log: (line: string) => void;
  private cached: string[] | null = null;

  constructor(home: string, log: (line: string) => void = () => {}) {
    this.home = home;
    this.log = log;
  }

  /** The lines being left, by name. */
  lines(): string[] {
    if (this.cached === null) this.cached = this.read();
    return [...this.cached];
  }

  has(line: string): boolean {
    return this.lines().includes(line);
  }

  /** Records that `line` is being left (before anything else is done of it). */
  add(line: string): void {
    const lines = this.lines();
    if (lines.includes(line)) return;
    this.write([...lines, line].sort());
  }

  /** The hub has it: the record goes. */
  remove(line: string): void {
    const lines = this.lines();
    if (!lines.includes(line)) return;
    this.write(lines.filter((l) => l !== line));
  }

  /** The device was revoked: nothing is left to tell the hub. The file is read afresh. */
  clear(): void {
    this.cached = null;
    if (this.lines().length > 0) this.write([]);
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

  private read(): string[] {
    let text: string | null;
    try {
      text = readOwnFile(`${this.home}/${LEAVING_FILE}`);
    } catch (err) {
      this.log(`${LEAVING_FILE}: not read: ${(err as Error).message}`);
      return [];
    }
    if (text === null) return [];
    try {
      const doc = JSON.parse(text) as { version?: unknown; lines?: unknown };
      if (doc.version !== 1 || !Array.isArray(doc.lines)) throw new Error("not version 1");
      return doc.lines.filter((l): l is string => isName(l));
    } catch (err) {
      this.log(`${LEAVING_FILE}: ${(err as Error).message}; taken as empty`);
      return [];
    }
  }

  private write(lines: string[]): void {
    replaceOwnFile(this.home, LEAVING_FILE, `${JSON.stringify({ version: 1, lines }, null, 2)}\n`);
    this.cached = lines;
  }
}
