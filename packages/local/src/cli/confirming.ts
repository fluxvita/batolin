// What `batolin confirm` and `batolin device approve` share (5.11 "人在场"): this device on a LAN
// hub with a confirm key, operators only; a proposal fetched and checked to be the one asked for;
// and the decision itself: the content's SHA-256 computed here (JCS) from what was shown, the
// passphrase asked, the confirm key unlocked, the hub's challenge signed and the signature sent,
// all through cloud.control. The local process never sees the passphrase or the key. A challenge
// given on a connection that changed since is refused (bad_request): a new one is asked once.

import { createHash, type KeyObject } from "node:crypto";
import { RequestError } from "../client.ts";
import { readCloudFile } from "../cloud/cloud-file.ts";
import {
  ConfirmKeyError,
  type ConfirmKind,
  readConfirmKey,
  signConfirmation,
  unlockConfirmKey,
} from "../confirm-key.ts";
import { prepareHome, resolveHome } from "../home.ts";
import { canonicalize } from "../hub/proposals/jcs.ts";
import type { CommandContext } from "./command.ts";
import { confirmSummary } from "./confirm-page.ts";
import { askPassphrase } from "./passphrase.ts";
import { visible } from "./picker.ts";
import { isSession } from "./setup-run.ts";

/** An operation forwarded to the hub through cloud.control; its result. */
export type Control = (
  op: string,
  params?: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

export interface LanDevice {
  home: string;
  networkId: string;
  control: Control;
}

/**
 * This device as `command` needs it: an operator's, joined to a LAN hub, with a confirm key; and
 * cloud.control to its hub. Throws RequestError (not_allowed for a session, not_found otherwise).
 */
export async function lanDevice(
  ctx: CommandContext,
  command: string,
  needsKey = true,
): Promise<LanDevice> {
  if (await isSession(ctx, null)) {
    throw new RequestError({
      code: "not_allowed",
      message: `${command} is for operators: run it in a terminal not started from a session`,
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
  if (needsKey && readConfirmKey(home) === null) {
    throw new RequestError({
      code: "not_found",
      message:
        "this device has no confirm key: it is made when the device joins a LAN hub (batolin device join --lan)",
    });
  }
  const client = await ctx.connect();
  const control: Control = async (op, params = {}) =>
    (await client.request(
      "cloud.control",
      { operation: op, params },
      { signal: ctx.signal },
    )) as Record<string, unknown>;
  return { home, networkId: cloud.file.network_id, control };
}

/**
 * The content of pending proposal `id` as the hub gives it (proposal.show), checked to be that
 * proposal's (and of `kind` when given). Throws RequestError: nothing sent then.
 */
export async function pendingContent(
  control: Control,
  id: string,
  verb: string,
  kind?: string,
): Promise<Record<string, unknown>> {
  const shown = await control("proposal.show", { proposal_id: id });
  const content = shown["content"] as Record<string, unknown> | undefined;
  if (typeof content !== "object" || content === null) {
    throw new RequestError({ code: "internal", message: "the hub's proposal has no content" });
  }
  // The content signed must be the proposal asked for: another one's is refused, nothing sent.
  if (content["proposal_id"] !== id || (kind !== undefined && content["kind"] !== kind)) {
    throw new RequestError({
      code: "internal",
      message: `the hub gave another proposal's content than ${visible(id)}'s: nothing sent`,
    });
  }
  if (shown["state"] !== "pending") {
    throw new RequestError({
      code: "not_found",
      message: `proposal ${visible(id)} is ${visible(String(shown["state"]))}: nothing to ${verb}`,
    });
  }
  return content;
}

/**
 * Confirms or rejects proposal `id` whose `content` was just shown: the passphrase asked (or
 * read from `passphraseFile`), the key unlocked, the challenge signed and answered. The hub's
 * answer, or null when the person gave up (nothing sent).
 */
export async function decide(
  ctx: CommandContext,
  d: LanDevice,
  o: {
    id: string;
    content: Record<string, unknown>;
    kind: ConfirmKind;
    passphraseFile: string | undefined;
    /** Tests only: the passphrase, in place of asking it. */
    passphrase?: () => Promise<string | null>;
  },
): Promise<Record<string, unknown> | null> {
  // Hashed here, from what is shown: never the hub's hash (5.11).
  const hash = createHash("sha256").update(canonicalize(o.content)).digest();
  // Said again right before the passphrase: a long page cannot push it off the screen.
  ctx.stderr.write(`To ${o.kind}: ${confirmSummary(o.content)}\n`);
  const passphrase = o.passphrase
    ? await o.passphrase()
    : await askPassphrase(ctx, {
        prompt: `Passphrase of this device's confirm key, to ${o.kind} it`,
        file: o.passphraseFile,
        option: "--passphrase-file",
      });
  if (passphrase === null) return null;
  let key: KeyObject;
  try {
    const file = readConfirmKey(d.home);
    if (file === null) throw new ConfirmKeyError("this device's confirm key is gone");
    key = unlockConfirmKey(file, passphrase);
  } catch (e) {
    if (e instanceof ConfirmKeyError) {
      throw new RequestError({ code: "bad_request", message: `${e.message}: nothing sent` });
    }
    throw e;
  }
  for (let attempt = 0; ; attempt++) {
    const { nonce } = (await d.control("proposal.challenge", { proposal_id: o.id })) as {
      nonce: string;
    };
    let signature: string;
    try {
      signature = signConfirmation(key, o.kind, d.networkId, hash, nonce);
    } catch (e) {
      if (!(e instanceof ConfirmKeyError)) throw e;
      throw new RequestError({
        code: "bad_request",
        message: `cannot sign: ${e.message} (cloud.json's network_id, or the hub's nonce): nothing sent`,
      });
    }
    try {
      return await d.control(`proposal.${o.kind}`, { proposal_id: o.id, nonce, signature });
    } catch (e) {
      // The connection to the hub changed since the challenge: a new one, once.
      if (attempt === 0 && e instanceof RequestError && e.code === "bad_request") continue;
      throw e;
    }
  }
}
