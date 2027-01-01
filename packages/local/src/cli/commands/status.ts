// `batolin status [<line>] [--follow]`, `batolin seat show <seat>` and `batolin wait <seat>
// --until <states> [--after <id>] [--timeout <duration>]` (4.7, 4.13; 4.14 status.get,
// status.follow, seat.wait, the state object). A source's state object has only line, seat,
// state, since and usage, and is shown so.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { Client, OpenStream } from "../../client.ts";
import { AbortedError, RequestError } from "../../client.ts";
import type { OtherHub } from "../../cloud/cloud-link.ts";
import { type Upstream, upstreamForEnv } from "../../cloud/deployment.ts";
import { resolveHome } from "../../home.ts";
import { hubDir, hubStatus } from "../../hub/lan/control.ts";
import type { WildcardStatus } from "../../local/wildcard.ts";
import { inside, quoted } from "../../names.ts";
import { comeBack, dayOf, dayText, limitUse, nearStep } from "../../near-limit.ts";
import { table } from "../../render.ts";
import { allSeen, seen } from "../../seen.ts";
import { shellLine } from "../../ui/shell.ts";
import { closedNote } from "../closed-seat.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import {
  hubKnowsNot,
  hubWaits,
  hubWaitsThere,
  otherHubs,
  waitingProposals,
} from "../doctor-lan.ts";
import { remoteWildcardLine, wildcardLine } from "../doctor-wildcard.ts";
import {
  endingLines,
  endingLineText,
  leftLines,
  leftLineText,
  stoppedRemovals,
  stoppedRemovalText,
  undeclaredSeats,
  undeclaredSeatText,
} from "../ending-lines.ts";
import { forYouLine } from "../for-you.ts";
import { type HostNoteView, hostNote } from "../host-note.ts";
import { joinRefusedLine, joinsRefused } from "../joins-refused.ts";
import { askLineWords } from "../line-words.ts";
import { short } from "../names.ts";
import { noSeatLines, notOnLine } from "../next-step.ts";
import { notDeliveredLines } from "../not-delivered.ts";
import { opensUnasked, waitingOpeningLine, waitingOpenings } from "../opened.ts";
import { localTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { shownUpstream } from "../proposal-wait.ts";
import { blockedNote } from "../reply-blocked.ts";
import { isSession } from "../setup-run.ts";
import {
  duration,
  onLine,
  programMissing,
  startFailure,
  str,
  turnStopped,
  waitingForSession,
} from "../text.ts";
import { namesToMend, unclaimedNameLine } from "../unclaimed-names.ts";
import { paint, personLooks, type State, signOf } from "../waiting.ts";
import { waitingInviteLine, waitingInvites } from "../waiting-invites.ts";
import { type Language, ours } from "../words/catalogue.ts";
import { sharedWords } from "../words/shared.ts";
import { type StatusWords, statusWords } from "../words/status.ts";
import { namesSeat, shown } from "./doctor.ts";
import { closedLine } from "./hours.ts";
import { othersToAnswer } from "./hub-superseded.ts";

/** A state object (4.14): a seat's, or a source's (no `instance`). */
export type StateObject = Record<string, unknown> & {
  line: string;
  seat: string;
  state: string;
  /** Null for a name on another device whose state the cloud has never had. */
  since: string | null;
};

/** Why the state of a name on another device is not known (4.14 `remote_reason`). */
const REMOTE_REASONS = new Set(["offline", "not_reported", "holder_offline", "source"] as const);
type RemoteReason = typeof REMOTE_REASONS extends Set<infer R> ? R : never;
const isReason = (r: string): r is RemoteReason => REMOTE_REASONS.has(r as RemoteReason);

/** Whether `o` is a name on another device (4.14: it carries remote_reason, null or not). */
const isRemote = (o: StateObject) => "remote_reason" in o;

/**
 * Where a name on another device is, and why its state is not known: "on laptop" (device_name,
 * for the user's own devices only), "on another device" otherwise.
 */
function remoteNote(o: StateObject, say: StatusWords): string[] {
  if (!isRemote(o)) return [];
  const name = o["device_name"];
  const reason = o["remote_reason"];
  return [
    typeof name === "string" ? say("on", { device: shown(name) }) : say("on_another"),
    ...(typeof reason !== "string"
      ? []
      : [
          isReason(reason)
            ? say(`unknown_${reason}`)
            : say("unknown_why", { reason: shown(reason) }),
        ]),
  ];
}

const isSource = (o: StateObject) => !("instance" in o);

/** `wait`'s limit unless --timeout says otherwise (4.13: 10 minutes, initial value). */
export const WAIT_DEFAULT_MS = 10 * 60_000;

/** The launcher's account in words: its code, then its parameters (4.14 `launcher`). */
function launcherText(view: unknown): string | null {
  if (typeof view !== "object" || view === null) return null;
  const { code, ...params } = view as Record<string, unknown>;
  const rest = Object.entries(params).map(([k, v]) => `${k} ${seen(String(v))}`);
  return rest.length === 0 ? seen(String(code)) : `${seen(String(code))} (${rest.join(", ")})`;
}

/** The launcher's account of a seat, in a sentence where there is something to do about it. */
function launcherSays(o: StateObject, language: Language): string | null {
  const { launcher } = o as { launcher?: unknown };
  return (
    waitingForSession(launcher, o.seat, o.line, language) ??
    startFailure(launcher, o.seat, o.line, language) ??
    programMissing(launcher, language) ??
    launcherText(launcher)
  );
}

/** The states a person has something to do about, or to know of, marked for them. */
const STATE_MARKS: Readonly<Record<string, State>> = { failed: "failed", blocked: "attention" };

const hostOf = (o: StateObject) => (typeof o["host"] === "string" ? o["host"] : null);

/** That messages wait outside its session for the mode that is in, and whether they come at all (4.11). */
function pushOff(o: StateObject, language: Language): string[] {
  if (o["push_off"] !== "skips_confirmation" || !(Number(o["undelivered"]) > 0)) return [];
  const say = statusWords(language);
  const { take } = (o["capabilities"] ?? { take: [] }) as { take: string[] };
  const why = say("push_off");
  if (!take.includes("passive")) return [why];
  return [say("both", { one: ours(why), two: ours(say("push_off_turn")) })];
}

/** What a seat's row notes: waiting for a person, the launcher's account, unconfirmed ones. */
function note(o: StateObject, language: Language, allClosed: boolean): string {
  const say = statusWords(language);
  const parts = remoteNote(o, say);
  const joined = () =>
    parts.length === 0
      ? ""
      : parts.reduce((all, next) => say("both", { one: ours(all), two: ours(next) }));
  if (isSource(o)) return joined();
  // Another device's text (a collaborator's too, through status.list): shown as data.
  if (typeof o["waiting_for"] === "string")
    parts.push(say("waiting_for", { what: shown(o["waiting_for"]) }));
  // Said once before the table when it is the whole computer: here of the others.
  const closed = allClosed && !("device_name" in o) ? null : closedNote(o, language);
  if (closed !== null) parts.push(closed);
  const stopped = turnStopped(o["attention"], language);
  if (stopped !== null) parts.push(stopped.text);
  // 4.2: the session has another name. Named as another seat, and here by more than its name
  // (0057), it stays: what moves it is said. A name of any other kind is only a name.
  const named = o["name_mismatch"];
  if (typeof named === "string") {
    if (o["follows_name"] !== false) parts.push(say("named", { name: shown(named) }));
    else if (namesSeat(named)) {
      parts.push(
        say("named_still", { name: shown(named), seat: `${o.line}:${o.seat}`, to: named }),
      );
    }
  }
  if (typeof o["reply_blocked"] === "string")
    parts.push(blockedNote(o["reply_blocked"], language, hostOf(o)));
  const host = o["host_note"];
  if (host) parts.push(hostNote(host as HostNoteView, language));
  if (o["session_not_found"] === true) parts.push(say("not_found"));
  if (o["waits_for"] === "first_words") parts.push(say("first_words"));
  if (opensUnasked(o)) parts.push(say("open_unasked"));
  parts.push(...pushOff(o, language));
  const launcher = launcherSays(o, language);
  if (launcher !== null) parts.push(say("launcher", { text: launcher }));
  if (typeof o["unconfirmed"] === "number" && o["unconfirmed"] > 0) {
    parts.push(say("unconfirmed", { n: o["unconfirmed"] }));
  }
  if (typeof o["failed_deliveries"] === "number" && o["failed_deliveries"] > 0) {
    parts.push(say("not_delivered", { n: o["failed_deliveries"] }));
  }
  const hour = limitUse(o, "seat_hour");
  const step = hour === null ? null : nearStep(hour);
  if (hour !== null && step === "near") {
    parts.push(say("hour_near", { left: String(hour.left), max: String(hour.max) }));
  } else if (hour !== null && step === "used_up") {
    parts.push(say("hour_used", { max: String(hour.max), back: ours(comeBack(hour, language)) }));
  }
  return joined();
}

/** The usage limits' remainders, as `<limit> <left>`; `-` when none are counted. */
function usageCell(o: StateObject): string {
  const usage = usageText(o["usage"]).map((u) => u.replace(/( of \d+)? left( \(.*\))?$/, ""));
  return usage.length === 0 ? "-" : usage.join(", ");
}

/** Unclaimed sessions of the same name (4.2), by name; `-` when none. */
function sameCell(o: StateObject): string {
  const same = Array.isArray(o["same_name"]) ? (o["same_name"] as { name: string }[]) : [];
  return same.length === 0 ? "-" : same.map((s) => seen(s.name)).join(", ");
}

/**
 * A seat's cell for a person: its name for people first, quoted as others' words are, and always
 * the one commands take after it (0057).
 */
const forPeople = (o: StateObject, language: Language): string =>
  typeof o["title"] === "string"
    ? `${short(o["title"], language)} (${shown(o.seat)})`
    : shown(o.seat);

/** That cell, for paint: no name ends its quotes early (names.ts), so none passes for a state (exported for tests). */
export const SEAT_CELL = String.raw`(?:"(?:[^"\\\n]|\\.)*"(?:（共 \d+ 个字符）| \(\d+ characters\))? \(\S+\)|\S+)`;

/**
 * A row of the table `status` prints (exported for tests); `person`: one looks at it;
 * `allClosed`: that this computer takes no work is said above the table.
 */
export function row(
  o: StateObject,
  language: Language,
  person = false,
  allClosed = false,
): string[] {
  const say = statusWords(language);
  const seat = !isSource(o);
  return [
    person ? forPeople(o, language) : shown(o.seat),
    say(seat ? "seat" : "source"),
    shown(o.state),
    o.since === null ? "-" : shown(o.since),
    seat ? shown(String(o["instance"] ?? "-")) : "-",
    // A seat on another device: what is queued for it is that device's to count (null).
    // Nor is it known where the endpoint does not tell it (4.14, a seat's own).
    seat && !isRemote(o) ? String(o["undelivered"] ?? "-") : "-",
    usageCell(o),
    seat ? sameCell(o) : "-",
    note(o, language, allClosed),
  ];
}

/** How many seats `status` says what they are for, and how much of it. */
const ABOUT_SEATS = 20;
const ABOUT_CHARS = 100;

/** After the table: what the seats with a description say they are for (4.13, 0057). */
export function abouts(objects: readonly StateObject[], language: Language): string[] {
  const say = statusWords(language);
  const all = objects.filter((o) => typeof o["about"] === "string");
  if (all.length === 0) return [];
  const more = all.length - ABOUT_SEATS;
  return [
    say("abouts"),
    ...all.slice(0, ABOUT_SEATS).map((o) => {
      const about = [...String(o["about"])];
      const cut = about.slice(0, ABOUT_CHARS).join("");
      const text = about.length > ABOUT_CHARS ? `"${inside(cut)}\u2026"` : quoted(cut);
      const title = typeof o["title"] === "string" ? ` ${short(o["title"], language)}` : "";
      return `  ${shown(o.seat)}${title}: ${text}`;
    }),
    ...(more > 0 ? [say("abouts_more", { n: more })] : []),
  ];
}

/** A seat's name or description in full, and that its session wrote it, when it did. */
function described(o: StateObject, what: "title" | "about"): string {
  const v = o[what];
  if (typeof v !== "string") return "-";
  return `${quoted(v)}${o[`${what}_by`] === "session" ? " (written by a session)" : ""}`;
}

/** 4.13: state, instance, undelivered, usage left, same-name sessions. */
const COLUMNS = [
  "seat",
  "kind",
  "state",
  "since",
  "instance",
  "undelivered",
  "usage",
  "same",
  "note",
] as const;

/** What the states' words on the page mean, which stay English: in Chinese only. */
function stateWords(objects: readonly StateObject[], language: Language): string[] {
  if (language === "en") return [];
  const say = statusWords(language);
  const there = (["idle", "working", "blocked", "stopped", "failed"] as const).filter((s) =>
    objects.some((o) => o.state === s),
  );
  if (there.length === 0) return [];
  return [
    there
      .map((s) => say(`is_${s}`))
      .reduce((all, next) => say("both", { one: ours(all), two: ours(next) })),
  ];
}

export const status: Command = {
  name: "status",
  summary:
    "show the seats and sources of a line (the current line unless given), or follow their states (one seat: seat show)",
  usage:
    "batolin status [<line>] [--follow]   (--follow keeps following, seats and sources that appear later too)",
  options: { follow: { type: "boolean" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const [out, err] = [await ctx.language("stdout"), await ctx.language("stderr")];
    const say = statusWords(out);
    if (positionals.length > 1) throw new UsageError(statusWords(err)("one_line"));
    // The line is the connection's (hello `line`): seats and sources may only name their own.
    const line = positionals[0];
    const client = await ctx.connect(line === undefined ? {} : { line });
    // The connection's line: the one given, else (an operator) the current line (4.13).
    if (values["follow"] === true) {
      const on = "line" in client.caller ? client.caller.line : (line ?? "default");
      return follow(ctx, client, on, { out, err });
    }
    const objects = (await client.request(
      "status.get",
      {},
      {
        signal: ctx.signal,
      },
    )) as StateObject[];
    // First, in the text only (local.status, nothing asked of the hub for it): the proposals
    // waiting for this device's confirmation (4.13), then this device's wildcard seats (4.8).
    const { head, tail, waits } = ctx.json
      ? { head: [], tail: [], waits: [] }
      : await localLines(
          client,
          objects,
          ctx.signal,
          out,
          upstreamForEnv(ctx.env),
          (ctx.stdout as { isTTY?: boolean } | undefined)?.isTTY === true,
          line,
        );
    if (!ctx.json) {
      const here = await hubLines(ctx, out);
      head.unshift(...here, ...(here.length === 0 ? waits : []));
    }
    const words = ctx.json ? null : await askLineWords(client, ctx.signal, out);
    const day = dayOf(objects);
    const near = day === null ? null : dayText(day, objects[0]?.line ?? "default", out);
    const closed = ctx.json ? null : await closedLine(ctx, client, out);
    const person = await personLooks(ctx);
    const state = COLUMNS.indexOf("state");
    const rows = () =>
      objects.map((o) => {
        const cells = row(o, out, person, closed?.closed === true);
        const mark = person ? STATE_MARKS[String(o["state"])] : undefined;
        if (mark !== undefined) cells[state] = `${signOf(mark, ctx.env)} ${cells[state]}`;
        return cells;
      });
    ctx.emit(
      objects,
      () =>
        [
          ...head,
          ...(closed?.lines ?? []),
          ...(near === null ? [] : [near]),
          onLine(
            client,
            objects.length === 0
              ? say("empty")
              : table(
                  COLUMNS.map((c) => say(`h_${c}`)),
                  rows(),
                  // English as it always was, whatever is in it.
                ),
            words,
          ),
          ...stateWords(objects, out),
          ...abouts(objects, out),
          ...tail,
        ].join("\n"),
      // The state's column: a seat's name and kind before it, others' words only after.
      person ? paint(ctx.env, `${SEAT_CELL} +(?:${say("seat")}|${say("source")}) +`) : undefined,
    );
    return EXIT.ok;
  },
};

/** On a hub's own computer, to its person: that the hub waits for their answer (5.11, 0052). */
async function hubLines(ctx: CommandContext, language: Language): Promise<string[]> {
  const dir = hubDir(resolveHome(ctx.env));
  try {
    if (othersToAnswer(dir).length === 0 || (await isSession(ctx, null))) return [];
    const s = await hubStatus(dir);
    return s === null || s.moved_away !== null ? [] : [hubWaits(s.running && !s.waiting, language)];
  } catch {
    // The hub's files do not agree: doctor's to say.
    return [];
  }
}

/**
 * The lines the hub had this computer take part in, not asked for here (5.0): said once, to the
 * person alone, as the hub's notices are: in a terminal, where they read it (a script's status
 * neither says it nor has it recorded as said; nor does a session's).
 */
async function givenLines(
  client: Client,
  cloud: { given?: unknown; origin?: unknown } | undefined,
  signal: AbortSignal,
  language: Language,
  read: boolean,
): Promise<string[]> {
  if (!read) return [];
  const lines = Array.isArray(cloud?.given) ? cloud.given.filter(isName) : [];
  if (lines.length === 0) return [];
  try {
    await client.request("cloud.told", { lines }, { signal });
  } catch (err) {
    if (err instanceof RequestError) return [];
    throw err;
  }
  const hub = visible(String(cloud?.origin));
  return lines.map((line) => statusWords(language)("given", { hub, line }));
}

/**
 * What status prints beside the seats (text only), from local.status. First: how many proposals
 * wait for this device's confirmation (cloud.confirmable, 4.13), then this device's wildcard seats
 * (4.8). Last: the sessions that joined a seat and are not that seat (4.2). Nothing when
 * local.status gives none of it, or is not this caller's to ask.
 */
async function localLines(
  client: Client,
  seats: readonly StateObject[],
  signal: AbortSignal,
  language: Language,
  upstream: Upstream,
  /** Whether a person reads it: in a terminal. */
  read: boolean,
  /** The line asked about; undefined: the current one. */
  line: string | undefined,
): Promise<{ head: string[]; tail: string[]; waits: string[] }> {
  let s: {
    joins_refused?: unknown;
    ending_lines?: unknown;
    left_lines?: unknown;
    undeclared_seats?: unknown;
    stopped_removals?: unknown;
    unclaimed_names?: unknown;
    for_you?: unknown;
    not_delivered?: unknown;
    invites?: unknown;
    openings?: unknown;
    cloud?: {
      confirmable?: unknown;
      state?: unknown;
      lines?: unknown;
      hub_waiting?: unknown;
      not_known?: unknown;
      origin?: unknown;
      given?: unknown;
      other_hubs?: OtherHub[];
    };
    wildcard_seats?: unknown;
    remote_wildcard_seats?: unknown;
  };
  try {
    s = (await client.request("local.status", {}, { signal })) as typeof s;
  } catch (err) {
    if (err instanceof RequestError) return { head: [], tail: [], waits: [] };
    throw err;
  }
  const waiting = waitingProposals(language, s.cloud?.confirmable);
  const wildcards = Array.isArray(s.wildcard_seats) ? (s.wildcard_seats as WildcardStatus[]) : [];
  const remote = Array.isArray(s.remote_wildcard_seats)
    ? (s.remote_wildcard_seats as { line: string; prefix: string }[])
    : [];
  const forYou = forYouLine(s.for_you, language);
  // Of a computer the hub takes no more, no line is told of beside: none of them goes on (#987).
  const revoked = s.cloud?.state === "revoked";
  // At the beginning of a sentence.
  const at = shownUpstream(upstream, language).replace(/^t/, "T");
  const head = [
    ...(revoked ? [sharedWords(language)("not_taken", { hub: ours(at) })] : []),
    ...(forYou === null ? [] : [forYou]),
    ...notDeliveredLines(s.not_delivered, Date.now(), language),
    ...(waiting === null ? [] : [waiting]),
    ...waitingInvites(s).map((i) => waitingInviteLine(i, language)),
    ...waitingOpenings(s).map((o) => waitingOpeningLine(o, language)),
    ...wildcards.map((w) => wildcardLine(w, language)),
    ...remote.map((w) => remoteWildcardLine(w, language)),
  ];
  const tail = joinsRefused(s).map((r) => {
    const its = seats.find((o) => o["line"] === r.line && o["seat"] === r.seat)?.["session_name"];
    return joinRefusedLine(r, typeof its === "string" ? its : null, language);
  });
  const seatless =
    s.cloud?.state !== "connected"
      ? []
      : await noSeatLines(client, line, seats, s, signal, language);
  tail.push(...(await givenLines(client, s.cloud, signal, language, read)));
  const hub = s.cloud?.hub_waiting === true ? visible(String(s.cloud.origin)) : null;
  const there = visible(String(s.cloud?.origin));
  const other =
    s.cloud?.not_known === true
      ? hubKnowsNot(there, language)
      : otherHubs(s.cloud?.other_hubs, there, language);
  return {
    head,
    // On another computer than the hub's: that its hub waits for its person.
    waits: hub !== null ? [hubWaitsThere(hub, language)] : other === null ? [] : [other],
    tail: [
      ...(client.caller.kind === "operator" ? notOnLine(line, seats, s.cloud, language) : []),
      ...seatless,
      ...stoppedRemovals(s).map((r) => stoppedRemovalText(r, language)),
      ...endingLines(s).map((e) => endingLineText(e, language)),
      ...(revoked ? [] : leftLines(s).map((l) => leftLineText(l, language))),
      ...undeclaredSeats(s).map((u) => undeclaredSeatText(u, language)),
      ...tail,
      ...namesToMend(s).map((u) => unclaimedNameLine(u, language)),
    ],
  };
}

/** The `reason`s of a `gone` this command knows (4.14); any other is shown as unknown. */
const GONE_REASONS: ReadonlySet<string> = new Set(["released", "not_joined"]);

/**
 * What `status --follow` prints of each event of the whole-line stream. Text: a line per state,
 * a line for one gone, a line saying it waits while the line has none; a `lost` on standard
 * error, and once the current states have come again (`synced`), a gone line (`unknown`) for
 * each name shown before and not sent again: the stream says nothing of those (4.14), and a
 * person should not see a seat vanish without a word. A state whose line would be the one last
 * printed of that name is not printed: an event may be of what a line does not show (4.14), and a
 * session pays for each. After a lost, all are. --json: every event as it is.
 */
export function followPrinter(
  ctx: Pick<CommandContext, "json" | "emit" | "stdout" | "stderr">,
  line: string,
  { out, err }: { out: Language; err: Language },
): (event: Record<string, unknown>) => void {
  const say = statusWords(out);
  /** The names shown and not gone; after a lost, those sent again (the rest are gone). */
  const shown = new Set<string>();
  let resent: Set<string> | null = null;
  /** The line last printed of each name. */
  const printed = new Map<string, string>();
  let waiting = false;
  const wait = () => {
    if (shown.size > 0 || waiting) return;
    waiting = true;
    ctx.stdout.write(`${say("waits", { line })}\n`);
  };
  return (event) => {
    if (ctx.json) {
      ctx.emit(event, () => "");
      return;
    }
    if (event["event"] === "state") {
      const o = event["status"] as StateObject;
      shown.add(o.seat);
      resent?.add(o.seat);
      waiting = false;
      const r = row(o, out);
      const cell = (name: (typeof COLUMNS)[number]) => r[COLUMNS.indexOf(name)] ?? "";
      const parts = [cell("since"), cell("seat"), cell("state"), cell("instance"), cell("note")];
      const text = parts.filter((c) => c !== "").join("  ");
      if (printed.get(o.seat) === text) return;
      printed.set(o.seat, text);
      ctx.stdout.write(`${text}\n`);
    } else if (event["event"] === "gone") {
      const seat = String(event["seat"]);
      const reason = String(event["reason"]);
      shown.delete(seat);
      resent?.delete(seat);
      printed.delete(seat);
      const why = GONE_REASONS.has(reason) ? reason : "unknown";
      ctx.stdout.write(`${say("gone", { seat, reason: why })}\n`);
      wait();
    } else if (event["event"] === "synced") {
      if (resent !== null) {
        for (const seat of [...shown].sort()) {
          if (resent.has(seat)) continue;
          shown.delete(seat);
          ctx.stdout.write(`${say("gone", { seat, reason: "unknown" })}\n`);
        }
        resent = null;
      }
      wait();
    } else if (event["event"] === "lost") {
      resent = new Set();
      printed.clear();
      ctx.stderr.write(
        `batolin: ${statusWords(err)("dropped", { count: String(event["count"]) })}\n`,
      );
    }
  };
}

/**
 * status.follow of the whole line (4.13, 4.14: no `seats`), until interrupted (130) or the
 * connection ends (4: the local process stopped, or caller_changed; not reconnected); what it
 * prints is followPrinter's.
 */
async function follow(
  ctx: CommandContext,
  client: Client,
  line: string,
  languages: { out: Language; err: Language },
): Promise<number> {
  if (!ctx.json) ctx.stdout.write(onLine(client, ""));
  const stream = await client.stream("status.follow", {}, followPrinter(ctx, line, languages), {
    signal: ctx.signal,
  });
  const interrupted = new Promise<null>((resolve) => {
    if (ctx.signal.aborted) resolve(null);
    ctx.signal.addEventListener("abort", () => resolve(null), { once: true });
  });
  const ended = await Promise.race([stream.ended, interrupted]);
  if (ended === null) {
    await stream.close().catch(() => {});
    throw new AbortedError("status --follow", ctx.signal.reason);
  }
  ctx.stderr.write(`batolin: ${statusWords(languages.err)("ended", { why: ended.reason })}\n`);
  return EXIT.unreachable;
}

/** A list in words, or `none`. */
const list = (items: string[]) => (items.length === 0 ? "none" : items.join("; "));

/** What `seat show` prints of a state object (exported for tests). */
export function showSeat(o: StateObject): string {
  // On another device: where, and why its state is not known (4.14).
  const where = remoteNote(o, statusWords("en"));
  const since = o.since === null ? "-" : localTime(o.since);
  if (isSource(o)) {
    return [
      `source: ${shown(o.seat)}`,
      `line: ${o.line}`,
      `state: ${shown(o.state)} (since ${since})`,
      ...(where.length === 0 ? [] : [`where: ${where.join("; ")}`]),
      `usage: ${list(usageText(o["usage"]))}`,
    ].join("\n");
  }
  const caps = o["capabilities"] as { push: string[]; take: string[]; confirms: boolean } | null;
  const open = o["open"] as { argv: string[]; env: Record<string, string> } | null;
  // Operators only (4.14 `attach`): absent to anyone else, and then not shown.
  const attach = o["attach"] as { argv: string[]; env: Record<string, string> } | null | undefined;
  const stopped = turnStopped(o["attention"], "en");
  const sameName =
    (o["same_name"] as { session_id: string; pid: number | null; name: string }[]) ?? [];
  return [
    `seat: ${shown(o.seat)}`,
    // Without a name of its own, its session's, said to be that (4.13; operators, this computer).
    `name: ${
      typeof o["title"] !== "string" && typeof o["session_name"] === "string"
        ? `- (its session is named ${quoted(o["session_name"])})`
        : described(o, "title")
    }`,
    `about: ${described(o, "about")}`,
    `line: ${o.line}`,
    `state: ${shown(o.state)} (since ${since})`,
    ...(where.length === 0 ? [] : [`where: ${where.join("; ")}`]),
    `instance: ${shown(String(o["instance"] ?? "-"))}`,
    `host: ${seen(String(o["host"] ?? "-"))}`,
    `session: ${seen(String(o["session_id"] ?? "-"))}`,
    `last active: ${o["last_active"] ? localTime(o["last_active"]) : "-"}`,
    `capabilities: ${
      caps === null
        ? "-"
        : `push ${caps.push.join(", ") || "none"}; take ${caps.take.join(", ") || "none"}; ${
            caps.confirms ? "confirms" : "no confirmation"
          }`
    }`,
    `undelivered: ${String(o["undelivered"] ?? 0)}`,
    `unconfirmed: ${String(o["unconfirmed"] ?? 0)}`,
    ...(Number(o["failed_deliveries"] ?? 0) > 0
      ? [
          `not delivered: ${String(o["failed_deliveries"])} (batolin queue ${o.seat} --line ${o.line})`,
        ]
      : []),
    `usage: ${list(usageText(o["usage"]))}`,
    `waiting for: ${shown(String(o["waiting_for"] ?? "-"))}`,
    ...(stopped === null ? [] : [`${stopped.text} (since ${stopped.since})`]),
    `same-name sessions: ${list(sameName.map((s) => `${quoted(s.name)} (session ${seen(s.session_id)}${s.pid === null ? "" : `, pid ${s.pid}`})`))}`,
    `session name: ${typeof o["name_mismatch"] === "string" ? `${quoted(o["name_mismatch"])} (not this seat's)` : "-"}`,
    ...(typeof o["reply_blocked"] === "string"
      ? [blockedNote(o["reply_blocked"], "en", hostOf(o))]
      : []),
    ...(o["host_note"] ? [hostNote(o["host_note"] as HostNoteView, "en")] : []),
    ...(o["session_not_found"] === true ? [statusWords("en")("not_found")] : []),
    ...pushOff(o, "en"),
    `launcher: ${launcherSays(o, "en") ?? "-"}`,
    `open: ${open === null ? "-" : openText(open)}`,
    ...(attach === undefined ? [] : [`attach: ${attach === null ? "-" : openText(attach)}`]),
  ].join("\n");
}

function usageText(usage: unknown): string[] {
  if (!Array.isArray(usage)) return [];
  return usage.map((u) => {
    const e = u as { limit?: unknown; left?: unknown; max?: unknown; resets_at?: unknown };
    const of = typeof e.max === "number" ? ` of ${e.max}` : "";
    return `${String(e.limit)} ${String(e.left)}${of} left${e.resets_at ? ` (the earliest used comes back at ${localTime(e.resets_at)})` : ""}`;
  });
}

/** The command and the environment to run it in (4.14 `open`), for a person to copy. */
function openText(open: { argv: string[]; env: Record<string, string> }): string {
  const line = shellLine(open.argv, open.env);
  return allSeen(line)
    ? line
    : `${seen(line)} (not to be copied: it has characters that are not seen as they are; open the session yourself)`;
}

export const seatShow: Command = {
  name: "seat show",
  summary: "show one seat's (or source's) state in full, and how to open it",
  usage:
    "batolin seat show <seat> [--line <line>] [--follow [--transcript [--tail <n>]]]   (--follow keeps following its state; --transcript also its session's own conversation, read-only, operators only)",
  options: {
    follow: { type: "boolean" },
    transcript: { type: "boolean" },
    tail: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("give one seat");
    const transcript = values["transcript"] === true;
    const tailGiven = str(values["tail"]);
    if (transcript && values["follow"] !== true) {
      throw new UsageError("--transcript goes with --follow");
    }
    if (tailGiven !== undefined && !transcript)
      throw new UsageError("--tail goes with --transcript");
    let tail = TRANSCRIPT_TAIL;
    if (tailGiven !== undefined) {
      tail = Number(tailGiven);
      if (!/^[0-9]+$/.test(tailGiven) || tail < 1 || tail > TRANSCRIPT_TAIL_MAX) {
        throw new UsageError(`--tail takes a number from 1 to ${TRANSCRIPT_TAIL_MAX}`);
      }
    }
    const client = await ctx.connect();
    if (values["follow"] === true) {
      return followSeat(ctx, client, positionals[0] as string, transcript ? tail : null);
    }
    const objects = (await client.request(
      "status.get",
      { seat: positionals[0] },
      {
        signal: ctx.signal,
      },
    )) as StateObject[];
    ctx.emit(objects, () => onLine(client, objects.map(showSeat).join("\n\n")));
    return EXIT.ok;
  },
};

/** `--tail`'s default and bound (4.14 seat.transcript.follow's `tail`). */
const TRANSCRIPT_TAIL = 50;
const TRANSCRIPT_TAIL_MAX = 200;

/**
 * `seat show --follow [--transcript]`: the seat's state object printed again each time it
 * changes (status.follow for this one seat); with `tail`, its session's own conversation too
 * (seat.transcript.follow), opened again when the seat's instance changes. Text: the state in
 * full (not again when only its last active would read otherwise, 4.14), then each entry on a
 * line; --json: each event as it comes, a JSON document per line.
 */
async function followSeat(
  ctx: CommandContext,
  client: Client,
  seat: string,
  tail: number | null,
): Promise<number> {
  const say = (text: string) => ctx.stdout.write(`${text}\n`);
  let record: OpenStream | null = null;
  let opening = false;
  /** The instance the record was opened for; another one opens it again. */
  let recordFor: string | null = null;
  /** The last refusal said, so a state change does not repeat it. */
  let refused: string | null = null;
  const openRecord = async (instance: string) => {
    if (tail === null || opening || (record !== null && recordFor === instance)) return;
    opening = true;
    try {
      await record?.close().catch(() => {});
      record = null;
      recordFor = instance;
      const opened = await client.stream(
        "seat.transcript.follow",
        { seat, tail },
        (event) => {
          if (ctx.json) return ctx.emit(event, () => "");
          if (event["event"] === "entry") say(entryLine(event["entry"] as TranscriptEntry));
          else if (event["event"] === "synced") say("-- now following its conversation --");
          else if (event["event"] === "lost") ctx.stderr.write("batolin: some entries were lost\n");
        },
        { signal: ctx.signal },
      );
      record = opened;
      refused = null;
      void opened.ended.then(({ reason }) => {
        if (record !== opened) return;
        record = null;
        // A new instance opens it again (its state comes first); anything else is said.
        if (reason !== "instance_changed") {
          ctx.stderr.write(`batolin: its conversation is no longer followed: ${reason}\n`);
        }
        recordFor = reason === "instance_changed" ? null : recordFor;
      });
    } catch (err) {
      if (!(err instanceof RequestError)) throw err;
      const why = `${err.code}: ${err.message}`;
      if (why !== refused)
        ctx.stderr.write(`batolin: its conversation cannot be followed: ${why}\n`);
      refused = why;
    } finally {
      opening = false;
    }
  };
  let printed: string | null = null;
  const state = await client.stream(
    "status.follow",
    { seats: [seat] },
    (event) => {
      if (ctx.json) ctx.emit(event, () => "");
      if (event["event"] !== "state") return;
      const o = event["status"] as StateObject;
      const same = showSeat({ ...o, last_active: null });
      if (!ctx.json && same !== printed) say(`${onLine(client, showSeat(o))}\n`);
      printed = same;
      const instance = o["instance"];
      if (typeof instance === "string") void openRecord(instance);
    },
    { signal: ctx.signal },
  );
  const interrupted = new Promise<null>((resolve) => {
    if (ctx.signal.aborted) resolve(null);
    ctx.signal.addEventListener("abort", () => resolve(null), { once: true });
  });
  const ended = await Promise.race([state.ended, interrupted]);
  await (record as OpenStream | null)?.close().catch(() => {});
  if (ended === null) {
    await state.close().catch(() => {});
    throw new AbortedError("seat show --follow", ctx.signal.reason);
  }
  ctx.stderr.write(`batolin: the status stream ended: ${ended.reason}\n`);
  return EXIT.unreachable;
}

/** One entry of a session's conversation (4.14), as seat show --transcript prints it. */
interface TranscriptEntry {
  at: string | null;
  kind: string;
  text: string;
  tool?: string;
  truncated?: boolean;
}

/** An entry on one line: its time (HH:MM:SS), kind and tool, text; cut said. */
export function entryLine(e: TranscriptEntry): string {
  const at = typeof e.at === "string" && e.at.length >= 19 ? e.at.slice(11, 19) : "--:--:--";
  const tool = typeof e.tool === "string" ? ` ${shown(e.tool)}` : "";
  // The text whole (at most 2 KiB, 4.14), its unseen characters made visible.
  return `${at} ${shown(e.kind)}${tool}: ${visible(e.text)}${e.truncated === true ? " [cut]" : ""}`;
}

export const wait: Command = {
  name: "wait",
  summary: "wait until a seat (or source) is in one of the given states",
  usage:
    "batolin wait <seat> --until <state>[,<state>…] [--after <message id>] [--timeout <duration>] (default 10m; 0 waits without limit)",
  options: {
    until: { type: "string" },
    after: { type: "string" },
    timeout: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("give one seat");
    const until = str(values["until"]);
    if (until === undefined) throw new UsageError("--until is required, e.g. --until idle");
    const states = until.split(",").map((s) => s.trim());
    if (states.some((s) => s === "")) throw new UsageError("--until lists states, comma-separated");
    const limit =
      values["timeout"] === undefined ? WAIT_DEFAULT_MS : duration(values["timeout"], "--timeout");
    const after = str(values["after"]);
    const client = await ctx.connect();
    const o = (await client.request(
      "seat.wait",
      {
        seat: positionals[0],
        until: states,
        ...(after === undefined ? {} : { after }),
        // 0 waits without limit: no timeout_ms (4.13).
        ...(limit === 0 ? {} : { timeout_ms: limit }),
      },
      { signal: ctx.signal },
    )) as StateObject;
    ctx.emit(o, () => `${o.seat}: ${o.state} (since ${localTime(o.since)})`);
    return EXIT.ok;
  },
};
