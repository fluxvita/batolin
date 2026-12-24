// line.contents (5.11, decision 0047): what is on a line, for its owner to see before removing
// it. Read only: the devices that take part in it, with their seats and sources; the
// collaborators; how many messages wait in the relay, never what they say.

import type { DatabaseSync } from "node:sqlite";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { collaboratorsOf } from "../control/collaborators.ts";
import { ControlError } from "../control/errors.ts";
import type { DeviceConnection, LanOps } from "../device/server.ts";

export const LINE_CONTENTS = "line.contents";

export interface LineContents {
  line: string;
  devices: {
    device_name: string;
    /** Whose it is, by stable identifier. */
    user: string | null;
    connected: boolean;
    seats: string[];
    sources: string[];
  }[];
  collaborators: { user: string; name: string | null; prefix: string }[];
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
      .prepare("SELECT name, kind, device FROM names WHERE line = ? ORDER BY name")
      .all(line) as { name: string; kind: string; device: string }[];
    const devices = db
      .prepare(
        `SELECT d.id, d.name, i.stable FROM device_lines dl JOIN devices d ON d.id = dl.device
         LEFT JOIN user_ids i ON i.user_id = d.user WHERE dl.line = ? ORDER BY d.name, d.id`,
      )
      .all(line) as { id: string; name: string; stable: string | null }[];
    const of = (device: string, kind: string) =>
      names.filter((n) => n.device === device && n.kind === kind).map((n) => n.name);
    return {
      line,
      devices: devices.map((d) => ({
        device_name: d.name,
        user: d.stable,
        connected: this.o.connected(d.id),
        seats: of(d.id, "seat"),
        sources: of(d.id, "source"),
      })),
      collaborators: collaboratorsOf(db, line).map((x) => ({
        user: x.user,
        name: x.name,
        prefix: x.prefix,
      })),
      queued: this.o.queued(line),
    };
  }
}
