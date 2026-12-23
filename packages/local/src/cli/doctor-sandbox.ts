// doctor's check of the declared dsh seats whose sandbox does not keep them from changing batolin
// itself (4.13): their working directory, where they may write, covers its data directory or its
// program. From 0.3.0 on such a seat is not started (4.8); said one release before.

import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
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

export function sandboxChecks(
  config: Config | null,
  dataDir: string,
  program: readonly string[] = PROGRAM,
): SandboxCheck[] {
  const own = [
    { what: "batolin's data directory", path: real(dataDir) },
    ...program.map((p) => ({ what: "batolin's own program", path: real(p) })),
  ];
  return (config?.seats ?? []).flatMap(({ line, name, kind, start }) => {
    if (kind !== "dsh" || start === null) return [];
    // Not written, dsh's own default is workspace-write.
    const mode = start.permission_mode ?? (start.env["DSH_PERMISSION_MODE"] || "workspace-write");
    // Another one, by the environment only: 0.3.0 does not look there, and takes it for the default.
    const byEnv = start.permission_mode == null && mode !== "workspace-write";
    if (mode !== "workspace-write" && !byEnv) return [];
    const cwd = real(start.cwd);
    const covered = own.find(({ path }) => path === cwd || inside(path, cwd) || inside(cwd, path));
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
          : `seat ${line}:${name} works in ${start.cwd}, which ${how} ${what} (${path}): its sandbox does not keep it from changing batolin. From 0.3.0 on batolin will not start such a seat. Give it another start.cwd, for example the project's own directory instead of your home directory.`,
      },
    ];
  });
}
