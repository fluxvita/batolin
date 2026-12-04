// The settings file of a session batolin starts (specification 4.11): one per session, directly
// in the data directory, named by the session's first launch (4.14 `launch` event
// `first_launch`). The adapter writes it; the local process removes it once the session will not
// be resumed again. Never one per seat: the host watches and reloads its settings files, and a
// session detached from its seat that read a rewritten per-seat file would get the seat's new
// credential.

import { join } from "node:path";

const PREFIX = "launch-";
const SUFFIX = ".json";

/** A launch id as the local process makes them (base64url), fit for a file name. */
const LAUNCH_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** `<home>/launch-<first launch>.json`. Throws for an id that is not a launch id. */
export function launchSettingsPath(home: string, firstLaunch: string): string {
  if (!LAUNCH_ID.test(firstLaunch)) {
    throw new Error(`not a launch id: ${JSON.stringify(firstLaunch)}`);
  }
  // Directly in the data directory: a subdirectory would need its own checks (4.2).
  return join(home, `${PREFIX}${firstLaunch}${SUFFIX}`);
}

/** The first launch a file name in the data directory is the settings file of, or null. */
export function launchOfSettingsName(name: string): string | null {
  if (!name.startsWith(PREFIX) || !name.endsWith(SUFFIX)) return null;
  const id = name.slice(PREFIX.length, -SUFFIX.length);
  return LAUNCH_ID.test(id) ? id : null;
}
