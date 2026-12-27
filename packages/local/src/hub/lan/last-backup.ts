// When this hub was last backed up (5.11, decision 0052): `last-backup.json` in its directory, for
// hub status, doctor and uninstall to say. It holds nothing of the backup but the certificate it is
// of, and where it was put: once the hub has another certificate, it does not bring it back.

import { join } from "node:path";
import { readOwnFile, replaceOwnFile } from "../../files.ts";

const LAST_BACKUP_FILE = "last-backup.json";

export interface LastBackup {
  at: string;
  fingerprint: string;
  /** Where it was written; not said by an earlier batolin. It may have been moved since. */
  path?: string;
}

export function writeLastBackup(dir: string, b: LastBackup): void {
  replaceOwnFile(dir, LAST_BACKUP_FILE, `${JSON.stringify(b)}\n`);
}

/** Null when there was none, or the file is not one. */
export function readLastBackup(dir: string): LastBackup | null {
  try {
    const b = JSON.parse(readOwnFile(join(dir, LAST_BACKUP_FILE)) ?? "null") as LastBackup | null;
    return typeof b?.fingerprint === "string" && !Number.isNaN(Date.parse(b.at)) ? b : null;
  } catch {
    return null;
  }
}
