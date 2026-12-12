// `batolin confirm [<proposal_id>] [--reject] [--passphrase-file <path>]` (4.13, 5.11 "人在场"):
// confirms (or rejects) a proposal on a LAN hub with this device's confirm key. The proposal is
// fetched and shown, its content's SHA-256 computed here (JCS) from what is shown, the passphrase
// asked, the key unlocked, and the hub's challenge signed; the local process forwards the
// operations (cloud.control) and never sees the passphrase or the key. Without a proposal id,
// the ones this device's account may confirm now are listed to choose from. Operators only.
//
// A challenge is bound to the local process's connection to the hub: one that changed between
// the challenge and the answer is refused (bad_request), and a new challenge is asked once.

import { createHash, type KeyObject } from "node:crypto";
import { type Client, RequestError } from "../../client.ts";
import { readCloudFile } from "../../cloud/cloud-file.ts";
import {
  ConfirmKeyError,
  type ConfirmKind,
  readConfirmKey,
  signConfirmation,
  unlockConfirmKey,
} from "../../confirm-key.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { canonicalize } from "../../hub/proposals/jcs.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { confirmPage, confirmSummary } from "../confirm-page.ts";
import { askPassphrase } from "../passphrase.ts";
import { chooseOne, type Terminal, visible } from "../picker.ts";
import { isSession } from "../setup-run.ts";

/** A proposal id as the hub makes them. */
const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;

interface Listed {
  proposal_id: string;
  kind: string;
  created: unknown;
  expires_at: unknown;
}

/** A time the hub gives (Unix milliseconds, 5.11), for a person. */
function shownTime(t: unknown): string {
  return typeof t === "number" && Number.isFinite(t) ? new Date(t).toISOString() : "?";
}

const tty = (ctx: CommandContext) =>
  (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
  (ctx.stdout as { isTTY?: boolean }).isTTY === true;

export const confirm: Command = {
  name: "confirm",
  summary: "confirm or reject a proposal with this device's confirm key (LAN hub)",
  usage: "batolin confirm [--reject] [--passphrase-file <path>] [--] [<proposal_id>]",
  options: {
    reject: { type: "boolean" },
    "passphrase-file": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 1) throw new UsageError("takes at most one proposal id");
    const given = positionals[0];
    if (given !== undefined && !PROPOSAL_ID.test(given)) {
      throw new UsageError("a proposal id is 22 base64url characters");
    }
    const kind: ConfirmKind = values["reject"] === true ? "reject" : "confirm";
    if (await isSession(ctx, null)) {
      throw new RequestError({
        code: "not_allowed",
        message:
          "batolin confirm is for operators: run it in a terminal not started from a session",
      });
    }
    const home = prepareHome(resolveHome(ctx.env)).path;
    const cloud = readCloudFile(home);
    if (cloud.kind !== "present" || cloud.file.mode !== "lan" || !cloud.file.network_id) {
      throw new RequestError({
        code: "not_found",
        message:
          "this device has not joined a LAN hub: proposals are confirmed with a confirm key on a LAN hub only (on a public deployment, on its web page)",
      });
    }
    const networkId = cloud.file.network_id;
    if (readConfirmKey(home) === null) {
      throw new RequestError({
        code: "not_found",
        message:
          "this device has no confirm key: it is made when the device joins a LAN hub (batolin device join --lan)",
      });
    }
    const client = await ctx.connect();
    const control = async (op: string, params: Record<string, unknown> = {}) =>
      (await client.request(
        "cloud.control",
        { operation: op, params },
        { signal: ctx.signal },
      )) as Record<string, unknown>;
    const id = given ?? (await choose(ctx, client, control));
    if (id === null) return EXIT.ok;
    const decided = await decideOnHub(ctx, {
      home,
      networkId,
      control,
      id,
      kind,
      passphraseFile:
        typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined,
    });
    if (decided === null) return EXIT.ok;
    const state = String(decided["state"]);
    const reason = decided["reason"];
    ctx.emit({ proposal_id: id, state, ...(reason === undefined ? {} : { reason }) }, () =>
      state === "failed"
        ? `proposal ${id}: failed (${visible(String(reason))})`
        : `proposal ${id}: ${visible(state)}`,
    );
    return state === "confirmed" || state === "rejected" ? EXIT.ok : EXIT.error;
  },
};

function fail(): never {
  throw new ConfirmKeyError("this device's confirm key is gone");
}

/** The proposal to decide: chosen from proposal.list in a terminal; null when given up. */
async function choose(
  ctx: CommandContext,
  _client: Client,
  control: (op: string) => Promise<Record<string, unknown>>,
): Promise<string | null> {
  const listed = (await control("proposal.list")) as unknown as Listed[];
  if (!Array.isArray(listed) || listed.length === 0) {
    ctx.emit({ proposals: [] }, () => "nothing to confirm");
    return null;
  }
  const line = (p: Listed) =>
    `${visible(String(p.proposal_id))}  ${visible(String(p.kind))}  expires ${shownTime(p.expires_at)}`;
  if (!tty(ctx)) {
    throw new UsageError(
      `not in a terminal: give the proposal id (batolin confirm -- <proposal_id>); waiting:\n${listed.map(line).join("\n")}`,
    );
  }
  const term: Terminal = {
    input: ctx.stdin as Terminal["input"],
    output: ctx.stdout,
    signal: ctx.signal,
  };
  const picked = await chooseOne(term, "Proposal to decide:", listed.map(line));
  if (typeof picked !== "number") return null;
  const id = listed[picked]?.proposal_id;
  if (typeof id !== "string" || !PROPOSAL_ID.test(id)) {
    throw new RequestError({
      code: "internal",
      message: "the hub listed a proposal id that is not one",
    });
  }
  return id;
}

/**
 * Decides proposal `id` on the hub with this device's confirm key (5.11): fetched and shown,
 * hashed here from what is shown, the passphrase asked, the challenge signed. `expect` may refuse
 * the content before the passphrase is asked (what it says is the reason; nothing sent). The
 * hub's answer; null when the person gave up at the passphrase.
 */
export async function decideOnHub(
  ctx: CommandContext,
  o: {
    home: string;
    networkId: string;
    control: (op: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
    id: string;
    kind: ConfirmKind;
    passphraseFile: string | undefined;
    expect?: (content: Record<string, unknown>) => string | null;
  },
): Promise<Record<string, unknown> | null> {
  const { home, networkId, control, id, kind } = o;
  const shown = await control("proposal.show", { proposal_id: id });
  const content = shown["content"] as Record<string, unknown> | undefined;
  if (typeof content !== "object" || content === null) {
    throw new RequestError({ code: "internal", message: "the hub's proposal has no content" });
  }
  // The content signed must be the proposal asked for: another one's is refused, nothing sent.
  if (content["proposal_id"] !== id) {
    throw new RequestError({
      code: "internal",
      message: `the hub gave another proposal's content than ${id}'s: nothing sent`,
    });
  }
  const refused = o.expect?.(content) ?? null;
  if (refused !== null) {
    throw new RequestError({ code: "not_allowed", message: `${refused}: nothing sent` });
  }
  if (shown["state"] !== "pending") {
    throw new RequestError({
      code: "not_found",
      message: `proposal ${id} is ${visible(String(shown["state"]))}: nothing to ${kind}`,
    });
  }
  // Shown before the passphrase: what is typed for is what is on the screen.
  ctx.stderr.write(`${confirmPage(content).join("\n")}\n`);
  // Hashed here, from what is shown: never the hub's hash (5.11).
  const hash = createHash("sha256").update(canonicalize(content)).digest();
  // Said again right before the passphrase: a long page cannot push it off the screen.
  ctx.stderr.write(`To ${kind}: ${confirmSummary(content)}\n`);
  const passphrase = await askPassphrase(ctx, {
    prompt: `Passphrase of this device's confirm key, to ${kind} it`,
    file: o.passphraseFile,
    option: "--passphrase-file",
  });
  if (passphrase === null) {
    ctx.stderr.write("batolin: nothing sent\n");
    return null;
  }
  let key: KeyObject;
  try {
    key = unlockConfirmKey(readConfirmKey(home) ?? fail(), passphrase);
  } catch (e) {
    if (e instanceof ConfirmKeyError) {
      throw new RequestError({ code: "bad_request", message: `${e.message}: nothing sent` });
    }
    throw e;
  }
  let decided: Record<string, unknown> | null = null;
  for (let attempt = 0; decided === null; attempt++) {
    const { nonce } = (await control("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    let signature: string;
    try {
      signature = signConfirmation(key, kind, networkId, hash, nonce);
    } catch (e) {
      if (!(e instanceof ConfirmKeyError)) throw e;
      throw new RequestError({
        code: "bad_request",
        message: `cannot sign: ${e.message} (cloud.json's network_id, or the hub's nonce): nothing sent`,
      });
    }
    try {
      decided = await control(`proposal.${kind}`, { proposal_id: id, nonce, signature });
    } catch (e) {
      // The connection to the hub changed since the challenge: a new one, once.
      if (attempt === 0 && e instanceof RequestError && e.code === "bad_request") continue;
      throw e;
    }
  }
  return decided;
}
