// `batolin device confirm-key reset --local [--passphrase-file <path>] [--yes]` (4.13, 5.11 "忘了
// 口令"): the first step of resetting the administrator's confirm key on the hub's machine, when
// every passphrase is forgotten. Run by the owner of the member device on that machine: a new
// passphrase, a new confirm key in confirm-key.json, and its public half with this device's id
// in confirm-key-reset.json, for the owner of the hub's data directory to give to the hub
// (batolin hub user reset <name> --local --key <file>). Until the hub registers it, this device
// confirms nothing; the person is told so and asked first (--yes out of a terminal). The old key
// file is not removed: renamed (confirm-key.replaced-<time>.json, still only the owner's), in
// case the passphrase comes back. Operators only. With `--code <code>`, a reset code the
// administrator gave this device's person: confirm-key-by-code.ts.

import { renameSync } from "node:fs";
import { join } from "node:path";
import { RequestError } from "../../client.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import {
  CONFIRM_KEY_FILE,
  ConfirmKeyError,
  createConfirmKey,
  type PublicJwk,
  passphraseProblem,
  readConfirmKey,
  retireConfirmKey,
} from "../../confirm-key.ts";
import { writeResetFile } from "../../confirm-key-reset.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { resetByCode } from "../confirm-key-by-code.ts";
import { askPassphrase } from "../passphrase.ts";
import { isSession } from "../setup-run.ts";

const tty = (ctx: CommandContext) =>
  (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
  (ctx.stdout as { isTTY?: boolean }).isTTY === true;

export interface ResetDeps {
  /** Tests only: the person's answer, in place of asking in the terminal. */
  ask?: (question: string) => Promise<boolean>;
  now?: () => Date;
}

export function deviceConfirmKeyResetCommand(deps: ResetDeps = {}): Command {
  return {
    name: "device confirm-key reset",
    summary: "make a new confirm key, when the passphrase is forgotten on every device",
    usage:
      "batolin device confirm-key reset (--code <reset code> | --local [--yes]) [--passphrase-file <path>]",
    options: {
      local: { type: "boolean" },
      code: { type: "string" },
      yes: { type: "boolean" },
      "passphrase-file": { type: "string" },
    },
    async run(ctx, { values, positionals }) {
      if (positionals.length > 0) throw new UsageError("takes no arguments");
      const code = values["code"];
      if ((code !== undefined) === (values["local"] === true)) {
        throw new UsageError(
          "--code with the reset code the hub's administrator gave you, or --local, for the administrator on the hub's machine",
        );
      }
      if (typeof code === "string") {
        if (values["yes"] !== undefined) throw new UsageError("--yes goes with --local");
        const file = values["passphrase-file"];
        return resetByCode(ctx, {
          code,
          passphraseFile: typeof file === "string" ? file : undefined,
          now: deps.now ?? (() => new Date()),
        });
      }
      if (await isSession(ctx, null)) {
        throw new RequestError({
          code: "not_allowed",
          message: "batolin device confirm-key reset is for operators: run it in your own terminal",
        });
      }
      const yes = values["yes"] === true;
      const ask = deps.ask ?? (tty(ctx) ? (question: string) => yesNo(ctx, question) : null);
      if (!yes && ask === null) {
        throw new UsageError(
          "not in a terminal: say --yes to replace this device's confirm key (it confirms nothing until the hub registers the new one)",
        );
      }
      const home = prepareHome(resolveHome(ctx.env)).path;
      const { dir, cloud } = theRegistration(home);
      if (cloud.kind !== "present" || cloud.file.mode !== "lan") {
        throw new RequestError({
          code: "not_found",
          message: "this device has not joined a LAN hub: there is no confirm key to reset",
        });
      }
      let had: ReturnType<typeof readConfirmKey>;
      try {
        had = readConfirmKey(dir);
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
        language: "en",
        prompt: "New batolin passphrase for this computer",
        fresh: true,
        file: typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined,
        option: "--passphrase-file",
      });
      if (passphrase === null) {
        ctx.stderr.write("batolin: nothing changed\n");
        return EXIT.ok;
      }
      const problem = passphraseProblem(passphrase, "en");
      if (problem !== null) throw new UsageError(problem);
      const now = (deps.now ?? (() => new Date()))();
      const path = join(dir, CONFIRM_KEY_FILE);
      // The old one kept, renamed: the passphrase may come back.
      const backup = retireConfirmKey(dir, now);
      let jwk: PublicJwk;
      try {
        jwk = createConfirmKey(dir, passphrase);
      } catch (e) {
        if (backup !== null) renameSync(join(dir, backup), path);
        if (e instanceof ConfirmKeyError) {
          throw new RequestError({ code: "bad_request", message: `${e.message}: nothing changed` });
        }
        throw e;
      }
      const resetFile = writeResetFile(dir, cloud.file.device_id, jwk, now);
      ctx.emit(
        {
          state: "reset",
          device_id: cloud.file.device_id,
          reset_file: resetFile,
          ...(backup === null ? {} : { replaced: join(dir, backup) }),
          had_key: had !== null,
        },
        () =>
          [
            `A new confirm key is made; the old one is kept as ${backup === null ? "(there was none)" : join(dir, backup)}.`,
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
