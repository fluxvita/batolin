// `setup.ask` (4.14; 4.13 "装好以后的一页", decision record 0067): a session has its person asked
// what is theirs to decide once batolin is set up, on a page of their own or in their terminal: a
// helper, and that this account's sessions run batolin's commands without being asked. The session
// gets neither the page's address nor its credential, and learns only what was answered.
//
// The page is good for the one request it was opened for: to look at it and to answer it. What a
// session may choose is the helper's name and directory. That a person clicks, and not a program of
// the same user, is a guardrail (8.1, premise 1). The permission takes a touch besides
// (setup-passkey.ts): a session that shares the person's browser cannot give it by clicking.

import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { keepNo, SETUP_ANSWERS, saidNo } from "../setup-answers.ts";
import {
  type Asset,
  type PageAnswer,
  PageHost,
  realTimers,
  refusal,
  type Timers,
} from "../ui/page-host.ts";
import type { HelperSeat } from "./accounts.ts";
import {
  challengeOf,
  checkPasskey,
  keepPasskey,
  type PasskeyAnswer,
  PasskeyRefused,
  readPasskey,
  SETUP_PASSKEY,
  type SetupPasskey,
} from "./setup-passkey.ts";
import type { RunEvent, SetupCaller } from "./store/store.ts";

/** A request is good this long (initial value). */
export const SETUP_ASK_MS = 10 * 60_000;
/** One page for a session in this long, on this computer (initial value). */
export const SETUP_AGAIN_MS = 5 * 60_000;
/** An answer this soon after the page was first looked at is none (initial value). */
export const SETUP_EARLY_MS = 1000;
/** What a touch is asked for is good this long, once (initial value). */
export const SETUP_TOUCH_MS = 2 * 60_000;

/** The session that asks, by what batolin itself knows of it. */
export interface SetupSession {
  key: string;
  /** As the run log names it. */
  asked_by: Exclude<SetupCaller, "operator" | "batolin">;
  host: string;
  name: string | null;
  directory: string | null;
  /** Its account's directory; null: the host's own. */
  account: string | null;
}

/**
 * How one of the two stands: `asked`, not answered; `there`, and nothing to ask; `unreadable`, what
 * they said before cannot be read, so they are not asked.
 */
export type ItemState = "asked" | "done" | "declined" | "there" | "failed" | "unreadable";
export type SetupItem = "helper" | "allow";
const ITEMS: readonly unknown[] = ["helper", "allow"];
type Items = Record<SetupItem, ItemState>;

export interface SetupReply extends Items {
  /** `nothing`: neither is to be asked. */
  state: "asked" | "answered" | "nothing" | "expired";
  line: string;
  name: string;
  cwd: string;
  /** Of `asked`: whether there is a page in the browser to answer it on. */
  opened?: boolean;
  /** Of `asked`: whether somebody came to it. */
  page?: boolean;
}

/** What the page, or the person's terminal, shows. */
export interface SetupView extends Items {
  session: { name: string | null; directory: string | null };
  state: "asked" | "answered" | "expired";
  /** Until when it can be answered (Unix ms). */
  until: number;
  line: string;
  name: string;
  cwd: string;
  account: string | null;
  /** Whether other people are on the line, or it is somebody else's; null: not known yet. */
  others: boolean | null;
  /** Whether the host trusts the directory; null: it cannot be told. */
  trusted: boolean | null;
  /** When the passkey was made that the permission takes; null: this touch makes it. */
  passkey: number | null | "unreadable";
  /**
   * The answer just given could not be carried out: for want of a touch, or what was ticked could
   * not be done. None of it counts as answered.
   */
  failed?: "touch" | SetupItem | "both";
  /** With `failed`: the touch was given, and registered its passkey. */
  registered?: true;
  /** It was to something else than there is now, or too soon: nothing was done. */
  changed?: true;
  shown: string;
}

export interface SetupAsksOptions {
  home: string;
  /** The line a helper of this session goes on: its seat's, else the current one. */
  lineOf: (session: SetupSession) => string;
  others: (line: string) => boolean | null;
  trusted: (account: string | null, cwd: string) => boolean | null;
  /** Whether a seat that starts on a message is declared there with that account. */
  hasHelper: (line: string, host: string, account: string | null) => boolean;
  /** accounts.ts's: looked at only, or (with the hash of that) written. Throws ProtocolError. */
  declare: (seat: HelperSeat, sha256?: string) => { sha256: string };
  /** The directory of a session's account, as it is recorded. */
  accountDir: (account: string | null) => string;
  /** Whether that account's sessions run batolin's commands unasked already. */
  allows: (dir: string) => boolean;
  /** Lets them, each change told to `before` first; why not, or null once it is done. */
  allow: (dir: string, before: (files: string[]) => void) => Promise<string | null>;
  /** Writes to the run log; throws when it cannot. */
  append: (event: RunEvent) => void;
  assets: () => ReadonlyMap<string, Asset>;
  render: (view: SetupView) => unknown;
  /** Opens `url` in the person's browser: what takes the launcher away; null: it could not be. */
  open: (url: string) => Promise<(() => void) | null>;
  log: (line: string) => void;
  now?: () => number;
  timers?: Timers;
}

interface Request {
  id: string;
  session: SetupSession;
  name: string;
  cwd: string;
  asked: number;
  /** What was to be asked when it came; what else there was of each. */
  items: Items;
  /** What became of it; null: not answered yet. */
  end: (Items & { line: string }) | null;
  page: Page | null;
  /** What a touch was asked for last; used once. */
  touch: { challenge: string; shown: string; ticked: SetupItem[]; until: number } | null;
}
interface Page {
  host: PageHost;
  gone: (() => void) | null;
  /** When it was first looked at; null: nobody has come yet. */
  seen: number | null;
}

const bad = (message: string) => new ProtocolError("bad_request", message);

export class SetupAsks {
  private readonly o: SetupAsksOptions;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly requests = new Map<string, Request>();
  private lastPage = Number.NEGATIVE_INFINITY;
  private timer: unknown = null;
  /** One answer at a time: two clicks are one. */
  private answering: Promise<unknown> = Promise.resolve();

  constructor(o: SetupAsksOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? realTimers;
  }

  /** setup.ask: `name` and `cwd` are all a session may choose. */
  async ask(session: SetupSession, given: { name?: unknown; cwd?: unknown }): Promise<SetupReply> {
    const { name = "helper", cwd: dir = session.directory } = given;
    if (typeof name !== "string") throw bad("name is a seat's name");
    if (typeof dir !== "string")
      throw bad("cwd is a directory: batolin does not know this session's");
    let cwd: string;
    try {
      cwd = realpathSync.native(dir);
    } catch {
      throw bad(`cwd must be a directory that is there: ${JSON.stringify(dir)}`);
    }
    for (const r of this.requests.values()) {
      if (r.session.key !== session.key || r.name !== name || r.cwd !== cwd) continue;
      const reply = this.reply(r);
      // Told once: after that it may ask anew.
      if (reply.state === "expired") await this.drop(r);
      return reply;
    }
    const line = this.o.lineOf(session);
    const items = this.standing(session, line);
    if (items.helper !== "asked" && items.allow !== "asked") {
      return { state: "nothing", line, name, cwd, ...items };
    }
    if (items.helper === "asked") {
      if (this.o.trusted(session.account, cwd) === false) {
        throw new ProtocolError(
          "not_allowed",
          `Claude Code does not trust ${cwd} yet, and would not start a session there: give this session's own directory, or none`,
        );
      }
      this.o.declare(this.seat(session, line, name, cwd));
    }
    const since = this.now() - this.lastPage;
    if (since < SETUP_AGAIN_MS) {
      const s = Math.ceil((SETUP_AGAIN_MS - since) / 1000);
      throw new ProtocolError(
        "limit_reached",
        `a page was opened for a session less than ${SETUP_AGAIN_MS / 60_000} minutes ago: again in ${s} seconds`,
      );
    }
    this.lastPage = this.now();
    const r: Request = {
      ...{ id: randomUUID(), session, name, cwd, asked: this.now() },
      ...{ items, end: null, page: null, touch: null },
    };
    this.requests.set(r.id, r);
    this.sweep();
    await this.openPage(r);
    return this.reply(r);
  }

  /** Those a person can still answer, for their terminal. */
  waiting(): { request: string; session: string | null; directory: string | null }[] {
    return [...this.requests.values()]
      .filter((r) => r.end === null && !this.isOver(r) && r.items.helper === "asked")
      .map((r) => ({
        ...{ request: r.id, session: r.session.name, directory: r.session.directory },
      }));
  }

  look(id: unknown): SetupView {
    return this.view(this.find(id));
  }

  /** In the person's terminal: of the helper alone. The permission has a command of its own there. */
  answer(id: unknown, yes: unknown, shown: unknown): Promise<SetupView> {
    const r = this.find(id);
    if (typeof yes !== "boolean") throw bad("answer is true or false");
    if (typeof shown !== "string") throw bad("shown is missing");
    return this.one(() => this.take(r, yes ? ["helper"] : [], shown, "terminal", null));
  }

  /** What the browser is to have signed, or a passkey made for, before `ticked` counts. */
  private askTouch(r: Request, ticked: SetupItem[], shown: string) {
    const known = readPasskey(this.passkeyPath);
    if (known !== null && "why" in known)
      return { view: { ...this.view(r), failed: "touch" as const } };
    const view = this.view(r);
    if (view.state !== "asked") return { view };
    if (view.shown !== shown) return { view: { ...view, changed: true as const } };
    const challenge = challengeOf(randomUUID(), shown, ticked);
    r.touch = { challenge, shown, ticked, until: this.now() + SETUP_TOUCH_MS };
    return { touch: { challenge, id: known?.id ?? null } };
  }

  /** The passkey that was touched for exactly this; throws PasskeyRefused. */
  private touched(r: Request, ticked: SetupItem[], shown: string, given: unknown): SetupPasskey {
    const { touch, page } = r;
    // Once, whatever comes of it.
    r.touch = null;
    if (touch === null || page === null || this.now() >= touch.until) {
      throw new PasskeyRefused("no touch was asked for, or too long ago");
    }
    if (touch.shown !== shown || String(touch.ticked) !== String(ticked)) {
      throw new PasskeyRefused("the touch was asked for something else");
    }
    const known = readPasskey(this.passkeyPath);
    if (known !== null && "why" in known)
      throw new PasskeyRefused(`${SETUP_PASSKEY}: ${known.why}`);
    if (typeof given !== "object" || given === null) throw new PasskeyRefused("no touch");
    const { origin } = new URL(page.host.url);
    const o = { challenge: touch.challenge, origin, known };
    return checkPasskey(given as PasskeyAnswer, o, this.now);
  }

  /**
   * What the person ticked, of what they were shown. Without the touch that the permission takes
   * nothing is done, the helper neither. Else each by itself: one that fails takes none back.
   */
  private async take(
    r: Request,
    ticked: SetupItem[],
    shown: string,
    where: "page" | "terminal",
    given: unknown,
  ): Promise<SetupView> {
    const before = this.view(r);
    if (before.state !== "asked") return before;
    if (shown !== before.shown) return { ...before, changed: true };
    const wanted = ticked.filter((i) => before[i] === "asked");
    const tell = (files: string[], outcome: "intended" | "failed" = "intended") =>
      this.o.append({
        ...{ ts: new Date(this.now()).toISOString(), type: "setup", caller: "operator" },
        ...{ command: "setup ask", files, outcome },
        ...{ answered: where, asked_by: r.session.asked_by },
      });
    let registered = false;
    if (wanted.includes("allow")) {
      try {
        const passkey = this.touched(r, ticked, shown, given);
        if (before.passkey === null) {
          tell([this.passkeyPath]);
          keepPasskey(this.o.home, passkey);
          registered = true;
        }
      } catch (err) {
        this.o.log(`the page after setup: no touch: ${(err as Error).message}`);
        return { ...this.view(r), failed: "touch" };
      }
    }
    const end: Items & { line: string } = {
      ...{ helper: before.helper, allow: before.allow, line: before.line },
    };
    for (const i of ["helper", "allow"] as const) {
      if (!wanted.includes(i)) continue;
      end[i] = i === "helper" ? this.helper(r, before.line, tell) : await this.permit(r, tell);
    }
    const [first] = wanted;
    if (first !== undefined && wanted.every((i) => end[i] === "failed")) {
      const failed = wanted.length > 1 ? "both" : first;
      return { ...this.view(r), failed, ...(registered ? { registered } : {}) };
    }
    // Only now is it an answer: what was left unticked is a no, and kept.
    for (const i of ["helper", "allow"] as const) {
      // In a terminal the permission was not asked about.
      if (before[i] !== "asked" || wanted.includes(i)) continue;
      if (i === "helper" || where === "page") end[i] = this.refuse(r, i);
    }
    r.end = end;
    return this.view(r);
  }

  private refuse(r: Request, item: SetupItem): ItemState {
    try {
      const dir = this.o.accountDir(r.session.account);
      keepNo(this.o.home, item === "helper" ? { helper: true } : { allow: dir });
    } catch (err) {
      this.o.log(`${SETUP_ANSWERS} could not be written: ${(err as Error).message}`);
    }
    return "declined";
  }

  private helper(
    r: Request,
    line: string,
    tell: (files: string[], outcome?: "failed") => void,
  ): ItemState {
    const files = [join(this.o.home, "config.json")];
    try {
      const seat = this.seat(r.session, line, r.name, r.cwd);
      const { sha256 } = this.o.declare(seat);
      // Recorded first: what cannot be is not done (4.13).
      tell(files);
      try {
        this.o.declare(seat, sha256);
      } catch (err) {
        tell(files, "failed");
        throw err;
      }
      return "done";
    } catch (err) {
      this.o.log(`the helper a person agreed to was not declared: ${(err as Error).message}`);
      return "failed";
    }
  }

  private async permit(
    r: Request,
    tell: (files: string[], outcome?: "failed") => void,
  ): Promise<ItemState> {
    const told: string[][] = [];
    let why: string | null;
    try {
      why = await this.o.allow(this.o.accountDir(r.session.account), (files) => {
        tell(files);
        told.push(files);
      });
    } catch (err) {
      why = (err as Error).message;
    }
    if (why === null) return "done";
    this.o.log(`the permission a person gave was not written: ${why}`);
    try {
      const last = told.at(-1);
      if (last !== undefined) tell(last, "failed");
    } catch {
      // As with any: what was told of before stays (4.14).
    }
    return "failed";
  }

  /** How each of the two stands before anybody is asked. */
  private standing(session: SetupSession, line: string): Items {
    const no = saidNo(this.o.home);
    const dir = this.o.accountDir(session.account);
    const of = (
      there: boolean,
      said: (n: { helper: boolean; allow: readonly string[] }) => boolean,
    ) => (there ? "there" : "why" in no ? "unreadable" : said(no) ? "declined" : "asked");
    return {
      helper: of(this.o.hasHelper(line, session.host, session.account), (n) => n.helper),
      allow: of(this.o.allows(dir), (n) => n.allow.includes(dir)),
    };
  }

  private one<T>(work: () => Promise<T>): Promise<T> {
    const next = this.answering.then(work);
    this.answering = next.catch(() => {});
    return next;
  }

  private get passkeyPath(): string {
    return join(this.o.home, SETUP_PASSKEY);
  }

  async close(): Promise<void> {
    this.timers.clearTimeout(this.timer);
    await Promise.all([...this.requests.values()].map((r) => this.shut(r)));
  }

  private seat(session: SetupSession, line: string, name: string, cwd: string): HelperSeat {
    const account = session.account === null ? {} : { account: session.account };
    return { line, name, host: session.host, cwd, ...account };
  }

  private find(id: unknown): Request {
    const r = typeof id === "string" ? this.requests.get(id) : undefined;
    if (r === undefined) throw new ProtocolError("not_found", "there is no such request");
    return r;
  }

  private isOver(r: Request): boolean {
    return this.now() - r.asked >= SETUP_ASK_MS;
  }

  private reply(r: Request): SetupReply {
    const line = r.end?.line ?? this.o.lineOf(r.session);
    const base = { line, name: r.name, cwd: r.cwd };
    if (r.end !== null) {
      return { state: "answered", ...base, helper: r.end.helper, allow: r.end.allow };
    }
    if (this.isOver(r)) return { state: "expired", ...base, ...r.items };
    const opened = { opened: r.page !== null, page: r.page?.seen != null };
    return { state: "asked", ...base, ...r.items, ...opened };
  }

  private view(r: Request): SetupView {
    const { session, name, cwd } = r;
    const line = r.end?.line ?? this.o.lineOf(session);
    const state = r.end !== null ? "answered" : this.isOver(r) ? "expired" : "asked";
    // Of what was asked, how it stands now: done meanwhile in a terminal, it is not asked any more.
    const now = this.standing(session, line);
    const item = (i: SetupItem) => r.end?.[i] ?? (r.items[i] === "asked" ? now[i] : r.items[i]);
    const items: Items = { helper: item("helper"), allow: item("allow") };
    let declared: string | null = null;
    if (state === "asked" && items.helper === "asked") {
      try {
        declared = this.o.declare(this.seat(session, line, name, cwd)).sha256;
      } catch {
        // Not possible as things are: answered yes, it says so.
      }
    }
    const passkey = readPasskey(this.passkeyPath);
    const view = {
      ...{ session: { name: session.name, directory: session.directory }, line, name, cwd },
      ...{ state: state as SetupView["state"], ...items },
      ...{ account: session.account, others: this.o.others(line), until: r.asked + SETUP_ASK_MS },
      trusted: this.o.trusted(session.account, cwd),
      passkey: passkey === null ? null : "why" in passkey ? ("unreadable" as const) : passkey.made,
    };
    const all = JSON.stringify([view, session.key, declared]);
    return { ...view, shown: createHash("sha256").update(all).digest("base64url") };
  }

  /** One page at a time: the request before is answered in a terminal, if at all. */
  private async openPage(r: Request): Promise<void> {
    for (const other of this.requests.values()) await this.shut(other);
    let page: Page | null = null;
    const host = new PageHost({
      port: 0,
      // A passkey is asked for by a name, not by an address.
      name: "localhost",
      assets: this.o.assets(),
      api: (value) => this.api(r, value),
      say: (line) => this.o.log(line),
      words: {
        reused: "the page after setup: its link was used a second time, and it is closed",
        expired: "the page after setup: nobody opened it",
        failures: (n) => `the page after setup: ${n} failed attempts in a row to open it`,
        broken: (why) => `the page after setup: a request failed: ${why}`,
      },
      tokenGone: () => {
        page?.gone?.();
        if (page !== null) page.gone = null;
      },
      now: this.now,
      timers: this.timers,
    });
    let gone: (() => void) | null = null;
    try {
      await host.listen();
      // There before it is opened: a browser may be quicker than the command that starts it.
      page = { host, gone: null, seen: null };
      r.page = page;
      gone = await this.o.open(host.url);
    } catch (err) {
      this.o.log(`the page after setup cannot be opened: ${(err as Error).message}`);
    }
    if (gone === null || page === null) {
      r.page = null;
      await host.stop();
      return;
    }
    page.gone = gone;
  }

  private async shut(r: Request): Promise<void> {
    const { page } = r;
    r.page = null;
    page?.gone?.();
    await page?.host.stop();
  }

  /** The one way a request goes: its page with it. */
  private async drop(r: Request): Promise<void> {
    this.requests.delete(r.id);
    await this.shut(r);
  }

  /** Requests that are over go, a while after: a command may still ask what came of one. */
  private sweep(): void {
    this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => {
      for (const r of this.requests.values()) {
        if (this.now() - r.asked < 2 * SETUP_ASK_MS) continue;
        void this.drop(r).catch(() => {});
      }
      if (this.requests.size > 0) this.sweep();
    }, SETUP_ASK_MS);
  }

  /** What the page may ask: of its own request alone, to look at it and to answer it. */
  private async api(r: Request, value: Record<string, unknown>): Promise<PageAnswer> {
    const ok = (view: SetupView): PageAnswer => {
      return { status: 200, value: { ok: true, page: this.o.render(view) } };
    };
    const { page } = r;
    if (page === null) return refusal(403, "not_listed");
    page.seen ??= this.now();
    if (value["op"] === "look") {
      // What it shows is given back: a person reading it is told that it is another now.
      const view = this.view(r);
      const was = value["shown"];
      const other = view.state === "asked" && typeof was === "string" && was !== view.shown;
      return ok(other ? { ...view, changed: true } : view);
    }
    const touch = value["op"] === "touch";
    if (!touch && value["op"] !== "answer") return refusal(403, "not_listed");
    // A key that was being typed, or a click meant for something else.
    if (this.now() - page.seen < SETUP_EARLY_MS) return ok({ ...this.view(r), changed: true });
    const { ticked, shown, passkey } = value;
    if (!Array.isArray(ticked) || ticked.some((i) => !ITEMS.includes(i)))
      return refusal(400, "bad_request");
    if (typeof shown !== "string") return refusal(400, "bad_request");
    const items = [...new Set(ticked as SetupItem[])].sort();
    if (!touch) return ok(await this.one(() => this.take(r, items, shown, "page", passkey)));
    const asked = this.askTouch(r, items, shown);
    if (asked.view !== undefined) return ok(asked.view);
    return { status: 200, value: { ok: true, touch: asked.touch } };
  }
}
