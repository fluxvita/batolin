#!/usr/bin/env node

// The `batolin` command line (4.13): dispatch to the commands in COMMANDS, the global flags,
// one way to connect, and the exit codes. `main` runs in-process (tests); run as a program,
// it takes the process's arguments and streams.

import { realpathSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  AbortedError,
  AdvisedError,
  Client,
  DisabledError,
  LocalUnavailable,
  RequestError,
} from "../client.ts";
import { upstreamForEnv } from "../cloud/deployment.ts";
import { resolveHome, SOCKET_ENV, UnsafeHomeError } from "../home.ts";
import { hostNamed } from "../host-aliases.ts";
import { lineGoneOf } from "../line-gone.ts";
import { ProcessSnapshots } from "../local/proctree.ts";
import { LOCAL_STOP_WAIT_MS } from "../local/stop.ts";
import { seenText } from "../seen.ts";
import { VERSION } from "../version.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "./command.ts";
import { accountAdd, accountLs, accountRm } from "./commands/account.ts";
import { accountAllowBatolin } from "./commands/allow-batolin.ts";
import { capSet } from "./commands/cap.ts";
import {
  collaboratorLs,
  collaboratorRm,
  inviteCreate,
  lineLeave,
} from "./commands/collaborators.ts";
import { confirm } from "./commands/confirm.ts";
import { deviceShow } from "./commands/device.ts";
import { deviceApprove } from "./commands/device-approve.ts";
import { deviceConfirmKeyReset } from "./commands/device-confirm-key-reset.ts";
import { deviceConnect } from "./commands/device-connect.ts";
import { deviceJoin } from "./commands/device-join.ts";
import { deviceLines, deviceLinesAdd, deviceLinesRemove } from "./commands/device-lines.ts";
import { deviceList, deviceRevoke } from "./commands/device-list-revoke.ts";
import { devicePassphrase } from "./commands/device-passphrase.ts";
import { deviceRejoinCommand } from "./commands/device-rejoin.ts";
import { deviceResetKey } from "./commands/device-reset-key.ts";
import { doctor } from "./commands/doctor.ts";
import { guide, guideRules, guideSkill } from "./commands/guide.ts";
import { hookAntigravity, hookClaudeCode } from "./commands/hook.ts";
import { hookInstall, hookPrint, hookUninstall } from "./commands/hook-setup.ts";
import {
  hours,
  hoursClear,
  hoursClose,
  hoursClosed,
  hoursNormal,
  hoursOpen,
} from "./commands/hours.ts";
import { hubAccept, hubStart, hubStatusCommand, hubStop, hubUserReset } from "./commands/hub.ts";
import { hubBackup } from "./commands/hub-backup.ts";
import { hubHandoverCommand } from "./commands/hub-handover.ts";
import { hubRekey } from "./commands/hub-rekey.ts";
import { hubRemove } from "./commands/hub-remove.ts";
import { hubRestore } from "./commands/hub-restore.ts";
import { hubSuperseded } from "./commands/hub-superseded.ts";
import { hubUserAdd, hubUserLs, hubUserRemove } from "./commands/hub-user.ts";
import { inviteAdmit } from "./commands/invite-admit.ts";
import { inviteCancel, inviteNew } from "./commands/invite-new.ts";
import {
  inviteAccept,
  inviteDecline,
  inviteLs,
  inviteOpen,
  inviteRevoke,
} from "./commands/invites.ts";
import { join, leave } from "./commands/join.ts";
import { language } from "./commands/language.ts";
import { lineInit, lineLs, lineUse } from "./commands/line.ts";
import { lineDescribe, lineShow } from "./commands/line-describe.ts";
import { lineKeep, lineRemove } from "./commands/line-remove.ts";
import { lineShare } from "./commands/line-share.ts";
import { listen } from "./commands/listen.ts";
import { localStatus, localStop } from "./commands/local.ts";
import { localGoBack } from "./commands/local-go-back.ts";
import { log } from "./commands/log.ts";
import { mcp } from "./commands/mcp.ts";
import { msgGet } from "./commands/msg.ts";
import { msgRecent } from "./commands/msg-recent.ts";
import { probeMark } from "./commands/probe-mark.ts";
import { publish } from "./commands/publish.ts";
import { queue } from "./commands/queue.ts";
import { queueDrop } from "./commands/queue-drop.ts";
import { reply } from "./commands/reply.ts";
import {
  rulesCheck,
  rulesExplain,
  rulesForget,
  rulesPull,
  rulesPush,
  rulesShow,
} from "./commands/rules.ts";
import { seatAdd } from "./commands/seat-add.ts";
import { seatClear, seatStart, seatStop } from "./commands/seat-control.ts";
import { seatDescribe } from "./commands/seat-describe.ts";
import { seatRebind } from "./commands/seat-rebind.ts";
import { seatRegister } from "./commands/seat-register.ts";
import { seatRm } from "./commands/seat-rm.ts";
import { seatUnregister } from "./commands/seat-unregister.ts";
import { send } from "./commands/send.ts";
import { sessionLs } from "./commands/session-ls.ts";
import { setupAsk } from "./commands/setup-ask.ts";
import { setupPasskeyRm } from "./commands/setup-passkey.ts";
import { start } from "./commands/start.ts";
import { stats } from "./commands/stats.ts";
import { seatShow, status, wait } from "./commands/status.ts";
import { statuslineRun } from "./commands/statusline.ts";
import { statuslineInstall, statuslineUninstall } from "./commands/statusline-setup.ts";
import { subAdd, subLs, subRm } from "./commands/sub.ts";
import { ui } from "./commands/ui.ts";
import { uninstall } from "./commands/uninstall.ts";
import { type Language, languageFor } from "./language.ts";
import { noticesText, slowStart, thisDevice, worthTelling } from "./notices.ts";
import { visible } from "./picker.ts";
import { DoneByAnother, LeftPending } from "./proposal-wait.ts";
import { hostOfSession, inHostSession, processTreeForTests, sessionHint } from "./session-env.ts";
import { unknownSession } from "./text.ts";
import { waiting } from "./waiting.ts";
import { lineBreaks } from "./window-lines.ts";
import { menuWords } from "./words/menu.ts";

export { sessionHint };

/** Every command. A new command adds its module here. */
export const COMMANDS: readonly Command[] = [
  accountAdd,
  accountAllowBatolin,
  accountLs,
  accountRm,
  capSet,
  deviceJoin,
  setupAsk,
  setupPasskeyRm,
  deviceResetKey,
  deviceLines,
  deviceLinesAdd,
  deviceLinesRemove,
  deviceList,
  deviceRevoke,
  deviceShow,
  deviceConnect,
  doctor,
  guide,
  guideRules,
  guideSkill,
  hookClaudeCode,
  stats,
  statuslineRun,
  statuslineInstall,
  statuslineUninstall,
  hookAntigravity,
  hookInstall,
  hookPrint,
  hookUninstall,
  join,
  leave,
  language,
  lineInit,
  lineKeep,
  lineLs,
  lineShow,
  lineDescribe,
  lineRemove,
  listen,
  mcp,
  lineUse,
  lineShare,
  localStatus,
  localStop,
  localGoBack,
  hubBackup,
  hubRestore,
  hubSuperseded,
  hubRekey,
  hubRemove,
  hubStart,
  hubStop,
  hubStatusCommand,
  hubUserRemove,
  hubUserReset,
  hubUserAdd,
  hubUserLs,
  hubAccept,
  hubHandoverCommand(),
  log,
  msgGet,
  msgRecent,
  probeMark,
  publish,
  hours,
  hoursClosed,
  hoursClear,
  hoursClose,
  hoursOpen,
  hoursNormal,
  queue,
  queueDrop,
  rulesCheck,
  rulesExplain,
  rulesForget,
  rulesPull,
  rulesPush,
  rulesShow,
  seatClear,
  seatRebind,
  sessionLs,
  seatRegister,
  seatAdd,
  seatRm,
  seatUnregister,
  seatShow,
  seatDescribe,
  seatStart,
  seatStop,
  send,
  start,
  status,
  ui,
  uninstall,
  subAdd,
  subLs,
  subRm,
  wait,
  inviteCreate,
  inviteNew,
  inviteCancel,
  inviteRevoke,
  inviteLs,
  inviteAccept,
  inviteAdmit,
  inviteDecline,
  inviteOpen,
  collaboratorLs,
  collaboratorRm,
  lineLeave,
  reply,
  devicePassphrase,
  confirm,
  deviceApprove,
  deviceRejoinCommand(),
  deviceConfirmKeyReset,
];

export interface Io {
  env: NodeJS.ProcessEnv;
  stdin: Readable;
  stdout: Writable;
  stderr: Writable;
  signal?: AbortSignal;
  /** Aborted on a second interruption (CommandContext.again). */
  again?: AbortSignal;
  /** In place of the process tree check (tests run inside whatever session runs them). */
  inHostSession?: () => Promise<boolean>;
  /** Which builtin host it runs in, by its process tree; by the process table otherwise. */
  hostAbove?: () => Promise<string | null>;
  /** In place of this computer's processes, for that check (tests). */
  processes?: ProcessSnapshots;
}

interface Globals {
  json: boolean;
  help: boolean;
  /** --version: the command line's own version, nothing else (4.13). */
  version: boolean;
  line?: string;
  rest: string[];
}

/**
 * The reader of standard output went away (EPIPE: `batolin log | head` once head has its lines),
 * or standard output failed otherwise: the command is stopped through its signal.
 */
export class OutputClosed extends Error {
  readonly code: string;
  constructor(error: NodeJS.ErrnoException) {
    super(`cannot write the output: ${error.message}`, { cause: error });
    this.code = error.code ?? "";
  }
}

/**
 * Stops the command when standard output fails, and keeps a write error from ever being thrown
 * (an unhandled stream error ends the process with a stack trace). The listeners stay after
 * main returns: the error of a write main made can come after it. An error on standard error
 * is ignored: there is nowhere left to say anything.
 */
function watchOutput(io: Io): AbortSignal {
  const closed = new AbortController();
  io.stdout.on("error", (e: NodeJS.ErrnoException) => {
    if (!closed.signal.aborted) closed.abort(new OutputClosed(e));
  });
  io.stderr.on("error", () => {});
  return closed.signal;
}

/** Runs the command line `argv` (without the program name); resolves with the exit code. */
export async function main(
  argv: readonly string[],
  io: Io,
  commands: readonly Command[] = COMMANDS,
): Promise<number> {
  const outputClosed = watchOutput(io);
  const out = (text: string) => io.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  const err = (text: string) => io.stderr.write(`${text}\n`);
  let globals: Globals;
  try {
    globals = takeGlobals(argv);
  } catch (e) {
    err(`batolin: usage: ${(e as Error).message}`);
    return EXIT.usage;
  }
  // The command line's own version (4.13): before anything else, never reaching the local process.
  if (globals.version) {
    out(globals.json ? JSON.stringify({ version: VERSION }) : `batolin ${VERSION}`);
    return EXIT.ok;
  }
  const words = globals.rest;
  if (words.length === 0 || (words[0] === "help" && words.length === 1)) {
    out(help(commands));
    return EXIT.ok;
  }
  if (words[0] === "help") {
    const command = find(commands, words.slice(1));
    if (command === null) {
      err(`batolin: usage: no command ${words.slice(1).join(" ")}`);
      return EXIT.usage;
    }
    out(commandHelp(command.command));
    return EXIT.ok;
  }
  const found = find(commands, words);
  if (found === null) {
    err(`batolin: usage: no command ${words.filter((w) => !w.startsWith("-")).join(" ")}`);
    err("run `batolin help` for the commands");
    return EXIT.usage;
  }
  const { command, rest } = found;
  if (globals.help) {
    out(commandHelp(command));
    return EXIT.ok;
  }

  const clients: Client[] = [];
  const languages: { stdout?: Promise<Language>; stderr?: Promise<Language> } = {};
  // Interrupted (SIGINT, SIGTERM), or standard output gone: a long command (--follow) ends.
  const signal = AbortSignal.any([io.signal ?? new AbortController().signal, outputClosed]);
  const ctx: CommandContext = {
    env: io.env,
    stdin: io.stdin,
    stdout: io.stdout,
    stderr: io.stderr,
    signal,
    ...(io.again === undefined ? {} : { again: io.again }),
    json: globals.json,
    inHostSession:
      io.inHostSession ??
      (io.processes === undefined ? processTreeForTests.inHostSession : undefined) ??
      (() => inHostSession(process.pid, io.processes)),
    language(stream) {
      languages[stream] ??= languageFor(ctx, io[stream], resolveHome(io.env));
      return languages[stream];
    },
    hostAbove:
      io.hostAbove ??
      (io.processes === undefined ? processTreeForTests.hostOfSession : undefined) ??
      (() => hostOfSession(process.pid, io.processes)),
    ...(globals.line === undefined ? {} : { line: globals.line }),
    async connect(options = {}) {
      const hint = sessionHint(io.env);
      const line = options.line ?? globals.line;
      const credential = io.env["BATOLIN_CREDENTIAL"];
      const client = await waiting(
        ctx,
        menuWords(await languageOf(command, ctx))("connecting"),
        (say) =>
          Client.connect({
            client: { kind: "cli", version: VERSION },
            // Where a person sees them: not a script's standard error, which nobody may read.
            notices: (io.stderr as { isTTY?: boolean }).isTTY === true,
            env: io.env,
            autospawn: options.autospawn ?? true,
            stoppingWaitMs: options.stoppingWaitMs ?? LOCAL_STOP_WAIT_MS,
            ...(options.ignoreDisabled === true ? { ignoreDisabled: true } : {}),
            ...slowStart(io.stderr, globals.json, say, () => ctx.language("stderr")),
            signal,
            ...(hint === null ? {} : { sessionHint: hint }),
            ...(credential === undefined || credential === "" ? {} : { credential }),
            ...(line === undefined ? {} : { line }),
          }),
        { aside: true },
      );
      clients.push(client);
      // 4.14: the cloud's notices, shown prominently on standard error (also with --json).
      const told = await worthTelling(client.cloudNotices, resolveHome(io.env), () =>
        thisDevice(client, signal),
      );
      if (told.length > 0) {
        const language = await ctx.language("stderr");
        io.stderr.write(noticesText(told, upstreamForEnv(io.env), language));
      }
      // 4.13: the line removed under this session, said once, beside the command's own output.
      const gone = lineGoneOf(client.lineRemoved);
      if (gone !== null) io.stderr.write(`batolin: ${gone}\n`);
      // With --json, whose output keeps its shape, beside it (4.13); in the text by onLine.
      if (globals.json) {
        const unknown = unknownSession(client);
        if (unknown !== null) io.stderr.write(`batolin: ${unknown.replaceAll("\n", " ")}\n`);
      }
      return client;
    },
    emit(result, text, paint = (t) => t) {
      // Every command's text, whatever it holds of others': nothing a terminal would act on.
      // A command keeps what is on one line of its own to that line (seen).
      if (globals.json) io.stdout.write(`${JSON.stringify(result)}\n`);
      else out(paint(seenText(text())));
    },
    readStdin: () => readAll(io.stdin),
  };

  try {
    let args: {
      values: Record<string, string | boolean | (string | boolean)[] | undefined>;
      positionals: string[];
    };
    try {
      args = parseArgs({
        args: rest,
        options: command.options ?? {},
        strict: true,
        allowPositionals: true,
      });
    } catch (e) {
      throw new UsageError(usageOf(e as Error, await languageOf(command, ctx)));
    }
    // 4.13: a host's short name goes no further than here.
    const { host } = args.values;
    if (typeof host === "string") args.values["host"] = hostNamed(host);
    const code = (await command.run(ctx, args)) ?? EXIT.ok;
    // Ended by its output failing (a --follow stops through its signal and returns): a reader
    // gone keeps the command's own code; another write error is reported.
    if (command.quiet !== true && outputClosed.aborted) {
      const closed = outputClosed.reason as OutputClosed;
      if (closed.code !== "EPIPE") return closedExit(closed, io);
    }
    return code;
  } catch (e) {
    // A quiet command (the hook) ends silently with exit 0, even on a command line it does not
    // understand.
    if (command.quiet === true) return EXIT.ok;
    if (outputClosed.aborted) return closedExit(outputClosed.reason as OutputClosed, io);
    await explainRefusal(e, io);
    const breaks = await lineBreaks(ctx, "stderr");
    return report(e, command, globals.json, io, await languageOf(command, ctx), breaks);
  } finally {
    for (const c of clients) c.close();
  }
}

/**
 * The exit code of a command its failing output stopped. EPIPE: 0, the reader chose to stop
 * reading (as `head` does) and nothing failed here; a session branching on 4.13's codes sees no
 * error that is not one. Any other write error (a full disk): 1, said on standard error.
 */
function closedExit(closed: OutputClosed, io: Io): number {
  if (closed.code === "EPIPE") return EXIT.ok;
  io.stderr.write(`batolin: ${closed.message}\n`);
  return EXIT.error;
}

/**
 * What a command line parseArgs refuses is said as (the usage error's message). A value
 * starting with "-" given apart from its option (`--id -abc`) is taken for an option there: a
 * device id is base64url and may well start with "-", so the way to write it is said.
 */
function usageOf(e: Error, language: Language): string {
  const m = /^Option '(--[a-z][a-z-]*)' argument is ambiguous/.exec(e.message);
  if (m === null) return e.message;
  const option = m[1] as string;
  return menuWords(language)("dash_value", { option });
}

/**
 * Before a refusal: a caller whose processes cannot be read counts as a session's (4.2), and a
 * person refused for that alone is told so, with what is missing. On standard error, also with
 * --json, whose output stays the error object.
 */
async function explainRefusal(e: unknown, io: Io): Promise<void> {
  if (!(e instanceof RequestError) || e.code !== "not_allowed") return;
  // The local process has said so, with how it was when this command connected.
  if (/processes (?:cannot|could not) be read/.test(e.message)) return;
  const processes = io.processes ?? new ProcessSnapshots();
  if ((await processes.fresh()) !== null) return;
  io.stderr.write(
    `batolin: this computer's processes cannot be read: ${processes.problem ?? "ps failed"}; so this command counts as an agent session's, not as yours\n`,
  );
}

/** The language of what is wrong with a command: its own, and English for one with English alone. */
const languageOf = async (command: Command, ctx: CommandContext): Promise<Language> =>
  command.chinese === true ? ctx.language("stderr") : "en";

/**
 * What the local process refuses to a session, by the name of a request it was sent
 * (`cloud.control is for operators`): said of the command, whose request means nothing to whoever
 * ran it, and with where to run it instead (#1099). Anything else as it is.
 */
export function ofCommand(message: string, name: string): string {
  const m =
    /^[a-z]+(?:\.[a-z_]+)+(?: with ([a-z_]+))? is for operators(?: \([^)]*\))?(;.*)?$/s.exec(
      message,
    );
  if (m === null) return message;
  const option = m[1] === undefined ? "" : ` --${m[1].replaceAll("_", "-")}`;
  return `batolin ${name}${option} is for operators: run it in your own terminal${m[2] ?? ""}`;
}

/** Maps an error to its message and exit code (4.13). */
function report(
  e: unknown,
  command: Command,
  json: boolean,
  io: Io,
  language: Language,
  breaks: (text: string) => string,
): number {
  const err = (text: string) => io.stderr.write(`${breaks(seenText(text))}\n`);
  const failed = (code: string, why: string) =>
    `batolin: ${menuWords(language)("failed", { code, why })}`;
  const asJson = (code: string, message: string, details: Record<string, unknown> = {}) =>
    io.stdout.write(`${JSON.stringify({ error: { code, message, ...details } })}\n`);
  if (e instanceof UsageError) {
    const say = menuWords(language);
    err(`batolin: ${say("usage_wrong", { why: e.message })}`);
    err(say("usage", { usage: command.usage }));
    return EXIT.usage;
  }
  if (e instanceof RequestError) {
    const message = e.code === "not_allowed" ? ofCommand(e.message, command.name) : e.message;
    if (json) asJson(e.code, message, e.details);
    // A message may come from the hub, through the local process: shown as data.
    else err(failed(visible(e.code), visible(message)));
    if (!json && e instanceof AdvisedError) for (const line of e.advice) err(visible(line));
    // A short id that is more than one message (4.6, 0037): a usage error, the whole ids listed.
    if (e.code === "ambiguous") {
      const candidates = e.details["candidates"];
      if (!json && Array.isArray(candidates)) {
        for (const c of candidates) if (typeof c === "string") err(`  ${visible(c)}`);
      }
      return EXIT.usage;
    }
    return e.code === "timeout" ? EXIT.timeout : EXIT.error;
  }
  if (e instanceof DisabledError) {
    // 4.13 uninstall: a session is told only that batolin is disabled; a person also how to
    // enable it again (a session is not advised to start things, as 4.14 "适配器").
    const message =
      sessionHint(io.env) === null ? menuWords(language)("disabled") : "batolin is disabled";
    if (json) asJson("unreachable", message);
    else err(failed("unreachable", message));
    return EXIT.unreachable;
  }
  if (e instanceof LocalUnavailable || e instanceof UnsafeHomeError) {
    // Whether it was the connection that was refused, or the data directory looked at before.
    const sandboxed = e instanceof UnsafeHomeError && e.code === "EPERM";
    const say = menuWords(language);
    const message = sandboxed
      ? say("sandboxed")
      : say(e instanceof UnsafeHomeError ? "home_refused" : "not_reached", { why: e.message });
    if (json) asJson("unreachable", message);
    else {
      err(failed("unreachable", message));
      // Not told to get out of it: a person may have put it there on purpose, as batolin does with
      // the seats it gives a socket of their own.
      const own = (io.env[SOCKET_ENV] ?? "") !== "";
      const host = sessionHint(io.env)?.host;
      if (sandboxed && !own && host === "antigravity") {
        err(
          "In Antigravity, a command is run outside the sandbox when Antigravity's own check allows it. Do not open the sandbox to batolin's socket or data directory.",
        );
      }
    }
    return EXIT.unreachable;
  }
  if (e instanceof LeftPending) {
    // Not an error (4.13): the person left the proposal pending; the command said how to
    // confirm it.
    if (json) {
      const pending = { state: "pending", proposal_id: e.proposalId, confirm_by: e.confirmBy };
      io.stdout.write(`${JSON.stringify(pending)}\n`);
    } else if (e.next !== null) err(e.next);
    return EXIT.ok;
  }
  if (e instanceof DoneByAnother) {
    if (json) {
      const its = { state: "cancelled", reason: "superseded", proposal_id: e.proposalId };
      io.stdout.write(`${JSON.stringify(its)}\n`);
    } else err(`batolin: ${e.message}`);
    return EXIT.ok;
  }
  if (e instanceof AbortedError) {
    err(`batolin: ${menuWords(language)("interrupted")}`);
    return 130;
  }
  err(`batolin: internal: ${e instanceof Error ? e.message : String(e)}`);
  return EXIT.error;
}

/**
 * Takes the global flags out of `argv`, wherever they are before `--`: `--json`, `--help` (or
 * `-h`), `--version`, `--line <line>` (or `--line=<line>`). The rest keeps its order.
 */
function takeGlobals(argv: readonly string[]): Globals {
  const g: Globals = { json: false, help: false, version: false, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--") {
      g.rest.push(...argv.slice(i));
      break;
    }
    if (a === "--json") g.json = true;
    else if (a === "--help" || a === "-h") g.help = true;
    else if (a === "--version") g.version = true;
    else if (a === "--line") {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("-")) throw new Error("--line needs a line name");
      g.line = v;
      i++;
    } else if (a.startsWith("--line=")) g.line = a.slice("--line=".length);
    else g.rest.push(a);
  }
  return g;
}

/** The command whose name matches the most leading words of `words`, and the words after it. */
function find(
  commands: readonly Command[],
  words: readonly string[],
): { command: Command; rest: string[] } | null {
  let best: { command: Command; rest: string[] } | null = null;
  let bestLength = 0;
  for (const command of commands) {
    const name = command.name.split(" ");
    if (name.length > words.length || name.length <= bestLength) continue;
    if (name.every((w, k) => words[k] === w)) {
      best = { command, rest: words.slice(name.length) };
      bestLength = name.length;
    }
  }
  return best;
}

function help(commands: readonly Command[]): string {
  const width = Math.max(4, ...commands.map((c) => c.name.length));
  const lines = [
    "usage: batolin <command> [options]",
    "",
    "commands:",
    ...[...commands]
      .filter((c) => c.hidden !== true)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`),
    `  ${"help".padEnd(width)}  show the commands, or one command's usage`,
    "",
    "global options: --json (output the results as they are), --line <line>, --help, --version",
    "exit codes: 0 ok, 1 the local process replied with an error, 2 usage,",
    "            3 timed out, 4 the local process cannot be reached,",
    "            5 a check found errors (rules check, doctor)",
  ];
  return lines.join("\n");
}

function commandHelp(command: Command): string {
  return `usage: ${command.usage}\n\n${command.summary}`;
}

function isThisFile(path: string): boolean {
  try {
    return realpathSync(path) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function readAll(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Run as a program.
// Run as a program (also through a symlink, as a package manager installs `bin`).
if (process.argv[1] !== undefined && isThisFile(process.argv[1])) {
  const controller = new AbortController();
  // A second interruption: what goes on once interrupted stops on it (CommandContext.again).
  const again = new AbortController();
  // SIGHUP too: a terminal hung up (ssh gone) must not be left in raw mode by start's lists.
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(sig, () => {
      if (controller.signal.aborted) again.abort(new Error(sig));
      else controller.abort(new Error(sig));
    });
  }
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    signal: controller.signal,
    again: again.signal,
  });
}
