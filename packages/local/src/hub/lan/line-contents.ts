// line.contents (5.11, decision 0047): what is on a line, for its owner to see before removing
// it. Read only: the owner's devices that take part in it, with their seats and sources; of each
// collaborator how many devices, and the names they hold (which devices is theirs to see, 6.2);
// how many messages wait in the relay, never what they say.

import type { DatabaseSync } from "node:sqlite";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { collaboratorsOf, devicesOn } from "../control/collaborators.ts";
import { ControlError } from "../control/errors.ts";
import type { DeviceConnection, LanOps } from "../device/server.ts";

export const LINE_CONTENTS = "line.contents";

export interface LineContents {
  line: string;
  devices: {
    device_name: string;
    connected: boolean;
    seats: string[];
    sources: string[];
  }[];
  collaborators: {
    user: string;
    name: string | null;
    prefix: string;
    devices: number;
    seats: string[];
    sources: string[];
  }[];
  queued: number;
}

export class LineContentsOps implements LanOps {
  readonly ops: ReadonlySet<string> = new Set([LINE_CONTENTS]);
  private readonly o: {
    db: DatabaseSync;
    connected: (device: string) => boolean;
    queued: (line: string) => number;
  };

  constructor(o: LineContentsOps["o"]) {
    this.o = o;
  }

  handle(c: DeviceConnection, _op: string, params: Record<string, unknown>): LineContents {
    const line = params["line"];
    if (!isName(line)) throw new ControlError("bad_request", "line must be a line name");
    const { db } = this.o;
    const l = db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as
      | { owner: string }
      | undefined;
    // Another's line and no line: the same answer (5.11).
    if (l === undefined || l.owner !== c.user) {
      throw new ControlError("not_allowed", `only the owner of ${line} sees what is on it`);
    }
    const names = db
      .prepare(
        `SELECT n.name, n.kind, n.device, d.user FROM names n JOIN devices d ON d.id = n.device
         WHERE n.line = ? ORDER BY n.name`,
      )
      .all(line) as { name: string; kind: string; device: string; user: string }[];
    const devices = db
      .prepare(
        `SELECT d.id, d.name FROM device_lines dl JOIN devices d ON d.id = dl.device
         WHERE dl.line = ? AND d.user = ? ORDER BY d.name, d.id`,
      )
      .all(line, c.user) as { id: string; name: string }[];
    const held = (by: (n: (typeof names)[number]) => boolean) => ({
      seats: names.filter((n) => by(n) && n.kind === "seat").map((n) => n.name),
      sources: names.filter((n) => by(n) && n.kind === "source").map((n) => n.name),
    });
    return {
      line,
      devices: devices.map((d) => ({
        device_name: d.name,
        connected: this.o.connected(d.id),
        ...held((n) => n.device === d.id),
      })),
      collaborators: collaboratorsOf(db, line).map((x) => ({
        user: x.user,
        name: x.name,
        prefix: x.prefix,
        devices: devicesOn(db, line, x.userId),
        ...held((n) => n.user === x.userId),
      })),
      queued: this.o.queued(line),
    };
  }
}
