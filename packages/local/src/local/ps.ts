// Runs the system's own `ps` (4.2). By its absolute path, never PATH's, and with none of the
// caller's environment: a session's command line could otherwise put a `ps` of its own first, or
// have the command lines cut short (COLUMNS), and pass for a person's.

import { execFile } from "node:child_process";

/** Where `ps` is: macOS has the one; Linux distributions one or both. */
export const PS_PATHS: readonly string[] =
  process.platform === "linux" ? ["/usr/bin/ps", "/bin/ps"] : ["/bin/ps"];

/** Why `ps` gave nothing. Its message is for a person, and says nothing of the output. */
export class PsError extends Error {
  readonly why: "missing" | "too_long" | "timed_out" | "failed";
  constructor(why: PsError["why"], message: string) {
    super(message);
    this.why = why;
  }
}

/** How `ps` ended, of its error: never its message, which holds the command line. */
function howItEnded(error: { code?: unknown; signal?: unknown }): string {
  if (typeof error.code === "number") return `exit code ${error.code}`;
  if (typeof error.signal === "string") return `ended by ${error.signal}`;
  return typeof error.code === "string" ? error.code : "no exit code";
}

/**
 * `read`, and once more when `ps` did not finish in time: a computer that stalls for a moment is
 * no reason to refuse a person (4.2). Any other failure would come again.
 */
export async function onceMore(read: () => Promise<string>): Promise<string> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof PsError) || error.why !== "timed_out") throw error;
    return read();
  }
}

/**
 * The output of `ps`; rejects with a PsError when it fails, or is at none of `paths`. The error
 * says nothing of the output: it can hold other processes' environments.
 */
export async function runPs(
  args: readonly string[],
  o: { timeout: number; maxBuffer: number },
  paths: readonly string[] = PS_PATHS,
): Promise<string> {
  // LC_ALL: a fixed format for lstart ("Wed Dec  2 15:46:09 2026"). TZ: that time in UTC, the
  // same for a process whatever time zone this computer is in by now (process-start.ts).
  const env = { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC0" };
  for (const path of paths) {
    const out = await new Promise<string | null>((resolve, reject) => {
      execFile(path, [...args], { ...o, encoding: "utf8", env }, (error, stdout) => {
        if (error === null) resolve(stdout);
        // Not at this path: the next one. Any other failure is one.
        else if (error.code === "ENOENT") resolve(null);
        else if ((error.code as unknown) === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          reject(new PsError("too_long", `ps gave more than ${o.maxBuffer} bytes`));
        } else if (error.killed === true) {
          reject(new PsError("timed_out", `ps did not finish within ${o.timeout} ms`));
        } else reject(new PsError("failed", `ps failed (${howItEnded(error)})`));
      });
    });
    if (out !== null) return out;
  }
  throw new PsError("missing", `ps was not found (${paths.join(", ")})`);
}
