// The interface every `batolin` command implements (4.13). Commands live in src/cli/commands/
// and are listed in COMMANDS in main.ts; main.ts does the dispatch, the global flags, the
// connection, the output format and the exit codes, so a command only does its own part.

import type { Readable, Writable } from "node:stream";
import type { ParseArgsOptionsConfig } from "node:util";
import type { Client } from "../client.ts";
import type { Language } from "./language.ts";

/** Exit codes (4.13): an outside contract, since sessions branch on them. */
export const EXIT = {
  ok: 0,
  /** The local process replied with an error (a 4.14 code). */
  error: 1,
  /** The command line is wrong. */
  usage: 2,
  /** A wait timed out (4.14 `timeout`). */
  timeout: 3,
  /** The local process cannot be reached nor started, or the 4.2 checks failed. */
  unreachable: 4,
  /** A check (rules check, doctor) found error-level problems; warnings alone are 0. */
  problems: 5,
} as const;

/** The values parseArgs gives for the command's options. */
export type OptionValues = Record<string, string | boolean | (string | boolean)[] | undefined>;

export interface Command {
  /** Words separated by single spaces (`send`, `msg get`); the longest match wins. */
  name: string;
  /** One line for `batolin help`. */
  summary: string;
  /** The usage line, e.g. `batolin send <seat> [--reply-to <id>] -`. */
  usage: string;
  /**
   * The command's own options, for node:util parseArgs (strict, positionals allowed). The
   * global flags (`--json`, `--line`, `--help`) are taken out before and cannot be reused.
   */
  options?: ParseArgsOptionsConfig;
  /**
   * Never fails: a command line it does not understand, and any error, end silently with exit 0
   * (the hook, which must never affect the session it runs in, 4.11).
   */
  quiet?: boolean;
  /**
   * Said in Chinese too, all of it (decision 0054, 4): to a person whose terminal is Chinese, its
   * usage errors are as well. One without it is English throughout.
   */
  chinese?: true;
  /** Not listed by `batolin help` (an internal command another batolin process runs). */
  hidden?: boolean;
  /**
   * Runs the command; resolves with the exit code (undefined is 0). Throw UsageError for exit 2.
   */
  run(
    ctx: CommandContext,
    args: { values: OptionValues; positionals: string[] },
  ): Promise<number | undefined>;
}

export interface CommandContext {
  env: NodeJS.ProcessEnv;
  stdin: Readable;
  stdout: Writable;
  stderr: Writable;
  /** Aborted on SIGINT, SIGTERM or SIGHUP. */
  signal: AbortSignal;
  /**
   * Aborted on a second interruption, after `signal`: what a command that goes on once
   * interrupted (a joining device withdrawing itself, 5.11) stops on. Absent in tests that give
   * none.
   */
  again?: AbortSignal;
  /** The global `--json`: output the 4.14 results as they are. */
  json: boolean;
  /**
   * Whether this command runs inside a host session by its process tree (4.2): with no local
   * process to identify the caller, a setup command run by a session is one even with its
   * session variables cleared (4.13 "接入命令").
   */
  inHostSession?: () => Promise<boolean>;
  /**
   * The language of what is written there (language.ts languageFor): `zh` for a person at a terminal
   * whose system or choice says so, else `en`. Found out once for each stream, when first asked.
   */
  language: (stream: "stdout" | "stderr") => Promise<Language>;
  /** The builtin host this command runs in by its process tree (session-env.ts hostOfSession). */
  hostAbove?: () => Promise<string | null>;
  /** The global --line, when given (a command that takes a line name itself reads it here). */
  line?: string;
  /**
   * Connects as the caller this environment describes: the endpoint from BATOLIN_SOCKET,
   * BATOLIN_HOME or ~/.batolin (starting the local process if nothing answers, unless
   * `autospawn: false`), BATOLIN_CREDENTIAL, this process's pid, the session hint from the
   * built-in adapters' session variables, and the line: `line` if the command gives one (a
   * command whose argument is a line), else `--line`. Closed when the command ends.
   */
  connect(options?: {
    autospawn?: boolean;
    line?: string;
    ignoreDisabled?: boolean;
    /** How long to wait for one that is stopping (ConnectOptions); 0: said as it is. */
    stoppingWaitMs?: number;
    /** Given up on this too, besides the command's own signal. */
    signal?: AbortSignal;
  }): Promise<Client>;
  /**
   * Writes one result: with `--json` as one line of JSON (so a stream gives NDJSON), otherwise
   * as `text()` (a final LF is added when missing). `paint`: colours of ours put on the text once
   * nothing in it can act on a terminal any more (waiting.ts).
   */
  emit(result: unknown, text: () => string, paint?: (text: string) => string): void;
  /** The whole standard input as UTF-8 (for an argument `-`). */
  readStdin(): Promise<string>;
}

/** The command line is wrong: exit 2, with the command's usage. */
export class UsageError extends Error {}
