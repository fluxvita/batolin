// A person's first device joining a LAN hub by a pairing code (5.11 "配对码", decision 0053):
// `batolin device join --lan <address> --pair <code>`. The hub is known by the certificate's whole
// fingerprint in the code, before anything is asked of the person or handed over; then the code's
// secret goes to it, over a connection held to that certificate, with the device's key and its
// confirm key, and the device is the account's. Nobody compares anything here: the code did it.

import type { RequestError } from "../client.ts";
import type { PublicJwk } from "../confirm-key.ts";
import { deviceKey } from "../device-key.ts";
import { isNetworkId } from "../hub/lan/network-id.ts";
import { PAIR_CODE_GRANT } from "../hub/lan/pair-grant.ts";
import type { SecretCode } from "../hub/lan/secret-code.ts";
import { cloudAddress } from "./address.ts";
import { type CloudFile, certificateFingerprint, writeCloudFile } from "./cloud-file.ts";
import { publicJwk } from "./jws.ts";
import { LanJoinError } from "./lan-join.ts";
import { observeHub, type Pin, pinnedFetch } from "./pinned.ts";
import { type OAuthReply, TokenClient, tokenFrom } from "./token-client.ts";

const ACCOUNT = /^lan:[a-z0-9][a-z0-9._-]{0,31}$/;

/**
 * The hub at `origin`, looked at on one connection on which nothing is sent: its certificate, when
 * it is the one the code names. Else LanJoinError: nothing was handed over.
 */
export async function hubOfCode(
  origin: string,
  code: SecretCode,
  signal: AbortSignal,
): Promise<Pin> {
  let seen: Awaited<ReturnType<typeof observeHub>>;
  try {
    seen = await observeHub(cloudAddress(origin).origin, signal);
  } catch (err) {
    throw new LanJoinError({
      code: "unavailable",
      message: `cannot reach a hub at ${origin} (${(err as Error).message}): nothing was sent`,
    });
  }
  seen.close();
  const fingerprint = certificateFingerprint(seen.certificate);
  if (fingerprint !== code.fingerprint) {
    throw new LanJoinError({
      code: "bad_credential",
      message: `the hub at ${origin} is not the one this pairing code was made on: nothing was sent. Check the address; if the hub was moved to another computer since, ask its administrator for a new code`,
    });
  }
  return { certificate: seen.certificate.toString("base64url"), fingerprint };
}

/** The device joined with `code` to the hub `pin` is of: cloud.json written; its account. */
export async function joinByCode(o: {
  /** The registration's directory (registrations.ts newRegistrationDir). */
  dir: string;
  origin: string;
  name: string;
  confirmJwk: PublicJwk;
  code: SecretCode;
  pin: Pin;
  signal: AbortSignal;
  /** The hub has the confirm key from here on: it stays, whatever fails after. */
  onRegistered: () => void;
  now?: () => number;
}): Promise<{ file: CloudFile; account: string }> {
  const address = cloudAddress(o.origin);
  const now = o.now ?? Date.now;
  const key = deviceKey(o.dir);
  const client = new TokenClient({
    key,
    address,
    fetch: pinnedFetch(o.pin),
    now,
    signal: o.signal,
  });
  const sent = now();
  const reply = await client.post(`${address.origin}/oauth/token`, {
    grant_type: PAIR_CODE_GRANT,
    pair_key: o.code.secret,
    device_jwk: JSON.stringify(publicJwk(key.jwk)),
    confirm_jwk: JSON.stringify(o.confirmJwk),
    device_name: o.name,
  });
  if (reply.kind !== "ok") throw refused(reply);
  o.onRegistered();
  const token = tokenFrom(reply.body, key, sent);
  const { account, network_id: networkId, epoch, fingerprint } = reply.body;
  if (
    typeof token === "string" ||
    typeof account !== "string" ||
    !ACCOUNT.test(account) ||
    !isNetworkId(networkId) ||
    typeof epoch !== "number" ||
    !Number.isSafeInteger(epoch) ||
    epoch < 1 ||
    fingerprint !== o.pin.fingerprint
  ) {
    throw new LanJoinError(
      {
        code: "internal",
        message:
          "the hub registered this device, but its reply is not one this batolin reads: run the same command again, or tell the administrator",
      },
      true,
    );
  }
  const file: CloudFile = {
    origin: address.origin,
    device_id: token.deviceId,
    device_name: o.name,
    mode: "lan",
    certificate: o.pin.certificate,
    fingerprint: o.pin.fingerprint,
    network_id: networkId,
    epoch,
  };
  writeCloudFile(o.dir, file);
  return { file, account };
}

/** Why the hub did not take the code, in words for who came with it. */
function refused(reply: Exclude<OAuthReply, { kind: "ok" }>): RequestError {
  if (reply.kind !== "error") {
    return new LanJoinError({
      code: "unavailable",
      message: `the hub did not answer (${reply.reason}): run the same command again`,
    });
  }
  // Whoever has the code first is the account (0053): the one it was meant for is to say so.
  if (reply.batolinError === "pair_code_used") {
    return new LanJoinError({
      code: "not_allowed",
      message:
        "SOMEBODY HAS JOINED WITH THIS PAIRING CODE ALREADY. If that was not you on another computer, tell the hub's administrator at once: whoever used it has your account",
    });
  }
  if (reply.batolinError === "pair_code_expired") {
    return new LanJoinError({
      code: "not_allowed",
      message:
        "this pairing code is no longer valid (it lasts 24 hours, and a newer one replaces it): ask the hub's administrator for a new one",
    });
  }
  return new LanJoinError({
    code: "not_allowed",
    message: `the hub did not take the pairing code (${reply.batolinError ?? reply.error})`,
  });
}
