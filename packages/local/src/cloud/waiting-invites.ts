// The invitations that wait for this device's user on a LAN hub (4.14 local.status `invites`, 5.11
// "邀请"): asked with invite.list each time the connection is accepted, on a notice of one, and when
// proposals changed (one accepted, here or on another computer), and once somebody looks a while after
// that. While not connected, the last ones
// known, those past their time left out. A reminder: the hub looks again at whatever is asked of it.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { isStableUser } from "@fluxvita/batolin-protocol/rules.ts";
import type { CloudHandler } from "./cloud-link.ts";
import type { ConnectionState } from "./connection.ts";

export interface WaitingInvite {
  line: string;
  /** Who invites, by their stable identifier. */
  inviter: string;
  prefix: string;
  /** Unix ms. */
  expires: number;
}

export interface WaitingInvitesOptions {
  /** A request on the control channel (CloudLink.request): the reply frame. */
  request(op: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Whether this device is joined to a LAN hub (cloud.json's mode is lan). */
  lan(): boolean;
  log(line: string): void;
  now?: () => number;
  /** Told when they may have changed (local.follow). */
  changed?(): void;
}

/** Those known are asked for again, once somebody looks, after this long (an initial value). */
export const LOOK_AGAIN_MS = 60_000;

export class WaitingInvites implements CloudHandler {
  private readonly o: WaitingInvitesOptions;
  private readonly now: () => number;
  private known: WaitingInvite[] = [];
  private connected = false;
  /** When they were last asked for. */
  private asked = 0;
  /** An ask is out; another wanted meanwhile is made once it is answered. */
  private asking = false;
  private again = false;

  constructor(o: WaitingInvitesOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  list(): WaitingInvite[] {
    // One taken back is told to nobody: whoever looks gets the ones there are the next time.
    if (this.connected && this.now() - this.asked > LOOK_AGAIN_MS) this.refresh();
    return this.o.lan() ? this.known.filter((i) => i.expires > this.now()) : [];
  }

  state(state: ConnectionState): void {
    this.connected = state === "connected";
    if (this.connected) this.refresh();
  }

  /** Looks on only: the notices and the proposals are others' to take. */
  event(frame: Record<string, unknown>): boolean {
    const event = frame["event"];
    if (event === "proposals.changed" || String(event).startsWith("invite.")) this.refresh();
    return false;
  }

  /** Asks invite.list, one at a time; one more after it when wanted meanwhile. */
  refresh(): void {
    if (!this.o.lan()) return;
    if (this.asking) {
      this.again = true;
      return;
    }
    this.asking = true;
    this.asked = this.now();
    void this.ask()
      .then((got) => {
        if (got === null) return;
        this.known = got;
        this.o.changed?.();
      })
      .finally(() => {
        this.asking = false;
        if (!this.again) return;
        this.again = false;
        this.refresh();
      });
  }

  /**
   * Those received; null when there is no answer. A hub that refuses to say has none: one of an
   * earlier batolin, which this computer joined after another whose invitations are still known here.
   */
  private async ask(): Promise<WaitingInvite[] | null> {
    let reply: Record<string, unknown>;
    try {
      reply = await this.o.request("invite.list", {});
    } catch (err) {
      this.o.log(`cloud: invite.list failed: ${String(err)}`);
      return null;
    }
    const received = (reply["result"] as { received?: unknown } | undefined)?.received;
    if (reply["ok"] !== true || !Array.isArray(received)) return [];
    return received.flatMap((i: Record<string, unknown> | null) => {
      const { line, inviter, prefix, expires } = i ?? {};
      return isName(line) && isStableUser(inviter) && isName(prefix) && Number.isFinite(expires)
        ? [{ line, inviter, prefix, expires: expires as number }]
        : [];
    });
  }
}
