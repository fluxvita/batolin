// The local process's side of an invitation (5.11 "一段话加入", decision record 0063), put together:
// what waits for the hub, who asked, and the page in the person's browser. `join.ask` is anybody's
// here and says how things stand; `join.answer` is the person's, in a terminal of their own, and
// the one place but the page where the check code is said.

import { hostname } from "node:os";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { joinPageOf } from "../cli/join-page-text.ts";
import { chosenLanguage } from "../cli/language.ts";
import { AdmissionWait, type AdmissionWaitOptions } from "../cloud/admission-wait.ts";
import { deviceNameProblem } from "../cloud/join.ts";
import { theRegistration } from "../cloud/registrations.ts";
import { joinAssets } from "../ui/join-page/assets.ts";
import { browserCommand, type Runner, runProgram, writeLauncher } from "../ui/open.ts";
import type { OpenSession } from "./adapters.ts";
import { operatorOnly } from "./cloud-proposals.ts";
import { type RequestContext, Written } from "./connections.ts";
import { type AskingSession, JoinAsks, type JoinAsksOptions } from "./join-asks.ts";
import { JoinDesk, type JoinDeskOptions } from "./join-desk.ts";
import type { RecordedSession } from "./store/identities.ts";

export interface JoinPartsOptions {
  home: string;
  lines: () => string[];
  takesPart: (line: string) => boolean;
  knownNotBy: JoinAsksOptions["knownNotBy"];
  /** The host session a request comes from; null: none known. */
  sessionOf: (ctx: RequestContext) => RecordedSession | null;
  /** session.list's: names and directories as the hosts give them. */
  openSessions: () => Promise<OpenSession[]>;
  /** Whether that session, a seat or not, is known to run commands without asking. */
  skips: JoinDeskOptions["skips"];
  /** How the session that was chosen is given its seat (join-desk.ts). */
  desk: Pick<JoinDeskOptions, "place" | "seat" | "tellSession" | "tellPerson">;
  log: (line: string) => void;
  /** Tests only. */
  hub?: AdmissionWaitOptions["hub"];
  open?: JoinAsksOptions["open"];
}

export class JoinParts {
  readonly wait: AdmissionWait;
  readonly asks: JoinAsks;
  private readonly desk: JoinDesk;
  private readonly o: JoinPartsOptions;

  constructor(o: JoinPartsOptions) {
    this.o = o;
    this.wait = new AdmissionWait({
      ...{ home: o.home, lines: o.lines, log: o.log },
      changed: () => this.desk.look(),
      lapsed: (ask) => this.desk.lapsed(ask),
      ...(o.hub === undefined ? {} : { hub: o.hub }),
    });
    this.asks = new JoinAsks({
      wait: this.wait,
      lines: o.lines,
      takesPart: o.takesPart,
      place: o.desk.place,
      knownNotBy: o.knownNotBy,
      registered: () => {
        const { cloud } = theRegistration(o.home);
        if (cloud.kind === "absent") return null;
        // One that cannot be read is a registration still: nothing is joined over it.
        if (cloud.kind !== "present") return { origin: "?", fingerprint: null };
        return { origin: cloud.file.origin, fingerprint: cloud.file.fingerprint ?? null };
      },
      deviceName: () => {
        const name = hostname().trim();
        return deviceNameProblem(name, "en") === null ? name : "computer";
      },
      asks: (key) => {
        const at = key.indexOf(" ");
        if (at < 0) return null;
        // Not known to skip is not known to ask.
        return o.skips(key.slice(0, at), key.slice(at + 1)) ? false : null;
      },
      assets: joinAssets,
      // Looked at each time: they may have chosen another since.
      render: (view, failure) =>
        joinPageOf(view, chosenLanguage(process.env, o.home).language, { failure }),
      open: o.open ?? ((url) => openInBrowser(o.home, url)),
      log: o.log,
    });
    this.desk = new JoinDesk({
      ...o.desk,
      skips: o.skips,
      wait: this.wait,
      nameOf: async (host, id) =>
        (await o.openSessions()).find((s) => s.host === host && s.session_id === id)
          ?.session_name ?? null,
      askedLately: (session) => this.asks.askedLately(session),
      log: o.log,
    });
  }

  start(): void {
    this.wait.start();
    this.desk.look();
  }

  stop(): void {
    this.wait.close();
    this.desk.close();
    void this.asks.close().catch(() => {});
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["join.ask", (ctx) => this.ask(ctx)],
      ["join.answer", (ctx) => this.answer(ctx)],
    ];
  }

  private async ask(ctx: RequestContext): Promise<unknown> {
    const { invite, show = false } = ctx.request.frame;
    if (typeof show !== "boolean") throw new ProtocolError("bad_request", "show is true or false");
    if (ctx.caller.kind === "operator") return this.asks.ask(invite, "person");
    const reply = await this.asks.ask(invite, await this.asking(ctx), show);
    // Not before it is written out: a command that is gone by then has heard nothing.
    return new Written(reply, (ok) => {
      if (ok) this.asks.heard(reply);
    });
  }

  private async answer(ctx: RequestContext): Promise<unknown> {
    operatorOnly(ctx.caller, "join.answer");
    const { invite, answer, sure, yes, shown } = ctx.request.frame;
    if (answer !== undefined && yes !== undefined) {
      throw new ProtocolError("bad_request", "answer or yes, not both");
    }
    if (yes !== undefined) return this.asks.again(invite, yes, shown);
    if (answer !== undefined) {
      return this.asks.answer(invite, answer, { sure: sure === true, shown });
    }
    return this.asks.look(invite);
  }

  /** The session that asks, by what batolin itself knows of it; null: not known which it is. */
  private async asking(ctx: RequestContext): Promise<AskingSession | null> {
    const session = this.o.sessionOf(ctx);
    if (session?.host == null || session.sessionId === null) return null;
    const { host, sessionId, hostPid: pid, hostStart: start } = session;
    const listed = (await this.o.openSessions()).find(
      (s) => s.host === host && s.session_id === sessionId,
    );
    return {
      key: `${host} ${sessionId}`,
      name: listed?.session_name ?? null,
      directory: listed?.cwd ?? null,
      // Not known to skip is not known to ask.
      asks: this.o.skips(host, sessionId) ? false : null,
      process: pid === null || start === null ? null : { pid, start },
    };
  }
}

/** As `batolin ui` opens its page (ui/open.ts): the address is in no process's command line. */
export async function openInBrowser(
  home: string,
  url: string,
  run: Runner = runProgram,
): Promise<(() => void) | null> {
  const launcher = writeLauncher(home, url);
  try {
    const command = await browserCommand(launcher.path, { run });
    if (command !== null && (await run(command.cmd, command.args)).code === 0) {
      return () => launcher.remove();
    }
  } catch {
    // As one that could not be opened.
  }
  launcher.remove();
  return null;
}
