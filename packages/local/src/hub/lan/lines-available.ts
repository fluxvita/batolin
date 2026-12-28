// `line.available` (5.11 "控制通道里多出来的操作", decision 0041): the lines the calling device's user
// owns or works on, whether or not the device takes part in them, for btl start's choice of
// lines on a computer just joined. Read only; the user is the connection's own, never a parameter:
// another user's lines are neither listed nor told of.

import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { DeviceConnection, LanOps } from "../device/server.ts";

export const LINE_AVAILABLE = "line.available";

export interface AvailableLine {
  line: string;
  view: "owner" | "collaborator";
  /** On another person's line: this user's prefix there. */
  prefix?: string;
}

export class LinesAvailable implements LanOps {
  readonly ops: ReadonlySet<string> = new Set([LINE_AVAILABLE]);
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  handle(c: DeviceConnection, op: string): AvailableLine[] {
    if (op !== LINE_AVAILABLE) {
      throw new ProtocolError("unknown_op", `unknown request ${JSON.stringify(op)}`);
    }
    return this.db
      .prepare(
        `SELECT name AS line, 'owner' AS view, NULL AS prefix FROM lines WHERE owner = ?1
         UNION ALL
         SELECT line, 'collaborator', c.prefix FROM collaborators c JOIN lines l ON l.name = c.line
           WHERE c.user_id = ?1 AND l.owner <> ?1
         ORDER BY line`,
      )
      .all(c.user)
      .map(({ prefix, ...r }) =>
        prefix === null ? r : { ...r, prefix },
      ) as unknown as AvailableLine[];
  }
}
