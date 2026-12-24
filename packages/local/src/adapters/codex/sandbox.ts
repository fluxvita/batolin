// The sandbox of a Codex seat is what its declaration says (4.11): given in full on every start and
// every resume, whatever Codex's settings files say, the person's own and the repository's.

import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** The mode without a sandbox. */
export const OPEN = "danger-full-access";

/** `path` with its links followed and spelled as it is on disk, as far as it is there. */
function real(path: string): string {
  const p = resolve(path);
  try {
    return realpathSync.native(p);
  } catch {
    return dirname(p) === p ? p : join(real(dirname(p)), basename(p));
  }
}

/** `path` and every directory above it. */
function upwards(path: string): string[] {
  const above = dirname(path);
  return above === path ? [path] : [path, ...upwards(above)];
}

/** Codex's own permission profiles for the modes with a sandbox. */
const PROFILES: Readonly<Record<string, string>> = {
  "read-only": ":read-only",
  "workspace-write": ":workspace",
};

/**
 * What says the mode: `-s`, or, for a seat with an endpoint of its own (4.14, decision 0044), a
 * permission profile that is the same mode and lets one socket through, that one. The rest of the
 * network stays closed. Its name is taken from the socket's, which nobody can guess: a profile of
 * the same name in the person's settings would be merged with it.
 */
function modeArgs(mode: string, socket: string | null): string[] {
  const base = PROFILES[mode];
  if (socket === null || base === undefined) return ["-s", mode];
  const name = `batolin_${createHash("sha256").update(socket).digest("hex").slice(0, 24)}`;
  const network = `{enabled=true,unix_sockets={${JSON.stringify(socket)}="allow"}}`;
  return [
    "-c",
    "features.network_proxy=true",
    "-c",
    `permissions.${name}={extends=${JSON.stringify(base)},network=${network}}`,
    "-c",
    `default_permissions=${JSON.stringify(name)}`,
  ];
}

/**
 * The options of `codex exec` that settle the sandbox. For a mode with one, besides the mode: no
 * network, no further writable directories, no approvals, no rules files, and the repository's own
 * `.codex` not read (the working directory and those above it are not trusted, for this run only).
 * `socket`: the seat's own endpoint, the one thing it is let reach.
 */
export function sandboxArgs(mode: string, cwd: string, socket: string | null = null): string[] {
  if (mode === OPEN) return ["-s", mode];
  const dirs = new Set([...upwards(real(cwd)), ...upwards(resolve(cwd))]);
  const untrusted = [...dirs].map((d) => `${JSON.stringify(d)}={trust_level="untrusted"}`);
  return [
    ...modeArgs(mode, socket),
    "-c",
    "sandbox_workspace_write.network_access=false",
    "-c",
    "sandbox_workspace_write.writable_roots=[]",
    "-c",
    'approval_policy="never"',
    "-c",
    `projects={${untrusted.join(",")}}`,
    "--ignore-rules",
  ];
}

/** Options that settle the sandbox, or where the session runs. */
const LONG: ReadonlySet<string> = new Set([
  "--sandbox",
  "--dangerously-bypass-approvals-and-sandbox",
  "--yolo",
  "--approve-for-me",
  "--not-so-yolo",
  "--add-dir",
  "--profile",
  "--trust",
  "--remote",
  "--cloud",
  "--cd",
  "--worktree",
  "--dangerously-bypass-hook-trust",
]);
const SHORT = ["-s", "-p", "-C"];
// The config keys a seat may not set, as they settle the sandbox (4.11). Only the two features that
// bear on it are named; a Codex version that adds another sandbox feature must be added here.
const KEYS =
  /^(?:sandbox_mode|sandbox_workspace_write|default_permissions|permissions|approval_policy|approvals_reviewer|profiles?|projects|use_legacy_landlock|features\.(?:network_proxy|use_legacy_landlock))(?:\.|$)|^features$/;

/**
 * The first of a seat's own options (start.argv after the program) that is batolin's to give, as
 * it is written; null for none. Such a seat is not started (`bad_start`): the mode is written in
 * start.permission_mode.
 */
export function sandboxOption(args: readonly string[]): string | null {
  for (const [i, a] of args.entries()) {
    // What follows is no option any more, batolin's own neither.
    if (a === "--") return a;
    if (a.startsWith("--")) {
      const name = a.split("=")[0] as string;
      if (LONG.has(name)) return name;
      if (name === "--enable" || name === "--disable") {
        const feature = a === name ? (args[i + 1] ?? "") : a.slice(name.length + 1);
        if (KEYS.test(`features.${feature.trim()}`)) return `${name} ${feature.trim()}`;
        continue;
      }
      if (name !== "--config") continue;
    } else if (SHORT.some((s) => a.startsWith(s))) {
      return a.slice(0, 2);
    } else if (!a.startsWith("-c")) continue;
    // -c k=v, -ck=v, -c=k=v, --config k=v, --config=k=v
    const joined = a.startsWith("--") ? a.slice("--config".length) : a.slice(2);
    const value = joined === "" ? (args[i + 1] ?? "") : joined.replace(/^=/, "");
    const key = (value.split("=")[0] as string).trim();
    if (KEYS.test(key)) return `-c ${key}`;
  }
  return null;
}

/** What a person is told of such an option. */
export const optionProblem = (option: string): string =>
  `start.argv has ${option}, and the sandbox is batolin's to give: write start.permission_mode (${OPEN} for none at all)`;
