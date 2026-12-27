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
  BackupError,
  makeBackup,
  newBackupPassphrase,
  openBackup,
  ownPassphraseProblem,
  writtenDown,
} from "../../hub/lan/backup.ts";
import { readHubFile } from "../../hub/lan/hub-data.ts";
import { writeLastBackup } from "../../hub/lan/last-backup.ts";
import { readLine } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askPassphrase } from "../passphrase.ts";
import { visible } from "../picker.ts";
import { interactive, operatorHubDir } from "./hub.ts";

/** Replaced by tests: whether there is a person, and what they type. */
export const hubBackupHooks = { interactive, passphrase: askPassphrase, line: readLine };

export const hubBackup: Command = {
  name: "hub backup",
  summary: "back up the LAN hub on this machine into one encrypted file",
  usage: "batolin hub backup <file> [--own-passphrase | --passphrase-file <path>]",
  options: { "own-passphrase": { type: "boolean" }, "passphrase-file": { type: "string" } },
  async run(ctx, { values, positionals }) {
    const [given, ...more] = positionals;
    if (given === undefined) throw new UsageError("which file? batolin hub backup <file>");
    if (more.length > 0) throw new UsageError(`unexpected argument ${more[0]}`);
    const dir = await operatorHubDir(ctx, "hub backup");
    const path = resolve(given);
    // Before anybody writes a passphrase down for nothing.
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) throw isThere(path);
    const chosen = await passphraseOf(ctx, values);
    // Made, in memory, before one is shown: where there is nothing to back up, that is said first.
    const text = chosen === null ? "" : sealed(dir, chosen.passphrase);
    if (chosen === null || (chosen.made && !(await keptByThem(ctx, chosen.passphrase)))) {
      ctx.stderr.write("batolin: nothing was backed up\n");
      return EXIT.ok;
    }
    const { at, fingerprint } = write(dir, path, text, chosen.passphrase);
    ctx.emit({ state: "backed_up", path, at, fingerprint }, () =>
      [
        `the hub is backed up: ${visible(path)}`,
        "It holds the network's key, accounts, devices, lines and rules; no messages, and nobody's passphrase.",
        "Whoever has both the file and its passphrase can pass for this hub. What changes from now on is not in it.",
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

/** The passphrase made, shown, and its end typed back; false when given up. */
async function keptByThem(ctx: CommandContext, passphrase: string): Promise<boolean> {
  // On the terminal alone, whatever standard output goes to: never into a file or a log.
  ctx.stderr.write(
    [
      "",
      `  ${passphrase}`,
      "",
      "This is the backup's passphrase. It is shown this once and kept nowhere: write it down now,",
      "and keep it apart from the file. Without it the backup cannot be opened by anyone.",
      "",
      "",
    ].join("\n"),
  );
  for (;;) {
    const typed = await hubBackupHooks.line(
      ctx,
      `Its last ${ASKED_BACK} characters, from what you wrote down: `,
      true,
    );
    if (typed === null) return false;
    if (writtenDown(typed, passphrase)) return true;
    ctx.stderr.write("Not the same: look at what you wrote down, and correct it.\n");
  }
}

const isThere = (path: string) =>
  new AdvisedError("not_allowed", `${visible(path)} is there already: nothing was written`, [
    "Give another name: a backup never replaces a file",
  ]);

async function passphraseOf(
  ctx: CommandContext,
  values: Record<string, unknown>,
): Promise<{ passphrase: string; made: boolean } | null> {
  const file = values["passphrase-file"] as string | undefined;
  const own = values["own-passphrase"] === true;
  if (own && file !== undefined) {
    throw new UsageError("--own-passphrase is typed, --passphrase-file is read: give one of them");
  }
  if (!own && file === undefined) {
    if (!hubBackupHooks.interactive(ctx)) {
      throw new UsageError(
        "not in a terminal, where the passphrase would be shown: give one of your own in a file only you can read, with --passphrase-file <path>",
      );
    }
    return { passphrase: newBackupPassphrase(), made: true };
  }
  const passphrase = await hubBackupHooks.passphrase(ctx, {
    language: "en",
    prompt: "A passphrase for this backup",
    fresh: true,
    why: "Choose a passphrase for this backup alone, not one used elsewhere. The backup cannot be opened without it, and batolin cannot recover it.",
    file,
  });
  if (passphrase === null) return null;
  const problem = ownPassphraseProblem(passphrase);
  if (problem !== null) throw new UsageError(problem);
  return { passphrase, made: false };
}

/** This computer's device id in the hub's own network; null when it is not in it. */
function ownDevice(home: string, network: string | undefined): string | null {
  const here = usableRegistrations(home).find((r) => r.file.network_id === network);
  if (here === undefined) return null;
  const key = readDeviceKey(here.dir);
  return key.kind === "present" ? key.key.thumbprint : null;
}

function sealed(dir: string, passphrase: string): string {
  try {
    return makeBackup(dir, passphrase, ownDevice(dirname(dir), readHubFile(dir)?.network_id));
  } catch (err) {
    if (err instanceof BackupError) throw new AdvisedError("not_allowed", err.message, []);
    throw err;
  }
}

/** The backup written at `path`, where there must be nothing, and opened again from there. */
function write(
  dir: string,
  path: string,
  text: string,
  passphrase: string,
): { at: string; fingerprint: string } {
  if (!createOwnFile(path, text)) throw isThere(path);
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
