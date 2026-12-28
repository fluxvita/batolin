// notice.list and notice.dismiss (4.14, #1004): what the hub or the cloud has to tell the person
// here (5.10), for batolin's page: read without using it up, and put away one by one. Said is said
// once for both: what the command line showed is no news on the page, and what was put away on the
// page is not said on the command line. An operator's only, as hello's `cloud_notices`.
//
// Guardrails, not boundaries: a session that can work the browser, or run the command line outside
// itself, can put a notice away. That leaves a trace: in the run log, and in the notice itself.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { CloudLink } from "../cloud/cloud-link.ts";
import { followedNotice, givenNotice, type HelloNotice } from "../cloud/notices.ts";
import { theRegistration } from "../cloud/registrations.ts";
import { readConfirmKey } from "../confirm-key.ts";
import { thumbprint } from "../hub/jws.ts";
import { operatorOnly } from "./cloud-proposals.ts";
import type { RequestContext } from "./connections.ts";
import { count } from "./queries.ts";
import type { KeptNotice } from "./store/cloud-notices.ts";
import type { Store } from "./store/store.ts";

/** Notices a page of notice.list gives (4.14): unless asked otherwise, and at most. */
export const NOTICES_DEFAULT = 50;
export const NOTICES_MAX = 200;
/** Notices one notice.dismiss takes at most. */
export const DISMISS_MAX = 100;

/** A notice as notice.list gives it. Times are Unix seconds. */
export interface ListedNotice extends HelloNotice {
  /** Its own, whatever the hub numbers it: what notice.dismiss takes. */
  id: string;
  said_at: number | null;
  put_away_at: number | null;
}

/** One listed: the id, whether it was said, and what is given of it. */
interface Entry {
  id: string;
  said: boolean;
  /** When it came (Unix ms). */
  came: number;
  given(): ListedNotice;
  putAway(): boolean;
}

export interface PersonNoticesOptions {
  store: Store;
  /** The link to the hub; null: none. */
  link(): Pick<CloudLink, "deviceId" | "status" | "hubFollowedSeen"> | null;
  /** The data directory, for this device's own confirm key. */
  home: string;
  /** How many bytes of notices a page takes at most (the frame's limit). */
  budget(): number;
}

const bad = (message: string) => new ProtocolError("bad_request", message);
const seconds = (ms: number | null) => (ms === null ? null : Math.floor(ms / 1000));

export class PersonNotices {
  private readonly o: PersonNoticesOptions;
  private rev = 0;
  /** The ids of those waiting when last counted. */
  private last = "[]";

  constructor(o: PersonNoticesOptions) {
    this.o = o;
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["notice.list", (ctx) => this.list(ctx)],
      ["notice.dismiss", (ctx) => this.dismiss(ctx)],
    ];
  }

  /** local.status's `notices`: how many were not said yet, and a number that tells of a change. */
  waiting(): { waiting: number; rev: number } {
    const ids = this.entries(false).map((e) => e.id);
    const now = JSON.stringify(ids);
    if (now !== this.last) this.rev += 1;
    this.last = now;
    return { waiting: ids.length, rev: this.rev };
  }

  private list(ctx: RequestContext): { notices: ListedNotice[]; next: string | null } {
    operatorOnly(ctx.caller, "notice.list");
    const { said = false, limit, before } = ctx.request.frame;
    if (typeof said !== "boolean") throw bad("said must be true or false");
    const most = count(limit, NOTICES_DEFAULT, NOTICES_MAX, "limit");
    let entries = this.entries(true);
    if (before !== undefined) {
      // Among all of them: it may have been said since that page was given.
      const at = entries.findIndex((e) => e.id === before);
      if (at === -1) throw bad("before must be a next from notice.list");
      entries = entries.slice(at + 1);
    }
    if (!said) entries = entries.filter((e) => !e.said);
    const notices: ListedNotice[] = [];
    let bytes = 0;
    for (const e of entries) {
      const item = e.given();
      bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (notices.length === most || (notices.length > 0 && bytes > this.o.budget())) {
        return { notices, next: notices.at(-1)?.id ?? null };
      }
      notices.push(item);
    }
    return { notices, next: null };
  }

  private dismiss(ctx: RequestContext): Record<string, never> {
    operatorOnly(ctx.caller, "notice.dismiss");
    const { ids } = ctx.request.frame;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > DISMISS_MAX) {
      throw bad(`ids is a list of 1 to ${DISMISS_MAX} notices' ids`);
    }
    if (!ids.every((id) => typeof id === "string")) throw bad("ids are notices' ids");
    // Those listed now only: another account's, or one unknown, is passed over.
    const waiting = new Map(this.entries(false).map((e) => [e.id, e]));
    // Said, put away and logged at once, or none of it: never put away with no trace.
    this.o.store.transaction(() => {
      for (const id of new Set(ids as string[])) {
        const e = waiting.get(id);
        if (e === undefined || !e.putAway()) continue;
        this.o.store.appendEvent({
          ts: new Date().toISOString(),
          type: "notice_dismissed",
          action: e.given().action,
        });
      }
    });
    return {};
  }

  /** What there is for the account this device is registered to, newest first. */
  private entries(said: boolean): Entry[] {
    const link = this.o.link();
    const device = link?.deviceId() ?? null;
    if (link === null || device === null) return [];
    const { cloudNotices } = this.o.store;
    const kept = said ? cloudNotices.all(device) : cloudNotices.unshown(device).reverse();
    const entries = this.others(kept, device).map(
      (n): Entry => ({
        ...{ id: n.id, said: n.shown_at !== null, came: n.received_at },
        given: () => ({
          ...{ id: n.id, ...givenNotice(n) },
          ...{ said_at: seconds(n.shown_at), put_away_at: seconds(n.put_away_at) },
        }),
        putAway: () => cloudNotices.putAway(n.id),
      }),
    );
    const { hub_followed: f, origin } = link.status();
    if (f === null || (f.seen && !said)) return entries;
    const came = Date.parse(f.at);
    const id = `followed-${came}`;
    const own: Entry = {
      ...{ id, said: f.seen, came },
      given: () => ({
        ...{ id, ...followedNotice(f, origin) },
        ...{ said_at: seconds(f.said_at), put_away_at: seconds(f.put_away_at) },
      }),
      putAway: () => link.hubFollowedSeen(true),
    };
    const after = entries.findIndex((e) => e.came <= came);
    return entries.toSpliced(after === -1 ? entries.length : after, 0, own);
  }

  /** Without what was done on this device (5.11), as the command line leaves it out. */
  private others(kept: KeptNotice[], device: string): KeptNotice[] {
    let own: string | null | undefined;
    return kept.filter((n) => {
      if (this.o.store.cloudNotices.approvedHere(n)) return false;
      if (n.event !== "confirm_key.added" || n.key?.first !== true) return true;
      if (n.key.device_id !== device) return true;
      own ??= this.ownKey();
      return own === null || n.key.key !== own;
    });
  }

  /** The thumbprint of this device's confirm key: of the file, its public key and no more. */
  private ownKey(): string | null {
    try {
      const file = readConfirmKey(theRegistration(this.o.home).dir);
      return file === null ? null : thumbprint(file.public_jwk);
    } catch {
      // Not to be read: the notice is told.
      return null;
    }
  }
}
