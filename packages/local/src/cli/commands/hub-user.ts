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
import type { Language } from "../words/catalogue.ts";
import { confirmWords } from "../words/confirm.ts";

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
export function pairCodeText(
  name: string,
  code: string,
  address: string | null,
  language: Language,
): string {
  const say = confirmWords(language);
  const account = `lan:${name}`;
  return [
    say("code_added", { account }),
    "",
    `  ${code}`,
    "",
    say("code_give", { name, account }),
    `  batolin device join --lan ${address ?? say("code_address")} --pair -`,
    say("code_asks"),
    say("code_told", { name }),
  ].join("\n");
}

export const hubUserAdd: Command = {
  name: "hub user add",
  summary: "add a person's account to the LAN hub, and get the pairing code for their first device",
  usage: "batolin hub user add <name> [--passphrase-file <path>]",
  options: { "passphrase-file": { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes the account's name");
    const name = positionals[0] as string;
    if (!LAN_NAME.test(name)) {
      throw new UsageError(
        'an account\'s name is 1 to 32 of a-z, 0-9, ".", "_", "-", a letter or digit first',
      );
    }
    const file = values["passphrase-file"];
    const passphraseFile = typeof file === "string" ? file : undefined;
    // The code is shown to who confirms: not in a terminal, the passphrase file says who that is.
    if (!inTerminal(ctx) && passphraseFile === undefined) {
      throw new UsageError(
        "not in a terminal: the code is shown to who confirms, so give --passphrase-file",
      );
    }
    const client = await ctx.connect();
    const submitted = (await viaHub(
      ctx,
      client,
      "cloud.propose",
      {
        kind: "user.add",
        params: { name },
      },
      "en",
    )) as Submitted;
    if (!showable(submitted)) {
      throw new RequestError({ code: "internal", message: "cloud.propose gave no proposal id" });
    }
    let code: unknown;
    const done = await confirmHere(ctx, {
      command: "batolin hub user add",
      submitted,
      kind: "user.add",
      passphraseFile,
      language: "en",
      ask: inTerminal(ctx) ? (q) => askInTerminal(ctx, q, "en") : null,
      onAnswer: (answer) => {
        code = answer["pair_code"];
      },
    });
    const id = submitted.proposal_id;
    if (done === "confirmed" && typeof code === "string") {
      const pair_code = visible(code);
      ctx.emit({ state: "added", account: `lan:${name}`, pair_code, address: addressOf(ctx) }, () =>
        pairCodeText(name, pair_code, addressOf(ctx), "en"),
      );
      return EXIT.ok;
    }
    if (done === "leave") {
      ctx.emit({ state: "submitted", proposal_id: id }, () => `submitted: ${id}`);
      return EXIT.ok;
    }
    // Confirmed, its answer lost with the connection: the code with it. A new one is one command.
    if (done === "confirmed" || done === "sent") {
      throw new RequestError({
        code: "internal",
        message: `the account may have been added, but its pairing code did not arrive: batolin hub user add ${name} gives a new one`,
      });
    }
    ctx.emit({ state: done, proposal_id: id }, () => `the account ${name}: ${done}`);
    return EXIT.error;
  },
};

export const hubUserLs: Command = {
  name: "hub user ls",
  summary: "list the LAN hub's accounts (its administrator)",
  usage: "batolin hub user ls",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const d = await lanDevice(ctx, "batolin hub user ls", "en", false);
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
