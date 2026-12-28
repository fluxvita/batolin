// Reading the host's session list, `claude agents --json` (research/claude-code-probes §5a, §8.3,
// §9.2): a JSON array of the running sessions, interactive and background. Every entry has `pid`,
// `cwd`, `kind`, `name`, `sessionId`, `startedAt` and `status`; background sessions add the short
// `id` and `state`; a session waiting for approval adds `waitingFor`.

import { execNoInherit } from "./exec.ts";
import type { AdapterSession } from "./types.ts";
import { parseHostVersion } from "./version.ts";

/** One session of the host's list, with the fields the adapter uses. */
export interface HostSession {
  sessionId: string;
  pid: number;
  kind: string | null;
  name: string | null;
  status: string | null;
  state: string | null;
  /** The short id that `claude stop` takes: background sessions only. */
  shortId: string | null;
  /** What a session waiting on a person waits for, as the host says it (`waitingFor`). */
  waitingFor?: string | null;
  /** The directory it works in, when the host lists it. */
  cwd?: string;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Parses the output of `claude agents --json`. Entries without a session id are skipped, and so
 * are entries without a positive integer pid that cannot be joined to one that has it (they
 * cannot be addressed); a malformed document throws.
 *
 * The host can list one session more than once: a session batolin started was listed twice, one
 * entry with only `state`, the other with only `status`. Entries with the same session id and pid
 * are merged into one, each field from the first entry that has it non-null; an entry without a
 * pid joins the entry of its session id when exactly one pid is listed for that id. Entries with
 * the same session id and different pids are different processes and stay apart.
 */
export function parseSessionList(output: string): HostSession[] {
  const doc: unknown = JSON.parse(output);
  if (!Array.isArray(doc)) throw new Error("the session list is not a JSON array");
  const sessions: HostSession[] = [];
  const pidless: Array<{ sessionId: string; e: Record<string, unknown> }> = [];
  for (const entry of doc) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const sessionId = e["sessionId"];
    const pid = e["pid"];
    if (typeof sessionId !== "string" || sessionId === "") continue;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
      pidless.push({ sessionId, e });
      continue;
    }
    const same = sessions.find((s) => s.sessionId === sessionId && s.pid === pid);
    if (same) fillFrom(same, e);
    else sessions.push(fillFrom(blank(sessionId, pid), e));
  }
  for (const { sessionId, e } of pidless) {
    const withId = sessions.filter((s) => s.sessionId === sessionId);
    if (withId.length === 1 && withId[0]) fillFrom(withId[0], e);
  }
  return sessions;
}

function blank(sessionId: string, pid: number): HostSession {
  return {
    sessionId,
    pid,
    kind: null,
    name: null,
    status: null,
    state: null,
    shortId: null,
    waitingFor: null,
  };
}

/** Sets each field of `s` that is still null from the entry `e`; returns `s`. */
function fillFrom(s: HostSession, e: Record<string, unknown>): HostSession {
  s.kind ??= stringOrNull(e["kind"]);
  s.name ??= stringOrNull(e["name"]);
  s.status ??= stringOrNull(e["status"]);
  s.state ??= stringOrNull(e["state"]);
  s.shortId ??= stringOrNull(e["id"]);
  s.waitingFor ??= stringOrNull(e["waitingFor"]);
  if (s.cwd === undefined && typeof e["cwd"] === "string") s.cwd = e["cwd"];
  return s;
}

/**
 * The `sessions` parameter of `adapter.sessions`: the full list, raw status and state, the
 * short id as `host_id` where the host lists one (background sessions, 4.14), and the directory.
 */
export function toAdapterSessions(sessions: readonly HostSession[]): AdapterSession[] {
  return sessions.map((s) => ({
    session_id: s.sessionId,
    pid: s.pid,
    name: s.name,
    status: s.status,
    state: s.state,
    ...(s.shortId === null ? {} : { host_id: s.shortId }),
    ...(s.cwd === undefined ? {} : { cwd: s.cwd }),
  }));
}

export interface HostCommandOptions {
  /** The host executable, `claude` unless the seat's `start.argv[0]` names another. */
  exe: string;
  /**
   * The environment of the host command. The session list is kept per configuration directory,
   * so this carries the seat's account and configuration variables (specification 4.11).
   */
  env: Record<string, string>;
  timeoutMs?: number;
}

/** Runs a host command and returns its standard output; rejects with stderr on failure. */
export function runHost(args: string[], options: HostCommandOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    execNoInherit(
      options.exe,
      args,
      { env: options.env, timeout: options.timeoutMs ?? 15_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr).trim();
          reject(new Error(`${options.exe} ${args.join(" ")}: ${detail || error.message}`));
          return;
        }
        resolve(String(stdout));
      },
    );
  });
}

/** Reads the host's session list for one configuration directory. */
export async function listSessions(options: HostCommandOptions): Promise<HostSession[]> {
  return parseSessionList(await runHost(["agents", "--json"], options));
}

/** Reads the host version (`claude --version`), or null when it cannot be parsed. */
export async function readHostVersion(options: HostCommandOptions): Promise<string | null> {
  return parseHostVersion(await runHost(["--version"], options));
}
