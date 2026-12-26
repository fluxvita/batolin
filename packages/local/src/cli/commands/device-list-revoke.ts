// `batolin device list` and `batolin device revoke <name> | --id <id>` (4.13; 4.14 cloud.devices;
// 5.10 device.list, device.revoke): the devices of this device's account, and one of them revoked
// (lost, stolen), confirmed by the account on the spot on a LAN hub.

import type { Client } from "../../client.ts";
import { RequestError } from "../../client.ts";
import { quoted } from "../../names.ts";
import { proposeAndWait, timeoutOf } from "../cloud-lines.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { viaHub } from "../hub-connection.ts";
import { visible } from "../picker.ts";
import type { WaitDeps } from "../proposal-wait.ts";
import { operator } from "./account.ts";

/** A device as device.list gives it (5.10). */
interface Listed {
  device: string;
  name: string;
  check_code: string;
  self: boolean;
  last_seen: number | null;
  revoked: boolean;
}

const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;

/** This account's devices (cloud.devices), each as device.list gives it. */
async function devices(ctx: CommandContext, client: Client): Promise<Listed[]> {
  const listed = await viaHub(ctx, client, "cloud.devices", {}, "en");
  if (!Array.isArray(listed)) {
    throw new RequestError({ code: "internal", message: "cloud.devices gave no list" });
  }
  return listed as Listed[];
}

/** One device on one line, for a terminal (names shown as data). */
function line(d: Listed): string {
  const seen =
    typeof d.last_seen === "number" ? new Date(d.last_seen).toISOString() : "never connected";
  return [
    quoted(d.name),
    visible(String(d.check_code)),
    d.self ? "this device" : null,
    `last seen ${seen}`,
    d.revoked ? "revoked" : null,
  ]
    .filter((x) => x !== null)
    .join("  ");
}

export const deviceList: Command = {
  name: "device list",
  summary: "list the devices of this device's account",
  usage: "batolin device list",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const client = await operator(ctx, "batolin device list");
    const listed = await devices(ctx, client);
    ctx.emit(listed, () =>
      listed.length === 0 ? "no devices" : listed.map((d) => line(d)).join("\n"),
    );
    return EXIT.ok;
  },
};

/** `device revoke`, its waits replaceable by tests. */
export function deviceRevokeCommand(deps: WaitDeps = {}): Command {
  return {
    name: "device revoke",
    summary: "revoke a device of this account (a lost or stolen one), confirmed by the account",
    usage:
      "batolin device revoke <device name> [--timeout <seconds>] [--passphrase-file <path>]\n" +
      "       batolin device revoke --id=<device id> [--timeout <seconds>] [--passphrase-file <path>]",
    options: {
      id: { type: "string" },
      timeout: { type: "string" },
      "passphrase-file": { type: "string" },
    },
    async run(ctx, { values, positionals }) {
      const id = values["id"];
      if (typeof id === "string" ? positionals.length > 0 : positionals.length !== 1) {
        throw new UsageError("give the device: by its name, or by --id=<device id>");
      }
      if (typeof id === "string" && !DEVICE_ID.test(id)) {
        throw new UsageError("a device id is 43 base64url characters");
      }
      const name = typeof id === "string" ? null : (positionals[0] as string);
      timeoutOf(values, "en");
      const client = await operator(ctx, "batolin device revoke");
      // This device itself: device reset-key revokes it and then replaces its key (4.13).
      const self = (await devices(ctx, client)).find((d) => d.self);
      if (self !== undefined && (id === self.device || name === self.name)) {
        throw new UsageError(
          "that is this device: batolin device reset-key revokes it and then replaces its key",
        );
      }
      const shown = name === null ? (id as string) : quoted(name);
      const pid = await proposeAndWait(
        ctx,
        client,
        {
          command: "batolin device revoke",
          kind: "device.revoke",
          params: name === null ? { device: id } : { device_name: name },
          toConfirm: `To revoke the device ${shown}, confirm at:`,
          language: "en",
          what: `the revocation of ${shown}`,
          unchanged: "the device is not revoked",
          values,
        },
        deps,
      );
      ctx.emit({ state: "confirmed", proposal_id: pid }, () => `the device ${shown} is revoked`);
      return EXIT.ok;
    },
  };
}

export const deviceRevoke: Command = deviceRevokeCommand();
