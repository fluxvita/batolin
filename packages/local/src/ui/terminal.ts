// Opening a terminal that runs a seat's attach command, for batolin ui's "进入" (4.13): the command
// goes into a temporary script under `<data dir>/ui/` (owner only, made exclusive, never through
// a link; each word quoted for a POSIX shell), and only the script's path is handed to the
// terminal: macOS `open -a Terminal <script>`; Linux `x-terminal-emulator -e <script>` when that
// is on PATH (terminals parse what follows -e differently, a single path has no such problem),
// and no guess at the desktop otherwise. The script's first line removes it; those left are
// removed when batolin ui ends.
//
// The command comes only from the state object batolin ui read from the local process, never from
// the page. This is a convenience, not a boundary: the same OS user can run the command in a
// terminal anyway (8.1 premise 1); the quoting keeps the command from meaning something else.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, closeSync, constants, openSync, rmSync, writeSync } from "node:fs";
import { delimiter, join } from "node:path";
import { uiDir } from "./open.ts";
import { quoteWord } from "./shell.ts";

/** Starts a program, detached, not waited for; whether it could be started. */
export type Starter = (cmd: string, args: readonly string[]) => Promise<boolean>;

export const startDetached: Starter = (cmd, args) =>
  new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    try {
      const child = spawn(cmd, [...args], { detached: true, stdio: "ignore" });
      child.once("error", () => done(false));
      child.once("spawn", () => {
        child.unref();
        done(true);
      });
    } catch {
      done(false);
    }
  });

export interface TerminalOptions {
  /** The data directory: scripts go in its `ui/`. */
  home: string;
  platform?: NodeJS.Platform;
  /** PATH, to find x-terminal-emulator on Linux. */
  path?: string;
  start?: Starter;
  /** The script's name's random part (tests). */
  random?: () => string;
}

/** The scripts written and not yet seen gone: removed when batolin ui ends. */
export class Terminals {
  private readonly o: TerminalOptions;
  private readonly scripts = new Set<string>();

  constructor(o: TerminalOptions) {
    this.o = o;
  }

  /**
   * Opens a terminal running `argv` with `env`; whether one could be opened (false: the page
   * shows the command to copy). Values with a NUL cannot be written into a script: refused.
   */
  async open(argv: readonly string[], env: Readonly<Record<string, string>>): Promise<boolean> {
    const program = this.program();
    if (program === null) return false;
    // Some terminals split what follows -e as a shell would: on Linux only a path of plain
    // characters is handed over; otherwise the page shows the command to copy.
    if (program.splits && !/^[A-Za-z0-9_./-]+$/.test(join(this.o.home, "ui"))) return false;
    const script = this.write(argv, env);
    const ok = await (this.o.start ?? startDetached)(program.cmd, [...program.args, script]);
    if (!ok) this.remove(script);
    return ok;
  }

  /** Removes the scripts still there (batolin ui ending). */
  removeAll(): void {
    for (const s of [...this.scripts]) this.remove(s);
  }

  private program(): { cmd: string; args: string[]; splits: boolean } | null {
    const platform = this.o.platform ?? process.platform;
    if (platform === "darwin") {
      return { cmd: "/usr/bin/open", args: ["-a", "Terminal"], splits: false };
    }
    if (platform === "linux") {
      const found = onPath("x-terminal-emulator", this.o.path ?? process.env["PATH"] ?? "");
      return found === null ? null : { cmd: found, args: ["-e"], splits: true };
    }
    return null;
  }

  private write(argv: readonly string[], env: Readonly<Record<string, string>>): string {
    // Checked as the launcher's (open.ts): this user's own directory, not a link.
    const dir = uiDir(this.o.home);
    const path = join(dir, `enter-${this.o.random?.() ?? randomBytes(9).toString("hex")}.sh`);
    // Each variable exported on a line of its own, then the command run itself: through env, a
    // first word starting with - would be env's option and one holding = an assignment.
    const exports = Object.entries(env).map(([k, v]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`not a variable name: ${k}`);
      return `export ${k}=${quoteWord(v)}\n`;
    });
    if (
      argv.length === 0 ||
      (argv[0] as string).startsWith("-") ||
      (argv[0] as string).includes("=")
    ) {
      throw new Error("the command's first word must be a program");
    }
    // The script removes itself first: nothing of the command stays on disk once it runs.
    const text = `#!/bin/sh\nrm -f -- ${quoteWord(path)}\n${exports.join("")}exec ${argv.map(quoteWord).join(" ")}\n`;
    if (text.includes("\0")) throw new Error("the command holds a NUL");
    const fd = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o700,
    );
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    this.scripts.add(path);
    return path;
  }

  private remove(path: string): void {
    this.scripts.delete(path);
    rmSync(path, { force: true });
  }
}

/** An executable named `name` in a directory of `path`, or null. */
function onPath(name: string, path: string): string | null {
  for (const dir of path.split(delimiter)) {
    if (dir === "") continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here.
    }
  }
  return null;
}
