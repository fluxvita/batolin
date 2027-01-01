// `batolin device reset-key`'s part on the data directory (5.10, 4.15): the old device revoked
// first, then cloud.json removed, then the key replaced. Revoking goes through the cloud (a
// `device.revoke` proposal the person confirms); the caller does that and says how it went.
//
// The order is what makes a crash safe to run again. Removed before the key is replaced,
// cloud.json is never left naming another key: a crash between the two leaves the old key and
// no cloud.json, and the next run only replaces the key. The other way round, a crash would leave
// cloud.json for a key that is gone, which `batolin device join` refuses and no proposal signed
// with the new key could revoke.

import { RequestError } from "../client.ts";
import { retireConfirmKey } from "../confirm-key.ts";
import { forgetNoConfirmKey } from "../confirm-key-none.ts";
import { readDeviceKey, replaceDeviceKey } from "../device-key.ts";
import { forgetJoinAsk } from "./admission-wait.ts";
import { type CloudFile, removeCloudFile } from "./cloud-file.ts";
import { theRegistration } from "./registrations.ts";

/** The cloud connection as local.status gives it (4.14 `cloud`). */
export interface CloudStatus {
  state: string;
  origin: string | null;
  device_id: string | null;
  /** The hub itself says that it has no such device; absent from an earlier batolin. */
  not_known?: boolean;
}

/**
 * How the old device was dealt with: there was none (never joined), the cloud had revoked it
 * already, the person confirmed its revocation, or it was left unrevoked (`--force`).
 */
export type OldDevice = "not_joined" | "revoked_already" | "confirmed" | "forced";

export interface ResetOptions {
  /** The checked data directory. */
  home: string;
  /** local.status's cloud, or null when the local process could not be asked. */
  cloud: CloudStatus | null;
  /**
   * Revokes the device cloud.json names, through the cloud; resolves once that is settled
   * ("confirmed", or "forced" when it goes on without the confirmation). Throws to stop: nothing
   * is changed then.
   */
  revoke: (file: CloudFile) => Promise<"confirmed" | "forced">;
}

export interface Reset {
  /** The new key's thumbprint: the device id it joins with next. The key itself stays out. */
  device_id: string;
  /** The old key's thumbprint, or null when there was none or its file was refused. */
  previous: string | null;
  old: OldDevice;
  /** The cloud the old device was registered with, or null. */
  origin: string | null;
  /** Its cloud.json's mode (cloud, lan), or null when it had none. */
  mode: "cloud" | "lan" | null;
  /**
   * The name the retired confirm key has now (confirm-key.replaced-<time>.json in the data
   * directory), or null when there was none.
   */
  confirm_key_retired: string | null;
}

/**
 * Replaces this device's key, the old device revoked first. Throws RequestError bad_request when
 * cloud.json is there but refused (which device it names cannot be told), or what `revoke`
 * throws; nothing is changed then.
 */
export async function resetKey(o: ResetOptions): Promise<Reset> {
  // Its own files alone: another registration keeps its key (0043).
  const { dir, cloud } = theRegistration(o.home);
  if (cloud.kind === "unusable") {
    throw new RequestError({
      code: "bad_request",
      message:
        `cloud.json is refused: ${cloud.reason}. Remove it and run this again ` +
        "(batolin doctor shows the same)",
    });
  }
  let old: OldDevice = "not_joined";
  let origin: string | null = null;
  let mode: Reset["mode"] = null;
  if (cloud.kind === "present") {
    const file = cloud.file;
    origin = file.origin;
    mode = file.mode ?? "cloud";
    // Revoked: no proposal can be made with its key any more; this is the way out (5.10). Only
    // when it is this device as it stands: this cloud, the id cloud.json names, the key here.
    const current = readDeviceKey(dir);
    const revoked =
      current.kind === "present" &&
      current.key.thumbprint === file.device_id &&
      o.cloud !== null &&
      o.cloud.state === "revoked" &&
      o.cloud.origin === file.origin &&
      o.cloud.device_id === file.device_id;
    old = revoked ? "revoked_already" : await o.revoke(file);
    removeCloudFile(dir);
  }
  const before = readDeviceKey(dir);
  const key = replaceDeviceKey(dir);
  // The confirm key goes with the old device (5.11): revoking the device voids it on the hub,
  // and a public key is registered only once, so it could never be registered again. Retired
  // (renamed, kept): the next join makes a new one under a new passphrase.
  const retired = retireConfirmKey(dir);
  // Both are of the old device: what it asked for is given up, whoever lets it in.
  forgetNoConfirmKey(dir);
  forgetJoinAsk(o.home);
  return {
    device_id: key.thumbprint,
    previous: before.kind === "present" ? before.key.thumbprint : null,
    old,
    origin,
    mode,
    confirm_key_retired: retired,
  };
}
