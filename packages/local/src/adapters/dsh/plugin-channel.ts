// The channel between the dsh adapter and batolin's dsh plugin (4.11 "dsh": 人自己开的会话·插件和
// 适配器之间). The adapter listens on `<data dir>/dsh-plugin.sock` (0600, under the data
// directory's own permissions); each dsh process with the plugin connects, one connection per
// process, and speaks newline-delimited JSON, each object with a `type`:
//
//   plugin → adapter
//     hello {version, dsh_home, profile, pid}           first; another major version is refused
//     sessions {sessions: [{session_id, title, status, cwd, tool}]}   the process's sessions,
//                                                                     in full
//     turn/end {session_id, reason}
//     approval/asked, approval/decided {session_id, tool, call_id}
//     delivered {delivery_id, ok, error}                 the answer to a deliver
//     publish {request_id, session_id, action, to, id, text, urgent, notify, mark,
//              seat, new_line}
//                                                        the tool `batolin` (decisions 0039, 0045)
//     problem {message}                                  what the plugin could not do (its tool not
//                                                        registered, say): logged for doctor
//   adapter → plugin
//     hello {ok, version} | {ok: false, error}
//     deliver {session_id, mode, text, delivery_id, shown?}   steer (now) or followup (turn), flush
//     published {request_id, ok, id, to?, urgent?, notify?, mark?, status, error: {code, message, lines?}}   the
//                                                        answer to a publish; of join and leave also what
//                                                        adapter.join, adapter.leave answered
//
// Sessions are keyed by (DSH_HOME, session id): several processes may serve one DSH_HOME. The
// socket is a guardrail, not a boundary (8.1 premise 1): a process of the same user can connect
// and pose as the plugin, as it can read those sessions' files anyway.

import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { sameStart } from "../../local/process-start.ts";
import { namedAsHost, ProcessSnapshots } from "../../local/proctree.ts";
import type { Shown } from "../claude-code/types.ts";
import { SESSION_ID } from "./batch.ts";
import { HOST_PROCESS } from "./declaration.ts";

/** One line's most bytes: a line longer than this ends the connection. */
const LINE_MAX = 1024 * 1024;
/** The most sessions one `sessions` message may list; the rest are dropped. */
export const SESSIONS_MAX = 256;
/** What a plugin says of itself is kept up to this length (a version, a profile's name). */
const PLUGIN_TEXT_MAX = 100;
/** The most plugins (connections past hello) at once; one more is refused at its hello. */
export const CONNECTIONS_MAX = 16;
/**
 * The most connections waiting to say hello; one more closes the oldest of them, never the new
 * one, so connections that never speak cannot keep a plugin out.
 */
export const WAITING_MAX = 4;
/** The longest socket path a unix socket takes on macOS: a longer one is not listened on. */
export const SOCKET_PATH_MAX = 104;
/** How long a connection has to say hello before it is closed (it holds a place meanwhile). */
const HELLO_TIMEOUT_MS = 5_000;
/** How long a deliver waits for the plugin's answer. */
export const DELIVER_TIMEOUT_MS = 30_000;
/** The most publish requests in flight on one connection; one more fails at once (guardrail). */
export const PUBLISH_IN_FLIGHT_MAX = 8;
/** A request id's longest form: the plugin's, echoed back. */
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

const ACTIONS = ["send", "reply", "status", "join", "leave"] as const;
type PublishAction = (typeof ACTIONS)[number];

/** A publish from the tool `batolin`, for the session it came from (decision 0039). */
export interface PluginPublish {
  dshHome: string;
  sessionId: string;
  action: PublishAction;
  to: string | null;
  id: string | null;
  text: string | null;
  /** send, reply: not to wait for the recipient's turn to end (4.6). */
  urgent: boolean;
  /** send, reply: what the session says the message is (0042); the local process checks it. */
  mark: string | null;
  /** send: to be told when the recipient has finished with it (4.14). */
  notify: boolean;
  /** join: `<line>:<name>`, and whether a line that is not there is made. */
  seat: string | null;
  newLine: boolean;
}

/** The adapter's answer to a publish. */
export type PublishAnswer =
  | {
      ok: true;
      id: string | null;
      /** reply: the seat it went to, when it is one. */
      to?: string | null;
      /** send, reply: what the usage limits do to it, in words (4.10). */
      note?: string;
      /** send, reply: sent as urgent (4.6). Absent from an adapter that does not know it. */
      urgent?: true;
      /** send: the local process took the `notify` (4.14). Absent when either does not know it. */
      notify?: true;
      /** send, reply: the mark it was sent with (0042). Absent when either does not know it. */
      mark?: string;
      status: { line: string; seat: string; connected: boolean } | null;
      /** join, leave: the local process's reply as it is. */
      more?: Record<string, unknown>;
    }
  | { ok: false; code: string; message: string; lines?: unknown };

export interface PluginSession {
  dshHome: string;
  sessionId: string;
  title: string | null;
  status: "running" | "idle" | null;
  cwd: string | null;
  /** Whether it has batolin's tool (4.11 "dsh"): null when not known, or from an older plugin. */
  tool: boolean | null;
}

export type PluginEvent =
  | { type: "turn/end"; dshHome: string; sessionId: string; reason: string | null }
  | {
      type: "approval/asked" | "approval/decided";
      dshHome: string;
      sessionId: string;
      tool: string | null;
      callId: string | null;
    };

export interface ChannelOptions {
  path: string;
  /** batolin's version: a plugin of another major version is refused. */
  version: string;
  log: (line: string) => void;
  /** The sessions changed (any connection's list, a connection gone). */
  onSessions?: () => void;
  /** Whether a DSH_HOME is a dsh account taken in (4.13): a plugin of another one is refused. */
  isAccount: (dshHome: string) => boolean;
  /** How long a connection has to say hello (tests). */
  helloTimeoutMs?: number;
  /** How long a plugin has to answer a batch (tests). */
  answerTimeoutMs?: number;
  /** The process table (tests). */
  snapshots?: ProcessSnapshots;
  onEvent?: (event: PluginEvent) => void;
  /** A publish from the connection holding the session; none: every one fails. */
  onPublish?: (p: PluginPublish) => Promise<PublishAnswer>;
}

interface Conn {
  socket: Socket;
  /**
   * `process`: the one the plugin says it is in, checked and read once, when it connected
   * (dshProcess); null until then, or when it fails. Read again at each report, its start would
   * be that of whatever has the id by then.
   */
  hello: {
    dshHome: string;
    profile: string | null;
    version: string;
    process: DshProcess | null;
  } | null;
  sessions: PluginSession[];
  waiting: Map<string, (r: { ok: boolean; error: string | null }) => void>;
  /** Its publish requests in flight. */
  publishing: number;
  /** The problems it reported, each logged once. */
  problems: Set<string>;
  /** The session ids it reported that are not dsh's shape, each logged once (at most 16). */
  badIds: Set<string>;
}

/** batolin's plugin as a dsh that runs has it loaded (4.14 `host_plugins`). */
export interface LoadedPlugin {
  version: string;
  /** The profile dsh was started with; null when the plugin did not say. */
  profile: string | null;
  home: string;
  /** Turned away for its version: nothing goes through it. */
  refused: boolean;
  /**
   * The process it is in, and when that was opened (Unix ms), once found in the process table to be
   * this user's dsh; null: not known. `refused` ones are looked up again at every report.
   */
  pid?: number | null;
  started_at?: number | null;
}

const inProcess = (p: DshProcess | null) => ({
  pid: p?.pid ?? null,
  started_at: p?.started_at ?? null,
});

/** A process that runs dsh: its id, and when it started (4.14 `started_at`), if ps said a time. */
export interface DshProcess {
  pid: number;
  started_at: number | null;
}

/**
 * The process a plugin says it is in (4.11 "dsh", 4.14 `session_processes`), or null when `pid`
 * cannot be that: not alive, not this user's, or not named as one of the declared
 * `host_process.exe`. It is what the plugin says of itself, not the connection's peer (Node gives
 * none, decision 0002): a guardrail. A false one gives nobody more; the name keeps it from being
 * a person's shell or terminal, whose every command would then be taken for a session's.
 */
export async function dshProcess(
  pid: unknown,
  snapshots: ProcessSnapshots,
  euid: number = process.geteuid?.() ?? -1,
): Promise<DshProcess | null> {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 1) return null;
  // The shared snapshot may be older than the process.
  let table = await snapshots.current();
  if (table?.get(pid) === undefined) table = await snapshots.fresh();
  const p = table?.get(pid);
  if (table === null || p === undefined || p.uid !== euid) return null;
  // Without its command line, by the executable alone.
  const args = (await snapshots.commandsOf(table, [pid])).get(pid)?.args ?? "";
  if (!namedAsHost(p.exe, args, HOST_PROCESS.exe)) return null;
  return { pid, started_at: p.start };
}

/** The most processes of connections gone kept until reported (a guardrail). */
const GONE_PIDS_MAX = 32;

/** The key of a session across processes. */
export const sessionKey = (dshHome: string, sessionId: string) => `${dshHome}\u0000${sessionId}`;

export class PluginChannel {
  private server: Server | null = null;
  private readonly conns = new Set<Conn>();
  private nextDelivery = 0;
  /** The last refusals, for doctor: a plugin of another version, say. */
  readonly refusals: string[] = [];

  private readonly o: ChannelOptions;

  private readonly snapshots: ProcessSnapshots;

  constructor(o: ChannelOptions) {
    this.o = o;
    this.snapshots = o.snapshots ?? new ProcessSnapshots();
  }

  async listen(): Promise<void> {
    // Too long for a unix socket: not listened on, and no shorter path elsewhere (/tmp) instead.
    if (Buffer.byteLength(this.o.path) > SOCKET_PATH_MAX) {
      throw new Error(`the plugin socket path is longer than ${SOCKET_PATH_MAX} bytes`);
    }
    // A socket left by an adapter that ended without cleaning up is removed; only that: a socket
    // of this user. Anything else there stays, and listening fails.
    try {
      const s = lstatSync(this.o.path);
      if (s.isSocket() && s.uid === process.getuid?.()) unlinkSync(this.o.path);
    } catch {
      // None.
    }
    const server = createServer((socket) => this.accept(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.o.path, () => {
        server.off("error", reject);
        resolve();
      });
    });
    chmodSync(this.o.path, 0o600);
  }

  /**
   * Closes the connections of a DSH_HOME no longer taken in (an account taken out): their
   * sessions go with them. Called when the accounts change.
   */
  recheck(): void {
    this.said.clear();
    for (const c of [...this.conns]) {
      if (c.hello !== null && !this.o.isAccount(c.hello.dshHome)) {
        this.o.log(`dsh plugin of ${c.hello.dshHome}: no longer an account; disconnected`);
        c.socket.destroy();
      }
    }
  }

  close(): void {
    this.server?.close();
    for (const c of this.conns) c.socket.destroy();
    this.conns.clear();
    try {
      unlinkSync(this.o.path);
    } catch {
      // Gone already.
    }
  }

  /**
   * Every session the connected plugins report, by key. A session two connections report is the
   * one that reported it first: it holds the session, and only it gets the session's messages.
   */
  sessions(): Map<string, PluginSession> {
    const out = new Map<string, PluginSession>();
    for (const [key, conn] of this.holders) {
      const s = conn.sessions.find((x) => sessionKey(x.dshHome, x.sessionId) === key);
      if (s !== undefined) out.set(key, s);
    }
    return out;
  }

  /**
   * The processes plugins are in (4.14 `session_processes`), each once: the connected ones', and
   * those of connections gone that were not reported yet (see reported).
   */
  processes(): DshProcess[] {
    const now = [...this.conns].flatMap((c) => c.hello?.process ?? []);
    const byPid = new Map([...this.gone.values(), ...now].map((p) => [p.pid, p]));
    return [...byPid.values()].sort((a, b) => a.pid - b.pid);
  }

  /** The sessions in process `pid` now, as the plugins in it report them; each once. */
  sessionsIn(pid: number): string[] {
    const ids = [...this.conns]
      .filter((c) => c.hello?.process?.pid === pid)
      .flatMap((c) => c.sessions.map((s) => s.sessionId));
    return [...new Set(ids)];
  }

  /** The local process has these: it keeps each until the process ends. */
  reported(processes: readonly DshProcess[]): void {
    for (const p of processes) if (this.gone.get(p.pid) === p) this.gone.delete(p.pid);
  }

  /** The processes of connections gone, by id, until reported. */
  private readonly gone = new Map<number, DshProcess>();

  /** Which connection holds each session: the first to report it, until it stops. */
  private readonly holders = new Map<string, Conn>();

  private hold(conn: Conn): void {
    for (const [key, c] of this.holders) {
      if (c === conn && !conn.sessions.some((s) => sessionKey(s.dshHome, s.sessionId) === key)) {
        this.holders.delete(key);
      }
    }
    for (const s of conn.sessions) {
      const key = sessionKey(s.dshHome, s.sessionId);
      if (!this.holders.has(key)) this.holders.set(key, conn);
    }
  }

  /**
   * Hands a batch to the plugin serving the session: it steers (`now`) or follows up (`turn`),
   * then flushes. Resolves with its answer; `{ok: false}` when no plugin serves it, the
   * connection goes, or it does not answer in time.
   */
  deliver(
    dshHome: string,
    sessionId: string,
    mode: "now" | "turn",
    text: string,
    shown?: Shown,
  ): Promise<{ ok: boolean; error: string | null }> {
    const conn = this.holders.get(sessionKey(dshHome, sessionId));
    if (conn === undefined) return Promise.resolve({ ok: false, error: "no_plugin" });
    this.nextDelivery += 1;
    const id = `d${this.nextDelivery}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        conn.waiting.delete(id);
        resolve({ ok: false, error: "no_answer" });
      }, this.o.answerTimeoutMs ?? DELIVER_TIMEOUT_MS);
      timer.unref();
      conn.waiting.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      send(conn.socket, {
        type: "deliver",
        session_id: sessionId,
        mode,
        text,
        delivery_id: id,
        ...(shown === undefined ? {} : { shown }),
      });
    });
  }

  private accept(socket: Socket): void {
    const waiting = [...this.conns].filter((c) => c.hello === null);
    if (waiting.length >= WAITING_MAX) {
      this.o.log(
        `dsh plugin: more than ${WAITING_MAX} connections without hello; the oldest closed`,
      );
      waiting[0]?.socket.destroy();
    }
    const conn: Conn = {
      socket,
      hello: null,
      sessions: [],
      waiting: new Map(),
      publishing: 0,
      problems: new Set(),
      badIds: new Set(),
    };
    this.conns.add(conn);
    // No hello in time: closed, so connections that never speak cannot keep the plugin out.
    const helloTimer = setTimeout(() => {
      if (conn.hello === null) {
        this.o.log("dsh plugin: no hello in time; disconnected");
        socket.destroy();
      }
    }, this.o.helloTimeoutMs ?? HELLO_TIMEOUT_MS);
    helloTimer.unref();
    socket.on("close", () => clearTimeout(helloTimer));
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > LINE_MAX && !buffer.includes("\n")) {
        this.o.log("dsh plugin: a line too long; disconnected");
        socket.destroy();
        return;
      }
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        try {
          this.onLine(conn, JSON.parse(line) as unknown);
        } catch {
          // A line that is not JSON is dropped.
        }
      }
    });
    const gone = () => {
      if (!this.conns.delete(conn)) return;
      for (const w of conn.waiting.values()) w({ ok: false, error: "plugin_gone" });
      conn.waiting.clear();
      // What it held is free: another connection reporting the session holds it next.
      conn.sessions = [];
      this.hold(conn);
      for (const c of this.conns) this.hold(c);
      if (conn.hello !== null) this.o.onSessions?.();
    };
    socket.on("close", gone);
    socket.on("error", gone);
  }

  /**
   * The process a plugin says it is in: reported once checked, before it has any session. One
   * refused too, or gone by now: a command under it is a session's all the same (4.2).
   */
  private async checkProcess(conn: Conn, pid: unknown): Promise<void> {
    const process = await dshProcess(pid, this.snapshots);
    if (process !== null) {
      if (conn.hello !== null && this.conns.has(conn)) conn.hello.process = process;
      else if (this.gone.size < GONE_PIDS_MAX) this.gone.set(process.pid, process);
      this.o.onSessions?.();
      return;
    }
    this.o.log(
      `dsh plugin: process ${JSON.stringify(pid ?? null).slice(0, 40)} is not a live process of this user that dsh runs in; left out`,
    );
  }

  private onLine(conn: Conn, m: unknown): void {
    if (!isObject(m) || typeof m["type"] !== "string") return;
    if (conn.hello === null) {
      if (m["type"] !== "hello") return;
      const version = m["version"];
      const dshHome = m["dsh_home"];
      if (typeof version !== "string" || typeof dshHome !== "string" || dshHome === "") {
        this.refuse(conn, "hello needs version and dsh_home");
        return;
      }
      void this.checkProcess(conn, m["pid"]);
      const plugins = [...this.conns].filter((c) => c.hello !== null).length;
      if (plugins >= CONNECTIONS_MAX) {
        this.putOff(conn, `more than ${CONNECTIONS_MAX} dsh processes connected`);
        return;
      }
      if (!this.o.isAccount(dshHome)) {
        this.putOff(
          conn,
          `${dshHome} is not a dsh account taken in (batolin account add --host dsh)`,
        );
        return;
      }
      const profile =
        typeof m["profile"] === "string" ? m["profile"].slice(0, PLUGIN_TEXT_MAX) : null;
      if (major(version) !== major(this.o.version)) {
        this.refuse(conn, `plugin ${version}, adapter ${this.o.version}: reinstall the plugin`);
        this.outOfReach({ version, profile, home: dshHome, refused: true }, m["pid"]);
        return;
      }
      conn.hello = {
        dshHome,
        profile,
        version,
        process: null,
      };
      send(conn.socket, { type: "hello", ok: true, version: this.o.version });
      this.o.log(
        `dsh plugin ${version} connected: ${conn.hello.profile ?? "a profile"} of ${dshHome}` +
          (typeof m["pid"] === "number" ? ` (pid ${m["pid"]})` : ""),
      );
      return;
    }
    const home = conn.hello.dshHome;
    switch (m["type"]) {
      case "sessions": {
        const list = Array.isArray(m["sessions"]) ? m["sessions"].slice(0, SESSIONS_MAX) : [];
        conn.sessions = list.flatMap((s) => {
          if (!isObject(s) || typeof s["session_id"] !== "string") return [];
          if (!SESSION_ID.test(s["session_id"])) {
            // Said once each: a session left out here is never claimed (4.11 "dsh").
            const id = s["session_id"].slice(0, 80);
            if (!conn.badIds.has(id) && conn.badIds.size < 16) {
              conn.badIds.add(id);
              this.o.log(
                `dsh plugin of ${home}: session id ${JSON.stringify(id)} is not dsh's; left out`,
              );
            }
            return [];
          }
          const status = s["status"];
          return [
            {
              dshHome: home,
              sessionId: s["session_id"],
              title: typeof s["title"] === "string" ? s["title"] : null,
              status: status === "running" || status === "idle" ? status : null,
              cwd: typeof s["cwd"] === "string" ? s["cwd"] : null,
              tool: typeof s["tool"] === "boolean" ? s["tool"] : null,
            },
          ];
        });
        this.hold(conn);
        this.o.onSessions?.();
        return;
      }
      case "turn/end":
      case "approval/asked":
      case "approval/decided": {
        const sessionId = m["session_id"];
        if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) return;
        // Only from the connection that holds the session: another cannot block it or clear it.
        if (this.holders.get(sessionKey(home, sessionId)) !== conn) return;
        if (m["type"] === "turn/end") {
          const reason = m["reason"];
          this.o.onEvent?.({
            type: "turn/end",
            dshHome: home,
            sessionId,
            reason: typeof reason === "string" ? reason : null,
          });
        } else {
          this.o.onEvent?.({
            type: m["type"],
            dshHome: home,
            sessionId,
            tool: typeof m["tool"] === "string" ? m["tool"] : null,
            callId: typeof m["call_id"] === "string" ? m["call_id"] : null,
          });
        }
        return;
      }
      case "publish":
        void this.publish(conn, home, m);
        return;
      case "problem": {
        // What a plugin could not do there (its tool, say): logged, at most once per text.
        const text = typeof m["message"] === "string" ? m["message"].slice(0, 400) : null;
        if (text === null || conn.problems.has(text) || conn.problems.size >= 8) return;
        conn.problems.add(text);
        this.o.log(`dsh plugin (${conn.hello.profile ?? "a profile"} of ${home}): ${text}`);
        return;
      }
      case "delivered": {
        const id = m["delivery_id"];
        const w = typeof id === "string" ? conn.waiting.get(id) : undefined;
        if (w === undefined || typeof id !== "string") return;
        conn.waiting.delete(id);
        w({ ok: m["ok"] === true, error: typeof m["error"] === "string" ? m["error"] : null });
        return;
      }
      default:
        return;
    }
  }

  /**
   * A publish (decision 0039): only from the connection holding the session (`not_held`), at
   * most PUBLISH_IN_FLIGHT_MAX at once per connection (`busy`); answered with `published`.
   */
  private async publish(conn: Conn, home: string, m: Record<string, unknown>): Promise<void> {
    const requestId = m["request_id"];
    if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return;
    const answer = (a: PublishAnswer) => {
      if (conn.socket.destroyed) return;
      send(
        conn.socket,
        a.ok
          ? {
              ...{ ...a.more, type: "published", request_id: requestId },
              ...{ ok: true, id: a.id, status: a.status },
              ...(a.to == null ? {} : { to: a.to }),
              ...(a.note === undefined ? {} : { note: a.note }),
              ...(a.urgent === undefined ? {} : { urgent: a.urgent }),
              ...(a.mark === undefined ? {} : { mark: a.mark }),
              ...(a.notify === undefined ? {} : { notify: a.notify }),
            }
          : {
              type: "published",
              request_id: requestId,
              ok: false,
              error: {
                ...{ code: a.code, message: a.message },
                ...(a.lines === undefined ? {} : { lines: a.lines }),
              },
            },
      );
    };
    const sessionId = m["session_id"];
    const action = m["action"];
    const text = (k: string) => (typeof m[k] === "string" ? (m[k] as string) : null);
    if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) {
      answer({ ok: false, code: "bad_request", message: "publish needs a session_id" });
      return;
    }
    if (!ACTIONS.some((a) => a === action)) {
      answer({ ok: false, code: "bad_request", message: `action is one of ${ACTIONS.join(", ")}` });
      return;
    }
    // Only the connection holding the session: another cannot send as its seat.
    if (this.holders.get(sessionKey(home, sessionId)) !== conn) {
      answer({ ok: false, code: "not_held", message: "this connection does not hold the session" });
      return;
    }
    if (conn.publishing >= PUBLISH_IN_FLIGHT_MAX) {
      answer({
        ok: false,
        code: "busy",
        message: `more than ${PUBLISH_IN_FLIGHT_MAX} messages being sent at once`,
      });
      return;
    }
    if (this.o.onPublish === undefined) {
      answer({ ok: false, code: "not_available", message: "this adapter does not send" });
      return;
    }
    conn.publishing += 1;
    try {
      answer(
        await this.o.onPublish({
          dshHome: home,
          sessionId,
          action: action as PublishAction,
          ...{ to: text("to"), id: text("id"), text: text("text"), seat: text("seat") },
          newLine: m["new_line"] === true,
          urgent: m["urgent"] === true,
          mark: text("mark"),
          notify: m["notify"] === true,
        }),
      );
    } catch (error) {
      answer({ ok: false, code: "internal", message: (error as Error).message });
    } finally {
      conn.publishing -= 1;
    }
  }

  /** The dsh processes whose plugin was refused for its version, and that plugin. */
  private readonly unheard = new Map<
    number,
    { plugin: LoadedPlugin; process: DshProcess | null }
  >();

  private outOfReach(plugin: LoadedPlugin, pid: unknown): void {
    if (typeof pid !== "number" || this.unheard.size >= GONE_PIDS_MAX) return;
    // From now on, also until it is checked: a plugin refused does not connect again.
    this.unheard.set(pid, { plugin, process: null });
    void this.lookUnheard();
  }

  /** Forgets those that have ended, by the process table: another may have the id by now. */
  async lookUnheard(): Promise<void> {
    if (this.unheard.size === 0) return;
    const table = await this.snapshots.current();
    if (table === null) return;
    for (const [pid, { plugin, process }] of this.unheard) {
      if (process === null) {
        const its = await dshProcess(pid, this.snapshots);
        if (its !== null) this.unheard.set(pid, { plugin, process: its });
        // Not a dsh's; when the table could not be read just now, looked at again.
        else if ((await this.snapshots.current()) !== null) this.unheard.delete(pid);
      } else if (!sameStart(table.get(pid)?.start ?? null, process.started_at))
        this.unheard.delete(pid);
    }
  }

  /**
   * Whether a dsh of this DSH_HOME runs whose plugin was refused for its version: which sessions
   * it has open is not known, so none of that home's is said to be closed (4.2).
   */
  mayBeOpen(dshHome: string): boolean {
    return [...this.unheard.values()].some((u) => u.plugin.home === dshHome);
  }

  /** The plugins loaded in the dsh that run now, connected or turned away, as each said of itself. */
  plugins(): LoadedPlugin[] {
    const connected = [...this.conns].flatMap(({ hello }) =>
      hello === null
        ? []
        : [
            {
              version: hello.version,
              profile: hello.profile,
              home: hello.dshHome,
              refused: false,
              ...inProcess(hello.process),
            },
          ],
    );
    const refused = [...this.unheard.values()].map((u) => ({
      ...{ ...u.plugin, ...inProcess(u.process) },
    }));
    return [...connected, ...refused];
  }

  /** What was put off, each logged once until the accounts change. */
  private readonly said = new Set<string>();

  /**
   * Not now, for what may change while that dsh runs (an account taken in, another dsh closed):
   * disconnected without an answer, so that the plugin tries again. One told `ok: false` never
   * does, until its dsh starts again.
   */
  private putOff(conn: Conn, why: string): void {
    if (!this.said.has(why)) {
      this.said.add(why);
      this.o.log(`dsh plugin not taken now: ${why}`);
      this.refusals.push(why);
      if (this.refusals.length > 10) this.refusals.shift();
    }
    conn.socket.destroy();
  }

  private refuse(conn: Conn, why: string): void {
    this.o.log(`dsh plugin refused: ${why}`);
    this.refusals.push(why);
    if (this.refusals.length > 10) this.refusals.shift();
    send(conn.socket, { type: "hello", ok: false, error: why });
    conn.socket.end();
  }
}

function send(socket: Socket, message: object): void {
  if (socket.destroyed) return;
  socket.write(`${JSON.stringify(message)}\n`);
}

function major(version: string): string {
  return version.split(".")[0] ?? version;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
