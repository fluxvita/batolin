// `batolin hub rekey` (4.13, 5.11, decision 0052): the hub takes a new certificate where it is,
// when its backup, or the backup's passphrase, may be in other hands. The hub.rekey proposal is
// submitted and confirmed here by the administrator (confirming.ts); then this waits for the hub to
// be back and says which devices are not yet: those still go by the old key.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Client, RequestError } from "../../client.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { hubDir } from "../../hub/lan/control.ts";
import { readHubFile } from "../../hub/lan/hub-data.ts";
import { certificateCode } from "../../hub/lan/join-check-code.ts";
import { quoted } from "../../names.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askInTerminal, type Choice, confirmHere, inTerminal } from "../confirming.ts";
import { viaHub } from "../hub-connection.ts";
import { endingOn, endingSaid } from "../invitations-end.ts";
import { type Submitted, showable } from "../proposal-wait.ts";
import { note } from "../window-lines.ts";
import { inARow, type Language } from "../words/catalogue.ts";
import { rekeyWords } from "../words/hub-rekey.ts";
import { operator } from "./account.ts";

export const hubRekeyHooks = {
  ask: null as ((question: string) => Promise<Choice>) | null,
  /** How long the hub, then its devices, are waited for. */
  hubMs: 30_000,
  devicesMs: 15_000,
};

export const hubRekey: Command = {
  name: "hub rekey",
  chinese: true,
  summary: "give the LAN hub a new certificate (its backup may be in other hands)",
  usage: "batolin hub rekey [--passphrase-file <path>]",
  options: { "passphrase-file": { type: "string" } },
  async run(ctx, { values, positionals }) {
    // What is asked and refused goes to the terminal by standard error, the result by the other.
    const [language, outLanguage] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const [say, out] = [rekeyWords(language), rekeyWords(outLanguage)];
    if (positionals.length > 0) throw new UsageError(say("no_arguments"));
    const home = prepareHome(resolveHome(ctx.env)).path;
    const client = await operator(ctx, "batolin hub rekey");
    const before = await seen(ctx, client, home, language);
    const had = pinned(home);
    const submitted = (await viaHub(
      ctx,
      client,
      "cloud.propose",
      {
        kind: "hub.rekey",
        params: {},
      },
      language,
    )) as Submitted;
    if (!showable(submitted)) {
      throw new RequestError({ code: "internal", message: say("not_shown") });
    }
    const id = submitted.proposal_id;
    const ending = await endingOn((operation) =>
      viaHub(ctx, client, "cloud.control", { operation }, language),
    );
    for (const line of endingSaid(ending, language)) await note(ctx, line);
    const file = values["passphrase-file"];
    const done = await confirmHere(ctx, {
      command: "batolin hub rekey",
      language,
      submitted,
      kind: "hub.rekey",
      passphraseFile: typeof file === "string" ? file : undefined,
      ask: hubRekeyHooks.ask ?? (inTerminal(ctx) ? (q) => askInTerminal(ctx, q, language) : null),
    });
    if (done === "rejected" || done === "failed") {
      ctx.emit({ state: done, proposal_id: id }, () => out(done, { id }));
      return EXIT.error;
    }
    if (done !== "confirmed") {
      ctx.emit({ state: "submitted", proposal_id: id }, () => out("submitted", { id }));
      return EXIT.ok;
    }
    const back = await within(hubRekeyHooks.hubMs, async () => {
      if ((pinned(home)?.epoch ?? 0) <= (had?.epoch ?? 0)) return false;
      const s = (await client.request("local.status")) as { cloud?: { state?: string } };
      return s.cloud?.state === "connected";
    });
    if (!back) {
      throw new RequestError({
        code: "internal",
        message: say("not_connected"),
      });
    }
    let off: Seen[] = [];
    await within(hubRekeyHooks.devicesMs, async () => {
      const now = await seen(ctx, client, home, language).catch(() => null);
      if (now === null) return false;
      off = now.filter((d) => before.find((b) => b.id === d.id)?.last_seen === d.last_seen);
      return off.length === 0;
    });
    const file2 = pinned(home) as { epoch: number; fingerprint: string };
    const code = certificateCode(file2.fingerprint);
    ctx.emit(
      {
        ...{ state: "rekeyed", epoch: file2.epoch, fingerprint: file2.fingerprint, code },
        not_back_yet: off.map(({ id, name }) => ({ id, name })),
        invitations_ended: ending,
      },
      () =>
        [
          out("done", { epoch: String(file2.epoch), code }),
          ...endingSaid(ending, outLanguage),
          ...(off.length === 0
            ? []
            : [
                out("not_back", {
                  names: inARow(
                    off.map((d) => quoted(d.name)),
                    outLanguage,
                  ),
                }),
                out("led_away"),
              ]),
          out("backup_again"),
        ].join("\n"),
    );
    return EXIT.ok;
  },
};

interface Seen {
  id: string;
  name: string;
  last_seen: number | null;
}

/** The hub this device pins: its epoch and certificate. */
function pinned(home: string): { epoch: number; fingerprint: string } | null {
  const c = theRegistration(home).cloud;
  if (c.kind !== "present") return null;
  return { epoch: c.file.epoch ?? 0, fingerprint: c.file.fingerprint ?? "" };
}

/**
 * The hub's devices and when each last began a connection: every account's on the hub's own
 * computer; this account's elsewhere, which is all the hub tells.
 */
async function seen(
  ctx: CommandContext,
  client: Client,
  home: string,
  language: Language,
): Promise<Seen[]> {
  const { cloud } = theRegistration(home);
  const dir = hubDir(home);
  if (
    cloud.kind === "present" &&
    readHubFile(dir)?.network_id === cloud.file.network_id &&
    new URL(cloud.file.origin).hostname === "127.0.0.1"
  ) {
    const db = new DatabaseSync(join(dir, "control.db"), {
      readOnly: true,
      timeout: BUSY_TIMEOUT_MS,
    });
    try {
      return db
        .prepare(
          "SELECT id, name, last_seen FROM devices WHERE revoked_at IS NULL ORDER BY name, id",
        )
        .all() as unknown as Seen[];
    } finally {
      db.close();
    }
  }
  const listed = (await viaHub(ctx, client, "cloud.devices", {}, language)) as {
    device: string;
    name: string;
    last_seen: number | null;
    revoked: boolean;
  }[];
  return listed
    .filter((d) => !d.revoked)
    .map((d) => ({ id: d.device, name: d.name, last_seen: d.last_seen }));
}

async function within(ms: number, f: () => Promise<boolean>): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await f().catch(() => false)) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
}
