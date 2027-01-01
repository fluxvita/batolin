// doctor's check of the declared Claude Code seats whose directory nobody has trusted yet (4.13
// "还没被信任的目录", decision record 0041): Claude Code would refuse to start them. From what it
// keeps of each account, `projects.<directory>.hasTrustDialogAccepted` in its .claude.json, that
// field only. Read only: trusting a directory is the person's to do, in Claude Code's own prompt.
// What cannot be read, or is kept in another way, is not guessed at.

import { realpathSync } from "node:fs";
import { join } from "node:path";
import { trusted, trustIn } from "../adapters/claude-code/trust.ts";
import { singleQuote } from "../hook-entry.ts";
import type { Config } from "../protocol/config.ts";
import { allSeen, seen } from "../seen.ts";
import type { Language } from "./words/catalogue.ts";
import { doctorWords } from "./words/doctor.ts";

/** A seat Claude Code will not start yet: why, and what the person runs about it. */
export interface UntrustedSeat {
  line: string;
  seat: string;
  why: string;
  fix: string;
}

export const seatKey = (line: string, seat: string) => `${line}:${seat}`;

/** The declared Claude Code seats whose directory is not trusted, by seatKey. */
export function untrustedSeats(
  language: Language,
  config: Config | null,
  env: Readonly<Record<string, string | undefined>>,
): Map<string, UntrustedSeat> {
  const say = doctorWords(language);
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
    if (trusted(trust, cwd) !== false) continue;
    const set = account === null ? "" : `CLAUDE_CONFIG_DIR=${singleQuote(account)} `;
    found.set(seatKey(d.line, d.name), {
      line: d.line,
      seat: d.name,
      why:
        account === null
          ? say("untrusted_default", { dir: seen(cwd) })
          : say("untrusted_account", { dir: seen(cwd), account: seen(account) }),
      // Never a command to copy that is not what it looks like: a session can name a directory.
      fix: allSeen(cwd + set)
        ? say("trust_command", { command: `cd ${singleQuote(cwd)} && ${set}claude` })
        : say("trust_look"),
    });
  }
  return found;
}
