// doctor's check of the declared dsh seats whose sandbox does not keep them from changing what
// they run by (4.13): their working directory, where they may write, covers the home directory,
// batolin's data directory or program, dsh's program or the seat's account; or is inside one of
// those two directories. From 0.3.0 on such a seat is not started (4.8); said one release before.

import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "../protocol/config.ts";

export type SandboxCheck = {
  level: "warning";
  code: "sandbox_covers_batolin";
  host: string;
  line: string;
  seat: string;
  message: string;
};

/** The real path of `path`; of what is there of it, when it is not. */
function real(path: string): string {
  const at = resolve(path);
  try {
    return realpathSync(at);
  } catch {
    const up = dirname(at);
    return up === at ? at : join(real(up), basename(at));
  }
}

const inside = (path: string, dir: string) => path.startsWith(dir === sep ? sep : `${dir}${sep}`);

/** This batolin's program: its package's directory, and the Node.js that runs it. */
const PROGRAM = [fileURLToPath(new URL("../..", import.meta.url)), process.execPath];

/** What of a seat's own setting the check goes by, beside config.json. */
export interface SandboxPlaces {
  /** batolin's data directory. */
  dataDir: string;
  /** This command's environment: the home directory, PATH, what `env_pass` names. */
  env: Readonly<Record<string, string | undefined>>;
  /** dsh's executable batolin start found; null when none is recorded. */
  dsh: string | null;
  /** This batolin's program. */
  program?: readonly string[];
}

/** The executable a seat's `argv[0]` runs, and the node beside it, as far as they are there. */
function hostProgram(command: string, path: string | undefined, dsh: string | null): string[] {
  const named = command.includes(sep) ? command : null;
  const looked = (path ?? "")
    .split(delimiter)
    .filter(isAbsolute)
    .map((d) => join(d, command));
  const exe = [named ?? dsh, ...looked].find((p) => p !== null && existsSync(p));
  if (exe == null) return [];
  return [exe, join(dirname(exe), "node")].filter((p) => existsSync(p));
}

export function sandboxChecks(config: Config | null, o: SandboxPlaces): SandboxCheck[] {
  const { env, dataDir, dsh, program = PROGRAM } = o;
  const home = env["HOME"] || homedir();
  return (config?.seats ?? []).flatMap(({ line, name, kind, start }) => {
    if (kind !== "dsh" || start === null) return [];
    // Not written, dsh's own default is workspace-write.
    const mode = start.permission_mode ?? (start.env["DSH_PERMISSION_MODE"] || "workspace-write");
    // Another one, by the environment only: 0.3.0 does not look there, and takes it for the default.
    const byEnv = start.permission_mode == null && mode !== "workspace-write";
    if (mode !== "workspace-write" && !byEnv) return [];
    const its = (k: string) => start.env[k] ?? (start.env_pass.includes(k) ? env[k] : undefined);
    const account = real(its("DSH_HOME") || join(home, ".dsh"));
    const cwd = real(start.cwd);
    const covers = (path: string) => path === cwd || inside(path, cwd);
    const at = (what: string, path: string) => ({ what, path });
    const places = [
      at("batolin's data directory", real(dataDir)),
      at("dsh's settings and sessions", account),
      ...program.map((p) => at("batolin's own program", real(p))),
      ...hostProgram(start.argv[0] ?? "dsh", its("PATH") ?? env["PATH"], dsh).map((p) =>
        at("dsh's own program", real(p)),
      ),
    ];
    const within = (path: string) =>
      inside(cwd, path) && !(path === account && inside(cwd, join(account, "worktrees")));
    // One for a seat, the outermost: the home directory says the most.
    const homes = at("your home directory, which holds the hosts' settings and hooks", real(home));
    const covered = covers(homes.path)
      ? homes
      : (places.filter((p) => covers(p.path)).sort((a, b) => a.path.length - b.path.length)[0] ??
        places.slice(0, 2).find((p) => within(p.path)));
    if (covered === undefined) return [];
    const { what, path } = covered;
    const how = path === cwd ? "is" : inside(path, cwd) ? "contains" : "is inside";
    return [
      {
        level: "warning" as const,
        code: "sandbox_covers_batolin" as const,
        host: kind,
        line,
        seat: name,
        message: byEnv
          ? `seat ${line}:${name} gives its mode only as DSH_PERMISSION_MODE. From 0.3.0 on batolin looks at start.permission_mode alone and will not start this seat, as it works in ${start.cwd}, which ${how} ${what} (${path}). Write the mode as start.permission_mode, or give it another start.cwd.`
          : `seat ${line}:${name} works in ${start.cwd}, which ${how} ${what} (${path}): its sandbox does not keep it from changing ${what.startsWith("batolin") ? "batolin" : "that"}. From 0.3.0 on batolin will not start such a seat. Give it another start.cwd, for example the project's own directory.`,
      },
    ];
  });
}
