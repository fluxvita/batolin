// `batolin device rejoin <device name>` and `--id <device id>` (4.13, 5.11 "移交中枢"): marks a
// device to join a LAN hub again, for 24 hours. For a device that was offline through a
// hand-over and came back after its hub.moved expired, or one locked out by a hub.moved it cannot
// follow: on another device that reaches the hub, its account's person (or the administrator,
// for another account's device, by its id) submits device.rejoin through cloud.propose and
// confirms it here with this device's confirm key (confirming.ts). The marked device then runs
// `batolin device join --lan <address> --rejoin`. Operators only.

import { RequestError } from "../../client.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { askInTerminal, type Choice, confirmHere, inTerminal } from "../confirming.ts";
import { viaHub } from "../hub-connection.ts";
import { type Submitted, showable } from "../proposal-wait.ts";

const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;
const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;

export interface RejoinDeps {
  /** Tests only: the person's choice, in place of asking it in the terminal. */
  ask?: (question: string) => Promise<Choice>;
}

export function deviceRejoinCommand(deps: RejoinDeps = {}): Command {
  return {
    name: "device rejoin",
    summary: "mark a device to join the LAN hub again (it was away through a hand-over)",
    usage:
      "batolin device rejoin [--passphrase-file <path>] <device name>\n" +
      "       batolin device rejoin [--passphrase-file <path>] --id=<device id>",
    options: {
      id: { type: "string" },
      "passphrase-file": { type: "string" },
    },
    async run(ctx, { values, positionals }) {
      const id = values["id"];
      if (typeof id === "string" ? positionals.length > 0 : positionals.length !== 1) {
        throw new UsageError("give a device of your account by its name, or any device by --id");
      }
      if (typeof id === "string" && !DEVICE_ID.test(id)) {
        throw new UsageError("a device id is 43 base64url characters");
      }
      const params = typeof id === "string" ? { device: id } : { device_name: positionals[0] };
      const passphraseFile =
        typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined;
      const client = await ctx.connect();
      const submitted = (await viaHub(
        ctx,
        client,
        "cloud.propose",
        {
          kind: "device.rejoin",
          params,
        },
        "en",
      )) as Submitted;
      if (!showable(submitted) || !PROPOSAL_ID.test(submitted.proposal_id)) {
        throw new RequestError({ code: "internal", message: "cloud.propose gave no proposal id" });
      }
      // Confirmed on the spot (4.13 "局域网上交了就当场确认", confirming.ts): shown, then the
      // person's choice in a terminal, or a confirmation with --passphrase-file; off a terminal
      // without one, only submitted and said how to confirm it (batolin confirm <id>).
      const done = await confirmHere(ctx, {
        language: "en",
        command: "batolin device rejoin",
        submitted,
        kind: "device.rejoin",
        passphraseFile,
        ask: deps.ask ?? (inTerminal(ctx) ? (q) => askInTerminal(ctx, q, "en") : null),
      });
      const pid = submitted.proposal_id;
      if (done === "confirmed") {
        ctx.emit(
          { state: "marked", proposal_id: pid },
          () =>
            "marked to join again for 24 hours: on that device, batolin device join --lan <hub address> --rejoin",
        );
        return EXIT.ok;
      }
      if (done === "rejected" || done === "failed") {
        ctx.emit({ state: done, proposal_id: pid }, () => `the rejoin ${pid}: ${done}`);
        return EXIT.error;
      }
      // Submitted, not confirmed here (left, or another account's to confirm): said already.
      ctx.emit({ state: "submitted", proposal_id: pid }, () => `submitted: ${pid}`);
      return EXIT.ok;
    },
  };
}
