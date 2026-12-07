// Host commands run like execFile, but never handing on the builtin adapter's connection.
//
// The builtin adapter's connection to the local process is the descriptor it inherited on fd 3
// (4.13). That descriptor is not close-on-exec, and neither Node nor libuv makes it so. On Linux
// libuv starts a child with fork and dup2, so every command the adapter runs would inherit it: a
// `claude --bg` session or the host's resident process would hold an authenticated connection
// to the local process (and keep it from ever closing). macOS starts children with posix_spawn
// and POSIX_SPAWN_CLOEXEC_DEFAULT, which does not hand it on. So every command gets fd 3
// mapped explicitly to /dev/null, which replaces whatever the adapter has there.

import { spawn } from "node:child_process";
import { openSync } from "node:fs";

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  maxBuffer?: number;
}

/** execFile's error: `code` is the exit code, or a system error code when it did not start. */
export type ExecError = Error & { code?: number | string; killed?: boolean; signal?: string };

let devNull: number | null = null;

/** /dev/null, opened once (close-on-exec, as Node opens every file). */
function nullFd(): number {
  devNull ??= openSync("/dev/null", "r");
  return devNull;
}

/**
 * Runs `file` with `args` and calls back with its output, as execFile does (error when it did
 * not start, timed out, went past maxBuffer, or exited non-zero), with fd 3 bound to /dev/null.
 */
export function execNoInherit(
  file: string,
  args: readonly string[],
  options: ExecOptions,
  callback: (error: ExecError | null, stdout: string, stderr: string) => void,
): void {
  const maxBuffer = options.maxBuffer ?? 1024 * 1024;
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(file, args, {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env }),
      stdio: ["ignore", "pipe", "pipe", nullFd()],
    });
  } catch (error) {
    callback(error as ExecError, "", "");
    return;
  }
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let size = 0;
  let failure: ExecError | null = null;
  let done = false;
  const finish = (error: ExecError | null) => {
    if (done) return;
    done = true;
    if (timer !== null) clearTimeout(timer);
    callback(error, Buffer.concat(out).toString("utf8"), Buffer.concat(err).toString("utf8"));
  };
  const collect = (into: Buffer[]) => (chunk: Buffer) => {
    size += chunk.length;
    if (size > maxBuffer && failure === null) {
      failure = Object.assign(new Error(`${file}: output past ${maxBuffer} bytes`), {
        code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      });
      child.kill("SIGTERM");
      return;
    }
    into.push(chunk);
  };
  child.stdout?.on("data", collect(out));
  child.stderr?.on("data", collect(err));
  const timer =
    options.timeout !== undefined && options.timeout > 0
      ? setTimeout(() => {
          failure ??= Object.assign(new Error(`${file}: timed out after ${options.timeout} ms`), {
            killed: true,
          });
          child.kill("SIGTERM");
        }, options.timeout)
      : null;
  child.on("error", (error) => finish(error as ExecError));
  child.on("close", (code, signal) => {
    if (failure !== null) {
      finish(Object.assign(failure, signal === null ? {} : { signal }));
      return;
    }
    if (code === 0) {
      finish(null);
      return;
    }
    const e: ExecError = new Error(
      `Command failed: ${file} ${args.join(" ")}${signal === null ? "" : ` (${signal})`}`,
    );
    if (code !== null) e.code = code;
    if (signal !== null) e.signal = signal;
    finish(e);
  });
}
