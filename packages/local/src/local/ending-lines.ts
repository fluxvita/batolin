// Lines removed on another of the user's computers (5.0 "line 被删除", decision 0047): what this
// one makes of the hub's line.removed notice. The line goes on here as one of this computer's
// alone; the owner's computers clear it 7 days after they learnt of it, a collaborator's never.
//
// A notice is acted on before it is recorded and acknowledged, and before the lines the same
// hello names are looked at: acted on twice it comes to the same, and one lost to a stop in
// between is given again.
//
// A name can be used again before the notice comes, so which line it is about is never told by the
// name: one on the hub by its version (one made again goes on from the removed one's, 5.10); one
// here by that it was shared once, up to that version. A line made here since never was. Nor by the
// name whose it is (decision 0043): a hub speaks of its own line only, and another hub may have one
// of the same name; the line here is that hub's it is on, or was last on.

import type { LineRemovedNotice, OffLineNotice } from "../cloud/notices.ts";
import { ENDING_KEEP_MS } from "./line-removal.ts";
import type { CloudLines } from "./store/cloud-lines.ts";
import type { EndingLine, LeftLine, LineRemovals } from "./store/line-removals.ts";

/** A removal confirmed this soon after it was submitted here is carried out here at once (5.0). */
export const OWN_REMOVAL_MS = 15 * 60_000;
/**
 * How long the command that submitted it has to do so itself, with the line the person chose to
 * use next; after that it is taken to have been cut short.
 */
export const COMMAND_GRACE_MS = 30_000;
/** How often the lines whose time is up are looked for. */
export const ENDING_CHECK_MS = 60_000;

/** The registration a notice came by: what is that hub's, and nothing of another's. */
export interface NoticeFrom {
  /** What its rows in the store are kept under. */
  hub: string;
  /** Its view of the lines (CloudLines.of). */
  lines: Pick<CloudLines, "get" | "isJoined" | "dropOutboxUpTo">;
  /** This device's id on it now, or null. */
  deviceId: () => string | null;
  leaving: { has(line: string): boolean; remove(line: string): void };
  /** The line is on the hub no more: not taken part in from now on (CloudSync.gone). */
  gone: (line: string) => void;
}

export interface EndingLinesOptions {
  removals: LineRemovals;
  /** Whether the line is one of any hub's here. */
  isJoined: (line: string) => boolean;
  /** Whether there is such a line here. */
  exists: (line: string) => boolean;
  /** Tells the line's seats (4.6); `clearsAt` null: it is not cleared by itself. */
  tell: (line: string, clearsAt: number | null) => void;
  /** Clears the line here (LineRemoval.remove, what stops it looked at before). */
  clear: (line: string) => Promise<unknown>;
  changed: () => void;
  /** A person keeps the line, or it was joined again (CloudLines.asked). */
  kept?: (line: string) => void;
  log: (line: string) => void;
  now?: () => number;
}

export class EndingLines {
  private readonly o: EndingLinesOptions;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  /** Why a line whose time is up is still here, said once. */
  private readonly held = new Map<string, string>();

  constructor(o: EndingLinesOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  /** Acts on the notice; whether the removal was asked for on this computer. Throws: not done. */
  take(n: LineRemovedNotice, from: NoticeFrom): { own: boolean } {
    const { line, version } = n.removed;
    const proposal = this.o.removals.proposalOf(n.removed.proposal_id);
    const own = proposal !== null && proposal.line === line;
    const device = from.deviceId();
    // This computer took no part in it: a line of that name here has nothing to do with it.
    if (device === null || !n.removed.devices.includes(device)) return { own };
    // What waits to be sent to the removed line never goes to another of its name.
    from.lines.dropOutboxUpTo(line, version);
    // Cleared here by this very proposal: what is here under the name now is another.
    if (own && proposal.done) return { own };
    if (from.leaving.has(line)) {
      // It had left already, the hub not told yet: nothing is left to tell, nothing ends here.
      from.leaving.remove(line);
      return { own };
    }
    if (from.lines.isJoined(line)) {
      // Its version not known yet (joined just now), or a later one: the line made again.
      const now = from.lines.get(line)?.version;
      if (typeof now !== "number" || now > version) return { own };
      from.gone(line);
    }
    // The line of that name here is another hub's: nothing of it ends.
    if (this.o.isJoined(line)) return { own };
    if (this.o.removals.get(line) !== null || !this.o.exists(line)) return { own };
    const former =
      this.o.removals.lastHubOf(line) === from.hub
        ? this.o.removals.formerVersion(line, from.hub)
        : null;
    if (former === null || former > version) return { own };
    const learned = this.now();
    const soon = own && n.at * 1000 - (proposal?.at ?? 0) <= OWN_REMOVAL_MS;
    const clears_at = soon
      ? learned + COMMAND_GRACE_MS
      : n.removed.owner
        ? learned + ENDING_KEEP_MS
        : null;
    const fresh = this.o.removals.ending({
      line,
      by: n.device_name,
      ...(n.removed.owner || n.removed.account === undefined
        ? {}
        : { owner_removed: n.removed.account }),
      at: n.at,
      learned_at: learned,
      clears_at,
    });
    if (fresh && !soon) this.o.tell(line, clears_at);
    this.o.changed();
    return { own };
  }

  /**
   * This user is no longer on another person's line (5.0 "不再是协作者"): off it here, and said by
   * status from now on. Nothing is cleared, and its seats are not told: they go on as they are.
   */
  left(n: OffLineNotice, from: NoticeFrom): void {
    const { line, version, account, devices } = n.removed;
    const device = from.deviceId();
    // As for a line removed: one here that has nothing to do with it is left alone.
    if (device === null || !devices.includes(device)) return;
    from.lines.dropOutboxUpTo(line, version);
    if (from.leaving.has(line)) {
      from.leaving.remove(line);
      return;
    }
    if (from.lines.isJoined(line)) {
      const now = from.lines.get(line)?.version;
      if (typeof now !== "number" || now > version) return;
      from.gone(line);
    }
    // Another hub's, now or since.
    if (this.o.isJoined(line) || this.o.removals.lastHubOf(line) !== from.hub) return;
    if (this.o.removals.get(line) !== null || !this.o.exists(line)) return;
    const former = this.o.removals.formerVersion(line, from.hub);
    if (former === null || former > version) return;
    const quiet = n.removed.asked_on === device;
    this.o.removals.left({ line, owner: account, at: n.at }, quiet, from.hub);
    this.o.changed();
  }

  /** The lines this user is no longer on, still here, for local.status. */
  leftLines(): LeftLine[] {
    return this.o.removals.leftLines();
  }

  /** Whose `line` was, which this user is no longer on, also where they left it; null: no such. */
  leftOwner(line: string): string | null {
    return this.o.removals.leftOwner(line);
  }

  /** The lines that end here, for local.status. */
  list(): EndingLine[] {
    return this.o.removals.endingLines();
  }

  /** A person keeps the line (line.keep), or it was joined again: nothing more is said of it. */
  keep(line: string): boolean {
    this.held.delete(line);
    this.o.kept?.(line);
    const ended = this.o.removals.notEnding(line);
    const was = this.o.removals.notLeft(line) || ended;
    if (was) this.o.changed();
    return was;
  }

  start(): void {
    void this.check();
    this.timer = setInterval(() => void this.check(), ENDING_CHECK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Clears the lines whose time is up; one that cannot be cleared now is tried again. */
  async check(): Promise<void> {
    for (const { line, clears_at } of this.list()) {
      if (clears_at === null || clears_at > this.now()) continue;
      if (this.o.isJoined(line)) {
        this.keep(line);
        continue;
      }
      try {
        await this.o.clear(line);
        this.held.delete(line);
      } catch (err) {
        const why = (err as Error).message;
        if (this.held.get(line) !== why) this.o.log(`the line ${line} cannot be cleared: ${why}`);
        this.held.set(line, why);
      }
    }
  }
}
