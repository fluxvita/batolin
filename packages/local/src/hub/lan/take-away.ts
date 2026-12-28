// What goes with an account removed from a LAN hub (5.11 "删除账号"): its devices, its lines, its part
// in other people's. The same whether a person removes it now (proposals.ts) or says, as a hub is
// restored, that it was removed since the backup (restore.ts, decision 0052).

import type { DatabaseSync } from "node:sqlite";
import type { ConfirmedOps, RemovedLine } from "../control/plane.ts";
import { addNotice } from "../device/notices.ts";
import type { Removing } from "./removal.ts";

/**
 * In the caller's transaction. The devices first: revoked, they are on no line, so nothing of what
 * follows is told to them. Their lines would be cleared there for line.removed; they are to see that
 * they were revoked, and no more.
 */
export function takeAway(
  ops: ConfirmedOps,
  r: Removing,
  then: { revoked?: (device: string) => void; lineGone: (line: string, gone: RemovedLine) => void },
): void {
  for (const device of r.devices) {
    ops.revokeDevice(device);
    then.revoked?.(device);
  }
  for (const { line, collaborators } of r.owns) {
    // As it is now: toRemove has judged it.
    const shown = { devices: [], collaborators };
    then.lineGone(line, ops.removeLine(r.user, { line, shown }));
  }
  for (const { line, owner } of r.takesPart) {
    ops.removeCollaborator(owner, { line, user: r.stable });
  }
}

/**
 * Whoever took part in a line removed is told, its owner too unless the line went with the owner's
 * account, `removed`.
 */
export function tellLineGone(
  db: DatabaseSync,
  line: string,
  gone: RemovedLine,
  o: { proposalId: string; by: string | null; removed?: string; now: number },
): void {
  const { proposalId, by, removed, now } = o;
  const told = removed === undefined ? [gone.owner, ...gone.collaborators] : gone.collaborators;
  for (const to of told) {
    const owner = to === gone.owner;
    addNotice(
      db,
      to,
      {
        event: "line.removed",
        line,
        ...(removed === undefined ? {} : { because: "user_removed", account: removed }),
        version: gone.version,
        proposal_id: proposalId,
        // A device's name is its user's to see (6.2).
        by: owner ? by : null,
        owner,
        devices: gone.devices.filter((d) => d.user === to).map((d) => d.device),
      },
      now,
    );
  }
}
