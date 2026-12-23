// The host's resident processes and their environment (specification 4.11): a resident process
// passes the environment of the command that started it on to every background session it
// serves, so doctor names the variables it carries beyond the base and account ones. Reading
// another process's environment is a platform's business: on Linux /proc/<pid>/environ is exact;
// on macOS `ps eww` appends it to the command line with spaces, so the reading is a best effort
// and marked uncertain. Values are never kept: only names leave this module (4.15).

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { BASE_VARIABLES, VARIABLE_NAME } from "../env.ts";
import { hasArgs, namedAsHost, type ProcessTable } from "./proctree.ts";

/** A process's environment as read: the variables, and whether the reading is exact. */
export interface ReadEnv {
  env: Record<string, string>;
  /** False when the platform gives the environment in a form that cannot be split exactly. */
  certain: boolean;
}

/** Reads a process's environment; null when it cannot be read (gone, not ours, unsupported). */
export type EnvReader = (pid: number, args: string) => Promise<ReadEnv | null>;

/** `/proc/<pid>/environ`: `NAME=value` entries separated by NUL. */
export function parseEnviron(raw: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const entry of raw.split("\0")) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    const name = entry.slice(0, eq);
    if (VARIABLE_NAME.test(name)) env[name] = entry.slice(eq + 1);
  }
  return env;
}

/** A word that starts a variable in `ps eww` output. */
const STARTS_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * The environment in `ps eww -o command=` output for a process whose command line is `args`
 * (whitespace normalised, as the process table has it): what follows the command line, split
 * into words; a word that looks like `NAME=…` starts a variable, any other word continues the
 * previous value. A value containing ` X=` is misread, and a command line ps printed otherwise
 * than the table makes everything uncertain: the reading is never exact.
 */
export function parsePsEnv(output: string, args: string): Record<string, string> {
  const line = output.trim().split(/\s+/).join(" ");
  const command = args.trim().split(/\s+/).join(" ");
  const rest =
    command !== "" && line.startsWith(`${command} `) ? line.slice(command.length + 1) : line;
  const env: Record<string, string> = {};
  // A name read twice cannot be told from one inside another variable's value ("X=a NAME=b"):
  // neither reading is taken.
  const twice = new Set<string>();
  let current: string | null = null;
  for (const word of rest.split(" ")) {
    if (STARTS_VARIABLE.test(word)) {
      const eq = word.indexOf("=");
      current = word.slice(0, eq);
      if (Object.hasOwn(env, current)) twice.add(current);
      env[current] = word.slice(eq + 1);
    } else if (current !== null) {
      env[current] = `${env[current]} ${word}`;
    }
  }
  for (const name of twice) delete env[name];
  return env;
}

/**
 * What `ps eww` output gives for a process: a best-effort environment, or null when nothing in
 * it reads as a variable (unread, not an empty environment, which would look like the default
 * account).
 */
export function psReading(output: string, args: string): ReadEnv | null {
  const env = parsePsEnv(output, args);
  return Object.keys(env).length === 0 ? null : { env, certain: false };
}

/** The reader for this platform: /proc on Linux, ps on macOS, none elsewhere. */
export function platformEnvReader(platform: NodeJS.Platform = process.platform): EnvReader {
  if (platform === "linux") {
    return async (pid) => {
      try {
        return {
          env: parseEnviron(await readFile(`/proc/${pid}/environ`, "latin1")),
          certain: true,
        };
      } catch {
        return null;
      }
    };
  }
  if (platform === "darwin") {
    return (pid, args) =>
      new Promise((resolve) => {
        execFile(
          "ps",
          ["eww", "-o", "command=", "-p", String(pid)],
          { env: { PATH: "/bin:/usr/bin", LC_ALL: "C" }, timeout: 2000, maxBuffer: 1024 * 1024 },
          (error, stdout) => {
            resolve(error ? null : psReading(stdout, args));
          },
        );
      });
  }
  return async () => null;
}

/**
 * The host's resident processes in `table` (4.11): this user's processes named as
 * `hostProcess.exe` says and whose command line contains one of `hostProcess.resident_args`,
 * recognised as 4.2 recognises host processes (proctree.ts namedAsHost, hasArgs). An unknown
 * uid (-1) matches no process.
 */
export function residentProcesses(
  table: ProcessTable,
  hostProcess: { exe: readonly string[]; resident_args: readonly string[] },
  uid: number,
): { pid: number; args: string }[] {
  const out: { pid: number; args: string }[] = [];
  for (const [pid, p] of table) {
    if (p.uid !== uid) continue;
    if (!namedAsHost(p.exe, p.args, hostProcess.exe)) continue;
    if (!hasArgs(p.args, hostProcess.resident_args)) continue;
    out.push({ pid, args: p.args });
  }
  return out.sort((a, b) => a.pid - b.pid);
}

/**
 * The names of a resident process's variables beyond the base variables, `LC_*` and the host's
 * account variables, sorted: `session` those in the session-only list (emptied for each instance
 * through its settings file, 4.11), `other` the rest (which nothing keeps from the instances).
 */
export function extraVariables(
  env: Readonly<Record<string, string>>,
  accountEnv: readonly string[],
  sessionOnly: readonly string[],
): { session: string[]; other: string[] } {
  const session: string[] = [];
  const other: string[] = [];
  for (const name of Object.keys(env).sort()) {
    if (BASE_VARIABLES.includes(name) || name.startsWith("LC_") || accountEnv.includes(name))
      continue;
    (sessionOnly.includes(name) ? session : other).push(name);
  }
  return { session, other };
}

/** One resident process as local.status reports it (4.14 `resident_processes`). */
export interface ResidentProcess {
  host: string;
  pid: number;
  /** Its account variables (the host's account_env), {} for the default; null when unread. */
  host_env: Record<string, string> | null;
  env_read: "full" | "best_effort" | "none";
  /** The names beyond the base, LC_* and account variables; session_only for the listed ones. */
  extra_env: { name: string; session_only: boolean }[];
}

/**
 * The resident processes of each host an online adapter declared, with what their environment
 * carries (4.11). The environment is parsed here and dropped: only the account variables and the
 * other names are kept. An environment that cannot be read gives `env_read: none`.
 */
export async function residentReport(o: {
  table: ProcessTable | null;
  hosts: {
    host: string;
    hostProcess: { exe: readonly string[]; resident_args: readonly string[] };
    accountEnv: readonly string[];
  }[];
  uid: number;
  read: EnvReader;
  sessionOnly: readonly string[];
}): Promise<ResidentProcess[]> {
  if (o.table === null) return [];
  const out: ResidentProcess[] = [];
  for (const h of o.hosts) {
    for (const { pid, args } of residentProcesses(o.table, h.hostProcess, o.uid)) {
      let read: ReadEnv | null = null;
      try {
        read = await o.read(pid, args);
      } catch {
        read = null;
      }
      if (read === null) {
        out.push({ host: h.host, pid, host_env: null, env_read: "none", extra_env: [] });
        continue;
      }
      const hostEnv: Record<string, string> = {};
      for (const name of h.accountEnv) {
        const value = read.env[name];
        if (value !== undefined && value !== "") hostEnv[name] = value;
      }
      const { session, other } = extraVariables(read.env, h.accountEnv, o.sessionOnly);
      out.push({
        host: h.host,
        pid,
        host_env: hostEnv,
        env_read: read.certain ? "full" : "best_effort",
        extra_env: [
          ...session.map((name) => ({ name, session_only: true })),
          ...other.map((name) => ({ name, session_only: false })),
        ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      });
    }
  }
  return out;
}
