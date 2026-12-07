// The host versions `batolin doctor --probe` found `"priority":"later"` to work on (specification
// 4.11): `<data dir>/claude-code-later.json`, `{"version":1,"versions":[{"host_version",
// "probed_at"}]}`, written by batolin only. The adapter reads it each time it decides whether
// `turn` can be offered; a file that cannot be read or is malformed counts as empty, leaving only
// the adapter's built-in table. A session can change this file too: a guardrail.

import { join } from "node:path";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import { checkHome } from "../../home.ts";

export const LATER_TABLE = "claude-code-later.json";

export interface LaterEntry {
  host_version: string;
  probed_at: string;
}

/** A host version as `claude --version` gives it. */
const VERSION = /^\d+\.\d+\.\d+$/;

/** The entries of `raw`, or null when it is not the table's format. */
function parseTable(raw: string): LaterEntry[] | null {
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof doc !== "object" || doc === null) return null;
  const { version, versions } = doc as Record<string, unknown>;
  if (version !== 1 || !Array.isArray(versions)) return null;
  const out: LaterEntry[] = [];
  for (const e of versions) {
    if (typeof e !== "object" || e === null) return null;
    const { host_version, probed_at } = e as Record<string, unknown>;
    if (typeof host_version !== "string" || !VERSION.test(host_version)) return null;
    if (typeof probed_at !== "string") return null;
    out.push({ host_version, probed_at });
  }
  return out;
}

/**
 * The entries in the data directory `home`'s table; none when it cannot be read or is malformed.
 */
export function readLaterEntries(home: string): LaterEntry[] {
  try {
    const raw = readOwnFile(join(checkHome(home).path, LATER_TABLE));
    return raw === null ? [] : (parseTable(raw) ?? []);
  } catch {
    return [];
  }
}

/** The host versions in the table. */
export function readLaterVersions(home: string): string[] {
  return readLaterEntries(home).map((e) => e.host_version);
}

/**
 * Records that a probe passed on `hostVersion` at `at`: the table rewritten atomically in the
 * checked data directory (4.2), with that version's entry replaced. A table that cannot be read
 * is started afresh.
 */
export function recordLaterVersion(home: string, hostVersion: string, at: Date): void {
  if (!VERSION.test(hostVersion)) throw new Error(`not a host version: ${hostVersion}`);
  const dir = checkHome(home).path;
  const entries = readLaterEntries(home).filter((e) => e.host_version !== hostVersion);
  entries.push({ host_version: hostVersion, probed_at: at.toISOString() });
  entries.sort((a, b) => (a.host_version < b.host_version ? -1 : 1));
  replaceOwnFile(
    dir,
    LATER_TABLE,
    `${JSON.stringify({ version: 1, versions: entries }, null, 2)}\n`,
  );
}
