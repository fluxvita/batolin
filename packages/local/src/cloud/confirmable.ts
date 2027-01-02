// The proposals waiting for this device's confirmation on a LAN hub (4.13 "等这台设备确认的提案",
// 5.11 proposals.changed): how many pending proposals this device's account may confirm now
// (proposal.list's may_confirm), local.status's cloud.confirmable. proposal.list is asked once
// each time the connection is accepted, on each proposals.changed the hub pushes, and once one is
// decided through this local process, which is not counted from then on (the push may come a second
// later: the hub merges them); those past their expires_at are dropped here (the hub does not push
// an expiry). Null while not asked yet,
// not connected, or not on a LAN hub. A reminder, not a security measure: batolin status and
// doctor only read it.

import type { CloudHandler } from "./cloud-link.ts";
import type { ConnectionState } from "./connection.ts";
import type { HubOp } from "./line-names.ts";

export interface ConfirmableOptions {
  /** A request on the control channel (CloudLink.request): the reply frame. */
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Whether this device is joined to a LAN hub (cloud.json's mode is lan). */
  lan(): boolean;
  log(line: string): void;
  now?: () => number;
  /** Told when the count may have changed (local.follow). */
  changed?(): void;
}

export class Confirmable implements CloudHandler {
  private readonly o: ConfirmableOptions;
  private readonly now: () => number;
  /** The proposals this device may confirm, and when each expires (Unix ms); null: not known. */
  private waiting: { id: unknown; expires: number }[] | null = null;
  /** Decided here for good: an answer asked for before that may have one of them still. */
  private decidedHere = new Set<unknown>();
  /** Bumped by each ask and each disconnection: an answer to an older one is dropped. */
  private generation = 0;
  /** An ask is out; another wanted meanwhile is made once it is answered. */
  private asking = false;
  private again = false;

  constructor(o: ConfirmableOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  /** How many proposals wait for this device's confirmation now, or null (not known). */
  count(): number | null {
    if (this.waiting === null) return null;
    const now = this.now();
    return this.waiting.filter((p) => p.expires > now && !this.decidedHere.has(p.id)).length;
  }

  /**
   * Proposal `id` was confirmed or rejected through this local process, and is now `state` by the
   * hub's answer: still pending when another confirmation is to come (hub.handover), which this
   * account may be the one to give.
   */
  decided(id: string, state: unknown): void {
    if (state !== "pending") {
      this.decidedHere.add(id);
      this.o.changed?.();
    }
    this.refresh();
  }

  state(state: ConnectionState): void {
    if (state === "connected") {
      this.refresh();
      return;
    }
    // Not connected: not known (an answer still out is dropped, one wanted after it not made).
    this.generation++;
    this.again = false;
    this.waiting = null;
    this.o.changed?.();
  }

  event(frame: Record<string, unknown>): boolean {
    if (frame["event"] !== "proposals.changed") return false;
    this.refresh();
    return true;
  }

  /** Asks proposal.list (one at a time; one more after it when wanted meanwhile). */
  refresh(): void {
    if (!this.o.lan()) {
      this.waiting = null;
      return;
    }
    if (this.asking) {
      this.again = true;
      return;
    }
    this.asking = true;
    const asked = ++this.generation;
    void this.ask()
      .then((waiting) => {
        if (asked === this.generation && waiting !== undefined) {
          this.waiting = waiting;
          // Gone from the hub's list: not to be remembered any longer.
          const there = new Set(waiting.map((p) => p.id));
          this.decidedHere = new Set([...this.decidedHere].filter((id) => there.has(id)));
          this.o.changed?.();
        }
      })
      .finally(() => {
        this.asking = false;
        if (this.again) {
          this.again = false;
          this.refresh();
        }
      });
  }

  /** proposal.list's, those it may confirm; undefined when there is no answer. */
  private async ask(): Promise<{ id: unknown; expires: number }[] | undefined> {
    let reply: Record<string, unknown>;
    try {
      reply = await this.o.request("proposal.list", {});
    } catch (err) {
      this.o.log(`cloud: proposal.list for the proposals waiting here failed: ${String(err)}`);
      return undefined;
    }
    const result = reply["result"];
    if (reply["ok"] !== true || !Array.isArray(result)) {
      this.o.log("cloud: proposal.list for the proposals waiting here was refused");
      return undefined;
    }
    return result
      .filter(
        (p): p is { proposal_id: unknown; may_confirm: true; expires_at: number } =>
          typeof p === "object" &&
          p !== null &&
          (p as { may_confirm?: unknown }).may_confirm === true &&
          Number.isFinite((p as { expires_at?: unknown }).expires_at),
      )
      .map((p) => ({ id: p.proposal_id, expires: p.expires_at }));
  }
}
