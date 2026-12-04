// Removing the sessions' settings files (specification 4.11) once their sessions will not be
// resumed: the adapter writes them, the local process removes them. One rule covers every case
// the specification names (the seat started afresh, removed from config.json, its detached
// instance stopped, a first start that failed) and the leftovers of an earlier local process:
// a file whose session is not live (LauncherRecords.liveFirstLaunches) goes.

import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { launchOfSettingsName } from "../launch-settings.ts";

/**
 * Removes from the data directory `home` every session settings file whose first launch is not
 * in `live`: only names a settings file has, only regular files owned by this user. Returns the
 * first launches whose files were removed.
 */
export function sweepLaunchSettings(home: string, live: ReadonlySet<string>): string[] {
  const euid = process.geteuid?.() ?? -1;
  const removed: string[] = [];
  for (const entry of readdirSync(home)) {
    const first = launchOfSettingsName(entry);
    if (first === null || live.has(first)) continue;
    const path = join(home, entry);
    try {
      const st = lstatSync(path);
      if (!st.isFile() || st.uid !== euid) continue;
      unlinkSync(path);
      removed.push(first);
    } catch {
      // Gone meanwhile.
    }
  }
  return removed;
}
