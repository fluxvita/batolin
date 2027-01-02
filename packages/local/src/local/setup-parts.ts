// The local process's side of what is left to a person after setup (4.13 "装好以后的一页", decision
// record 0067), put together: who asks, by what batolin itself knows of them, and the page.

import { realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { allowsBatolin, applyAllow, planAllow } from "../adapters/claude-code/allow-batolin.ts";
import { HOST } from "../adapters/claude-code/declaration.ts";
import { trusted, trustIn } from "../adapters/claude-code/trust.ts";
import { readAllowed } from "../allowed-record.ts";
import { chosenLanguage } from "../cli/language.ts";
import { setupPageOf } from "../cli/setup-page-text.ts";
import type { Config } from "../protocol/config.ts";
import { setupAssets } from "../ui/setup-page/assets.ts";
import { accountDir } from "./accounts.ts";
import type { OpenSession } from "./adapters.ts";
import { operatorOnly } from "./cloud-proposals.ts";
import type { RequestContext } from "./connections.ts";
import { openInBrowser } from "./join-parts.ts";
import { SetupAsks, type SetupAsksOptions, type SetupSession } from "./setup-asks.ts";
import { readPasskey, SETUP_PASSKEY } from "./setup-passkey.ts";
import type { RecordedSession } from "./store/identities.ts";

export interface SetupPartsOptions {
  home: string;
  config: () => Config | null;
  currentLine: () => string;
  others: SetupAsksOptions["others"];
  declare: SetupAsksOptions["declare"];
  append: SetupAsksOptions["append"];
  /** The host session a request comes from; null: none known. */
  sessionOf: (ctx: RequestContext) => RecordedSession | null;
  openSessions: () => Promise<OpenSession[]>;
  /** The account variables that session runs with; null: not known. */
  envOf: (host: string, sessionId: string) => Record<string, string> | null;
  log: (line: string) => void;
  /** Tests only. */
  open?: SetupAsksOptions["open"];
}

/** A directory's real path, or itself when it is not there. */
function real(dir: string | null): string | null {
  try {
    return dir === null ? null : realpathSync.native(dir);
  } catch {
    return dir;
  }
}

/** As `account allow-batolin` does it, with the same code: why it was not done, or null. */
async function allow(
  home: string,
  dir: string,
  before: (files: string[]) => void,
): Promise<string | null> {
  const recorded = readAllowed(home);
  if ("why" in recorded) return recorded.why;
  const one = planAllow(dir, false, recorded.dirs.has(dir));
  if (one.plan !== null) {
    const recorder = {
      before: async (f: string[]) => before(f),
      changed: () => {},
      failed: async () => {},
    };
    await applyAllow(home, [one], { undo: false, recorded: recorded.dirs }, recorder);
  }
  const { result, message } = one.row;
  return result === "allowed" || result === "unchanged" ? null : message;
}

const SEAT_ADD = "in their own terminal: batolin seat add <name> --host <host>";

export class SetupParts {
  readonly asks: SetupAsks;
  private readonly o: SetupPartsOptions;

  constructor(o: SetupPartsOptions) {
    this.o = o;
    const own = () => real(accountDir(HOST, {}));
    this.asks = new SetupAsks({
      ...{ home: o.home, others: o.others, declare: o.declare, append: o.append, log: o.log },
      lineOf: ({ asked_by: by }) => ("line" in by ? by.line : o.currentLine()),
      // The host's own account keeps it beside its directory, another in it.
      trusted: (account, cwd) =>
        trusted(trustIn(join(account ?? (process.env["HOME"] || homedir()), ".claude.json")), cwd),
      hasHelper: (line, host, account) =>
        (o.config()?.seats ?? []).some(
          (s) =>
            s.line === line &&
            s.kind === host &&
            s.run === "on_message" &&
            real(accountDir(host, s.start?.env ?? {})) === (account ?? own()),
        ),
      accountDir: (account) => account ?? own() ?? "",
      allows: allowsBatolin,
      allow: (dir, before) => allow(o.home, dir, before),
      assets: setupAssets,
      // Looked at each time: they may have chosen another since.
      render: (view) => setupPageOf(view, chosenLanguage(process.env, o.home).language),
      open: o.open ?? ((url) => openInBrowser(o.home, url)),
    });
  }

  stop(): void {
    void this.asks.close().catch(() => {});
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["setup.ask", (ctx) => this.ask(ctx)],
      ["setup.answer", (ctx) => this.answer(ctx)],
      ["setup.passkey.remove", (ctx) => this.removePasskey(ctx)],
    ];
  }

  private async ask(ctx: RequestContext): Promise<unknown> {
    const { id: _id, op: _op, name, cwd, ...more } = ctx.request.frame as Record<string, unknown>;
    const other = Object.keys(more)[0];
    if (other !== undefined) throw new ProtocolError("bad_request", `setup.ask takes no ${other}`);
    return this.asks.ask(await this.asking(ctx), { name, cwd });
  }

  private answer(ctx: RequestContext): unknown {
    operatorOnly(ctx.caller, "setup.answer");
    const { request, answer, shown } = ctx.request.frame as Record<string, unknown>;
    if (request === undefined) return { requests: this.asks.waiting() };
    if (answer === undefined) return this.asks.look(request);
    return this.asks.answer(request, answer, shown);
  }

  /** Forgotten, for another to be registered; what it let stays. */
  private removePasskey(ctx: RequestContext): { made: number | null } {
    operatorOnly(ctx.caller, "setup.passkey.remove");
    const { check = false } = ctx.request.frame as Record<string, unknown>;
    if (typeof check !== "boolean")
      throw new ProtocolError("bad_request", "check is true or false");
    const path = join(this.o.home, SETUP_PASSKEY);
    const there = readPasskey(path);
    if (there === null) return { made: null };
    if (!check) {
      const event = { ts: new Date().toISOString(), type: "setup", caller: "operator" } as const;
      this.o.append({ ...event, command: "setup passkey rm", files: [path], outcome: "intended" });
      rmSync(path, { force: true });
    }
    // One that cannot be read goes as well: when it was made is not known then.
    return { made: "why" in there ? 0 : there.made };
  }

  private async asking(ctx: RequestContext): Promise<SetupSession> {
    const not = (why: string) => new ProtocolError("not_allowed", why);
    const { caller } = ctx;
    if (caller.kind !== "seat" && caller.kind !== "unclaimed") {
      throw not("setup.ask is for a session: a person answers it");
    }
    const session = this.o.sessionOf(ctx);
    if (session?.host == null || session.sessionId === null) {
      throw not(
        `batolin does not know which session this is. Your user can have a helper ${SEAT_ADD}`,
      );
    }
    const { host, sessionId } = session;
    if (host !== HOST) {
      throw not(
        `this page is for Claude Code sessions only, for now. For a seat of ${host} that starts when a message comes, your user runs ${SEAT_ADD}`,
      );
    }
    const env = this.o.envOf(host, sessionId);
    if (env === null) throw not("batolin does not know which account this session runs in");
    const listed = (await this.o.openSessions()).find(
      (s) => s.host === host && s.session_id === sessionId,
    );
    const account = real(accountDir(host, env));
    return {
      key: `${host} ${sessionId}`,
      asked_by:
        caller.kind === "seat"
          ? { seat: caller.name, line: caller.line }
          : { session_id: sessionId },
      ...{ host, name: listed?.session_name ?? null, directory: listed?.cwd ?? null },
      account: account === real(accountDir(host, {})) ? null : account,
    };
  }
}
