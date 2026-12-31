// Once this computer is let in to a colleague's hub (5.11 "一段话加入", decision record 0063): the
// session that the person chose on the page takes its seat, though its command waits no longer. The
// person's click is what it rests on: this session, this seat, once, and only as they were told of
// it. A guardrail: a session can change join-ask.json too.
//
// Everything else is left as it is: a seat another session has, a session that is a seat already, or
// one known by now to run commands without asking. The page then asks the person to tell it.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { AdmissionWait, Ask, AskingProcess, Desk } from "../cloud/admission-wait.ts";
import type { NoticeSeated } from "./store/cloud-notices.ts";

/**
 * How a line stands on a computer that was let in to it: `here`, a seat can be taken; `coming`, the
 * hub has not been got through to yet, or the line's rules are not here; `off`, it is not on that
 * hub, or not on that line, any more.
 */
export type LinePlace = "here" | "coming" | "off";

/** States of its connection that a person has to end: until then nothing comes from that hub. */
const OFF_THE_HUB: ReadonlySet<string> = new Set(["replaced", "revoked", "reregister_required"]);

export function linePlace(o: {
  joined: boolean;
  rules: boolean;
  /** Whether there is a cloud.json, readable or not. */
  registered: boolean;
  /** The hub said on this connection which lines this device is on, without this one. */
  unlisted: boolean;
  /** Of its connection (CloudLink.status); null: none. */
  state: string | null;
}): LinePlace {
  if (!o.registered || o.unlisted) return "off";
  // As given on the hub: the rules come with it.
  if (o.joined && o.rules) return "here";
  return o.state !== null && OFF_THE_HUB.has(o.state) ? "off" : "coming";
}

/** For a session's seat to be given, once the line is here (initial value). */
export const DESK_WAIT_MS = 2 * 60_000;
export const DESK_AGAIN_MS = 2000;

export interface SeatedSession {
  /** It had taken the seat itself: it knows, and nothing was changed. */
  already: boolean;
  name: string | null;
}

export interface JoinDeskOptions {
  wait: Pick<AdmissionWait, "current" | "carried" | "seated">;
  /** Its command asked a moment ago: it goes on by itself. */
  askedLately: (session: string) => boolean;
  place: (line: string) => LinePlace;
  /** Whether that session is known to run commands without asking. */
  skips: (host: string, sessionId: string) => boolean;
  /** Callers.seatChosen. */
  seat: (
    line: string,
    seat: string,
    session: { host: string; sessionId: string; process: AskingProcess | null },
  ) => Promise<SeatedSession>;
  /** Tells the session; whether that wakes it. */
  tellSession: (line: string, seat: string) => boolean;
  tellPerson: (n: NoticeSeated) => void;
  /** What its host calls that session, for the person. */
  nameOf: (host: string, sessionId: string) => Promise<string | null>;
  log: (line: string) => void;
  now?: () => number;
  timers?: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

/** What will not be otherwise in a moment. */
const FOR_GOOD: readonly string[] = ["taken", "instance_changed", "not_allowed"];

export class JoinDesk {
  private readonly o: JoinDeskOptions;
  private readonly now: () => number;
  private readonly timers: NonNullable<JoinDeskOptions["timers"]>;
  private timer: unknown = null;
  private since: number | null = null;
  /** What its host called the session that waits for the line. */
  private name: { of: string; is: string | null } | null = null;
  private working = false;
  private stopped = false;

  constructor(o: JoinDeskOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    };
  }

  /** Something changed in what is waited for, or batolin starts. */
  look(): void {
    if (this.stopped || this.working || this.timer !== null || this.due() === null) return;
    this.later(0);
  }

  /** What became of `ask` is about to be deleted: a seat that never came of it is told of. */
  lapsed(ask: Ask): void {
    if (ask.state !== "admitted" || !ask.seat || ask.session === null) return;
    if (ask.carried === true || ask.desk !== undefined) return;
    const { line, prefix } = ask.now ?? ask.invitation;
    this.o.log(
      "the session that was chosen was not given its seat: the line did not come in a day",
    );
    // By the name it had, not asked for now: this is kept before that is deleted.
    const name = this.name?.of === ask.session ? this.name.is : null;
    const session = name ?? ask.session.slice(ask.session.indexOf(" ") + 1);
    this.o.tellPerson({ line, seat: `${prefix}desk`, session, why: "other" });
  }

  close(): void {
    this.stopped = true;
    this.timers.clearTimeout(this.timer);
  }

  private nameOf(key: string): Promise<string | null> {
    const at = key.indexOf(" ");
    return this.o.nameOf(key.slice(0, at), key.slice(at + 1)).catch(() => null);
  }

  private due(): (Ask & { session: string }) | null {
    const ask = this.o.wait.current();
    if (ask?.state !== "admitted" || !ask.seat || ask.session === null) return null;
    if (ask.carried === true || ask.desk !== undefined) return null;
    return { ...ask, session: ask.session };
  }

  private later(ms: number): void {
    if (this.stopped) return;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      this.working = true;
      this.once()
        .catch((err: unknown) => {
          this.o.log(`the seat of the session that was chosen: ${(err as Error).message}`);
          return false;
        })
        .then((again) => {
          this.working = false;
          if (again) this.later(DESK_AGAIN_MS);
          else this.since = null;
        });
    }, ms);
  }

  /** Whether it is to be tried again. */
  private async once(): Promise<boolean> {
    const ask = this.due();
    if (ask === null) return false;
    if (this.o.askedLately(ask.session)) return true;
    const { line, prefix } = ask.now ?? ask.invitation;
    const place = this.o.place(line);
    // However long the hub is out of reach: the session may have been told that this is done for it.
    if (place === "coming") {
      // While it is likely open still: asked for once only.
      this.name ??= { of: ask.session, is: await this.nameOf(ask.session) };
      return true;
    }
    this.since ??= this.now();
    const late = this.now() - this.since >= DESK_WAIT_MS;
    const seat = `${prefix}desk`;
    const at = ask.session.indexOf(" ");
    const [host, sessionId] = [ask.session.slice(0, at), ask.session.slice(at + 1)];
    // The person may have closed the page: a notice says it too.
    const not = async (over: boolean, why: string, never = false): Promise<boolean> => {
      if (!over) return true;
      this.o.log(`the session that was chosen was not given its seat: ${why}`);
      this.o.wait.seated({ how: never ? "skips" : "not" });
      const session = await this.nameOf(ask.session);
      this.o.tellPerson({ line, seat, session, why: never ? "never" : "other" });
      return false;
    };
    if (place === "off") return not(true, "this computer is not on the line any more");
    // They were not told of that when they agreed, perhaps a day ago.
    if (ask.sure !== true && this.o.skips(host, sessionId)) {
      return not(true, "it runs commands without asking now", true);
    }
    let got: SeatedSession;
    try {
      got = await this.o.seat(line, seat, { host, sessionId, process: ask.process ?? null });
    } catch (err) {
      const over = err instanceof ProtocolError && FOR_GOOD.includes(err.code);
      return not(late || over, (err as Error).message);
    }
    if (got.already) {
      this.o.wait.carried();
      return false;
    }
    // Kept first: whatever comes after, it is not seated a second time.
    const seated: Desk = { how: "seated", seat, session: got.name, wakes: false };
    this.o.wait.seated(seated);
    let woken = false;
    try {
      woken = this.o.tellSession(line, seat);
      if (woken) this.o.wait.seated({ ...seated, wakes: true });
    } finally {
      this.o.tellPerson({ line, seat, session: got.name, woken });
    }
    return false;
  }
}
