// The host's executable an adapter runs (4.14 "什么时候拉"): the one `batolin start` found and
// recorded (hosts.json), handed to a builtin adapter as BATOLIN_HOST_EXE, in place of the host's
// bare name, including a seat's start.argv[0] when it is just that name; a path written there is
// run as written. Run with its own directory first on PATH, for that command only, so a script npm
// installed finds the node of its own install (host-exe.ts).

import { delimiter, dirname } from "node:path";

/** The executable handed to this adapter (BATOLIN_HOST_EXE), or null: the bare name, on PATH. */
export function hostExeFrom(env: NodeJS.ProcessEnv): string | null {
  const exe = env["BATOLIN_HOST_EXE"];
  return typeof exe === "string" && exe.startsWith("/") ? exe : null;
}

/** What to run for `argv0`: `hostExe` in place of the host's bare name, with its PATH first. */
export function hostCommand(
  argv0: string,
  bareName: string,
  hostExe: string | null,
  env: Record<string, string>,
): { exe: string; env: Record<string, string> } {
  if (hostExe === null || argv0 !== bareName) return { exe: argv0, env };
  return {
    exe: hostExe,
    env: { ...env, PATH: `${dirname(hostExe)}${delimiter}${env["PATH"] ?? ""}` },
  };
}
