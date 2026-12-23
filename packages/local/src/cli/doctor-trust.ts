// doctor's check of the declared Claude Code seats whose directory nobody has trusted yet (4.13
// "还没被信任的目录", decision record 0041): Claude Code would refuse to start them. From what it
// keeps of each account, `projects.<directory>.hasTrustDialogAccepted` in its .claude.json, that
// field only. Read only: trusting a directory is the person's to do, in Claude Code's own prompt.
// What cannot be read, or is kept in another way, is not guessed at.

import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { allSeen, seen } from "../checks.ts";
import { singleQuote } from "../hook-entry.ts";
import type { Config } from "../protocol/config.ts";
import { allSeen, seen } from "../seen.ts";
import { workTreeOf } from "../work-tree.ts";

const FIELD = "hasTrustDialogAccepted";

/** A seat Claude Code will not start yet: why, and what the person runs about it. */
export interface UntrustedSeat {
  line: string;
  seat: string;
  why: string;
  fix: string;
}

export const seatKey = (line: string, seat: string) => `${line}:${seat}`;

const object = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** Each directory's own word on trust in an account's .claude.json; null if it cannot be told. */
function trustIn(file: string): Map<string, boolean> | null {
  let projects: Record<string, unknown> | null;
  try {
    projects = object(object(JSON.parse(readFileSync(file, "utf8")))?.["projects"]);
  } catch {
    return null;
  }
  const out = new Map<string, boolean>();
  for (const [dir, p] of Object.entries(projects ?? {})) {
    const v = object(p)?.[FIELD];
    if (typeof v === "boolean") out.set(dir, v);
  }
  // None has the field: another way of keeping it, or nothing kept yet.
  return out.size === 0 ? null : out;
}

/** `dir` and those above it, up to its working tree's root (its own project), else to `/`. */
function upwards(dir: string): string[] {
  const root = workTreeOf(dir);
  const dirs = [dir];
  for (let at = dir; at !== root && dirname(at) !== at; ) {
    at = dirname(at);
    dirs.push(at);
  }
  return dirs;
}

/** The declared Claude Code seats whose directory is not trusted, by seatKey. */
export function untrustedSeats(
  config: Config | null,
  env: Readonly<Record<string, string | undefined>>,
): Map<string, UntrustedSeat> {
  const found = new Map<string, UntrustedSeat>();
  const files = new Map<string, Map<string, boolean> | null>();
  for (const d of config?.seats ?? []) {
    if (d.kind !== "claude-code" || d.start === null) continue;
    // env_pass from this command's environment: the local process's own is not at hand.
    const passed = d.start.env_pass.includes("CLAUDE_CONFIG_DIR") ? env["CLAUDE_CONFIG_DIR"] : "";
    const account = d.start.env["CLAUDE_CONFIG_DIR"] || passed || null;
    // The default account's file is beside its directory, another's in it.
    const dir = account ?? env["HOME"];
    if (!dir) continue;
    let cwd: string;
    try {
      cwd = realpathSync.native(d.start.cwd);
    } catch {
      continue;
    }
    const file = join(dir, ".claude.json");
    const trust = files.has(file) ? (files.get(file) ?? null) : trustIn(file);
    files.set(file, trust);
    if (trust === null || upwards(cwd).some((at) => trust.get(at) === true)) continue;
    const set = account === null ? "" : `CLAUDE_CONFIG_DIR=${singleQuote(account)} `;
    found.set(seatKey(d.line, d.name), {
      line: d.line,
      seat: d.name,
      why: `Claude Code has not been trusted in ${seen(cwd)} with ${account === null ? "the default account" : `the account ${seen(account)}`}`,
      // Never a command to copy that is not what it looks like: a session can name a directory.
      fix: allSeen(cwd + set)
        ? `run cd ${singleQuote(cwd)} && ${set}claude, accept the trust prompt and leave it`
        : "a name here has characters that are not seen as they are (shown as ?): look at it, and only if it is yours, open Claude Code there yourself and accept the trust prompt",
    });
  }
  return found;
}
