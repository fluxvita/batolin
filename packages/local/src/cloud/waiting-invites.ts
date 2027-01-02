// The invitations that wait for this device's user on a LAN hub (4.14 local.status `invites`, 5.11
// "邀请"): asked with invite.list each time the connection is accepted, on a notice of one, and when
// proposals changed (one accepted, here or on another computer), and once somebody looks a while after
// that. While not connected, the last ones
// known, those past their time left out. A reminder: the hub looks again at whatever is asked of it.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { isStableUser } from "@fluxvita/batolin-protocol/rules.ts";
import type { DeviceToAskOf, OpenedName } from "../local/store/cloud-notices.ts";
import type { CloudHandler } from "./cloud-link.ts";
import type { ConnectionState } from "./connection.ts";
import type { HubOp } from "./line-names.ts";
import { devicesToAskOf } from "./notices.ts";

export interface WaitingInvite {
  line: string;
  /** Who invites, by their stable identifier. */
  inviter: string;
  prefix: string;
  /** Unix ms. */
  expires: number;
}

/** What is opened once a line's owner has said whose computer it is (5.11 "放开"). */
export interface WaitingOpening {
  line: string;
  /** The other one: whom it is opened to for the owner, the owner for the one invited. */
  user: string;
  role: "owner" | "invited";
  /** Unix ms. */
  until: number;
  /** The owner's only: the computers to ask about. */
  devices?: DeviceToAskOf[];
}

export interface WaitingInvitesOptions {
  /** A request on the control channel (CloudLink.request): the reply frame. */
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Whether this device is joined to a LAN hub (cloud.json's mode is lan). */
  lan(): boolean;
  log(line: string): void;
  now?: () => number;
  /** Told when they may have changed (local.follow). */
  changed?(): void;
}

/** Those known are asked for again, once somebody looks, after this long (an initial value). */
export const LOOK_AGAIN_MS = 60_000;

/**
 * The invitations of a hub's answer, without those whose names are none: a person is told to say
 * them to their agent, so a prefix that is a sentence would be the hub's own words to it.
 */
export function receivedInvites(given: unknown): WaitingInvite[] {
  return (Array.isArray(given) ? given : []).flatMap((i: Record<string, unknown> | null) => {
    const { line, inviter, prefix, expires } = i ?? {};
    return isName(line) && isStableUser(inviter) && isName(prefix) && Number.isFinite(expires)
      ? [{ line, inviter, prefix, expires: expires as number }]
      : [];
  });
}

export class WaitingInvites implements CloudHandler {
  private readonly o: WaitingInvitesOptions;
  private readonly now: () => number;
  private known: WaitingInvite[] = [];
  private waiting: WaitingOpening[] = [];
  private connected = false;
  /** Whether those known are the hub's answer on this connection, nothing told of a change since. */
  private current = false;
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
    this.lookAgain();
    return this.o.lan() ? this.known.filter((i) => i.expires > this.now()) : [];
  }

  openings(): WaitingOpening[] {
    this.lookAgain();
    return this.o.lan() ? this.waiting.filter((w) => w.until > this.now()) : [];
  }

  /** As openings; null while the hub's word on them is not there: "none" would be a guess. */
  openingsNow(): WaitingOpening[] | null {
    const all = this.openings();
    return this.o.lan() && this.connected && this.current ? all : null;
  }

  /** One taken back is told to nobody: whoever looks gets the ones there are the next time. */
  private lookAgain(): void {
    if (this.connected && this.now() - this.asked > LOOK_AGAIN_MS) this.refresh();
  }

  state(state: ConnectionState): void {
    this.connected = state === "connected";
    this.current = false;
    if (this.connected) this.refresh();
  }

  /** Looks on only: the notices and the proposals are others' to take. */
  event(frame: Record<string, unknown>): boolean {
    const event = frame["event"];
    if (event === "proposals.changed" || String(event).startsWith("invite.")) {
      this.current = false;
      this.refresh();
    }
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
        this.known = got.received;
        this.waiting = got.opening;
        // Asked before something changed, or on the connection before: the next answer says.
        this.current = got.told && this.connected && !this.again;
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
  private async ask(): Promise<{
    received: WaitingInvite[];
    opening: WaitingOpening[];
    /** Whether the hub said which openings wait. */
    told: boolean;
  } | null> {
    let reply: Record<string, unknown>;
    try {
      reply = await this.o.request("invite.list", {});
    } catch (err) {
      this.o.log(`cloud: invite.list failed: ${String(err)}`);
      return null;
    }
    const r = (reply["result"] ?? {}) as { received?: unknown; opening?: unknown };
    if (reply["ok"] !== true || !Array.isArray(r.received)) {
      return { received: [], opening: [], told: false };
    }
    const received = receivedInvites(r.received);
    const list = Array.isArray(r.opening) ? r.opening : [];
    const opening = list.flatMap((o: Record<string, unknown> | null): WaitingOpening[] => {
      const { line, user, role, until, devices } = o ?? {};
      if (!isName(line) || !isStableUser(user) || !Number.isFinite(until)) return [];
      const of = { line, user, until: until as number };
      if (role === "invited") return [{ ...of, role }];
      return role === "owner" ? [{ ...of, role, devices: devicesToAskOf(devices) }] : [];
    });
    return { received, opening, told: Array.isArray(r.opening) };
  }
}

/**
 * How it is now with what an invitation opens (4.14 `opening`): the notice says how it was as it was
 * accepted, on every computer of the owner's (#1120). `waiting` for the owner still; `opened`: the
 * line's rules have the seats it was about open, both ways, whoever put that there: not that the
 * check codes were compared; `lapsed`: past its time, and they are not; `gone`: the person is off
 * the line. Null when it cannot be told.
 */
export type OpeningNow = "waiting" | "opened" | "lapsed" | "gone" | null;

export interface AcceptedInvite {
  line: string;
  account: string;
  /** The owner's names it is about. */
  match?: OpenedName[];
  /** Until when it waits, Unix ms. */
  until?: number;
}

export function openingNow(
  invite: AcceptedInvite,
  waiting: readonly WaitingOpening[] | null,
  cached: {
    rulesText: string | null;
    collaborators: readonly { user: string; prefix: string }[];
  } | null,
  /** Whether `cached` is as the hub has it now: from before, it has not what was opened since. */
  current: boolean,
  now: number,
): OpeningNow {
  const { line, account, match = [], until } = invite;
  if (waiting === null || cached === null) return null;
  if (waiting.some((w) => w.role === "owner" && w.line === line && w.user === account)) {
    return "waiting";
  }
  const them = cached.collaborators.find((c) => c.user === account);
  if (them === undefined) return current ? "gone" : null;
  if (openBothWays(cached.rulesText, match, them)) return "opened";
  // In time still: opened a moment ago, the rules not pulled yet, or taken back since.
  return current && until !== undefined && until <= now ? "lapsed" : null;
}

/** Whether `open` of a line's rules (4.15) lets all of `match` and all names of `them` through. */
function openBothWays(
  rules: string | null,
  match: readonly OpenedName[],
  them: { user: string; prefix: string },
): boolean {
  interface Side {
    user?: unknown;
    match?: unknown;
  }
  let doc: { open?: unknown } | null;
  try {
    doc = JSON.parse(rules ?? "null") as { open?: unknown } | null;
  } catch {
    return false;
  }
  const open = Array.isArray(doc?.open) ? (doc.open as { from?: Side; to?: Side }[]) : [];
  const mine = (s: Side | undefined, name: OpenedName) =>
    s !== undefined && s.user === undefined && covers(s.match, name);
  const theirs = (s: Side | undefined) =>
    s?.user === them.user && covers(s.match, { prefix: them.prefix });
  return (
    match.length > 0 &&
    match.every(
      (name) =>
        open.some((o) => mine(o.from, name) && theirs(o.to)) &&
        open.some((o) => theirs(o.from) && mine(o.to, name)),
    )
  );
}

/** Whether one entry of a name list has all that `name` stands for. */
function covers(list: unknown, name: OpenedName): boolean {
  const entries = Array.isArray(list) ? (list as (OpenedName | null)[]) : [];
  const begins = typeof name === "string" ? name : name.prefix;
  return entries.some((e) =>
    typeof e === "string"
      ? e === name
      : typeof e?.prefix === "string" && begins.startsWith(e.prefix),
  );
}
