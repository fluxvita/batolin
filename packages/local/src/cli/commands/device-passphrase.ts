// `batolin device passphrase [--passphrase-file <path>] [--new-passphrase-file <path>]` (4.13,
// 5.11 "人在场"): changes the passphrase of this device's confirm key, on this device only (the
// hub neither knows nor needs to). The old one unlocks the key, the new one seals it again; the
// key, and so what the hub has registered, stays the same. Operators only, told from this
// command's environment and process tree: it needs no local process, and never asks one.

import { RequestError } from "../../client.ts";
import { ConfirmKeyError, changePassphrase, readConfirmKey } from "../../confirm-key.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { askPassphrase } from "../passphrase.ts";
import { isSession } from "../setup-run.ts";

export const devicePassphrase: Command = {
  name: "device passphrase",
  summary: "change the passphrase of this device's confirm key (LAN hub)",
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
        message:
          "batolin device passphrase is for operators: run it in a terminal not started from a session",
      });
    }
    const home = prepareHome(resolveHome(ctx.env)).path;
    try {
      if (readConfirmKey(home) === null) {
        throw new RequestError({
          code: "not_found",
          message:
            "this device has no confirm key: it is made when the device joins a LAN hub (batolin device join)",
        });
      }
      const file = (v: unknown) => (typeof v === "string" ? v : undefined);
      const old = await askPassphrase(ctx, {
        prompt: "Current passphrase of this device's confirm key",
        file: file(values["passphrase-file"]),
        option: "--passphrase-file",
      });
      if (old === null) return EXIT.ok;
      const next = await askPassphrase(ctx, {
        prompt: "New passphrase",
        fresh: true,
        file: file(values["new-passphrase-file"]),
        option: "--new-passphrase-file",
      });
      if (next === null) return EXIT.ok;
      changePassphrase(home, old, next);
    } catch (e) {
      if (e instanceof ConfirmKeyError) {
        throw new RequestError({ code: "bad_request", message: e.message });
      }
      throw e;
    }
    ctx.emit({}, () => "the passphrase of this device's confirm key is changed");
    return EXIT.ok;
  },
};
