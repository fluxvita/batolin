// The copy of the hub from before an upgrade (4.13, decision 0066), while the hub runs. What a person
// removes for good is in it still, so it goes whole with the first line or account the administrator
// removes; that is said to them before, who ask for it here (`hub.kept`). A member who removes a line
// of their own does not take the way back from the administrator: there are no messages in the copy,
// and going back takes the line out of it (tighten.ts). What a going back put aside has messages,
// and serves for nothing once the hub runs: that goes with anybody's.

import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { aboutCopies, dropAside, dropCopies, dropCopy } from "../../before-upgrade.ts";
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

  /** The line of `owner` was removed for good. */
  lineRemoved(owner: string): void {
    this.drop("a line", owner === lanAdmin(this.o.db));
  }

  /** The hub was handed over (#1226): the copy has its key in it, and brings back nothing. */
  handedOver(): void {
    const { home, log } = this.o;
    if (home === null) return;
    try {
      dropCopy(home, "hub");
    } catch (err) {
      log(`the copy from before the upgrade is NOT deleted: ${String(err)}`);
    }
  }

  /** `what` was removed for good; `whole`: by the administrator. Never throws: the removal stands. */
  drop(what: string, whole = true): void {
    const { home, log } = this.o;
    if (home === null) return;
    try {
      if (!whole) {
        dropAside(home, "hub");
        return;
      }
      if (dropCopies(home)) log(`the copy from before the upgrade is deleted: ${what} was removed`);
    } catch (err) {
      log(`the copy from before the upgrade is NOT deleted: ${String(err)}`);
    }
  }
}
