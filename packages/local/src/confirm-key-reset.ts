// The local reset of a LAN hub's administrator's confirm key (5.11 "忘了口令", the administrator
// who forgot every passphrase): the member device on the hub's machine makes a new confirm key
// (batolin device confirm-key reset --local) and writes its public half, with the device's id,
// to a file in its data directory, only the owner's; the owner of the hub's data directory gives
// that file to the hub (batolin hub user reset <name> --local --key <file>), which registers it
// for that device after checking it is the administrator's, connected on 127.0.0.1. The file
// holds no secret: a public key and a device id.
//
// {"version": 1, "device_id": …, "public_jwk": {kty, crv, x, y}, "created": RFC 3339}

import { join } from "node:path";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import type { PublicJwk } from "./confirm-key.ts";
import { readOwnFile, replaceOwnFile } from "./files.ts";
import { JwsError, publicKey } from "./hub/jws.ts";

export const CONFIRM_KEY_RESET_FILE = "confirm-key-reset.json";

export interface ResetFile {
  version: 1;
  device_id: string;
  public_jwk: PublicJwk;
  created: string;
}

/** Writes the reset file in `home` (0600, atomically, replacing an earlier one); its path. */
export function writeResetFile(
  home: string,
  deviceId: string,
  jwk: PublicJwk,
  now = new Date(),
): string {
  const file: ResetFile = {
    version: 1,
    device_id: deviceId,
    public_jwk: jwk,
    created: now.toISOString(),
  };
  replaceOwnFile(home, CONFIRM_KEY_RESET_FILE, `${JSON.stringify(file, null, 2)}\n`);
  return join(home, CONFIRM_KEY_RESET_FILE);
}

/** A reset file's text, checked: the file, or what is wrong with it. */
export function parseResetFile(text: string): ResetFile | string {
  const parsed = parseJson(text);
  if (!parsed.ok) return `not JSON: ${parsed.error.message}`;
  const v = parsed.value as Record<string, unknown> | null;
  if (v === null || typeof v !== "object" || Array.isArray(v)) return "not a JSON object";
  const keys = Object.keys(v).sort().join(",");
  if (keys !== "created,device_id,public_jwk,version") {
    return "a reset file has version, device_id, public_jwk and created, nothing else";
  }
  if (v["version"] !== 1) return "version must be 1";
  if (typeof v["device_id"] !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(v["device_id"])) {
    return "device_id must be a device's thumbprint (43 base64url characters)";
  }
  if (typeof v["created"] !== "string" || Number.isNaN(Date.parse(v["created"]))) {
    return "created must be an RFC 3339 time";
  }
  let jwk: PublicJwk;
  try {
    jwk = publicKey(v["public_jwk"]).jwk as PublicJwk;
  } catch (e) {
    if (e instanceof JwsError) return `public_jwk: ${e.message}`;
    throw e;
  }
  return { version: 1, device_id: v["device_id"], public_jwk: jwk, created: v["created"] };
}

/** The reset file at `path` (opened as 4.2 says), checked; or what is wrong with it. */
export function readResetFile(path: string): ResetFile | string {
  const text = readOwnFile(path);
  if (text === null) return `${path} is not there`;
  return parseResetFile(text);
}
