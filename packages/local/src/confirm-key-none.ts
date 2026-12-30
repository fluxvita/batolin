// `confirm-key-none.json` in a registration's directory (4.15, 5.11 "第一把确认密钥"): this device was
// let in without a confirm key, and its person has set none yet. With it "not set yet" is told from
// "lost", and nothing else: no request is allowed or refused by it. It names the device it is of;
// left behind by an earlier one it counts for nothing. A version that does not know it is not
// troubled by it, which a key of cloud.json's would do.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { readOwnFile, replaceOwnFile } from "./files.ts";

export const CONFIRM_KEY_NONE_FILE = "confirm-key-none.json";

/** Writes that the device `deviceId`, registered in `dir`, has no confirm key yet. */
export function noteNoConfirmKey(dir: string, deviceId: string): void {
  const text = `${JSON.stringify({ version: 1, device_id: deviceId }, null, 2)}\n`;
  replaceOwnFile(dir, CONFIRM_KEY_NONE_FILE, text);
}

/** Whether `deviceId` has set no confirm key yet. A file that cannot be used says nothing. */
export function noConfirmKeyYet(dir: string, deviceId: string): boolean {
  try {
    const text = readOwnFile(join(dir, CONFIRM_KEY_NONE_FILE));
    const o = text === null ? null : (JSON.parse(text) as Record<string, unknown> | null);
    return o?.["version"] === 1 && o["device_id"] === deviceId;
  } catch {
    return false;
  }
}

/** A confirm key was set, or the device is no longer registered. */
export function forgetNoConfirmKey(dir: string): void {
  rmSync(join(dir, CONFIRM_KEY_NONE_FILE), { force: true });
}
