// `batolin device list` and `batolin device revoke <name> | --id <id>` (4.13; 4.14 cloud.devices;
// 5.10 device.list, device.revoke): the devices of this device's account, and one of them revoked
// (lost, stolen), confirmed by the account on the spot on a LAN hub.

import type { Client } from "../../client.ts";
import { RequestError } from "../../client.ts";
import { quoted } from "../../names.ts";
import { proposeAndWait, timeoutOf } from "../cloud-lines.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { viaHub } from "../hub-connection.ts";
import { localTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import type { WaitDeps } from "../proposal-wait.ts";
import type { Language } from "../words/catalogue.ts";
import { deviceWords } from "../words/devices.ts";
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
async function devices(ctx: CommandContext, client: Client, language: Language): Promise<Listed[]> {
  const listed = await viaHub(ctx, client, "cloud.devices", {}, language);
  if (!Array.isArray(listed)) {
    throw new RequestError({ code: "internal", message: deviceWords(language)("no_list") });
  }
  return listed as Listed[];
}

/** One device on one line, for a terminal (names shown as data). */
function line(d: Listed, say: ReturnType<typeof deviceWords>): string {
  return [
    quoted(d.name),
    visible(String(d.check_code)),
    d.self ? say("this_one") : null,
    typeof d.last_seen === "number"
      ? say("last_seen", { time: localTime(d.last_seen) })
      : say("never"),
    d.revoked ? say("revoked") : null,
  ]
    .filter((x) => x !== null)
    .join("  ");
}

export const deviceList: Command = {
  name: "device list",
  summary: "list the devices of this device's account",
  usage: "batolin device list",
  chinese: true,
  async run(ctx, { positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const result = deviceWords(out);
    if (positionals.length > 0) throw new UsageError(deviceWords(language)("no_arguments"));
    const client = await operator(ctx, "batolin device list");
    const listed = await devices(ctx, client, language);
    ctx.emit(listed, () =>
      listed.length === 0 ? result("none") : listed.map((d) => line(d, result)).join("\n"),
    );
    return EXIT.ok;
  },
};

/** The hub's "no such device" in the person's language, by the word for it; anything else as it is. */
function noSuch(err: unknown, language: Language): unknown {
  const why = err instanceof RequestError ? err.details["why"] : undefined;
  if (why !== "no_such" && why !== "no_such_admin") return err;
  return new RequestError({ code: "not_found", message: deviceWords(language)(why) });
}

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
    chinese: true,
    async run(ctx, { values, positionals }) {
      const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
      const say = deviceWords(language);
      const id = values["id"];
      if (typeof id === "string" ? positionals.length > 0 : positionals.length !== 1) {
        throw new UsageError(say("which"));
      }
      if (typeof id === "string" && !DEVICE_ID.test(id)) {
        throw new UsageError(say("id_form"));
      }
      const name = typeof id === "string" ? null : (positionals[0] as string);
      timeoutOf(values, language);
      const client = await operator(ctx, "batolin device revoke");
      // This device itself: device reset-key revokes it and then replaces its key (4.13).
      const self = (await devices(ctx, client, language)).find((d) => d.self);
      if (self !== undefined && (id === self.device || name === self.name)) {
        throw new UsageError(say("itself"));
      }
      const shown = name === null ? (id as string) : quoted(name);
      const pid = await proposeAndWait(
        ctx,
        client,
        {
          command: "batolin device revoke",
          kind: "device.revoke",
          params: name === null ? { device: id } : { device_name: name },
          toConfirm: say("to_confirm", { device: shown }),
          language,
          what: say("revocation", { device: shown }),
          unchanged: say("unchanged"),
          values,
        },
        deps,
      ).catch((err) => {
        throw noSuch(err, language);
      });
      ctx.emit({ state: "confirmed", proposal_id: pid }, () =>
        deviceWords(out)("done", { device: shown }),
      );
      return EXIT.ok;
    },
  };
}

export const deviceRevoke: Command = deviceRevokeCommand();
