// The zone the computer is in, for its hours without work (4.13 "接活时间", decision 0061).

import { readlinkSync } from "node:fs";
import { isZone } from "../protocol/hours.ts";

/** The link that says which zone the computer is in; its target ends in the zone's name. */
const LOCALTIME = "/etc/localtime";

/**
 * The computer's zone as it is now. Node.js keeps to the one it was started in, and the local
 * process runs for weeks: asked of the system each time. TZ in its environment goes before, as
 * everywhere.
 */
export function zoneNow(
  env: NodeJS.ProcessEnv = process.env,
  readLink: (path: string) => string = readlinkSync,
): string {
  const given = env["TZ"]?.replace(/^:/, "");
  if (given !== undefined && isZone(given)) return given;
  try {
    const named = /\/zoneinfo(?:\.default)?\/(.+)$/.exec(readLink(LOCALTIME))?.[1];
    if (named !== undefined && isZone(named)) return named;
  } catch {
    // Not a link (a copy of the zone's file): what Node.js was started in.
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
