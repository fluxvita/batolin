// `join.ask` (4.14; 5.11 "一段话加入", decision record 0063): a session hands over an invitation, and
// the person answers it, on a page of their own or in their terminal. The session gets neither the
// page's address nor its credential, nor the check code: what it learns is how things stand.
//
// The page is good for the one request it was opened for. It can look at it and give the answers
// there are, and nothing else: whoever gets hold of it can do nothing with batolin but that. That a
// person clicks and not a program of the same user is a guardrail (8.1, premise 1).

import { createHash } from "node:crypto";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { AdmissionWait, Ask, AskingProcess } from "../cloud/admission-wait.ts";
import { LanJoinError } from "../cloud/lan-join.ts";
import {
  ADMISSION_MS,
  ADMISSION_PAGE_MS,
  type AdmissionMatch,
  type Invitation,
  InviteError,
  readInvite,
} from "../protocol/admission.ts";
import {
  type Asset,
  type PageAnswer,
  PageHost,
  realTimers,
  refusal,
  type Timers,
} from "../ui/page-host.ts";
import type { LinePlace } from "./join-desk.ts";

/** The session that asked, as the page names it. */
export interface AskingSession {
  /** What tells it from another: its host and the host's id of it. */
  key: string;
  name: string | null;
  directory: string | null;
  /** Whether it asks its person before it runs a command; null: not known. */
  asks: boolean | null;
  /** The host's process it is in; null or not there: not known. */
  process?: AskingProcess | null;
}

/** The person's answers: join and let the session that asked take the seat, join only, or not. */
export type JoinAnswer = "session" | "only" | "no";
const ANSWERS: readonly unknown[] = ["session", "only", "no"];

/** Why there is nothing to agree to on this computer. */
export type Hindrance =
  /** It has joined another hub, and can be on one only. */
  | "other_hub"
  /** It is on this very hub: its person is invited to the line as they are. */
  | "this_hub"
  /** On this very hub, and taking part in the line. */
  | "this_line"
  /** On this very hub by what it keeps, and the hub has no such device any more. */
  | "not_known"
  /** It has a line of that name. */
  | "same_line"
  /** The invitation's time is over. */
  | "expired";

/** Why an answer was refused because what is shown changed since it was read. */
export type JoinChange = "session" | "mode" | "other";

/** What the page, or the person's terminal, shows. */
export interface JoinView {
  /** The invitation as it was given. */
  invite: string;
  from: string;
  name: string;
  line: string;
  prefix: string;
  seats: AdmissionMatch[];
  wake: boolean;
  session: Omit<AskingSession, "key"> | null;
  hindrance: Hindrance | null;
  /** With `other_hub`: the address of the one it is on. */
  joined?: string;
  /** Another request is waited for, which joining gives up. */
  replaces: { from: string; line: string } | null;
  /** The person said no; the hub was told nothing. */
  declined: boolean;
  /** How the request stands once they said yes; null before. */
  ask: Omit<Ask, "invitation" | "session" | "carried" | "process" | "sure"> | null;
  /** Of a session that is to take the seat: it knows, or will at once; the person tells it nothing. */
  carries: boolean;
  /** What an answer is to: given back with it, so that it counts for what was read and no more. */
  shown: string;
  /** The answer was to something else than there is now: nothing was done, and it is asked again. */
  changed?: true;
  /** Why it changed, when `changed` is true (omitted means another session asked). */
  change?: JoinChange;
}

/** join.ask's reply (4.14). */
export interface AskReply {
  state: "asked" | "declined" | "waiting" | "admitted" | "refused" | "expired";
  name: string;
  line: string;
  /** Unix ms. */
  expires: number;
  /** Whether the person lets the session that asks take the seat; null: they have not said yet. */
  seat: boolean | null;
  /** Of `refused`; null: the hub did not say why. */
  reason?: string | null;
  /** With `asked`: whether somebody came to the page. If not, the person is sent to a terminal. */
  page?: boolean;
  /** Of `admitted`, to the session that is to take the seat: it can only once this is `here`. */
  place?: LinePlace;
}

export interface JoinAsksOptions {
  wait: Pick<AdmissionWait, "current" | "agree" | "answer" | "carried">;
  /** Whether this computer takes part in that line on its hub. */
  takesPart: (line: string) => boolean;
  /** The lines there are on this computer. */
  lines: () => string[];
  /** Whether a line this computer was let in to can be used here yet. */
  place: (line: string) => LinePlace;
  /** The hub or cloud this computer is on; null: none. */
  registered: () => { origin: string; fingerprint: string | null } | null;
  /** The certificate of the hub it is on that says it has no such device; else null. */
  knownNotBy: () => string | null;
  /** This computer's name, as the hub's owner sees it. */
  deviceName: () => string;
  assets: () => ReadonlyMap<string, Asset>;
  /** Whether the session named by `key` asks before running commands; null: not known. */
  asks?: (key: string) => boolean | null;
  /** What the page shows of it, in its person's language (cli/join-page-text.ts). */
  render: (view: JoinView, failure?: JoinFailure) => unknown;
  /** Opens `url` in the person's browser: what takes the launcher away; null: it could not be. */
  open: (url: string) => Promise<(() => void) | null>;
  log: (line: string) => void;
  now?: () => number;
  timers?: Timers;
}

/** The page is looked at every few seconds while it is open: this long without, it was closed. */
export const PAGE_IDLE_MS = 10 * 60_000;
/**
 * An open page is looked at at least once a minute, which is what a browser leaves to one in the
 * background: this long without, and not said to be closed, it is taken to be.
 */
export const PAGE_CLOSED_MS = 90_000;
/** A page that was closed is opened again (`--show`) this often at most. */
export const PAGE_AGAIN_MS = 60_000;
/** The command of a session that waits asks every few seconds: this long without, it does not wait. */
export const ASKED_LATELY_MS = 10_000;
/** Let in, how long the line may take to come before the session and the person are told (initial value). */
export const LINE_WAIT_MS = 2 * 60_000;
/** How long the person has to come to the page before the session is told to use a terminal. */
export const PAGE_WAIT_MS = 60_000;

interface Page {
  invite: string;
  id: string;
  session: AskingSession | null;
  opened: number;
  /** When it was looked at last; null: nobody has come yet. */
  seen: number | null;
  /** It said that it was closed, and was not looked at since. */
  closed: boolean;
  host: PageHost | null;
  gone: (() => void) | null;
  timer: unknown;
}

export class JoinAsks {
  private readonly o: JoinAsksOptions;
  private readonly now: () => number;
  private readonly timers: Timers;
  private page: Page | null = null;
  /** The last session's page, whichever invitation it was for. */
  private lastPage = Number.NEGATIVE_INFINITY;
  /** When a page was last opened again, and when each session last asked. */
  private lastAgain = Number.NEGATIVE_INFINITY;
  private readonly lastAsked = new Map<string, number>();
  /** Invitations the person said no to, by id, and when. */
  private readonly declined = new Map<string, number>();
  /** Who asked with an invitation, for an answer in a terminal: kept as long as batolin runs. */
  private readonly askers = new Map<string, AskingSession>();
  /** One answer at a time: two clicks are one. */
  private answering: Promise<unknown> | null = null;

  constructor(o: JoinAsksOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? realTimers;
  }

  /**
   * join.ask from `session`; null: from one that is not known, which is not offered. `person`: the
   * person themself, in a terminal, for whom no page opens. `show`: they closed the page and want to see
   * it again. Never without: a session asks again and again how things stand.
   */
  async ask(
    invite: unknown,
    session: AskingSession | null | "person",
    show = false,
  ): Promise<AskReply> {
    const { text, invitation } = this.read(invite);
    if (session === "person") return this.reply(invitation, null);
    const key = session?.key ?? null;
    const known = this.reply(invitation, key);
    if (key !== null) this.lastAsked.set(key, this.now());
    if (show && known.state === "waiting") return this.showAgain(text, invitation, key, known);
    if (known.state !== "asked") return known;
    const page = this.page;
    if (page?.id === invitation.id && page.session?.key === session?.key && this.isOpen(page)) {
      return known;
    }
    const since = this.now() - this.lastPage;
    if (since < ADMISSION_PAGE_MS) {
      const s = Math.ceil((ADMISSION_PAGE_MS - since) / 1000);
      throw new ProtocolError(
        "limit_reached",
        `a page was opened for a session less than ${ADMISSION_PAGE_MS / 60_000} minutes ago: again in ${s} seconds, or your user runs the command in their own terminal`,
      );
    }
    this.lastPage = this.now();
    // The last one that asked is the one on the page: none, when it is not known.
    if (session === null) this.askers.delete(invitation.id);
    else this.askers.set(invitation.id, session);
    await this.openPage(text, invitation, session);
    return this.reply(invitation, key);
  }

  /** `reply` got to the session: told that it can take the seat, it goes on by itself. */
  heard(reply: AskReply): void {
    if (reply.state === "admitted" && reply.seat === true && reply.place === "here") {
      this.o.wait.carried();
    }
  }

  /** Its command waits for the person or the hub, and will ask again in a moment. */
  askedLately(session: string): boolean {
    const at = this.lastAsked.get(session);
    return at !== undefined && this.now() - at < ASKED_LATELY_MS;
  }

  /** For the session the person's page named alone: another cannot bring it up. */
  private async showAgain(
    text: string,
    invitation: Invitation,
    key: string | null,
    known: AskReply,
  ): Promise<AskReply> {
    const page = this.page;
    if (
      key === null ||
      this.current(invitation)?.session !== key ||
      (page?.id === invitation.id && this.isLookedAt(page)) ||
      this.now() - this.lastAgain < PAGE_AGAIN_MS
    ) {
      return { ...known, page: false };
    }
    this.lastAgain = this.now();
    await this.openPage(text, invitation, page?.session ?? null);
    return { ...known, page: this.page !== null };
  }

  /** What the person is shown in their terminal: as the page has it. */
  look(invite: unknown): JoinView {
    const { text, invitation } = this.read(invite);
    return this.view(text, invitation);
  }

  /**
   * The person's answer, on the page or in a terminal. `sure`: they said that they know that the
   * session does not ask before it runs a command. `shown`: of what they were looking at; another
   * session may have asked since, and the answer is not to that one.
   */
  async answer(
    invite: unknown,
    answer: unknown,
    { sure, shown }: { sure: boolean; shown: unknown },
  ): Promise<JoinView> {
    const { text, invitation } = this.read(invite);
    if (!ANSWERS.includes(answer)) throw new ProtocolError("bad_request", "no such answer");
    // Two clicks are one: the second sees what became of the first.
    if (this.answering !== null) await this.answering.catch(() => {});
    const session = this.askers.get(invitation.id) ?? null;
    const before = this.view(text, invitation);
    const change = changeOf(before, shown);
    if (change !== null) return { ...before, changed: true, change };
    if (before.ask !== null) return before;
    if (answer === "no") {
      this.declined.set(invitation.id, this.now());
      return this.view(text, invitation);
    }
    if (before.hindrance !== null) {
      throw new ProtocolError("not_allowed", `not here: ${before.hindrance}`, {
        reason: before.hindrance,
      });
    }
    if (answer === "session") {
      if (session === null || before.session === null) {
        throw new ProtocolError("bad_request", "no session asked");
      }
      if (before.session.asks === false && !sure) {
        throw new ProtocolError("not_allowed", "the session runs commands without asking");
      }
    }
    this.declined.delete(invitation.id);
    const seat = answer === "session";
    const asked = {
      ...{ seat, session: session?.key ?? null, deviceName: this.o.deviceName() },
      ...(session?.process == null ? {} : { process: session.process }),
      ...(seat && before.session?.asks === false ? { sure: true as const } : {}),
    };
    await this.one(this.o.wait.agree(text, asked));
    return this.view(text, invitation);
  }

  /** The person's answer to what the hub's owner changed; `shown` as in `answer`. */
  async again(invite: unknown, yes: unknown, shown: unknown): Promise<JoinView> {
    const { text, invitation } = this.read(invite);
    if (typeof yes !== "boolean") throw new ProtocolError("bad_request", "yes is true or false");
    if (this.answering !== null) await this.answering.catch(() => {});
    const before = this.view(text, invitation);
    const change = changeOf(before, shown);
    if (change !== null) return { ...before, changed: true, change };
    if (before.ask?.state === "differs") await this.one(this.o.wait.answer(yes));
    return this.view(text, invitation);
  }

  async close(): Promise<void> {
    const page = this.page;
    this.page = null;
    if (page !== null) await this.shut(page);
  }

  private async one<T>(work: Promise<T>): Promise<T> {
    this.answering = work;
    try {
      return await work;
    } catch (err) {
      if (err instanceof LanJoinError) {
        throw new ProtocolError("not_allowed", err.message, { reason: failureOf(err) });
      }
      throw err;
    } finally {
      this.answering = null;
    }
  }

  private read(invite: unknown): { text: string; invitation: Invitation } {
    if (typeof invite !== "string") throw new ProtocolError("bad_request", "invite is a text");
    try {
      return { text: invite, invitation: readInvite(invite) };
    } catch (err) {
      if (!(err instanceof InviteError)) throw err;
      throw new ProtocolError("bad_request", err.message);
    }
  }

  /** The request of `invitation` that is waited for or was; null: none, or another's. */
  private current(invitation: Invitation): Ask | null {
    const ask = this.o.wait.current();
    return ask?.invitation.id === invitation.id ? ask : null;
  }

  private saidNo(invitation: Invitation): boolean {
    for (const [id, at] of this.declined) {
      if (this.now() - at >= ADMISSION_MS) this.declined.delete(id);
    }
    return this.declined.has(invitation.id);
  }

  /** `key`: the session that asks; null: not known which, or the person. */
  private reply(invitation: Invitation, key: string | null): AskReply {
    const { name, line, expires } = invitation;
    const ask = this.current(invitation);
    // Yes to the one they said it of alone: any session can run the same command.
    const seat = ask === null ? null : ask.seat && key !== null && ask.session === key;
    const base = { name, line, expires: ask?.until ?? expires, seat };
    if (ask !== null) {
      // What was changed is the person's to look at: for the session it is waited on still.
      const state = ask.state === "differs" ? "waiting" : ask.state;
      const to = (ask.now ?? ask.invitation).line;
      return {
        ...{ state, ...base },
        ...(state === "refused" ? { reason: ask.reason ?? null } : {}),
        ...(state === "admitted" && seat === true ? { place: this.o.place(to) } : {}),
      };
    }
    if (this.saidNo(invitation)) return { state: "declined", ...base };
    if (this.now() >= expires) return { state: "expired", ...base };
    const page = this.page;
    const came = page?.id === invitation.id && page.seen !== null && this.isOpen(page);
    return { state: "asked", ...base, page: came };
  }

  private view(invite: string, invitation: Invitation): JoinView {
    const session = this.askers.get(invitation.id) ?? null;
    const ask = this.current(invitation);
    // Once agreed to, that is what is shown and compared: another text can have the same id.
    const { from, name, line, prefix, open } = ask?.invitation ?? invitation;
    const other = this.o.wait.current();
    const under = other !== null && (other.state === "waiting" || other.state === "differs");
    const replaces = ask === null && under ? other.invitation : null;
    const said = this.saidNo(invitation);
    const {
      invitation: _i,
      session: named,
      carried,
      ...kept
    } = ask ?? {
      ...{ invitation, session: null, carried: undefined, process: undefined },
      ...{ sure: undefined, desk: undefined },
    };
    const { process: _p, sure: _s, ...rest } = kept;
    // Let in a while ago, and nothing has come from the hub since.
    const away =
      ask?.state === "admitted" &&
      ask.seat &&
      carried !== true &&
      ask.desk === undefined &&
      this.now() - (ask.ended ?? this.now()) >= LINE_WAIT_MS &&
      this.o.place(ask.now?.line ?? line) === "coming";
    const goes = carried === true || (!away && named !== null && this.askedLately(named));
    const view = {
      ...{ invite, from, name, line, prefix, seats: open.match, wake: open.wake },
      session:
        session === null
          ? null
          : { name: session.name, directory: session.directory, asks: this.liveAsks(session) },
      ...(ask !== null || said ? { hindrance: null } : this.hindrance(invitation)),
      replaces: replaces === null ? null : { from: replaces.from, line: replaces.line },
      declined: ask === null && said,
      ask: ask === null ? null : ({ ...rest, ...(away && { away }) } as JoinView["ask"]),
      carries: ask?.seat === true && (goes || (kept.desk?.how === "seated" && kept.desk.wakes)),
    };
    return { ...view, shown: digest(view, session?.key ?? null) };
  }

  private liveAsks(session: AskingSession): boolean | null {
    return this.o.asks === undefined ? session.asks : this.o.asks(session.key);
  }

  private hindrance(i: Invitation): Pick<JoinView, "hindrance" | "joined"> {
    const on = this.o.registered();
    // By its certificate: a hub's address may have changed.
    if (on !== null && on.fingerprint === i.fingerprint) {
      // The hub's own word, by the certificate this computer holds to. What an invitation says is
      // somebody else's, and may not get a person to give up their hub.
      if (this.o.knownNotBy() === i.fingerprint) return { hindrance: "not_known" };
      return { hindrance: this.o.takesPart(i.line) ? "this_line" : "this_hub" };
    }
    if (on !== null) return { hindrance: "other_hub", joined: on.origin };
    if (this.o.lines().includes(i.line)) return { hindrance: "same_line" };
    return { hindrance: this.now() >= i.expires ? "expired" : null };
  }

  /** Whether somebody may still answer on it: waited for a minute, then while it is looked at. */
  private isOpen(page: Page): boolean {
    if (page.host === null) return false;
    return page.seen === null
      ? this.now() - page.opened < PAGE_WAIT_MS
      : this.now() - page.seen < PAGE_IDLE_MS;
  }

  /** Whether it is open in the person's browser now, or just on its way there. */
  private isLookedAt(page: Page): boolean {
    if (page.host === null || page.closed) return false;
    return page.seen === null
      ? this.now() - page.opened < PAGE_WAIT_MS
      : this.now() - page.seen < PAGE_CLOSED_MS;
  }

  private async openPage(
    invite: string,
    i: Invitation,
    session: AskingSession | null,
  ): Promise<void> {
    await this.close();
    const page: Page = {
      ...{ invite, id: i.id, session, opened: this.now(), seen: null },
      ...{ closed: false, host: null, gone: null, timer: null },
    };
    const host = new PageHost({
      port: 0,
      assets: this.o.assets(),
      api: (value) => this.api(page, value),
      say: (line) => this.o.log(line),
      words: {
        reused: "the page to join a hub: its link was used a second time, and it is closed",
        expired: "the page to join a hub: nobody opened it",
        failures: (n) => `the page to join a hub: ${n} failed attempts in a row to open it`,
        broken: (why) => `the page to join a hub: a request failed: ${why}`,
      },
      tokenGone: () => {
        page.gone?.();
        page.gone = null;
      },
      now: this.now,
      timers: this.timers,
    });
    try {
      await host.listen();
      page.gone = await this.o.open(host.url);
    } catch (err) {
      this.o.log(`the page to join a hub cannot be opened: ${(err as Error).message}`);
    }
    if (page.gone === null) {
      await host.stop();
      return;
    }
    page.host = host;
    this.page = page;
    this.watch(page);
  }

  /** Closes the page's server once nobody looks at it any more. */
  private watch(page: Page): void {
    page.timer = this.timers.setTimeout(() => {
      // Nobody came within the minute: a late one still may, as long as its link is good.
      const last = page.seen ?? page.opened;
      if (this.now() - last < PAGE_IDLE_MS) return this.watch(page);
      if (this.page === page) this.page = null;
      void this.shut(page).catch(() => {});
    }, PAGE_WAIT_MS);
  }

  private async shut(page: Page): Promise<void> {
    this.timers.clearTimeout(page.timer);
    page.gone?.();
    page.gone = null;
    const { host } = page;
    page.host = null;
    await host?.stop();
  }

  /** What the page may ask: from nothing up, of its own request alone. */
  private async api(page: Page, value: Record<string, unknown>): Promise<PageAnswer> {
    page.seen = this.now();
    // Loaded again, it is looked at right after.
    page.closed = value["op"] === "closed";
    const ok = (view: JoinView): PageAnswer => {
      return { status: 200, value: { ok: true, page: this.o.render(view) } };
    };
    try {
      switch (value["op"]) {
        case "closed":
        case "look":
          return ok(this.look(page.invite));
        case "answer":
          return ok(
            await this.answer(page.invite, value["answer"], {
              ...{ sure: value["sure"] === true, shown: value["shown"] },
            }),
          );
        case "again":
          return ok(await this.again(page.invite, value["yes"], value["shown"]));
        default:
          return refusal(403, "not_listed");
      }
    } catch (err) {
      if (err instanceof ProtocolError) {
        // Its words are the page's own: a hub's are not shown there.
        const { reason } = err.extra;
        const error = { code: err.code, ...(reason === undefined ? {} : { reason }) };
        const failure = JOIN_FAILURES.find((f) => f === reason);
        const now = this.o.render(this.look(page.invite), failure);
        return { status: 200, value: { ok: false, error, page: now } };
      }
      throw err;
    }
  }
}

/** Short tag folded into `shown` so a stale answer tells why it changed without keeping state. */
function tagOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 12);
}

/**
 * Of what a person answers to: which session, what stands in the way, what is given up, and what
 * the owner changed. Not whether the hub can be reached just now, which nobody answers to.
 */
function digest(v: Omit<JoinView, "shown">, key: string | null): string {
  const { invite, session, hindrance, joined, replaces, declined, ask } = v;
  const now = ask === null ? null : [ask.state, ask.checkCode, ask.now ?? null];
  // Once agreed to, the page no longer shows the session's permission mode (join-desk checks it
  // before seating), so a mode change must not invalidate an answer to `differs`.
  const offeredSession = ask === null ? session : null;
  const all = [invite, key, offeredSession, hindrance, joined ?? null, replaces, declined, now];
  const sessionTag = tagOf(key);
  const modeTag = tagOf(offeredSession?.asks ?? null);
  const full = createHash("sha256").update(JSON.stringify(all)).digest("base64url");
  return `${sessionTag}.${modeTag}.${full}`;
}

function changeOf(now: JoinView, shown: unknown): JoinChange | null {
  if (typeof shown !== "string") throw new ProtocolError("bad_request", "shown is missing");
  if (shown === now.shown) return null;
  const oldParts = shown.split(".");
  const nowParts = now.shown.split(".");
  if (oldParts.length !== 3 || nowParts.length !== 3) return "other";
  if (oldParts[0] !== nowParts[0]) return "session";
  if (oldParts[1] !== nowParts[1]) return "mode";
  return "other";
}

/** Why a request could not be made, for the page to say in its own words. */
export const JOIN_FAILURES = [
  "hub_changed",
  "full",
  "invite_cancelled",
  "no_hub",
  // As no_hub, and this Mac may be what keeps it away (#1183).
  "kept_off",
  "failed",
] as const;
export type JoinFailure = (typeof JOIN_FAILURES)[number];

function failureOf(err: LanJoinError): JoinFailure {
  switch (err.code) {
    case "hub_changed":
      return "hub_changed";
    case "temporarily_unavailable":
      return "full";
    case "invalid_grant":
    case "expired_token":
      return "invite_cancelled";
    case "unavailable":
    case "unreachable":
      return "no_hub";
    case "kept_off":
      return "kept_off";
    default:
      return "failed";
  }
}
