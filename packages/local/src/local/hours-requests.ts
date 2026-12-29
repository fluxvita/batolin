// hours.get, hours.set and hours.now (4.13 "接活时间", 4.14; decision 0061): the hours in which this
// computer takes no work, as a person sees and sets them. For operators only: when one's quota may
// be spent is not a session's to say (a guardrail).

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isRfc3339 } from "@fluxvita/batolin-protocol/message.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { Hours } from "../protocol/config.ts";
import type { Span } from "../protocol/hours.ts";
import type { configEditor } from "./accounts.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import type { LocalHours } from "./hours.ts";
import type { Store } from "./store/store.ts";

/** The furthest ahead what is set for now may end. */
const NOW_MAX_MS = 30 * 24 * 60 * 60_000;

/** From here on it is said that messages wait (4.13): half of what they are kept for. */
export const WAITS_LONG_MS = 7 * 24 * 60 * 60_000;

/** hours.get's reply, and that of the two that change them. */
export interface HoursView {
  closed: boolean;
  until: string | null;
  why: "spans" | "now" | null;
  own_seats: boolean;
  tell_others: boolean;
  spans: Span[];
  seats: { line: string; seat: string; closed: boolean; until: string | null; spans: Span[] }[];
  waiting: number;
  /** The seats for which some have waited longer than WAITS_LONG_MS, and how many. */
  waiting_long: { line: string; seat: string; count: number }[];
}

export interface HoursRequestsOptions {
  clock: LocalHours;
  /** The configuration's, as it is in effect. */
  hours: () => Hours;
  store: Store;
  editDoc: ReturnType<typeof configEditor>["editDoc"];
  now?: () => number;
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const bad = (message: string) => new ProtocolError("bad_request", message);

export function hoursHandlers(o: HoursRequestsOptions): [string, RequestHandler][] {
  const operatorOnly = (ctx: RequestContext, op: string) => {
    if (ctx.caller.kind === "operator") return;
    throw new ProtocolError(
      "not_allowed",
      `${op} is for operators: when this computer takes work is its user's to say, in their own terminal`,
    );
  };

  const get = (): HoursView => {
    const hours = o.hours();
    const { closed, until, why } = o.clock.computer();
    const longAgo = new Date((o.now ?? Date.now)() - WAITS_LONG_MS).toISOString();
    const held = o.store.messaging
      .queuedBySender(longAgo)
      .filter((q) => o.clock.holds(q.line, q.seat, q.sender));
    const long = new Map<string, HoursView["waiting_long"][number]>();
    for (const { line, seat, old } of held.filter((q) => q.old > 0)) {
      const key = `${line}:${seat}`;
      long.set(key, { line, seat, count: (long.get(key)?.count ?? 0) + old });
    }
    return {
      ...{ closed, until: iso(until), why },
      ...{ own_seats: hours.own_seats, tell_others: hours.tell_others, spans: hours.closed },
      seats: hours.seats.map(({ line, seat, closed: spans }) => {
        const its = o.clock.of(line, seat);
        return { line, seat, closed: its.closed, until: iso(its.until), spans };
      }),
      waiting: held.reduce((n, q) => n + q.messages, 0),
      waiting_long: [...long.values()],
    };
  };

  const only = (ctx: RequestContext, op: string, known: readonly string[]) => {
    const { id: _id, op: _op, ...fields } = ctx.request.frame as Record<string, unknown>;
    const unknown = Object.keys(fields).find((k) => !known.includes(k));
    if (unknown !== undefined) throw bad(`${op} takes no ${unknown}`);
    return fields;
  };

  const set = (ctx: RequestContext) => {
    operatorOnly(ctx, "hours.set");
    const f = only(ctx, "hours.set", ["spans", "line", "seat", "own_seats", "tell_others"]);
    const { spans, line, seat } = f;
    if (spans !== undefined && !Array.isArray(spans)) throw bad("spans must be an array");
    const ofSeat = line !== undefined || seat !== undefined;
    if (ofSeat && !(isName(line) && isName(seat))) throw bad("line and seat go together, as names");
    const flags = (["own_seats", "tell_others"] as const).filter((k) => f[k] !== undefined);
    if (flags.some((k) => typeof f[k] !== "boolean")) {
      throw bad("own_seats and tell_others must be true or false");
    }
    if (ofSeat && spans === undefined) throw bad("a seat's hours need spans");
    if (spans === undefined && flags.length === 0) {
      throw bad("give spans, own_seats or tell_others: what is left out stays as it is");
    }
    if (ofSeat && flags.length > 0) throw bad(`${flags[0]} is the whole computer's, not a seat's`);
    const put = (doc: Record<string, unknown>) => {
      const was = (doc["hours"] ?? {}) as Record<string, unknown>;
      const hours = { ...was };
      if (ofSeat) {
        const others = ((was["seats"] ?? []) as Record<string, unknown>[]).filter(
          (s) => s["line"] !== line || s["seat"] !== seat,
        );
        hours["seats"] = spans?.length === 0 ? others : [...others, { line, seat, closed: spans }];
      } else {
        if (spans !== undefined) hours["closed"] = spans;
        for (const k of flags) hours[k] = f[k];
      }
      // Nothing is written for what is as with none (4.15).
      for (const [k, v] of Object.entries(hours)) {
        if (v === false || (Array.isArray(v) && v.length === 0)) delete hours[k];
      }
      if (Object.keys(hours).length === 0) delete doc["hours"];
      else doc["hours"] = hours;
      return doc;
    };
    o.editDoc(
      () => put,
      () => put({ version: 1 }),
    );
    o.clock.look();
    return get();
  };

  const setNow = (ctx: RequestContext) => {
    operatorOnly(ctx, "hours.now");
    const { state, until } = only(ctx, "hours.now", ["state", "until"]);
    if (state !== "closed" && state !== "open" && state !== "normal") {
      throw bad("state must be closed, open or normal");
    }
    if (until === undefined) o.clock.setNow(state);
    else {
      if (state === "normal") throw bad("normal takes no until");
      if (typeof until !== "string" || !isRfc3339(until)) throw bad("until must be a time");
      const [at, now] = [Date.parse(until), (o.now ?? Date.now)()];
      if (at <= now || at > now + NOW_MAX_MS) {
        throw bad("until must be a time from now on, within 30 days");
      }
      o.clock.setNow(state, at);
    }
    return get();
  };

  return [
    [
      "hours.get",
      (ctx) => {
        operatorOnly(ctx, "hours.get");
        return get();
      },
    ],
    ["hours.set", set],
    ["hours.now", setNow],
  ];
}
