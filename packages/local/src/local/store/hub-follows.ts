// What this device remembers of having gone over to a LAN hub with another certificate (decision
// 0052): what was pinned before, kept for 30 days so that a person can go back, and the
// certificates they went back from, which are not followed again. A step stands in the store before
// cloud.json is written, and counts only while cloud.json pins what it led to: cut short in
// between, it is none.

import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import type { CloudNotices } from "./cloud-notices.ts";

/** How long going back is possible (initial value). */
export const GO_BACK_MS = 30 * 24 * 3600 * 1000;
/** The most certificates kept of each kind: the oldest go. */
const MOST = 64;

/** What cloud.json pins of a LAN hub. */
export interface PinnedHub {
  origin: string;
  certificate: string;
  fingerprint: string;
  epoch: number;
}

/** One time this device went over. */
export interface Followed {
  /** Unix milliseconds. */
  at: number;
  from: PinnedHub;
  /** The certificate it led to, then those that hub's own hub.moved led on to. */
  to: string[];
  /** What the hub before called the numbering of its notices; null: it never said. */
  numbering: string | null;
  /** Whether a person was told. */
  seen: boolean;
  /** When (Unix ms): on the command line, or as they put it away on the page (4.14). */
  said_at?: number;
  put_away_at?: number;
}

interface Kept {
  link: string;
  steps: Followed[];
  unwanted: string[];
}

const KEY = "hub_follows";

export class HubFollows {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly notices: CloudNotices;

  constructor(db: DatabaseSync, now: () => number, notices: CloudNotices) {
    this.db = db;
    this.now = now;
    this.notices = notices;
  }

  /** The step that led to `pinned`, while it can be gone back; null: none. */
  last(link: string, pinned: string): Followed | null {
    return this.steps(this.read(link), pinned).at(-1) ?? null;
  }

  /** This device goes over from `from` to the certificate `to`; `seen`: a person said so. */
  follow(link: string, device: string, from: PinnedHub, to: string, seen: boolean): void {
    const kept = this.read(link);
    const steps = this.steps(kept, from.fingerprint);
    const numbering = this.notices.numbering(device);
    steps.push({ at: this.now(), from, to: [to], numbering, seen });
    // The one asked for is wanted after all.
    this.write({
      link,
      steps: steps.slice(-MOST),
      unwanted: kept.unwanted.filter((f) => f !== to),
    });
  }

  /** The hub `from` led on to `to` itself: one step still, gone back as one. */
  ledOn(link: string, from: string, to: string): void {
    const kept = this.read(link);
    const steps = this.steps(kept, from);
    const last = steps.at(-1);
    if (last === undefined) return;
    last.to = [...last.to, to].slice(-MOST);
    this.write({ ...kept, steps });
  }

  isUnwanted(link: string, fingerprint: string): boolean {
    return this.read(link).unwanted.includes(fingerprint);
  }

  /**
   * A person was told of the step that led to `pinned`; `putAway`: they put it away on the page.
   * False: they were told already, or there is none.
   */
  markSeen(link: string, pinned: string, putAway = false): boolean {
    const kept = this.read(link);
    const steps = this.steps(kept, pinned);
    const last = steps.at(-1);
    if (last === undefined || last.seen) return false;
    last.seen = true;
    last.said_at = this.now();
    if (putAway) last.put_away_at = last.said_at;
    this.write({ ...kept, steps });
    this.notices.onChange();
    return true;
  }

  /**
   * Before cloud.json pins `step.from` again: where it led is not followed any more, and the
   * notices are counted as that hub numbers them, not as the one left did.
   */
  goBack(link: string, device: string, step: Followed): void {
    const kept = this.read(link);
    const unwanted = [...kept.unwanted.filter((f) => !step.to.includes(f)), ...step.to];
    this.notices.countAnew(device, step.numbering);
    this.write({ ...kept, unwanted: unwanted.slice(-MOST) });
    // Of the one left (store.ts hubWentBackAt): nothing was changed on the hub gone back to. Not
    // what was recorded of another network's.
    this.db
      .prepare(
        "DELETE FROM local_settings WHERE key = 'hub_went_back_at' AND value ->> '$.link' = ?",
      )
      .run(link);
  }

  /** The steps up to the one that led to `pinned`, none too old to be gone back. */
  private steps(kept: Kept, pinned: string): Followed[] {
    const last = kept.steps.findLastIndex((s) => s.to.includes(pinned));
    return kept.steps.slice(0, last + 1).filter((s) => this.now() - s.at < GO_BACK_MS);
  }

  private read(link: string): Kept {
    const none = { link, steps: [], unwanted: [] };
    const r = this.db.prepare("SELECT value FROM local_settings WHERE key = ?").get(KEY) as
      | { value: string }
      | undefined;
    const v = r === undefined ? null : parseJson(r.value);
    if (v === null || !v.ok) return none;
    const kept = v.value as unknown as Kept;
    // Another network's: this device joined elsewhere since.
    return kept.link === link ? kept : none;
  }

  private write(kept: Kept): void {
    this.db
      .prepare(
        `INSERT INTO local_settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(KEY, JSON.stringify(kept));
  }
}
