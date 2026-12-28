// What comes along when this device takes part in a line it has seats and sources on already
// (5.0 "参加时已经在的席位和来源"), for `line share` and `device lines add` to say: listed before
// anything is submitted, and what came of each once the line is joined.

import { boundDevice, type Rules } from "@fluxvita/batolin-protocol/rules.ts";
import type { Client } from "../client.ts";
import type { Registering } from "../cloud/existing.ts";
import type { CommandContext } from "./command.ts";
import { visible } from "./picker.ts";
import type { WaitDeps } from "./proposal-wait.ts";
import { inARow, type Language } from "./words/catalogue.ts";
import { linesWords } from "./words/lines.ts";

/** How long the names' registration is waited for, and how often it is looked at. */
const REGISTERED_WITHIN_MS = 30_000;
const LOOK_EVERY_MS = 250;

interface Name {
  kind: "seat" | "source";
  name: string;
  /** A seat's messages not delivered yet. */
  waiting?: number;
}

export interface ComingAlong {
  /** A connection on the line. */
  client: Client;
  names: Name[];
  /** When they were listed (RFC 3339): a refusal since is one of this join. */
  since: string;
}

/**
 * Whose a line is: one's own; another person's, with one's prefix there (null: the hub does not say
 * it, 0.4.1); or it could not be learned. Seats without the prefix are let go (5.0), what waits for
 * them with them: never spoken of as going along unless the line is known to be one's own.
 */
export type Whose = "own" | "unknown" | { prefix: string | null };

/** What came of the names: `reason` the hub's code, or `no_answer`. */
export interface CameAlong {
  registered: string[];
  not_registered: (Pick<Name, "kind" | "name"> & { reason: string })[];
}

/**
 * The seats in use on `line` here (a live instance, or messages not finished) and its sources;
 * null when that cannot be read: the command goes on without saying it.
 */
export async function comingAlong(ctx: CommandContext, line: string): Promise<ComingAlong | null> {
  try {
    const since = new Date().toISOString();
    const client = await ctx.connect({ line });
    const rows = (await client.request("status.get", {}, { signal: ctx.signal })) as {
      seat: string;
      state: string;
      instance?: string | null;
      undelivered?: number;
      unconfirmed?: number;
    }[];
    const names = rows.flatMap((r): Name[] => {
      // A source's state (4.14 status.get) is one of these two; no seat's is.
      if (r.state === "connected" || r.state === "disconnected")
        return [{ kind: "source", name: r.seat }];
      const used = r.instance != null || (r.undelivered ?? 0) + (r.unconfirmed ?? 0) > 0;
      return used ? [{ kind: "seat", name: r.seat, waiting: r.undelivered ?? 0 }] : [];
    });
    return { client, names, since };
  } catch (err) {
    if (ctx.signal.aborted) throw err;
    return null;
  }
}

const list = (names: readonly Name[], kind: Name["kind"]) =>
  names.filter((n) => n.kind === kind).map((n) => n.name);

/** The seats without `prefix`, each with how many messages it would lose; null when there is none. */
export function withoutPrefix(along: ComingAlong | null, prefix: string, language: Language) {
  const names = counted(along, (name) => !name.startsWith(prefix), language);
  return names === "" ? null : { prefix: visible(prefix), names };
}

/** Those seats here that `which` holds for, in a row, each with how many messages wait for it. */
function counted(along: ComingAlong | null, which: (name: string) => boolean, language: Language) {
  const say = linesWords(language);
  const names = (along?.names ?? [])
    .filter((n) => n.kind === "seat" && which(n.name))
    .map(({ name, waiting: n = 0 }) => (n > 0 ? say("with_waiting", { name, n }) : name));
  return inARow(names, language);
}

/**
 * The lines that say, before it is submitted, what will be registered on `at`; `rules`: the
 * line's, when they are known (`line share`), for the sources they do not let in on `device`.
 */
export function willComeAlong(
  along: ComingAlong | null,
  line: string,
  at: string,
  language: Language,
  rules: Rules | null = null,
  device: string | null = null,
  whose: Whose = "own",
): string[] {
  const say = linesWords(language);
  const unsaid =
    whose === "unknown"
      ? [say("whose_unknown", { line })]
      : whose !== "own" && whose.prefix === null
        ? [say("not_by_some_prefix", { line })]
        : [];
  // What is here cannot be read either: what may go is said all the same.
  if (along === null)
    return whose === "own" || unsaid.length > 0 ? unsaid : [say("not_by_some_prefix", { line })];
  const row = (names: string[]) => inARow(names, language);
  const all = list(along.names, "seat");
  const prefix = typeof whose === "object" ? whose.prefix : null;
  const seats = all.filter((s) => whose === "own" || (prefix !== null && s.startsWith(prefix)));
  const sources = list(along.names, "source");
  // Those the rules do not let register are told apart, not among those that go along.
  const not =
    rules === null
      ? []
      : sources.filter((s) => !rules.sources.has(s) || boundDevice(rules, s) !== device);
  const go = sources.filter((s) => !not.includes(s));
  const out = [];
  if (seats.length > 0) out.push(say("seats_along", { at, names: row(seats) }));
  if (unsaid.length > 0 && all.length > 0) {
    out.push(say("seats_here", { names: counted(along, () => true, language) }), ...unsaid);
  }
  const stay = prefix !== null ? withoutPrefix(along, prefix, language) : null;
  if (stay !== null) out.push(say("not_by_prefix", { line, ...stay }));
  if (go.length > 0) out.push(say("sources_along", { at, names: row(go) }));
  if (not.length > 0) {
    out.push(say("not_by_rules", { line, names: row(not), device: String(device) }));
  }
  return out;
}

/** Waits until each name was answered for, at most REGISTERED_WITHIN_MS: what came of them. */
export async function cameAlong(
  ctx: CommandContext,
  along: ComingAlong | null,
  line: string,
  deps: WaitDeps,
): Promise<CameAlong> {
  const out: CameAlong = { registered: [], not_registered: [] };
  if (along === null || along.names.length === 0) return out;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let left: Registering[] = [];
  for (let ms = 0; ; ms += LOOK_EVERY_MS) {
    const status = (await along.client.request("local.status", {}, { signal: ctx.signal })) as {
      cloud?: { registering?: Registering[] } | null;
    };
    left = (status.cloud?.registering ?? []).filter((r) => r.line === line);
    if (!left.some((r) => r.last_error === null) || ms >= REGISTERED_WITHIN_MS) break;
    await sleep(LOOK_EVERY_MS, ctx.signal);
  }
  for (const n of along.names) {
    const waiting = left.find((r) => r.kind === n.kind && r.name === n.name);
    const reason =
      waiting !== undefined
        ? (waiting.last_error ?? "no_answer")
        : n.kind === "seat"
          ? await refused(ctx, along, n.name)
          : null;
    if (reason === null) out.registered.push(n.name);
    else out.not_registered.push({ kind: n.kind, name: n.name, reason });
  }
  return out;
}

/** Why `seat` was let go since (name_taken, not_allowed: its run log entry), or null. */
async function refused(
  ctx: CommandContext,
  along: ComingAlong,
  seat: string,
): Promise<string | null> {
  const r = (await along.client.request(
    "log.query",
    { seat, from: along.since },
    { signal: ctx.signal },
  )) as { events: { type?: string; action?: string; reason?: string }[] };
  const e = r.events.find((x) => x.type === "registration" && x.action === "register");
  // Another failure, and registered since: in, for it is not being retried.
  return e?.reason === "name_taken" || e?.reason === "not_allowed" ? e.reason : null;
}

/** The lines that say what came of them. */
export function cameAlongText(
  came: CameAlong,
  at: string,
  language: Language,
  // On another person's line: which it is, and this person's prefix there.
  guest: { line: string; prefix: string } | null = null,
): string[] {
  const say = linesWords(language);
  const out = [];
  if (came.registered.length > 0) {
    const count = String(came.registered.length);
    out.push(say("registered", { at, count, names: inARow(came.registered, language) }));
  }
  // Refused for their names alone: told in words, with what to do.
  const stayed = came.not_registered.filter(
    (n) =>
      guest !== null &&
      n.kind === "seat" &&
      n.reason === "not_allowed" &&
      !n.name.startsWith(guest.prefix),
  );
  if (guest !== null && stayed.length > 0) {
    const names = inARow(
      stayed.map((n) => n.name),
      language,
    );
    out.push(say("stayed", { line: guest.line, prefix: visible(guest.prefix), names }));
  }
  for (const n of came.not_registered) {
    if (stayed.includes(n)) continue;
    const kind = n.kind === "seat" || n.kind === "source" ? say(`kind_${n.kind}`) : String(n.kind);
    const why = n.reason === "no_answer" ? say("no_answer") : n.reason;
    out.push(say("not_registered", { at, kind, name: n.name, why }));
  }
  return out;
}
