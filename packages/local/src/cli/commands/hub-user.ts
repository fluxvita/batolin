// `batolin hub user add <name>` and `batolin hub user ls` (4.13, 5.11 "人", decision 0053): the
// administrator adds a person's account to the LAN hub, confirmed here with this device's confirm
// key, and is given the pairing code to hand to them, once; and lists the accounts. Operators only.

import { RequestError } from "../../client.ts";
import { ownHub, shownAddress } from "../../cloud/own-hub.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { LAN_NAME } from "../../hub/lan/account-name.ts";
import type { ListedUser } from "../../hub/lan/pairing.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askInTerminal, confirmHere, inTerminal, lanDevice } from "../confirming.ts";
import { viaHub } from "../hub-connection.ts";
import { visible } from "../picker.ts";
import { type Submitted, showable } from "../proposal-wait.ts";

/** The hub's address as another computer gives it; null when only this one's own is known. */
function addressOf(ctx: CommandContext): string | null {
  const home = prepareHome(resolveHome(ctx.env)).path;
  const { cloud } = theRegistration(home);
  if (cloud.kind !== "present") return null;
  const own = ownHub(home, cloud.file);
  if (own === null) return shownAddress(cloud.file.origin);
  // On the hub's own computer cloud.json has 127.0.0.1, which is nobody else's way to it.
  const { address } = own.file.listen;
  if (address === null || address === "127.0.0.1") return null;
  const host = address.includes(":") ? `[${address}]` : address;
  return shownAddress(`https://${host}:${own.file.port}`);
}

/** What the administrator reads with the code: it is shown this once. */
export function pairCodeText(name: string, code: string, address: string | null): string {
  return [
    `added lan:${name}. This is their pairing code. It is shown only now, works once, and for 24 hours:`,
    "",
    `  ${code}`,
    "",
    `Give it to ${name} yourself, by a way you trust: whoever uses it first is lan:${name}. On their computer:`,
    `  batolin device join --lan ${address ?? "<this hub's address>"} --pair -`,
    "It asks for the code there, so that the code does not stay in the shell's history.",
    "You are told when it is used. Lost, or not used in time: run this command again for a new one.",
  ].join("\n");
}

/** What the administrator reads with a reset code: it is shown this once. */
export function resetCodeText(name: string, code: string): string {
  return [
    `lan:${name}'s confirm keys are void. This is their reset code. It is shown only now, works once, and for an hour:`,
    "",
    `  ${code}`,
    "",
    `Give it to ${name} yourself, by a way you trust. On one of their computers:`,
    "  batolin device confirm-key reset --code -",
    "It asks for the code there, so that the code does not stay in the shell's history.",
    "You are told when it is used. Lost, or not used in time: run this command again for a new one.",
  ].join("\n");
}

/**
 * A proposal of the administrator's whose confirmation gives a code, here at once: the code, or the
 * exit code when there is none (left pending, rejected, failed), said already.
 */
async function codeConfirmed(
  ctx: CommandContext,
  o: {
    command: string;
    kind: "user.add" | "user.reset";
    /** The answer's field with the code. */
    field: string;
    name: string;
    passphraseFile: unknown;
    /** Confirmed, its answer lost with the connection: the code with it. */
    lost: string;
  },
): Promise<string | number> {
  const passphraseFile = typeof o.passphraseFile === "string" ? o.passphraseFile : undefined;
  // The code is shown to who confirms: not in a terminal, the passphrase file says who that is.
  if (!inTerminal(ctx) && passphraseFile === undefined) {
    throw new UsageError(
      "not in a terminal: the code is shown to who confirms, so give --passphrase-file",
    );
  }
  const client = await ctx.connect();
  const submitted = (await viaHub(ctx, client, "cloud.propose", {
    kind: o.kind,
    params: { name: o.name },
  })) as Submitted;
  if (!showable(submitted)) {
    throw new RequestError({ code: "internal", message: "cloud.propose gave no proposal id" });
  }
  let code: unknown;
  const done = await confirmHere(ctx, {
    command: o.command,
    submitted,
    kind: o.kind,
    passphraseFile,
    ask: inTerminal(ctx) ? (q) => askInTerminal(ctx, q) : null,
    onAnswer: (answer) => {
      code = answer[o.field];
    },
  });
  const id = submitted.proposal_id;
  if (done === "confirmed" && typeof code === "string") return visible(code);
  if (done === "leave") {
    ctx.emit({ state: "submitted", proposal_id: id }, () => `submitted: ${id}`);
    return EXIT.ok;
  }
  // A new one is one command.
  if (done === "confirmed" || done === "sent") {
    throw new RequestError({ code: "internal", message: o.lost });
  }
  ctx.emit({ state: done, proposal_id: id }, () => `the account ${o.name}: ${done}`);
  return EXIT.error;
}

/** `name`, when it can be an account's; else a usage error. */
function accountName(name: string): string {
  if (LAN_NAME.test(name)) return name;
  throw new UsageError(
    'an account\'s name is 1 to 32 of a-z, 0-9, ".", "_", "-", a letter or digit first',
  );
}

/** `batolin hub user reset <name>` without --local (5.11 "忘了口令"): a reset code for a person. */
export async function resetByAdministrator(
  ctx: CommandContext,
  given: string,
  passphraseFile: unknown,
): Promise<number> {
  const name = accountName(given);
  const code = await codeConfirmed(ctx, {
    ...{ command: "batolin hub user reset", kind: "user.reset", field: "reset_code" },
    ...{ name, passphraseFile },
    lost: `the account may have been reset, but its code did not arrive: batolin hub user reset ${name} gives a new one`,
  });
  if (typeof code === "number") return code;
  ctx.emit({ state: "reset", account: `lan:${name}`, reset_code: code }, () =>
    resetCodeText(name, code),
  );
  return EXIT.ok;
}

export const hubUserAdd: Command = {
  name: "hub user add",
  summary: "add a person's account to the LAN hub, and get the pairing code for their first device",
  usage: "batolin hub user add <name> [--passphrase-file <path>]",
  options: { "passphrase-file": { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes the account's name");
    const name = accountName(positionals[0] as string);
    const pair_code = await codeConfirmed(ctx, {
      ...{ command: "batolin hub user add", kind: "user.add", field: "pair_code" },
      ...{ name, passphraseFile: values["passphrase-file"] },
      lost: `the account may have been added, but its pairing code did not arrive: batolin hub user add ${name} gives a new one`,
    });
    if (typeof pair_code === "number") return pair_code;
    const address = addressOf(ctx);
    ctx.emit({ state: "added", account: `lan:${name}`, pair_code, address }, () =>
      pairCodeText(name, pair_code, address),
    );
    return EXIT.ok;
  },
};

export const hubUserLs: Command = {
  name: "hub user ls",
  summary: "list the LAN hub's accounts (its administrator)",
  usage: "batolin hub user ls",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const d = await lanDevice(ctx, "batolin hub user ls", false);
    const users = (await d.control("user.list")) as unknown as ListedUser[];
    ctx.emit(users, () =>
      users
        .map((u) =>
          [
            `lan:${visible(u.name)}`,
            u.admin ? "administrator" : null,
            `${u.devices} ${u.devices === 1 ? "device" : "devices"}`,
            u.pairing_until === null
              ? null
              : `pairing code not used yet, until ${new Date(u.pairing_until).toISOString()}`,
          ]
            .filter((x) => x !== null)
            .join("  "),
        )
        .join("\n"),
    );
    return EXIT.ok;
  },
};
