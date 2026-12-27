// `batolin hub backup <file>` (5.11, decision 0052): the LAN hub on this machine in one encrypted
// file. Whoever has the file and its passphrase can pass for the hub, so batolin makes the
// passphrase itself unless told otherwise, shows it once, in the terminal only, and asks for its end
// back before anything is written: one not written down is found out now, not when the hub is gone.

import { closeSync, constants, fsyncSync, lstatSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { AdvisedError } from "../../client.ts";
import { usableRegistrations } from "../../cloud/registrations.ts";
import { readDeviceKey } from "../../device-key.ts";
import { createOwnFile, openOwnFile, readOwnFile, syncDirectory } from "../../files.ts";
import {
  ASKED_BACK,
  makeBackup,
  newBackupPassphrase,
  openBackup,
  ownPassphraseProblem,
  writtenDown,
} from "../../hub/lan/backup.ts";
import { BackupError } from "../../hub/lan/backup-says.ts";
import { readHubFile } from "../../hub/lan/hub-data.ts";
import { writeLastBackup } from "../../hub/lan/last-backup.ts";
import { readLine } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askPassphrase } from "../passphrase.ts";
import { visible } from "../picker.ts";
import type { Language } from "../words/catalogue.ts";
import { backupWords, saysWhy } from "../words/hub-backup.ts";
import { interactive, operatorHubDir } from "./hub.ts";

/** Replaced by tests: whether there is a person, and what they type. */
export const hubBackupHooks = { interactive, passphrase: askPassphrase, line: readLine };

export const hubBackup: Command = {
  name: "hub backup",
  chinese: true,
  summary: "back up the LAN hub on this machine into one encrypted file",
  usage: "batolin hub backup <file> [--own-passphrase | --passphrase-file <path>]",
  options: { "own-passphrase": { type: "boolean" }, "passphrase-file": { type: "string" } },
  async run(ctx, { values, positionals }) {
    // What is asked and refused goes to the terminal by standard error, the result by the other.
    const language = await ctx.language("stderr");
    const [say, out] = [backupWords(language), backupWords(await ctx.language("stdout"))];
    const [given, more] = positionals;
    if (given === undefined) throw new UsageError(say("which_file"));
    if (more !== undefined) throw new UsageError(say("unexpected", { given: visible(more) }));
    const dir = await operatorHubDir(ctx, "hub backup");
    const path = resolve(given);
    // Before anybody writes a passphrase down for nothing.
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) throw isThere(path, language);
    const chosen = await passphraseOf(ctx, values, language);
    // Made, in memory, before one is shown: where there is nothing to back up, that is said first.
    const text = chosen === null ? "" : sealed(dir, chosen.passphrase, language);
    if (chosen === null || (chosen.made && !(await keptByThem(ctx, chosen.passphrase, language)))) {
      ctx.stderr.write(`batolin: ${say("nothing")}\n`);
      return EXIT.ok;
    }
    const { at, fingerprint } = write(dir, path, text, chosen.passphrase, language);
    ctx.emit({ state: "backed_up", path, at, fingerprint }, () =>
      [out("done", { path: visible(path) }), out("holds"), out("whoever")].join("\n"),
    );
    return EXIT.ok;
  },
};

/** The passphrase made, shown, and its end typed back; false when given up. */
async function keptByThem(
  ctx: CommandContext,
  passphrase: string,
  language: Language,
): Promise<boolean> {
  const say = backupWords(language);
  // On the terminal alone, whatever standard output goes to: never into a file or a log.
  ctx.stderr.write(`\n  ${passphrase}\n\n${say("shown")}\n\n`);
  for (;;) {
    const typed = await hubBackupHooks.line(
      ctx,
      say("its_end", { count: String(ASKED_BACK) }),
      true,
    );
    if (typed === null) return false;
    if (writtenDown(typed, passphrase)) return true;
    ctx.stderr.write(`${say("not_same")}\n`);
  }
}

const isThere = (path: string, language: Language) => {
  const say = backupWords(language);
  return new AdvisedError("not_allowed", say("there", { path: visible(path) }), [
    say("another_name"),
  ]);
};

async function passphraseOf(
  ctx: CommandContext,
  values: Record<string, unknown>,
  language: Language,
): Promise<{ passphrase: string; made: boolean } | null> {
  const say = backupWords(language);
  const file = values["passphrase-file"] as string | undefined;
  const own = values["own-passphrase"] === true;
  if (own && file !== undefined) {
    throw new UsageError(say("one_of"));
  }
  if (!own && file === undefined) {
    if (!hubBackupHooks.interactive(ctx)) {
      throw new UsageError(say("no_terminal"));
    }
    return { passphrase: newBackupPassphrase(), made: true };
  }
  const passphrase = await hubBackupHooks.passphrase(ctx, {
    language,
    prompt: say("prompt"),
    fresh: true,
    why: say("why"),
    file,
  });
  if (passphrase === null) return null;
  const problem = ownPassphraseProblem(passphrase);
  if (problem !== null) throw new UsageError(saysWhy(problem, language));
  return { passphrase, made: false };
}

/** This computer's device id in the hub's own network; null when it is not in it. */
function ownDevice(home: string, network: string | undefined): string | null {
  const here = usableRegistrations(home).find((r) => r.file.network_id === network);
  if (here === undefined) return null;
  const key = readDeviceKey(here.dir);
  return key.kind === "present" ? key.key.thumbprint : null;
}

function sealed(dir: string, passphrase: string, language: Language): string {
  try {
    return makeBackup(dir, passphrase, ownDevice(dirname(dir), readHubFile(dir)?.network_id));
  } catch (err) {
    if (err instanceof BackupError)
      throw new AdvisedError("not_allowed", saysWhy(err, language), []);
    throw err;
  }
}

/** The backup written at `path`, where there must be nothing, and opened again from there. */
function write(
  dir: string,
  path: string,
  text: string,
  passphrase: string,
  language: Language,
): { at: string; fingerprint: string } {
  if (!createOwnFile(path, text)) throw isThere(path, language);
  try {
    // It may leave on a disk pulled out right after.
    const fd = openOwnFile(path, constants.O_RDONLY);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    syncDirectory(dirname(path));
    const back = openBackup(readOwnFile(path) ?? "", passphrase);
    const made = { at: back.at.toISOString(), fingerprint: back.hub.certificate.fingerprint };
    writeLastBackup(dir, { ...made, path });
    return made;
  } catch (err) {
    rmSync(path, { force: true });
    throw err;
  }
}
