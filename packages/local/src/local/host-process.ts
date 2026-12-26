// Which host's session a process is in, told by its ancestors' names and command lines (4.2, 4.14
// `host_process`), when no adapter listed the process itself. One rule and one list of the hosts
// that come with batolin, for the local process (callers.ts) and for the command line on its own
// (cli/session-env.ts). A guardrail: what a process is named proves nothing, and a session may
// leave the process tree.

import {
  HOST as ANTIGRAVITY,
  HOST_PROCESS as ANTIGRAVITY_PROCESS,
} from "../adapters/antigravity/declaration.ts";
import {
  HOST as CLAUDE_CODE,
  HOST_PROCESS as CLAUDE_CODE_PROCESS,
} from "../adapters/claude-code/declaration.ts";
import { HOST as CODEX, HOST_PROCESS as CODEX_PROCESS } from "../adapters/codex/declaration.ts";
import { HOST as DSH, HOST_PROCESS as DSH_PROCESS } from "../adapters/dsh/declaration.ts";
import {
  HOST as OPENCODE,
  HOST_PROCESS as OPENCODE_PROCESS,
} from "../adapters/opencode/declaration.ts";
import {
  ancestors,
  type CommandProcess,
  type CommandTable,
  type HostProcess,
  type ProcessTable,
  runsSessions,
} from "./proctree.ts";

export interface KnownHost {
  host: string;
  hostProcess: HostProcess;
}

/**
 * The hosts whose adapter comes with batolin, every one of them (a test holds this list to
 * BUILTIN_HOSTS): known before any adapter said hello, and while none is connected.
 */
export const BUILTIN_HOST_PROCESS: readonly KnownHost[] = [
  { host: CLAUDE_CODE, hostProcess: CLAUDE_CODE_PROCESS },
  { host: ANTIGRAVITY, hostProcess: ANTIGRAVITY_PROCESS },
  { host: DSH, hostProcess: DSH_PROCESS },
  { host: CODEX, hostProcess: CODEX_PROCESS },
  { host: OPENCODE, hostProcess: OPENCODE_PROCESS },
];

/** The host whose sessions run in the process `e`, by its features (4.2); null for none. */
export function hostByFeatures(
  e: CommandProcess,
  hosts: readonly KnownHost[] = BUILTIN_HOST_PROCESS,
): string | null {
  return hosts.find((h) => runsSessions(e.exe, e.args, h.hostProcess))?.host ?? null;
}

/** The nearest builtin host above `pid` whose sessions run in a process there; null for none. */
export function hostAbove(table: ProcessTable, commands: CommandTable, pid: number): string | null {
  for (const p of ancestors(table, pid).slice(1)) {
    const e = commands.get(p);
    const host = e === undefined ? null : hostByFeatures(e);
    if (host !== null) return host;
  }
  return null;
}

/**
 * Whether a process above `pid` runs some builtin host's sessions, `commands` being theirs. One
 * whose command line could not be read counts as one that does. `pid` itself is the command that
 * asks, not one.
 */
export function insideHost(table: ProcessTable, commands: CommandTable, pid: number): boolean {
  return ancestors(table, pid)
    .slice(1)
    .some((p) => {
      const e = commands.get(p);
      return e === undefined || hostByFeatures(e) !== null;
    });
}
