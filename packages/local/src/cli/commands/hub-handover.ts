// `batolin hub handover <device name>` and `--id <device id>` (4.13, 5.11 "移交中枢"): the
// administrator hands the LAN hub over to another device. The hub.handover proposal is
// submitted through cloud.propose (the target by its name among the administrator's own devices,
// or by its id) and confirmed first here, with this device's confirm key (confirming.ts). Then
// the target's account confirms it second, on the target, with batolin hub accept, which also
// takes the hub over. Until then it can be withdrawn: batolin confirm --reject. Operators only.

import { RequestError } from "../../client.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { confirmPage } from "../confirm-page.ts";
import { decide, lanDevice, pendingContent } from "../confirming.ts";
import { visible } from "../picker.ts";

const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;
const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;

export interface HandoverDeps {
  /** Tests only: the passphrase, in place of asking it in the terminal. */
  passphrase?: () => Promise<string | null>;
}

export function hubHandoverCommand(deps: HandoverDeps = {}): Command {
  return {
    name: "hub handover",
    summary: "hand the LAN hub over to another device (confirmed here first, then on the target)",
    usage:
      "batolin hub handover [--passphrase-file <path>] <device name>\n" +
      "       batolin hub handover [--passphrase-file <path>] --id <device id>",
    options: {
      id: { type: "string" },
      "passphrase-file": { type: "string" },
    },
    async run(ctx, { values, positionals }) {
      const id = values["id"];
      if (typeof id === "string" ? positionals.length > 0 : positionals.length !== 1) {
        throw new UsageError(
          "give the target: a device of your account by its name, or any device by --id",
        );
      }
      if (typeof id === "string" && !DEVICE_ID.test(id)) {
        throw new UsageError("a device id is 43 base64url characters");
      }
      const params = typeof id === "string" ? { device: id } : { device_name: positionals[0] };
      // The passphrase must be to be had before anything is submitted: off a terminal, only from
      // --passphrase-file (4.13). Else a usage error, nothing sent.
      const passphraseFile =
        typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined;
      const tty =
        (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
        (ctx.stdout as { isTTY?: boolean }).isTTY === true;
      if (passphraseFile === undefined && !tty && deps.passphrase === undefined) {
        throw new UsageError(
          "not in a terminal: give the passphrase in a file only you can read, with --passphrase-file <path>",
        );
      }
      const d = await lanDevice(ctx, "batolin hub handover");
      const client = await ctx.connect();
      const submitted = (await client.request(
        "cloud.propose",
        { kind: "hub.handover", params },
        { signal: ctx.signal },
      )) as { proposal_id?: unknown };
      const proposalId = submitted.proposal_id;
      if (typeof proposalId !== "string" || !PROPOSAL_ID.test(proposalId)) {
        throw new RequestError({ code: "internal", message: "cloud.propose gave no proposal id" });
      }
      // What is shown and confirmed is the content as the hub keeps it: the target it resolved.
      const content = await pendingContent(d.control, proposalId, "confirm", "hub.handover");
      ctx.stderr.write(`${confirmPage(content).join("\n")}\n`);
      const decided = await decide(ctx, d, {
        id: proposalId,
        content,
        kind: "confirm",
        passphraseFile,
        ...(deps.passphrase === undefined ? {} : { passphrase: deps.passphrase }),
      });
      if (decided === null) {
        ctx.stderr.write(
          `batolin: not confirmed; proposal ${proposalId} stays pending until it expires: batolin confirm ${proposalId}\n`,
        );
        return EXIT.ok;
      }
      const p = (content["params"] ?? {}) as Record<string, unknown>;
      const state = String(decided["state"]);
      // Confirmed first: pending, for the target's account.
      if (state !== "pending") {
        ctx.emit(
          { proposal_id: proposalId, ...decided },
          () =>
            `the hand-over was not confirmed: ${visible(state)}${decided["reason"] === undefined ? "" : ` (${visible(String(decided["reason"]))})`}`,
        );
        return EXIT.error;
      }
      ctx.emit(
        {
          state: "awaiting_target",
          proposal_id: proposalId,
          device: p["device"],
          device_name: p["device_name"],
          user: p["user"],
        },
        () =>
          [
            `confirmed here; now on "${visible(String(p["device_name"]))}" (${visible(String(p["user"]))}): batolin hub accept`,
            `until it is confirmed there, withdraw it with: batolin confirm --reject ${proposalId}`,
          ].join("\n"),
      );
      return EXIT.ok;
    },
  };
}
