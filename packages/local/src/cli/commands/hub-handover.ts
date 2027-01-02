// `batolin hub handover <device name>` and `--id <device id>` (4.13, 5.11 "移交中枢"): the
// administrator hands the LAN hub over to another device. The hub.handover proposal is
// submitted through cloud.propose (the target by its name among the administrator's own devices,
// or by its id) and confirmed first here, with this device's confirm key (confirming.ts). Then
// the target's account confirms it second, on the target, with batolin hub accept, which also
// takes the hub over. Until then it can be withdrawn: batolin confirm --reject. Operators only.

import { RequestError } from "../../client.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { askInTerminal, type Choice, confirmHere, inTerminal } from "../confirming.ts";
import { viaHub } from "../hub-connection.ts";
import { endingOn, endingSaid } from "../invitations-end.ts";
import { type Submitted, showable } from "../proposal-wait.ts";
import { note } from "../window-lines.ts";
import { hubMoveWords } from "../words/hub-move.ts";

const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;
const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;

export interface HandoverDeps {
  /** Tests only: the person's choice, in place of asking it in the terminal. */
  ask?: (question: string) => Promise<Choice>;
}

export function hubHandoverCommand(deps: HandoverDeps = {}): Command {
  return {
    name: "hub handover",
    summary: "hand the LAN hub over to another device (confirmed here first, then on the target)",
    usage:
      "batolin hub handover [--passphrase-file <path>] <device name>\n" +
      "       batolin hub handover [--passphrase-file <path>] --id=<device id>",
    chinese: true,
    options: {
      id: { type: "string" },
      "passphrase-file": { type: "string" },
    },
    async run(ctx, { values, positionals }) {
      const language = await ctx.language("stderr");
      const out = await ctx.language("stdout");
      const [say, result] = [hubMoveWords(language), hubMoveWords(out)];
      const id = values["id"];
      if (typeof id === "string" ? positionals.length > 0 : positionals.length !== 1) {
        throw new UsageError(say("target"));
      }
      if (typeof id === "string" && !DEVICE_ID.test(id)) {
        throw new UsageError(say("bad_device"));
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
          kind: "hub.handover",
          params,
        },
        language,
      )) as Submitted;
      if (!showable(submitted) || !PROPOSAL_ID.test(submitted.proposal_id)) {
        throw new RequestError({ code: "internal", message: "cloud.propose gave no proposal id" });
      }
      // They end once the target has confirmed too: this hub's certificate is not the next one's.
      const ending = await endingOn((operation) =>
        viaHub(ctx, client, "cloud.control", { operation }, language),
      );
      for (const line of endingSaid(ending, language)) await note(ctx, line);
      // Confirmed on the spot (4.13 "局域网上交了就当场确认", confirming.ts): shown, then the
      // person's choice in a terminal, or a confirmation with --passphrase-file; off a terminal
      // without one, only submitted and said how to confirm it (batolin confirm <id>).
      const done = await confirmHere(ctx, {
        language,
        command: "batolin hub handover",
        submitted,
        kind: "hub.handover",
        passphraseFile,
        ask: deps.ask ?? (inTerminal(ctx) ? (q) => askInTerminal(ctx, q, language) : null),
      });
      const pid = submitted.proposal_id;
      if (done === "pending") {
        // Confirmed first here: the target confirms second (confirmHere said where).
        ctx.emit({ state: "awaiting_target", proposal_id: pid, invitations_ending: ending }, () =>
          [result("withdraw", { id: pid }), ...endingSaid(ending, out)].join("\n"),
        );
        return EXIT.ok;
      }
      if (done === "rejected" || done === "failed") {
        ctx.emit({ state: done, proposal_id: pid }, () => result(done, { id: pid }));
        return EXIT.error;
      }
      // Submitted, not confirmed here (left, or another account's to confirm): said already.
      ctx.emit({ state: "submitted", proposal_id: pid }, () => result("submitted", { id: pid }));
      return EXIT.ok;
    },
  };
}
