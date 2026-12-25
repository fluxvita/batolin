// seat.describe (4.14, decision 0057): a seat's name and description, read and changed on the
// computer the seat is on; by the person, or by the seat's own session (a guardrail: a program of
// the same user can change this process's storage anyway). A description is what a seat says of
// itself: no instruction and no permission.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import type { DescribedBy, Description } from "./store/descriptions.ts";
import type { Store } from "./store/store.ts";

export const TITLE_MAX = { chars: 64, bytes: 256 };
export const ABOUT_MAX = { chars: 500, bytes: 2048 };
/** How often a session changes its seat's in an hour (initial value, a guardrail). */
export const SESSION_HOUR_MAX = 10;
const HOUR_MS = 3600_000;

// Control and invisible characters, but for the joiners and the two selectors that emoji and
// Persian are written with (5.1).
const UNSEEN =
  /[[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}]--[\u200C\u200D\uFE0E\uFE0F]]/v;

// What shows nothing when there is nothing else: those too, and the empty Braille pattern.
const BLANK = /^[\p{White_Space}\p{Default_Ignorable_Code_Point}\u2800]*$/u;

/** Why `v` cannot be a seat's (or a line's) `what`, or null when it can. */
export function describeProblem(what: "title" | "about", v: string): string | null {
  const max = what === "title" ? TITLE_MAX : ABOUT_MAX;
  if (BLANK.test(v)) return `${what} is empty: null takes it away`;
  if ([...v].length > max.chars || Buffer.byteLength(v) > max.bytes) {
    return `${what} is at most ${max.chars} characters and ${max.bytes} bytes`;
  }
  return UNSEEN.test(v)
    ? `${what} is one line, without control characters and characters that cannot be seen`
    : null;
}

export interface SeatDescribeOptions {
  store: Store;
  /** Whether the seat is on another device (5.10). */
  isRemote(line: string, seat: string): boolean;
  /** Whether the seat is one here: registered, or declared. */
  isHere(line: string, seat: string): boolean;
  now?: () => number;
}

export class SeatDescribe {
  private readonly o: SeatDescribeOptions;
  private readonly now: () => number;
  /** When sessions changed their seat's in the last hour, by line and seat. */
  private readonly changes = new Map<string, number[]>();

  constructor(o: SeatDescribeOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  handlers(): [string, RequestHandler][] {
    return [["seat.describe", (ctx) => this.describe(ctx)]];
  }

  private describe(ctx: RequestContext): Pick<Description, "title" | "about"> {
    const { caller } = ctx;
    const p = ctx.request.frame;
    if (caller.kind !== "operator" && caller.kind !== "seat") {
      throw new ProtocolError("not_allowed", "only an operator or a seat can use seat.describe");
    }
    const { line } = caller;
    const asked = p["seat"];
    if (caller.kind === "seat" && asked !== undefined && asked !== caller.name) {
      throw new ProtocolError("not_allowed", "a session describes its own seat only");
    }
    const seat = caller.kind === "seat" ? caller.name : asked;
    if (!isName(seat)) throw bad("seat must be a seat's name");
    if (!this.o.isHere(line, seat)) {
      if (this.o.isRemote(line, seat)) {
        throw new ProtocolError(
          "not_local",
          `${seat} is on another device: its name and description are changed there`,
        );
      }
      throw new ProtocolError("not_found", `no seat ${seat} on line ${line}`);
    }
    const was = this.o.store.descriptions.get(line, seat);
    const next = { ...was };
    const by: DescribedBy = caller.kind === "seat" ? "session" : "person";
    const changed: string[] = [];
    for (const what of ["title", "about"] as const) {
      const v = p[what];
      if (v === undefined) continue;
      if (v !== null && typeof v !== "string") throw bad(`${what} must be a string or null`);
      const problem = v === null ? null : describeProblem(what, v);
      if (problem !== null) throw bad(problem);
      // The same again is no change, whoever says it.
      if (v === was[what]) continue;
      next[what] = v;
      next[`${what}_by`] = v === null ? null : by;
      changed.push(what);
    }
    if (changed.length > 0) {
      if (caller.kind === "seat") this.count(line, seat);
      const { store } = this.o;
      store.transaction(() => {
        store.descriptions.set(line, seat, next);
        // Who and what, never the text (4.14). It has the seat's state object looked at again.
        store.appendEvent({
          ts: new Date(this.now()).toISOString(),
          type: "described",
          line,
          seat,
          from:
            caller.kind === "seat"
              ? { kind: "seat", name: caller.name, instance: caller.instance }
              : { kind: "person", user: null },
          action: changed.join(" "),
        });
      });
    }
    return { title: next.title, about: next.about };
  }

  /** Counts a session's change; over the hour's, refused. */
  private count(line: string, seat: string): void {
    const key = `${line}\0${seat}`;
    const now = this.now();
    const recent = (this.changes.get(key) ?? []).filter((at) => now - at < HOUR_MS);
    if (recent.length >= SESSION_HOUR_MAX) {
      throw new ProtocolError(
        "limit_reached",
        `a session changes its seat's name and description ${SESSION_HOUR_MAX} times an hour at most`,
      );
    }
    this.changes.set(key, [...recent, now]);
  }
}

const bad = (message: string) => new ProtocolError("bad_request", message);
