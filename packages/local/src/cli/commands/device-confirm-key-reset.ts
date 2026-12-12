// `batolin device confirm-key reset --local [--passphrase-file <path>] [--yes]` (4.13, 5.11 "忘了
// 口令"): the first step of resetting the administrator's confirm key on the hub's machine, when
// every passphrase is forgotten. Run by the owner of the member device on that machine: a new
// passphrase, a new confirm key in confirm-key.json, and its public half with this device's id
// in confirm-key-reset.json, for the owner of the hub's data directory to give to the hub
// (batolin hub user reset <name> --local --key <file>). Until the hub registers it, this device
// confirms nothing; the person is told so and asked first (--yes out of a terminal). The old key
// file is not removed: renamed (confirm-key.replaced-<time>.json, still only the owner's), in
// case the passphrase comes back. Operators only. `--code` (a reset code, 0.4.0) is not in this
// version.

import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { RequestError } from "../../client.ts";
import { readCloudFile } from "../../cloud/cloud-file.ts";
import {
  CONFIRM_KEY_FILE,
  ConfirmKeyError,
  createConfirmKey,
  type PublicJwk,
  passphraseProblem,
  readConfirmKey,
} from "../../confirm-key.ts";
import { writeResetFile } from "../../confirm-key-reset.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askPassphrase } from "../passphrase.ts";
import { type Terminal, typeLine } from "../picker.ts";
import { isSession } from "../setup-run.ts";

const tty = (ctx: CommandContext) =>
  (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
  (ctx.stdout as { isTTY?: boolean }).isTTY === true;

/** A name for the old key file: confirm-key.replaced-<time>.json, one not taken. */
function backupName(home: string, now: Date): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  for (let n = 1; ; n++) {
    const name = `confirm-key.replaced-${stamp}${n === 1 ? "" : `-${n}`}.json`;
    if (!existsSync(join(home, name))) return name;
  }
}

export interface ResetDeps {
  /** Tests only: the person's answer, in place of asking in the terminal. */
  ask?: (question: string) => Promise<boolean>;
  now?: () => Date;
}

export function deviceConfirmKeyResetCommand(deps: ResetDeps = {}): Command {
  return {
    name: "device confirm-key reset",
    summary: "make a new confirm key for a LAN hub's administrator who forgot every passphrase",
    usage: "batolin device confirm-key reset --local [--passphrase-file <path>] [--yes]",
    options: {
      local: { type: "boolean" },
      code: { type: "string" },
      yes: { type: "boolean" },
      "passphrase-file": { type: "string" },
    },
    async run(ctx, { values, positionals }) {
      if (positionals.length > 0) throw new UsageError("takes no arguments");
      if (values["code"] !== undefined) {
        throw new UsageError("--code (a reset code) is not in this version of batolin");
      }
      if (values["local"] !== true) {
        throw new UsageError(
          "only --local is in this version: on the hub's machine, for its administrator",
        );
      }
      if (await isSession(ctx, null)) {
        throw new RequestError({
          code: "not_allowed",
          message:
            "batolin device confirm-key reset is for operators: run it in a terminal not started from a session",
        });
      }
      const yes = values["yes"] === true;
      const ask =
        deps.ask ??
        (tty(ctx)
          ? async (question: string) => {
              const term: Terminal = {
                input: ctx.stdin as Terminal["input"],
                output: ctx.stdout,
                signal: ctx.signal,
              };
              const answer = await typeLine(term, `${question} [y/N] `);
              return typeof answer === "string" && /^y(es)?$/i.test(answer);
            }
          : null);
      if (!yes && ask === null) {
        throw new UsageError(
          "not in a terminal: say --yes to replace this device's confirm key (it confirms nothing until the hub registers the new one)",
        );
      }
      const home = prepareHome(resolveHome(ctx.env)).path;
      const cloud = readCloudFile(home);
      if (cloud.kind !== "present" || cloud.file.mode !== "lan") {
        throw new RequestError({
          code: "not_found",
          message: "this device has not joined a LAN hub: there is no confirm key to reset",
        });
      }
      let had: ReturnType<typeof readConfirmKey>;
      try {
        had = readConfirmKey(home);
      } catch (e) {
        // A file that does not read is replaced as well (it is renamed, not removed).
        if (!(e instanceof ConfirmKeyError)) throw e;
        had = null;
      }
      if (!yes && ask !== null) {
        let agreed = false;
        try {
          agreed = await ask(
            "Replace this device's confirm key with a new one? Until the hub registers it (batolin hub user reset --local on this machine), this device confirms nothing",
          );
        } catch {
          agreed = false;
        }
        if (!agreed) {
          ctx.stderr.write("batolin: nothing changed\n");
          return EXIT.ok;
        }
      }
      const passphrase = await askPassphrase(ctx, {
        prompt: "A new passphrase for this device's confirm key",
        fresh: true,
        file: typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined,
        option: "--passphrase-file",
      });
      if (passphrase === null) {
        ctx.stderr.write("batolin: nothing changed\n");
        return EXIT.ok;
      }
      const problem = passphraseProblem(passphrase);
      if (problem !== null) throw new UsageError(problem);
      const now = (deps.now ?? (() => new Date()))();
      const path = join(home, CONFIRM_KEY_FILE);
      // The old one kept, renamed: the passphrase may come back.
      const backup = existsSync(path) ? backupName(home, now) : null;
      if (backup !== null) renameSync(path, join(home, backup));
      let jwk: PublicJwk;
      try {
        jwk = createConfirmKey(home, passphrase);
      } catch (e) {
        if (backup !== null) renameSync(join(home, backup), path);
        if (e instanceof ConfirmKeyError) {
          throw new RequestError({ code: "bad_request", message: `${e.message}: nothing changed` });
        }
        throw e;
      }
      const resetFile = writeResetFile(home, cloud.file.device_id, jwk, now);
      ctx.emit(
        {
          state: "reset",
          device_id: cloud.file.device_id,
          reset_file: resetFile,
          ...(backup === null ? {} : { replaced: join(home, backup) }),
          had_key: had !== null,
        },
        () =>
          [
            `A new confirm key is made; the old one is kept as ${backup === null ? "(there was none)" : join(home, backup)}.`,
            "This device confirms nothing until the hub registers the new key. On this machine,",
            "the owner of the hub's data directory runs (with the administrator's name):",
            `  batolin hub user reset <name> --local --key ${resetFile}`,
          ].join("\n"),
      );
      return EXIT.ok;
    },
  };
}

export const deviceConfirmKeyReset: Command = deviceConfirmKeyResetCommand();
