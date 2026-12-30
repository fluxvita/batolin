// Whether a Mac may be keeping batolin off the local network (4.14 `last_failure`; #1183). From
// macOS 15 on, a program that connects to another computer of its network needs a permission, and has
// that of the app it was started from. What is refused for that looks like a hub that is off: but it
// is refused at once. Not certain, and never said as such.

import { release } from "node:os";
import { isPrivateIPv4 } from "../hub/lan/addresses.ts";

/** Why the last try to connect failed (4.14): the system's name for it, or null for none of its. */
export interface LastFailure {
  code: string | null;
  /** How long after it was begun. */
  after_ms: number;
  /** When, RFC 3339. */
  at: string;
}

/** Refused later than this, it is somebody not there (initial value). */
export const AT_ONCE_MS = 1000;
/** Darwin's major version in macOS 15. */
const DARWIN_15 = 24;

export function mayBeKeptOff(
  failure: { code: string | null; afterMs: number; origin: string | null },
  on: { platform: string; release: string } = { platform: process.platform, release: release() },
): boolean {
  if (on.platform !== "darwin" || Number.parseInt(on.release, 10) < DARWIN_15) return false;
  if (failure.code !== "EHOSTUNREACH" || failure.afterMs >= AT_ONCE_MS) return false;
  if (failure.origin === null || !URL.canParse(failure.origin)) return false;
  // Not this computer's own address, nor a VPN's: neither needs the permission.
  return isPrivateIPv4(new URL(failure.origin).hostname);
}

/**
 * The system's name for an error, by itself or as another's cause; null when it has none. Not one of
 * Node.js's own (`ERR_…`).
 */
export function systemCode(err: unknown): string | null {
  for (let e = err, i = 0; typeof e === "object" && e !== null && i < 4; i++) {
    const { code, cause } = e as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && /^E(?!RR_)[A-Z0-9_]{1,30}$/.test(code)) return code;
    e = cause;
  }
  return null;
}
