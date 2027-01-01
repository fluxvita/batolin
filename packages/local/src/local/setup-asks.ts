// `setup.ask` (4.14; 4.13 "装好以后的一页", decision record 0067): a session has its person asked
// what is theirs to decide once batolin is set up, on a page of their own or in their terminal. So
// far that is one thing, a helper. The session gets neither the page's address nor its credential,
// and learns only what was answered.
//
// The page is good for the one request it was opened for: to look at it and to answer it. What a
// session may choose is the helper's name and directory. That a person clicks, and not a program of
// the same user, is a guardrail (8.1, premise 1).

import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { declineHelper, helperDeclined, SETUP_ANSWERS } from "../setup-answers.ts";
import {
  type Asset,
  type PageAnswer,
  PageHost,
  realTimers,
  refusal,
  type Timers,
} from "../ui/page-host.ts";
import type { HelperSeat } from "./accounts.ts";
import type { RunEvent, SetupCaller } from "./store/store.ts";

/** A request is good this long (initial value). */
export const SETUP_ASK_MS = 10 * 60_000;
/** One page for a session in this long, on this computer (initial value). */
export const SETUP_AGAIN_MS = 5 * 60_000;
/** An answer this soon after the page was first looked at is none (initial value). */
export const SETUP_EARLY_MS = 1000;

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

export type SetupState = "asked" | "added" | "declined" | "nothing" | "expired";
export interface SetupReply {
  state: SetupState;
  line: string;
  name: string;
  cwd: string;
  /** Of `nothing`: there is a helper; the person wants none; what they said cannot be read. */
  why?: "there" | "declined" | "unreadable";
  /** Of `asked`: whether there is a page in the browser to answer it on. */
  opened?: boolean;
  /** Of `asked`: whether somebody came to it. */
  page?: boolean;
}

/** What the page, or the person's terminal, shows. */
export interface SetupView {
  session: { name: string | null; directory: string | null };
  state: "asked" | "added" | "declined" | "expired";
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
  /** The answer just given could not be carried out; nothing was changed. */
  failed?: true;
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
  /** What became of it; null: not answered yet. */
  end: { state: "added" | "declined"; line: string } | null;
  page: Page | null;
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
    const nothing = (why: NonNullable<SetupReply["why"]>): SetupReply => {
      return { state: "nothing", line, name, cwd, why };
    };
    if (this.o.hasHelper(line, session.host, session.account)) return nothing("there");
    const no = helperDeclined(this.o.home);
    if (no !== false) return nothing(no === true ? "declined" : "unreadable");
    if (this.o.trusted(session.account, cwd) === false) {
      throw new ProtocolError(
        "not_allowed",
        `Claude Code does not trust ${cwd} yet, and would not start a session there: give this session's own directory, or none`,
      );
    }
    this.o.declare(this.seat(session, line, name, cwd));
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
      ...{ end: null, page: null },
    };
    this.requests.set(r.id, r);
    this.sweep();
    await this.openPage(r);
    return this.reply(r);
  }

  /** Those a person can still answer, for their terminal. */
  waiting(): { request: string; session: string | null; directory: string | null }[] {
    return [...this.requests.values()]
      .filter((r) => r.end === null && !this.isOver(r))
      .map((r) => ({
        ...{ request: r.id, session: r.session.name, directory: r.session.directory },
      }));
  }

  look(id: unknown): SetupView {
    return this.view(this.find(id));
  }

  /** The person's answer, to what they were shown (`shown`). */
  answer(id: unknown, yes: unknown, shown: unknown, where: "page" | "terminal"): SetupView {
    const r = this.find(id);
    if (typeof yes !== "boolean") throw bad("answer is true or false");
    if (typeof shown !== "string") throw bad("shown is missing");
    const before = this.view(r);
    if (before.state !== "asked") return before;
    if (shown !== before.shown) return { ...before, changed: true };
    if (!yes) {
      r.end = { state: "declined", line: before.line };
      try {
        declineHelper(this.o.home);
      } catch (err) {
        this.o.log(`${SETUP_ANSWERS} could not be written: ${(err as Error).message}`);
      }
      return this.view(r);
    }
    const event = (outcome: "intended" | "failed"): RunEvent => ({
      ...{ ts: new Date(this.now()).toISOString(), type: "setup", caller: "operator" },
      ...{ command: "setup ask", files: [join(this.o.home, "config.json")], outcome },
      ...{ answered: where, asked_by: r.session.asked_by },
    });
    try {
      const seat = this.seat(r.session, before.line, r.name, r.cwd);
      const { sha256 } = this.o.declare(seat);
      // Recorded first: what cannot be is not done (4.13).
      this.o.append(event("intended"));
      try {
        this.o.declare(seat, sha256);
      } catch (err) {
        this.o.append(event("failed"));
        throw err;
      }
    } catch (err) {
      this.o.log(`the helper a person agreed to was not declared: ${(err as Error).message}`);
      return { ...this.view(r), failed: true };
    }
    r.end = { state: "added", line: before.line };
    return this.view(r);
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
    if (r.end !== null) return { state: r.end.state, ...base };
    if (this.isOver(r)) return { state: "expired", ...base };
    return { state: "asked", ...base, opened: r.page !== null, page: r.page?.seen != null };
  }

  private view(r: Request): SetupView {
    const { session, name, cwd } = r;
    const line = r.end?.line ?? this.o.lineOf(session);
    const state: SetupView["state"] = r.end?.state ?? (this.isOver(r) ? "expired" : "asked");
    let declared: string | null = null;
    if (state === "asked") {
      try {
        declared = this.o.declare(this.seat(session, line, name, cwd)).sha256;
      } catch {
        // Not possible as things are: answered yes, it says so.
      }
    }
    const view = {
      ...{ session: { name: session.name, directory: session.directory }, state, line, name, cwd },
      ...{ account: session.account, others: this.o.others(line), until: r.asked + SETUP_ASK_MS },
      trusted: this.o.trusted(session.account, cwd),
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
    if (value["op"] !== "answer") return refusal(403, "not_listed");
    // A key that was being typed, or a click meant for something else.
    if (this.now() - page.seen < SETUP_EARLY_MS) return ok({ ...this.view(r), changed: true });
    try {
      return ok(this.answer(r.id, value["answer"], value["shown"], "page"));
    } catch (err) {
      if (err instanceof ProtocolError) return refusal(400, err.code);
      throw err;
    }
  }
}
