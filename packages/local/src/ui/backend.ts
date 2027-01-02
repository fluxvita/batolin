// What batolin ui forwards to (4.13): the local process over the local socket, as an operator,
// one connection per line asked about (a connection is on one line); and doctor's checks and
// account ls's rows, from the command line's library. When the connection ends, the state is
// `disconnected` and it is opened again with a growing delay (without starting the local
// process: a `batolin local stop` is not undone by a page left open); with the data directory's
// disabled mark, the state is `disabled` until it goes.
//
// The connections are this process's own, never the command's (which keeps every connection
// until it exits), and none starts the local process. A line gets a connection only when
// line.list has it; at most MAX_LINE_CONNECTIONS are kept, the least recently used one with no
// stream open closed for a new one. doctor's connections are closed once it is done.

import { join } from "node:path";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { CommandContext } from "../cli/command.ts";
import { accountRows } from "../cli/commands/account.ts";
import { doctorReport } from "../cli/commands/doctor.ts";
import type { Control } from "../cli/confirming.ts";
import { chosenLanguage, type Language } from "../cli/language.ts";
import { visible } from "../cli/picker.ts";
import { takesPartIn } from "../cli/proposal-wait.ts";
import { sessionHint } from "../cli/session-env.ts";
import { Client, DisabledError, RequestError } from "../client.ts";
import { theRegistration } from "../cloud/registrations.ts";
import { readOwnFile } from "../files.ts";
import { isDisabled, resolveHome } from "../home.ts";
import { listenProblemNow } from "../local/hub-accept.ts";
import { FOLLOWED_FIELDS } from "../local/local-follow.ts";
import { type Config, validateConfig } from "../protocol/config.ts";
import { VERSION } from "../version.ts";
import {
  BOARD_LINES_MAX,
  type BoardSource,
  Boards,
  type ForYou,
  type Inbox,
  linesParam,
  type NoticesCount,
} from "./board.ts";
import { INBOX_OPS, PRESENCE, UiInbox } from "./inbox.ts";
import {
  adjustNoticesSummary,
  listNoticesForPage,
  noticeDismissParams,
  parseNoticesSummary,
} from "./notices.ts";
import { Presence } from "./presence.ts";
import { RulesGuard } from "./rules-guard.ts";
import {
  queueDropParams,
  rebindParams,
  type StatusForChoices,
  seatChoices,
  writeSeat,
} from "./seats.ts";
import type { Timers, UiBackend, UpstreamState } from "./server.ts";
import { shellLine } from "./shell.ts";
import type { Terminals } from "./terminal.ts";

/** The first and the longest wait before connecting again (ms). */
export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;
/** The connections kept for lines other than the current one (guardrail). */
/** One local connection per line followed or asked about (the board's cap, 4.13). */
export const MAX_LINE_CONNECTIONS = BOARD_LINES_MAX;

/** Opens an operator's connection on `line` (null: the current line), never starting anything. */
export type Connector = (line: string | null) => Promise<Client>;

export interface CliBackendOptions {
  ctx: CommandContext;
  /** The data directory, for its disabled mark (null: a BATOLIN_SOCKET outside one). */
  home: string | null;
  timers?: Timers;
  connect?: Connector;
  /** Opens a terminal for seat.enter (4.13 "进入"); none: the command is only given. */
  terminals?: Pick<Terminals, "open">;
  /** A line for the terminal batolin ui runs in (ctx.stderr by default). */
  say?: (line: string) => void;
  /** Explicit language override (resolved once via chosenLanguage when omitted; 0054). */
  language?: Language;
}

/** ui.info's `api` (4.13 "页面的接口"): raised only when a request's meaning changes. */
export const UI_API = 1;

/** How often local.status is asked for a local process without local.follow (initial value). */
export const LOCAL_POLL_MS = 5_000;

interface LineClient {
  client: Promise<Client>;
  /** Streams open on it: it is not closed for another line while any is. */
  streams: number;
}

/** The default connector: the command line's endpoint lookup, without starting the process. */
export function connectorFor(ctx: CommandContext): Connector {
  return (line) => {
    const hint = sessionHint(ctx.env);
    return Client.connect({
      client: { kind: "cli", version: VERSION },
      env: ctx.env,
      autospawn: false,
      signal: ctx.signal,
      ...(hint === null ? {} : { sessionHint: hint }),
      ...(line === null ? {} : { line }),
    });
  };
}

export class CliBackend implements UiBackend {
  private readonly o: CliBackendOptions;
  private readonly timers: Timers;
  private readonly connect: Connector;
  private main: Client | null = null;
  private readonly byLine = new Map<string, LineClient>();
  private current: UpstreamState = "disconnected";
  private readonly listeners = new Set<(s: UpstreamState) => void>();
  private delay = RECONNECT_MIN_MS;
  private timer: unknown = null;
  private stopped = false;

  private readonly presence: Presence;
  /** Locked once for the UI process so ui.info, inbox, notices, doctor, and widens_sha256 stay consistent (0054). */
  private readonly language: Language;
  /** What the proposals listed do (UiInbox `titles`). */
  private readonly titles = new Map<string, string>();

  constructor(options: CliBackendOptions) {
    this.o = options;
    this.language =
      options.language ??
      chosenLanguage(options.ctx.env, options.home ?? resolveHome(options.ctx.env)).language;
    this.timers = options.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    };
    this.connect = options.connect ?? connectorFor(options.ctx);
    // One for the process: wrong passphrases are counted across requests (4.13).
    this.presence = new Presence({
      say: options.say ?? ((line) => options.ctx.stderr.write(`${line}\n`)),
    });
  }

  /** Starts on this connection (the command's first), or disabled (null). */
  begin(first: Client | null): void {
    if (first === null) {
      this.set("disabled");
      this.later();
    } else this.attach(first);
  }

  state(): UpstreamState {
    return this.current;
  }

  onState(listener: (s: UpstreamState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The connections open now (tests: none is kept that is not needed). */
  get openConnections(): number {
    return (this.main === null ? 0 : 1) + this.byLine.size;
  }

  async request(
    op: string,
    params: Record<string, unknown>,
    line: string | null,
    session = "",
  ): Promise<unknown> {
    // ui.info: what this process takes, the proofs of presence and locked language among it (4.13).
    if (op === "ui.info") {
      return { api: UI_API, version: VERSION, presence: [...PRESENCE], language: this.language };
    }
    if (INBOX_OPS.has(op)) return this.decisions(session).request(op, params);
    if (op === "doctor") return this.doctor();
    if (op === "seat.enter") return this.enter(params);
    if (op === "seat.rebind") {
      const { line: on, ...asked } = rebindParams(params);
      const { client } = await this.clientFor(on);
      return client.request(op, asked, { signal: this.o.ctx.signal });
    }
    const asked = op === "queue.drop" ? queueDropParams(params) : params;
    const { client } = await this.clientFor(line);
    if (op === "account.list") return accountRows(this.o.ctx, client);
    if (op === "primary.list") return this.primary(client);
    if (op === "seat.choices") {
      const signal = this.o.ctx.signal;
      const status = (await client.request("local.status", {}, { signal })) as StatusForChoices;
      return seatChoices(status, this.config());
    }
    if (op === "seat.add" || op === "seat.remove") {
      const request = (o: string, p: Record<string, unknown>) =>
        client.request(o, p, { signal: this.o.ctx.signal });
      const file = this.o.home === null ? null : join(this.o.home, "config.json");
      return writeSeat({ request, file }, op, params);
    }
    if (op === "rules.write") return this.rulesGuard(client).write(params);
    if (op === "rules.check" && RulesGuard.asks(params)) {
      return this.rulesGuard(client).check(params);
    }
    if (op === "notice.list") {
      return listNoticesForPage(client, params, {
        home: this.o.home,
        signal: this.o.ctx.signal,
        language: this.language,
      });
    }
    if (op === "notice.dismiss") {
      return client.request(op, noticeDismissParams(params), { signal: this.o.ctx.signal });
    }
    if (op === "local.status") {
      const raw = (await client.request(op, asked, { signal: this.o.ctx.signal })) as Record<
        string,
        unknown
      > | null;
      return this.adjustLocalStatus(client, raw);
    }
    return client.request(op, asked, { signal: this.o.ctx.signal });
  }

  async follow(
    op: string,
    params: Record<string, unknown>,
    line: string | null,
    onEvent: (event: Record<string, unknown>) => void,
  ): Promise<{ result: unknown; ended: Promise<{ reason: string }>; close(): void }> {
    if (op === "local.follow") return this.localFollow(onEvent);
    if (op === "board.follow") return this.board(params, onEvent);
    const { client, entry } = await this.clientFor(line);
    if (entry !== null) entry.streams++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (entry !== null) entry.streams--;
    };
    let stream: Awaited<ReturnType<Client["stream"]>>;
    try {
      stream = await client.stream(op, params, onEvent, { signal: this.o.ctx.signal });
    } catch (err) {
      release();
      throw err;
    }
    void stream.ended.then(release);
    return {
      result: stream.result,
      ended: stream.ended,
      close: () => {
        release();
        stream.close().catch(() => {});
      },
    };
  }

  /**
   * local.follow for the page (4.13): the stream's result is local.status whole (the local
   * process's first event), its events `{status: <the fields that changed>}`. A local process
   * without local.follow (unknown_op) is asked local.status every LOCAL_POLL_MS instead, and what
   * changed of the same fields is pushed: the page cannot tell.
   */
  private async localFollow(
    onEvent: (event: Record<string, unknown>) => void,
  ): Promise<{ result: unknown; ended: Promise<{ reason: string }>; close(): void }> {
    const { client } = await this.clientFor(null);
    const signal = this.o.ctx.signal;
    let first: (status: unknown) => void = () => {};
    const whole = new Promise<unknown>((resolve) => {
      first = resolve;
    });
    let given = false;
    let closed = false;
    let lastCloud: Record<string, unknown> | null = null;
    let chain: Promise<void> = Promise.resolve();
    let stream: Awaited<ReturnType<Client["stream"]>>;
    try {
      stream = await client.stream(
        "local.follow",
        {},
        (event) => {
          if (event["event"] !== "status") return;
          const raw = event["status"] as Record<string, unknown> | null;
          if (raw !== null && typeof raw === "object" && raw["cloud"] !== undefined) {
            lastCloud =
              raw["cloud"] !== null && typeof raw["cloud"] === "object"
                ? (raw["cloud"] as Record<string, unknown>)
                : null;
          }
          const cloudHint = lastCloud;
          chain = chain.then(async () => {
            if (closed) return;
            const adjusted = await this.adjustLocalStatus(client, raw, cloudHint);
            if (closed) return;
            if (!given) {
              given = true;
              first(adjusted);
              return;
            }
            onEvent({ status: adjusted });
          });
        },
        { signal },
      );
    } catch (err) {
      if (err instanceof RequestError && err.code === "unknown_op") return this.pollLocal(onEvent);
      throw err;
    }
    const result = await Promise.race([whole, stream.ended.then(() => null)]);
    return {
      result,
      ended: stream.ended,
      close: () => {
        closed = true;
        void stream.close().catch(() => {});
      },
    };
  }

  /**
   * Adjusts `notices` in a `local.status` snapshot or `local.follow` patch so `waiting` excludes
   * this device's own first confirm key before reaching the page.
   */
  private async adjustLocalStatus(
    client: Client,
    raw: Record<string, unknown> | null,
    cloudHint?: Record<string, unknown> | null,
  ): Promise<Record<string, unknown> | null> {
    if (raw === null || typeof raw !== "object" || !("notices" in raw)) return raw;
    if (parseNoticesSummary(raw["notices"]) === null) return raw;
    const cloud =
      raw["cloud"] !== null && typeof raw["cloud"] === "object"
        ? (raw["cloud"] as Record<string, unknown>)
        : (cloudHint ?? null);
    const notices = await adjustNoticesSummary(client, raw["notices"], {
      home: this.o.home,
      signal: this.o.ctx.signal,
      cloud,
    });
    return { ...raw, notices };
  }

  private boards: Boards | null = null;

  /**
   * board.follow (4.13): the lines' follows shared by every board of this process (Boards), the
   * inbox from local.follow's cloud.inbox_rev. The stream may be updated (the page's `update`).
   */
  private async board(
    params: Record<string, unknown>,
    onEvent: (event: Record<string, unknown>) => void,
  ): Promise<{
    result: unknown;
    ended: Promise<{ reason: string }>;
    close(): void;
    update(params: Record<string, unknown>): Promise<void>;
  }> {
    if (this.main === null || this.current !== "connected") throw notConnected(this.current);
    this.boards ??= new Boards(this.boardSource(), this.timers);
    const { result, board } = await this.boards.open(params, onEvent);
    let end: (r: { reason: string }) => void = () => {};
    const ended = new Promise<{ reason: string }>((resolve) => {
      end = resolve;
    });
    return {
      result,
      ended,
      close: () => {
        board.close();
        end({ reason: "unfollowed" });
      },
      update: async (p) => {
        const lines = linesParam(p);
        await board.update(lines === "all" ? await this.lineNames() : lines);
      },
    };
  }

  private async lineNames(): Promise<string[]> {
    const { client } = await this.clientFor(null);
    const lines = (await client.request("line.list", {}, { signal: this.o.ctx.signal })) as {
      line: string;
    }[];
    return lines.map((l) => l.line);
  }

  /** What the boards need: lines' status.follow, the lines, the inbox and its changes. */
  private boardSource(): BoardSource {
    let inboxRev: unknown;
    const listeners = new Set<() => void>();
    const forYou = new Set<(now: ForYou) => void>();
    const notices = new Set<(now: NoticesCount) => void>();
    let following: { close(): void } | null = null;
    const followLocal = async () => {
      const s = await this.localFollow((e) => {
        const now = (e["status"] as { for_you?: ForYou } | undefined)?.for_you;
        if (now !== undefined && now !== null) for (const l of [...forYou]) l(now);
        const nextNotices = parseNoticesSummary(
          (e["status"] as { notices?: unknown } | undefined)?.notices,
        );
        if (nextNotices !== null) for (const l of [...notices]) l(nextNotices);
        const cloud = (e["status"] as { cloud?: { inbox_rev?: unknown } } | undefined)?.cloud;
        if (cloud === undefined || cloud.inbox_rev === inboxRev) return;
        inboxRev = cloud.inbox_rev;
        for (const l of [...listeners]) l();
      });
      inboxRev = (s.result as { cloud?: { inbox_rev?: unknown } } | null)?.cloud?.inbox_rev;
      following = s;
    };
    const unwatched = () => {
      if (listeners.size > 0 || forYou.size > 0 || notices.size > 0) return;
      following?.close();
      following = null;
    };
    return {
      follow: async (line, onEvent) => {
        const s = await this.follow("status.follow", {}, line, onEvent);
        return { ended: s.ended, close: () => s.close() };
      },
      lines: () => this.lineNames(),
      // 4.13: the device's lines changing, from the run log's `line` events (an operator gets
      // every line's, whatever line it follows, 4.14), on a log.follow of its own.
      lineEvents: async (onChange) => {
        const s = await this.follow("log.follow", {}, null, (e) => {
          const record = e["record"] as { type?: unknown; action?: unknown } | undefined;
          const lost = e["event"] === "lost";
          const changed =
            record?.type === "line" &&
            (record.action === "appeared" || record.action === "removed");
          if (lost || changed) onChange();
        });
        return { ended: s.ended, close: () => s.close() };
      },
      inbox: () => this.inbox(),
      onInboxRev: (listener) => {
        listeners.add(listener);
        if (following === null) void followLocal().catch(() => {});
        return () => {
          listeners.delete(listener);
          unwatched();
        };
      },
      forYou: async () => {
        const { client } = await this.clientFor(null);
        const s = (await client.request("local.status", {}, { signal: this.o.ctx.signal })) as {
          for_you?: ForYou;
        };
        return s.for_you ?? null;
      },
      // On the same local.follow as the inbox's: a board follows both.
      onForYou: (listener) => {
        forYou.add(listener);
        return () => {
          forYou.delete(listener);
          unwatched();
        };
      },
      notices: async () => {
        const { client } = await this.clientFor(null);
        const s = (await client.request("local.status", {}, { signal: this.o.ctx.signal })) as {
          notices?: unknown;
          cloud?: Record<string, unknown> | null;
        };
        return adjustNoticesSummary(client, s.notices, {
          home: this.o.home,
          signal: this.o.ctx.signal,
          cloud: s.cloud ?? null,
        });
      },
      onNotices: (listener) => {
        notices.add(listener);
        return () => {
          notices.delete(listener);
          unwatched();
        };
      },
    };
  }

  /**
   * The decision inbox (4.13 board.follow's `inbox`): the hub's proposal.list and join.list
   * through cloud.control, with local.status's cloud.inbox_rev; empty lists off a LAN hub. Each
   * entry's strings (a joining device's name and address are its own say) are given with their
   * control characters replaced (visible), as the command line shows them.
   */
  private async inbox(): Promise<Inbox> {
    const { client } = await this.clientFor(null);
    const signal = this.o.ctx.signal;
    const status = (await client.request("local.status", {}, { signal })) as {
      cloud?: { mode?: unknown; inbox_rev?: unknown; state?: unknown };
    };
    const rev = typeof status.cloud?.inbox_rev === "number" ? status.cloud.inbox_rev : null;
    if (status.cloud?.mode !== "lan" || status.cloud.state !== "connected") {
      return { rev, proposals: [], joins: [] };
    }
    const list = async (operation: string) => {
      try {
        const r = await client.request("cloud.control", { operation, params: {} }, { signal });
        return Array.isArray(r) ? r.map(shownEntry) : [];
      } catch {
        return [];
      }
    };
    return { rev, proposals: await list("proposal.list"), joins: await list("join.list") };
  }

  /** local.follow for a local process without it: local.status every LOCAL_POLL_MS. */
  private async pollLocal(
    onEvent: (event: Record<string, unknown>) => void,
  ): Promise<{ result: unknown; ended: Promise<{ reason: string }>; close(): void }> {
    const ask = async () => {
      const { client } = await this.clientFor(null);
      const raw = (await client.request(
        "local.status",
        {},
        { signal: this.o.ctx.signal },
      )) as Record<string, unknown> | null;
      return ((await this.adjustLocalStatus(client, raw)) ?? {}) as Record<string, unknown>;
    };
    const result = await ask();
    const last = new Map(FOLLOWED_FIELDS.map((k) => [k, JSON.stringify(result[k] ?? null)]));
    let end: (r: { reason: string }) => void = () => {};
    const ended = new Promise<{ reason: string }>((resolve) => {
      end = resolve;
    });
    let timer: unknown = null;
    let closed = false;
    const tick = async () => {
      timer = null;
      if (closed) return;
      let now: Record<string, unknown>;
      try {
        now = await ask();
      } catch {
        closed = true;
        end({ reason: "disconnected" });
        return;
      }
      const changed: Record<string, unknown> = {};
      for (const k of FOLLOWED_FIELDS) {
        const v = JSON.stringify(now[k] ?? null);
        if (last.get(k) === v) continue;
        last.set(k, v);
        changed[k] = now[k] ?? null;
      }
      if (Object.keys(changed).length > 0) onEvent({ status: changed });
      if (!closed) timer = this.timers.setTimeout(() => void tick(), LOCAL_POLL_MS);
    };
    timer = this.timers.setTimeout(() => void tick(), LOCAL_POLL_MS);
    return {
      result,
      ended,
      close: () => {
        closed = true;
        this.timers.clearTimeout(timer);
        end({ reason: "unfollowed" });
      },
    };
  }

  stop(): void {
    this.stopped = true;
    this.boards?.stop();
    this.timers.clearTimeout(this.timer);
    this.main?.close();
    this.dropLines();
  }

  /**
   * primary.list (4.13): the board's primary seats, `[{line, seat, why}]`: each line's star hub
   * (rules.show, the rules in effect), and config.json's `ui.primary` as it is now. One entry per
   * reason; a line whose rules cannot be read gives none.
   */
  private async primary(client: Client): Promise<unknown> {
    const signal = this.o.ctx.signal;
    const lines = (await client.request("line.list", {}, { signal })) as { line: string }[];
    const out: { line: string; seat: string; why: string }[] = [];
    for (const { line } of lines) {
      let shown: { rules?: { star?: { hub?: unknown } | null } | null };
      try {
        shown = (await client.request("rules.show", { line }, { signal })) as typeof shown;
      } catch (err) {
        if (err instanceof RequestError) continue;
        throw err;
      }
      const hub = shown.rules?.star?.hub;
      if (typeof hub === "string") out.push({ line, seat: hub, why: "star" });
    }
    for (const p of this.configuredPrimary()) out.push({ ...p, why: "config" });
    return out;
  }

  /** config.json's ui.primary; none when it cannot be read or is not valid. */
  private configuredPrimary(): { line: string; seat: string }[] {
    return this.config()?.ui.primary ?? [];
  }

  /** config.json, read as it is now; null when it cannot be read or is not valid. */
  private config(): Config | null {
    if (this.o.home === null) return null;
    try {
      const text = readOwnFile(join(this.o.home, "config.json"));
      return text === null ? null : validateConfig(text).config;
    } catch {
      return null;
    }
  }

  /** What a rules text not saved yet would widen, and rules.write held to it (4.13). */
  private rulesGuard(client: Client): RulesGuard {
    const declared = this.config()?.seats ?? [];
    return new RulesGuard({
      ask: (op, params) => client.request(op, params, { signal: this.o.ctx.signal }),
      isDeclared: (line, name) => declared.some((s) => s.line === line && s.name === name),
      language: this.language,
    });
  }

  /**
   * seat.enter (4.13 "进入"): the seat's attach command, from its state object as read here now
   * (the page names a seat only). This device's seat: its `attach`, run in a terminal opened here
   * when one can be; another device's: its `attach_argv`, never run. `no_attach` when it has none.
   */
  private async enter(params: Record<string, unknown>): Promise<unknown> {
    const line = params["line"];
    const seat = params["seat"];
    if (!isName(line) || !isName(seat)) {
      throw new RequestError({ code: "bad_request", message: "line and seat must be names" });
    }
    const { client } = await this.clientFor(line);
    const objects = (await client.request(
      "status.get",
      { seat },
      { signal: this.o.ctx.signal },
    )) as Record<string, unknown>[];
    const o = objects.find((x) => x["seat"] === seat && "instance" in x);
    if (o === undefined) {
      throw new RequestError({ code: "not_found", message: `no seat ${seat} on line ${line}` });
    }
    const noAttach = () =>
      new RequestError({ code: "no_attach", message: `${seat} has no way to be entered now` });
    if ("remote_reason" in o) {
      const argv = words(o["attach_argv"]);
      if (argv === null) throw noAttach();
      const device = typeof o["device_name"] === "string" ? o["device_name"] : null;
      return {
        where: "remote",
        opened: false,
        command: { argv, env: {}, shell: shellLine(argv, {}), device_name: device },
      };
    }
    const attach = o["attach"] as { argv?: unknown; env?: unknown } | null | undefined;
    const argv = words(attach?.argv);
    // Only the variables the host's adapter declares as its account's (4.14 account_env): an
    // attach never needs another, and one such as LD_PRELOAD or PATH would change what runs.
    const allowed = await this.accountEnv(client, typeof o["host"] === "string" ? o["host"] : null);
    const env = variables(attach?.env, allowed);
    if (argv === null || env === null) throw noAttach();
    const opened = (await this.o.terminals?.open(argv, env)) ?? false;
    return {
      where: "local",
      opened,
      command: { argv, env, shell: shellLine(argv, env), device_name: this.deviceName() },
    };
  }

  /** The account variables the host's adapter online declares (local.status), or none. */
  private async accountEnv(client: Client, host: string | null): Promise<ReadonlySet<string>> {
    if (host === null) return new Set();
    const status = (await client.request("local.status", {}, { signal: this.o.ctx.signal })) as {
      adapters?: { host?: unknown; account_env?: unknown }[];
    };
    const a = (status.adapters ?? []).find((x) => x.host === host);
    return new Set(
      Array.isArray(a?.account_env) ? a.account_env.filter((v) => typeof v === "string") : [],
    );
  }

  /** The decision inbox's requests (4.13): cloud.control on the main connection. */
  private decisions(session: string): UiInbox {
    const control: Control = async (operation, params = {}) => {
      const { client } = await this.clientFor(null);
      return (await client.request(
        "cloud.control",
        { operation, params },
        { signal: this.o.ctx.signal },
      )) as Record<string, unknown>;
    };
    control.takesPart = async (line) =>
      takesPartIn((await this.clientFor(null)).client, line, this.o.ctx.signal);
    return new UiInbox({
      home: this.o.home,
      presence: this.presence,
      titles: this.titles,
      session,
      control,
      local: async (op, params) => {
        const { client } = await this.clientFor(null);
        return client.request(op, params, { signal: this.o.ctx.signal });
      },
      probe: listenProblemNow,
      language: this.language,
    });
  }

  /** This device's name (cloud.json's), or null when it has joined nothing. */
  private deviceName(): string | null {
    if (this.o.home === null) return null;
    const c = theRegistration(this.o.home).cloud;
    return c.kind === "present" ? c.file.device_name : null;
  }

  /** doctor's checks, on connections of its own, closed when it is done. */
  private async doctor(): Promise<unknown> {
    if (this.main === null || this.current !== "connected") throw notConnected(this.current);
    const opened: Client[] = [];
    const ctx: CommandContext = {
      ...this.o.ctx,
      connect: async (o = {}) => {
        const c = await this.connect(o.line ?? null);
        opened.push(c);
        return c;
      },
    };
    try {
      return (await doctorReport(this.language, ctx, false)).json.checks;
    } finally {
      for (const c of opened) c.close();
    }
  }

  private async clientFor(
    line: string | null,
  ): Promise<{ client: Client; entry: LineClient | null }> {
    const main = this.main;
    if (main === null || this.current !== "connected") throw notConnected(this.current);
    if (line === null) return { client: main, entry: null };
    const hit = this.byLine.get(line);
    if (hit !== undefined) {
      // Most recently used last.
      this.byLine.delete(line);
      this.byLine.set(line, hit);
      return { client: await hit.client, entry: hit };
    }
    const lines = (await main.request("line.list", {}, { signal: this.o.ctx.signal })) as {
      line: string;
    }[];
    if (!lines.some((l) => l.line === line)) {
      throw Object.assign(new Error(`there is no line ${line} on this device`), {
        code: "unknown_name",
      });
    }
    // Raced with another request for the same line meanwhile.
    const again = this.byLine.get(line);
    if (again !== undefined) return { client: await again.client, entry: again };
    if (this.byLine.size >= MAX_LINE_CONNECTIONS && !this.evictOne()) {
      throw Object.assign(new Error("too many lines followed at once"), {
        code: "limit_reached",
      });
    }
    const entry: LineClient = { client: this.connect(line), streams: 0 };
    this.byLine.set(line, entry);
    entry.client.then(
      (c) =>
        c.onClose(() => {
          if (this.byLine.get(line) === entry) this.byLine.delete(line);
        }),
      () => {
        if (this.byLine.get(line) === entry) this.byLine.delete(line);
      },
    );
    return { client: await entry.client, entry };
  }

  /** Closes the least recently used line connection with no stream open; false if none. */
  private evictOne(): boolean {
    for (const [line, entry] of this.byLine) {
      if (entry.streams > 0) continue;
      this.byLine.delete(line);
      void entry.client.then((c) => c.close()).catch(() => {});
      return true;
    }
    return false;
  }

  private dropLines(): void {
    for (const e of this.byLine.values()) void e.client.then((c) => c.close()).catch(() => {});
    this.byLine.clear();
  }

  private attach(client: Client): void {
    this.main = client;
    this.delay = RECONNECT_MIN_MS;
    this.set("connected");
    client.onClose(() => {
      if (this.main !== client) return;
      this.main = null;
      this.dropLines();
      if (this.stopped) return;
      this.set("disconnected");
      this.later();
    });
  }

  private later(): void {
    if (this.stopped) return;
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, RECONNECT_MAX_MS);
    this.timer = this.timers.setTimeout(() => void this.again(), wait);
  }

  private async again(): Promise<void> {
    if (this.stopped) return;
    if (this.o.home !== null && isDisabled(this.o.home)) {
      this.set("disabled");
      return this.later();
    }
    try {
      const client = await this.connect(null);
      if (this.stopped) return client.close();
      this.attach(client);
    } catch (err) {
      this.set(err instanceof DisabledError ? "disabled" : "disconnected");
      this.later();
    }
  }

  private set(state: UpstreamState): void {
    if (state === this.current) return;
    this.current = state;
    for (const l of [...this.listeners]) {
      try {
        l(state);
      } catch {
        // A listener's failure is its own.
      }
    }
  }
}

function notConnected(state: UpstreamState): Error {
  return Object.assign(new Error("not connected to the local process"), { code: state });
}

/**
 * A command's words: a non-empty array of non-empty strings with no NUL, the first a program (not
 * an option, not an assignment); null otherwise.
 */
function words(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  for (const w of value) if (typeof w !== "string" || w === "" || w.includes("\0")) return null;
  const first = value[0] as string;
  if (first.startsWith("-") || first.includes("=")) return null;
  return value as string[];
}

/** An environment: only `allowed` names, to strings with no NUL; null otherwise. */
function variables(value: unknown, allowed: ReadonlySet<string>): Record<string, string> | null {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (!allowed.has(k) || typeof v !== "string" || v.includes("\0")) {
      return null;
    }
    out[k] = v;
  }
  return out;
}

/** An entry of the hub's list, its strings with their control characters replaced. */
function shownEntry(entry: unknown): unknown {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return entry;
  return Object.fromEntries(
    Object.entries(entry).map(([k, v]) => [k, typeof v === "string" ? visible(v) : v]),
  );
}
