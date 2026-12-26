// `batolin device passphrase [--passphrase-file <path>] [--new-passphrase-file <path>]` (4.13,
// 5.11 "人在场"): changes the passphrase of this device's confirm key, on this device only (the
// hub neither knows nor needs to). The old one unlocks the key, the new one seals it again; the
// key, and so what the hub has registered, stays the same. Operators only, told from this
// command's environment and process tree: it needs no local process, and never asks one.

import { RequestError } from "../../client.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import {
  ConfirmKeyError,
  changePassphrase,
  passphraseProblem,
  readConfirmKey,
  unlockConfirmKey,
} from "../../confirm-key.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { askPassphrase } from "../passphrase.ts";
import { isSession } from "../setup-run.ts";

export const devicePassphrase: Command = {
  name: "device passphrase",
  summary: "change the batolin passphrase of this computer (its confirm key's, on a LAN hub)",
  usage: "batolin device passphrase [--passphrase-file <path>] [--new-passphrase-file <path>]",
  options: {
    "passphrase-file": { type: "string" },
    "new-passphrase-file": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    if (await isSession(ctx, null)) {
      throw new RequestError({
        code: "not_allowed",
        message: "batolin device passphrase is for operators: run it in your own terminal",
      });
    }
    const { dir } = theRegistration(prepareHome(resolveHome(ctx.env)).path);
    try {
      if (readConfirmKey(dir) === null) {
        throw new RequestError({
          code: "not_found",
          message:
            "this device has no confirm key: it is made when the device joins a LAN hub (batolin device join)",
        });
      }
      const file = (v: unknown) => (typeof v === "string" ? v : undefined);
      const given = (v: unknown) => file(v);
      const nothing = () => {
        ctx.stderr.write("batolin: nothing changed\n");
        return EXIT.ok;
      };
      const old = await askPassphrase(ctx, {
        language: "en",
        prompt: "Your batolin passphrase on this computer, the one until now",
        file: given(values["passphrase-file"]),
        option: "--passphrase-file",
      });
      if (old === null) return nothing();
      // The current one checked before a new one is asked for.
      const current = readConfirmKey(dir);
      if (current === null) throw new ConfirmKeyError("this device has no confirm key");
      unlockConfirmKey(current, old);
      const next = await askPassphrase(ctx, {
        language: "en",
        prompt: "New batolin passphrase for this computer",
        fresh: true,
        file: given(values["new-passphrase-file"]),
        option: "--new-passphrase-file",
      });
      if (next === null) return nothing();
      const problem = passphraseProblem(next, "en");
      if (problem !== null) throw new UsageError(problem);
      changePassphrase(dir, old, next);
    } catch (e) {
      if (e instanceof ConfirmKeyError) {
        throw new RequestError({ code: "bad_request", message: e.message });
      }
      throw e;
    }
    ctx.emit({}, () => "the batolin passphrase of this computer is changed");
    return EXIT.ok;
  },
};
