// Before each batch of an OpenCode seat (decision 0027 "OpenCode"): its version, the person's own
// configuration and logins as OpenCode lists them, and whether the rules batolin gives are the ones
// in effect. Where one of these does not hold, nothing is started. What is looked at may change
// before the batch runs: a guardrail.

import { execFile } from "node:child_process";
import type { Look } from "./look.ts";
import {
  accountProblem,
  configProblems,
  environment,
  type Given,
  linksIn,
  type PermissionMode,
  serverProblem,
  serversOf,
  uncovered,
  versionProblem,
} from "./rules.ts";

export interface Seat {
  exe: string;
  cwd: string;
  env: Readonly<Record<string, string>>;
  mode: PermissionMode;
  model?: string | null;
}

export interface Prepared {
  /** The batch's whole environment. */
  env: Record<string, string>;
  /** What it runs in: `read-only` where the directory of an `edit` seat is too large to check. */
  mode: PermissionMode;
  /** What a person is to know of it, in its seat's note. */
  notes: string[];
}

/** Runs OpenCode with these arguments; its standard output, or null when it fails. */
export type Ask = (args: readonly string[], env: Record<string, string>) => Promise<string | null>;

/** Its version is asked before there are rules: nothing the working directory has is loaded. */
const NOTHING_OF_THE_DIRECTORY = { OPENCODE_CONFIG_PROJECT_DISABLE: "1" };

const ASK_MS = 30_000;
const ASK_BYTES = 16 * 1024 * 1024;

export function asking(seat: Pick<Seat, "exe" | "cwd">, signal: AbortSignal): Ask {
  return (args, env) =>
    new Promise((resolve) => {
      const { exe, cwd } = seat;
      const options = { cwd, env, signal, timeout: ASK_MS, maxBuffer: ASK_BYTES };
      // Its error output is its log, and may have secrets in it: not passed on.
      const child = execFile(exe, [...args], options, (error, stdout) =>
        resolve(error === null ? stdout : null),
      );
      child.stdin?.end();
    });
}

/**
 * How large the rules may be, which go in one variable: Linux takes 128 KiB for one, macOS 1 MiB for
 * a program's arguments and environment together.
 */
const RULES_BYTES = (process.platform === "linux" ? 120 : 256) * 1024;
const fits = (given: Given, most: number) =>
  Object.values(environment(given)).every((value) => Buffer.byteLength(value) <= most);

/** What a batch is run with, or why it is not run. */
export async function prepare(
  seat: Seat,
  ask: Ask,
  look: Look,
  most: number = RULES_BYTES,
): Promise<Prepared | string> {
  const version = await ask(["--version"], { ...seat.env, ...NOTHING_OF_THE_DIRECTORY });
  if (version === null) return "opencode --version fails";
  const wrong = versionProblem(version, seat.mode);
  if (wrong !== null) return wrong;

  const notes: string[] = [];
  let { mode } = seat;
  let links: string[] = [];
  if (mode === "edit") {
    const found = linksIn(seat.cwd);
    if (found === null) {
      mode = "read-only";
      notes.push("reading only: its working directory is too large to be checked in time");
    } else links = found;
  }
  let given: Given = { mode, links, model: seat.model ?? null };
  // More to be named in its directory than the rules have room for: as one that is too large.
  const readOnly = () => {
    mode = "read-only";
    notes.push("reading only: the rules for its working directory would be too large");
    given = { ...given, mode, links: [] };
  };
  if (mode === "edit" && !fits(given, most)) readOnly();
  const now = () => look({ ...seat.env, ...environment(given) });
  const UNSEEN = "OpenCode does not answer when asked for its configuration";

  let seen = await now();
  if (seen === null) return UNSEEN;
  const account = mode === "full" ? null : accountProblem(seen.accounts);
  if (account !== null) return account;
  const problems = configProblems(seen.config, mode);
  if (problems.length > 0) return problems.join("; ");
  if (mode === "full") {
    const servers: string[] = [];
    for (const { name, path } of serversOf(seen.config)) {
      const why = serverProblem(name);
      if (why === null) servers.push(name);
      else notes.push(`the MCP server ${JSON.stringify(name)} of ${path} is left out: ${why}`);
    }
    given = { ...given, servers: [...new Set(servers)] };
    // Looked at again only where there is more to give.
    if (servers.length > 0) seen = await now();
  }

  // An agent of the person's may have rules of its own, which come after: it gets these as well.
  for (let again = false; ; again = true) {
    if (seen === null) return UNSEEN;
    const open = uncovered(seen.agents, given);
    if (open === null) return "OpenCode does not list the agent a seat runs as";
    if (open.length === 0) break;
    if (again) return `batolin's rules are not in effect for: ${open.join(", ")}`;
    given = { ...given, agents: open };
    // Each agent has them all once more.
    if (mode === "edit" && !fits(given, most)) readOnly();
    seen = await now();
  }
  return { env: { ...seat.env, ...environment(given) }, mode, notes };
}
