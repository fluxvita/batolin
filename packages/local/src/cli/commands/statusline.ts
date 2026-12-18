// `batolin statusline run`: batolin's status line command for Claude Code (4.11 "status line",
// adapters/claude-code/statusline.ts), as an instance's settings file (and, later, statusline
// install) run it. It prints the person's own status line, and nothing else; it never fails,
// never changes the exit code from 0, never starts the local process, and its time limit counts
// from this process's start.

import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { runStatusLine, userStatusLine } from "../../adapters/claude-code/statusline.ts";
import {
  parseRecord,
  recordedCommand,
  STATUSLINE_RECORD,
} from "../../adapters/claude-code/statusline-settings.ts";
import { clientExchange } from "../../adapters/claude-code/wire.ts";
import { readOwnFile } from "../../files.ts";
import { checkHome, isDisabled, resolveEndpoint } from "../../home.ts";
import type { Command } from "../command.ts";

/** The most of the person's command's output passed on. */
const OUTPUT_MAX_BYTES = 64 * 1024;

/**
 * Runs `command` through the shell with `input` on its stdin, in a process group of its own, and
 * resolves its output; by `limitMs` it resolves what came so far and ends the group.
 */
export function runShell(
  command: string,
  input: string,
  limitMs: number,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    let settled = false;
    let child: ReturnType<typeof spawn>;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // Gone already.
      }
      resolve(out);
    };
    const timer = setTimeout(done, Math.max(0, limitMs));
    try {
      child = spawn("/bin/sh", ["-c", command], {
        env: { ...env },
        stdio: ["pipe", "pipe", "ignore"],
        detached: true,
      });
    } catch {
      done();
      return;
    }
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (Buffer.byteLength(out) + Buffer.byteLength(chunk) <= OUTPUT_MAX_BYTES) out += chunk;
    });
    child.on("error", done);
    child.on("close", done);
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

export const statuslineRun: Command = {
  name: "statusline run",
  summary: "run batolin's status line for a Claude Code session (its settings run this)",
  usage: "batolin statusline run",
  quiet: true,
  async run(ctx) {
    ctx.stdout.on("error", () => {});
    ctx.stderr.on("error", () => {});
    const configDir = ctx.env["CLAUDE_CONFIG_DIR"] || join(ctx.env["HOME"] || homedir(), ".claude");
    let settings: string | null = null;
    try {
      settings = readFileSync(join(configDir, "settings.json"), "utf8");
    } catch {
      // None: no command of the person's to run.
    }
    // 4.13 uninstall: with the disabled mark, only the person's own status line. The data
    // directory is looked into only once it passes the checks of 4.2.
    let disabled = false;
    let recorded: string | null = null;
    try {
      const home = resolveEndpoint(ctx.env).home;
      if (home !== null) {
        const dir = checkHome(home).path;
        disabled = isDisabled(dir);
        // The person's own, recorded when statusline install put batolin's in their settings.
        let account = configDir;
        try {
          account = realpathSync(configDir);
        } catch {
          // Not there: as given.
        }
        recorded = recordedCommand(parseRecord(readOwnFile(join(dir, STATUSLINE_RECORD))), account);
      }
    } catch {
      // Not a data directory that passes the checks: as without the mark, nothing recorded.
    }
    const userCommand = userStatusLine(settings, recorded);
    const out = await runStatusLine({
      stdin: ctx.stdin,
      env: disabled ? {} : ctx.env,
      pid: process.pid,
      startedAt: performance.timeOrigin,
      elapsedMs: () => performance.now(),
      exchange: clientExchange({ env: ctx.env }),
      userCommand,
      run: (command, input, limitMs) => runShell(command, input, limitMs, ctx.env),
    });
    if (out !== "") ctx.stdout.write(out);
    return 0;
  },
};
