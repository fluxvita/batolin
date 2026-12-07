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
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Parses the output of `claude agents --json`. Entries without a session id or a positive integer
 * pid are skipped (they cannot be addressed); a malformed document throws.
 */
export function parseSessionList(output: string): HostSession[] {
  const doc: unknown = JSON.parse(output);
  if (!Array.isArray(doc)) throw new Error("the session list is not a JSON array");
  const sessions: HostSession[] = [];
  for (const entry of doc) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const sessionId = e["sessionId"];
    const pid = e["pid"];
    if (typeof sessionId !== "string" || sessionId === "") continue;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) continue;
    sessions.push({
      sessionId,
      pid,
      kind: stringOrNull(e["kind"]),
      name: stringOrNull(e["name"]),
      status: stringOrNull(e["status"]),
      state: stringOrNull(e["state"]),
      shortId: stringOrNull(e["id"]),
      waitingFor: stringOrNull(e["waitingFor"]),
    });
  }
  return sessions;
}

/**
 * The `sessions` parameter of `adapter.sessions`: the full list, raw status and state, and the
 * short id as `host_id` where the host lists one (background sessions, 4.14).
 */
export function toAdapterSessions(sessions: readonly HostSession[]): AdapterSession[] {
  return sessions.map((s) => ({
    session_id: s.sessionId,
    pid: s.pid,
    name: s.name,
    status: s.status,
    state: s.state,
    ...(s.shortId === null ? {} : { host_id: s.shortId }),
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
