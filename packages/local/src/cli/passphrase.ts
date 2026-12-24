// Asking for a confirm key's passphrase (5.11 "人在场"), for every command that needs one
// (device join, hub start, device passphrase, confirm, device approve): in a terminal it is
// typed, never echoed (a new one twice); otherwise it is read only from a file named with
// --passphrase-file (its first line, the line end taken off), so that a smoke test or a
// scripted setup can run. Never from a command-line argument, an environment variable or
// standard input: those stay in the shell's history, the process list, a session's context.
// The file is opened as 4.2 says (not a link, one link, the owner's) and must be readable by
// its owner only.

import { closeSync, constants, fstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AbortedError } from "../client.ts";
import { openOwnFile } from "../files.ts";
import { type CommandContext, UsageError } from "./command.ts";
import { readSecret, type Terminal } from "./picker.ts";

/** A passphrase file larger than this is not one. */
const FILE_MAX_BYTES = 8192;

/**
 * A passphrase file's contents, one line end at its end taken off (LF, or CR LF). What is left
 * must be the passphrase alone: not empty, no other line break, no byte order mark, valid UTF-8;
 * anything else is a usage error rather than a passphrase quietly not the one meant.
 */
export function passphraseFromFile(path: string): string {
  const full = resolve(path);
  let fd: number;
  try {
    fd = openOwnFile(full, constants.O_RDONLY);
  } catch (e) {
    throw new UsageError(`the passphrase file cannot be used: ${(e as Error).message}`);
  }
  try {
    const st = fstatSync(fd);
    if ((st.mode & 0o077) !== 0) {
      throw new UsageError(
        `the passphrase file ${full} may be read by others (mode ${(st.mode & 0o777).toString(8)}): make it 600`,
      );
    }
    if (st.size > FILE_MAX_BYTES) {
      throw new UsageError(`the passphrase file ${full} is too large to be one`);
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(fd));
    } catch {
      throw new UsageError(`the passphrase file ${full} is not UTF-8 text`);
    }
    if (text.endsWith("\r\n")) text = text.slice(0, -2);
    else if (text.endsWith("\n")) text = text.slice(0, -1);
    if (text === "") throw new UsageError(`the passphrase file ${full} is empty`);
    if (/[\r\n]/.test(text)) {
      throw new UsageError(
        `the passphrase file ${full} has more than one line: it holds the passphrase alone`,
      );
    }
    if (text.startsWith("\uFEFF")) {
      throw new UsageError(
        `the passphrase file ${full} starts with a byte order mark: save it without one`,
      );
    }
    return text;
  } finally {
    closeSync(fd);
  }
}

/** Said where one is chosen (0049). */
const WHY_A_PASSPHRASE =
  "Choose a passphrase for batolin on this computer, not the one you log in with. It protects the confirm key, which confirms changes to the network. batolin cannot recover it.";

export interface PassphraseAsk {
  /** What it is for, said in the prompt: "Your batolin passphrase on this computer". */
  prompt: string;
  /** A new passphrase: typed twice, both the same. */
  fresh?: boolean;
  /** What a new one is for, said before it is typed; by default this computer's batolin one. */
  why?: string;
  /** The file given (--passphrase-file or the like), if any. */
  file?: string | undefined;
  /** The option naming the file, for the usage error. */
  option?: string;
}

/**
 * The passphrase: from the file given, else typed in the terminal (standard input and output
 * both); a usage error without either. Null when the person gives up (Ctrl-C, Ctrl-D).
 */
export async function askPassphrase(
  ctx: CommandContext,
  ask: PassphraseAsk,
): Promise<string | null> {
  if (ask.file !== undefined) return passphraseFromFile(ask.file);
  const tty =
    (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
    (ctx.stdout as { isTTY?: boolean }).isTTY === true;
  const option = ask.option ?? "--passphrase-file";
  if (!tty) {
    throw new UsageError(
      `not in a terminal: give the passphrase in a file only you can read, with ${option} <path>`,
    );
  }
  const term: Terminal = {
    input: ctx.stdin as Terminal["input"],
    output: ctx.stdout,
    signal: ctx.signal,
  };
  const once = async (prompt: string): Promise<string | null> => {
    const r = await readSecret(term, `${prompt}: `);
    if (r === "interrupted") throw new AbortedError("the passphrase prompt", ctx.signal.reason);
    if (r === "no_raw") {
      throw new UsageError(
        `this terminal cannot hide what is typed: give the passphrase with ${option} <path>`,
      );
    }
    return r === "eof" ? null : r;
  };
  if (ask.fresh === true) ctx.stderr.write(`${ask.why ?? WHY_A_PASSPHRASE}\n`);
  const first = await once(ask.prompt);
  if (first === null || ask.fresh !== true) return first;
  const again = await once(`${ask.prompt}, again`);
  if (again === null) return null;
  if (again !== first) throw new UsageError("the two passphrases typed are not the same");
  return first;
}
