// The copy of the hub from before an upgrade (4.13, decision 0066), while the hub runs. What a person
// removes for good is in it still, so it goes whole with the first line or account removed; that is
// said to the administrator before, who asks for it here (`hub.kept`). Nobody else is told: it is
// the administrator's computer that could be brought back.

import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { aboutCopies, dropCopies } from "../../before-upgrade.ts";
import type { DeviceConnection, LanOps } from "../device/server.ts";
import { lanAdmin } from "./account-rows.ts";

export const HUB_KEPT = "hub.kept";

/** `from`: the version it was before, null when that is not known; `copy` null: there is none. */
export interface HubKept {
  copy: { from: string | null; at: string } | null;
}

export class KeptCopy implements LanOps {
  readonly ops: ReadonlySet<string> = new Set([HUB_KEPT]);
  private readonly o: { db: DatabaseSync; home: string | null; log: (line: string) => void };

  constructor(o: KeptCopy["o"]) {
    this.o = o;
  }

  handle(c: DeviceConnection): HubKept {
    if (lanAdmin(this.o.db) !== c.user) {
      throw new ProtocolError("not_allowed", "only the administrator asks for this");
    }
    const about = this.o.home === null ? undefined : aboutCopies(this.o.home).hub;
    return { copy: about === undefined ? null : { from: about.from, at: about.at } };
  }

  /** `what` was removed for good. Never throws: the removal stands. */
  drop(what: string): void {
    const { home, log } = this.o;
    if (home === null) return;
    try {
      if (dropCopies(home)) log(`the copy from before the upgrade is deleted: ${what} was removed`);
    } catch (err) {
      log(`the copy from before the upgrade is NOT deleted: ${String(err)}`);
    }
  }
}
