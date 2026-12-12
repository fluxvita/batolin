// Where a hand-over to this machine stands (5.11 "移交时交出状态"): `hub/handover.json`, written
// by the target's local process (local/hub-accept.ts) at each step, read by the hub itself so
// that a hub whose hand-over is not yet committed is never started (it would listen before the
// old hub's hub.moved exists).

import { join } from "node:path";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import type { Moved } from "./moved.ts";

/** Where a hand-over to this machine stands (5.11), in the hub's directory. */
export const HANDOVER_FILE = "handover.json";

export type AcceptStage = "initialized" | "transferred" | "committing" | "committed" | "started";

export interface AcceptRecord {
  v: 1;
  proposal_id: string;
  stage: AcceptStage;
  /** The new hub: where it will listen, its certificate's fingerprint. */
  address: string;
  fingerprint: string;
  port: number;
  /** The old hub as pinned when it began (its certificate, base64url), and its epoch. */
  old_certificate: string;
  old_epoch: number;
  digest?: string;
  moved?: Moved;
}

/** handover.json in the hub's directory `dir`, or null. */
export function readAcceptRecord(dir: string): AcceptRecord | null {
  const text = readOwnFile(join(dir, HANDOVER_FILE));
  if (text === null) return null;
  try {
    const r = JSON.parse(text) as AcceptRecord;
    return r?.v === 1 && typeof r.proposal_id === "string" ? r : null;
  } catch {
    return null;
  }
}

export function writeAcceptRecord(dir: string, r: AcceptRecord): void {
  replaceOwnFile(dir, HANDOVER_FILE, `${JSON.stringify(r, null, 2)}\n`);
}
