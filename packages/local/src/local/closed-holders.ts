// The seats of sessions a person closed that keep them (4.2 "接手一个关着的会话的席位"): in dsh a
// closed session stays listed, without a status, and its seat with it. How long each has been
// closed, by what its adapter's lists say without a break; adapters.ts gives such a seat to who
// joins it once that is long enough. The same of one that is open and cannot answer (4.11
// "dsh": its mode has no tool of batolin's): counted by itself, from when that is first said.

/** How long it has to be closed (4.2, initial): longer than a plugin takes to connect again. */
export const CLOSED_TAKEN_MS = 3 * 60_000;
/** Lists further apart than this do not tell what was in between (the computer slept, say). */
const LIST_GAP_MS = 30_000;

/** Why a seat's session does nothing with what is sent to it: closed, or open, unable to answer. */
export type Away = "closed" | "blocked";

export class ClosedHolders {
  private readonly now: () => number;
  /** CLOSED_TAKEN_MS; tests wait less. */
  afterMs = CLOSED_TAKEN_MS;
  private readonly since = new Map<number, { host: string; at: number; why: Away }>();
  private readonly lastList = new Map<string, number>();

  constructor(now: () => number) {
    this.now = now;
  }

  /** A list of `host` came; true when it follows the one before without a gap. */
  listed(host: string): void {
    const now = this.now();
    const last = this.lastList.get(host);
    if (last === undefined || now - last > LIST_GAP_MS || now < last) this.forget(host);
    this.lastList.set(host, now);
  }

  /** What that list says of the session that is this instance; null: neither, or not known. */
  saw(host: string, seq: number, why: Away | null): void {
    if (why === null) this.since.delete(seq);
    else if (this.since.get(seq)?.why !== why) {
      this.since.set(seq, { host, at: this.lastList.get(host) ?? this.now(), why });
    }
  }

  /** Since when that has been so of the instance's session, once it is long enough; else null. */
  longAway(seq: number): { since: number; why: Away } | null {
    const s = this.since.get(seq);
    if (s === undefined) return null;
    const last = this.lastList.get(s.host) ?? 0;
    // Nothing counts past the last list: what has been since is not known.
    return this.now() - last <= LIST_GAP_MS && last - s.at >= this.afterMs
      ? { since: s.at, why: s.why }
      : null;
  }

  /** The host's adapter went, or its lists broke off: counted anew. */
  forget(host: string): void {
    this.lastList.delete(host);
    for (const [seq, s] of this.since) if (s.host === host) this.since.delete(seq);
  }
}
