// Accounts `batolin start` finds beyond those taken in (4.13 step 2): the account variables set in
// start's own environment, and those of this user's running host processes. An account directory
// can be anywhere; these find one that is open at the time. Only a host's own account variables
// (its declaration's account_env, e.g. CLAUDE_CONFIG_DIR, DSH_HOME) are kept: on macOS a
// process's environment is read whole (`ps eww`, resident.ts), and everything else is dropped at
// once, never kept or shown.

import { isAbsolute } from "node:path";
import { HOST_PROCESS as CLAUDE_PROCESS } from "../adapters/claude-code/declaration.ts";
import { HOST_PROCESS as DSH_PROCESS } from "../adapters/dsh/declaration.ts";
import { hasArgs, looksLikeHostProcess, type ProcessTable } from "../local/proctree.ts";
import type { EnvReader } from "../local/resident.ts";

/** What start needs of a host to find its accounts: its processes and its account variables. */
export interface AccountSource {
  host: string;
  hostProcess: {
    exe: readonly string[];
    exclude_args: readonly string[];
    include_args?: readonly string[];
  };
  accountEnv: readonly string[];
}

/** The builtin hosts with account directories (Antigravity has one login: none). */
export const ACCOUNT_SOURCES: readonly AccountSource[] = [
  { host: "claude-code", hostProcess: CLAUDE_PROCESS, accountEnv: ["CLAUDE_CONFIG_DIR"] },
  { host: "dsh", hostProcess: DSH_PROCESS, accountEnv: ["DSH_HOME"] },
];

/** A host's account variables set in `env` to an absolute path; null when none is. */
export function accountEnvOf(
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[],
): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const n of names) {
    const v = env[n];
    if (typeof v === "string" && isAbsolute(v)) out[n] = v;
  }
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * The account variables of this user's running processes of each host (recognised as 4.2 does:
 * named as `exe`, none of `exclude_args`, one of `include_args` when given), each set once. A
 * process whose environment cannot be read is skipped.
 */
export async function runningAccounts(
  table: ProcessTable | null,
  uid: number,
  readEnv: EnvReader,
  sources: readonly AccountSource[] = ACCOUNT_SOURCES,
): Promise<{ host: string; env: Record<string, string>; certain: boolean }[]> {
  if (table === null || uid < 0) return [];
  const out: { host: string; env: Record<string, string>; certain: boolean }[] = [];
  const seen = new Set<string>();
  for (const [pid, p] of table) {
    if (p.uid !== uid) continue;
    for (const s of sources) {
      if (!looksLikeHostProcess(p.exe, p.args, s.hostProcess)) continue;
      const include = s.hostProcess.include_args ?? [];
      if (include.length > 0 && !hasArgs(p.args, include)) continue;
      const read = await readEnv(pid, p.args);
      if (read === null) continue;
      const env = accountEnvOf(read.env, s.accountEnv);
      if (env === null) continue;
      const key = `${s.host}\u0000${JSON.stringify(env)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // certain: read whole (/proc); ps's reading is a best effort (resident.ts parsePsEnv).
      out.push({ host: s.host, env, certain: read.certain });
    }
  }
  return out;
}
