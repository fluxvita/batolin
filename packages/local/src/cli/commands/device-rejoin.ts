// `batolin device rejoin <device name>` and `--id <device id>` (4.13, 5.11 "移交中枢"): marks a
// device to join a LAN hub again, for 24 hours. For a device that was offline through a
// hand-over and came back after its hub.moved expired, or one locked out by a hub.moved it cannot
// follow: on another device that reaches the hub, its account's person (or the administrator,
// for another account's device, by its id) submits device.rejoin through cloud.propose and
// confirms it here with this device's confirm key (confirming.ts). The marked device then runs
// `batolin device join --lan <address> --rejoin`. Operators only.

import { RequestError } from "../../client.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { confirmPage } from "../confirm-page.ts";
import { decide, lanDevice, pendingContent } from "../confirming.ts";
import { visible } from "../picker.ts";

const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;

export interface RejoinDeps {
  /** Tests only: the passphrase, in place of asking it in the terminal. */
  passphrase?: () => Promise<string | null>;
}

export function deviceRejoinCommand(deps: RejoinDeps = {}): Command {
  return {
    name: "device rejoin",
    summary: "mark a device to join the LAN hub again (it was away through a hand-over)",
    usage:
      "batolin device rejoin [--passphrase-file <path>] <device name>\n" +
      "       batolin device rejoin [--passphrase-file <path>] --id <device id>",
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
      const d = await lanDevice(ctx, "batolin device rejoin");
      const client = await ctx.connect();
      const submitted = (await client.request(
        "cloud.propose",
        { kind: "device.rejoin", params },
        { signal: ctx.signal },
      )) as { proposal_id?: unknown };
      const proposalId = submitted.proposal_id;
      if (typeof proposalId !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(proposalId)) {
        throw new RequestError({ code: "internal", message: "cloud.propose gave no proposal id" });
      }
      // What is shown and confirmed is the proposal's content as the hub keeps it: the device it
      // resolved, its name and its account.
      const content = await pendingContent(d.control, proposalId, "confirm", "device.rejoin");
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
      if (state !== "confirmed") {
        ctx.emit(
          { proposal_id: proposalId, ...decided },
          () =>
            `the rejoin was not confirmed: ${visible(state)}${decided["reason"] === undefined ? "" : ` (${visible(String(decided["reason"]))})`}`,
        );
        return EXIT.error;
      }
      ctx.emit(
        {
          state: "marked",
          proposal_id: proposalId,
          device: p["device"],
          device_name: p["device_name"],
          account: p["account"],
        },
        () =>
          `"${visible(String(p["device_name"]))}" of ${visible(String(p["account"]))} may join again for 24 hours: on it, batolin device join --lan <hub address> --rejoin`,
      );
      return EXIT.ok;
    },
  };
}
