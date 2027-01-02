// The decision inbox's counts on a LAN hub (4.14 local.status cloud.joins_waiting and
// cloud.inbox_rev, 5.11 joins.changed and proposals.changed): how many joins wait for approval
// (join.list, asked each time the connection is accepted and on each joins.changed), and a count
// bumped on each proposals.changed or joins.changed the hub pushes, so batolin ui knows to fetch
// the inbox again without polling (a replacement keeping the count, a proposal it may only
// withdraw). Both null while not on a LAN hub; joins_waiting also while not asked yet or not
// connected. inbox_rev counts from 0 in each local process.

import type { CloudHandler } from "./cloud-link.ts";
import type { ConnectionState } from "./connection.ts";
import type { HubOp } from "./line-names.ts";

export interface LanInboxOptions {
  /** A request on the control channel (CloudLink.request): the reply frame. */
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Whether this device is joined to a LAN hub (cloud.json's mode is lan). */
  lan(): boolean;
  log(line: string): void;
  /** Told when joins_waiting or inbox_rev changes (local.follow). */
  changed?(): void;
}

export class LanInbox implements CloudHandler {
  private readonly o: LanInboxOptions;
  private joins: number | null = null;
  private rev = 0;
  /** Bumped by each ask and each disconnection: an answer to an older one is dropped. */
  private generation = 0;
  private asking = false;
  private again = false;

  constructor(o: LanInboxOptions) {
    this.o = o;
  }

  /** How many joins wait for approval on the hub now, or null (not known, not a LAN hub). */
  joinsWaiting(): number | null {
    return this.o.lan() ? this.joins : null;
  }

  /** The inbox's revision: bumped on each proposals.changed and joins.changed; null off LAN. */
  inboxRev(): number | null {
    return this.o.lan() ? this.rev : null;
  }

  state(state: ConnectionState): void {
    if (state === "connected") {
      // Whatever changed while away: the page fetches the inbox again.
      this.bump();
      this.refresh();
      return;
    }
    this.generation++;
    this.again = false;
    if (this.joins !== null) {
      this.joins = null;
      this.o.changed?.();
    }
  }

  /**
   * proposals.changed: the revision bumped, the event left to Confirmable (false: the next
   * handler sees it). joins.changed: bumped and join.list asked again.
   */
  event(frame: Record<string, unknown>): boolean {
    if (frame["event"] === "proposals.changed") {
      this.bump();
      return false;
    }
    if (frame["event"] !== "joins.changed") return false;
    this.bump();
    this.refresh();
    return true;
  }

  private bump(): void {
    if (!this.o.lan()) return;
    this.rev++;
    this.o.changed?.();
  }

  /** Asks join.list (one at a time; one more after it when wanted meanwhile). */
  private refresh(): void {
    if (!this.o.lan()) return;
    if (this.asking) {
      this.again = true;
      return;
    }
    this.asking = true;
    const asked = ++this.generation;
    void this.ask()
      .then((count) => {
        if (asked !== this.generation || count === undefined || count === this.joins) return;
        this.joins = count;
        this.o.changed?.();
      })
      .finally(() => {
        this.asking = false;
        if (this.again) {
          this.again = false;
          this.refresh();
        }
      });
  }

  /** join.list's length; undefined when there is no answer. */
  private async ask(): Promise<number | undefined> {
    let reply: Record<string, unknown>;
    try {
      reply = await this.o.request("join.list", {});
    } catch (err) {
      this.o.log(`cloud: join.list for the joins waiting failed: ${String(err)}`);
      return undefined;
    }
    const result = reply["result"];
    if (reply["ok"] !== true || !Array.isArray(result)) {
      this.o.log("cloud: join.list for the joins waiting was refused");
      return undefined;
    }
    return result.length;
  }
}
