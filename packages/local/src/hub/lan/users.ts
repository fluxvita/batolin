// `user.list` (5.11 "控制通道里多出来的操作", decision 0053): the hub's accounts, for its administrator
// alone. Read only.

import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { DeviceConnection, LanOps } from "../device/server.ts";
import { lanAdmin } from "./account-rows.ts";
import { type ListedUser, listUsers } from "./pairing.ts";

export const USER_LIST = "user.list";

export class Users implements LanOps {
  readonly ops: ReadonlySet<string> = new Set([USER_LIST]);
  private readonly db: DatabaseSync;
  /** The hub certificate's, now: a code that carries another is not one waiting. */
  private readonly fingerprint: string;
  private readonly now: () => number;

  constructor(db: DatabaseSync, fingerprint: string, now: () => number = Date.now) {
    this.db = db;
    this.fingerprint = fingerprint;
    this.now = now;
  }

  handle(c: DeviceConnection, op: string): ListedUser[] {
    if (op !== USER_LIST) {
      throw new ProtocolError("unknown_op", `unknown request ${JSON.stringify(op)}`);
    }
    if (lanAdmin(this.db) !== c.user) {
      throw new ProtocolError("not_allowed", "only the administrator lists the accounts");
    }
    return listUsers(this.db, this.fingerprint, this.now());
  }
}
