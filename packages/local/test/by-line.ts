// One registration's parts as several would have them asked (hubs.ts), for the tests that were
// there before: hubs-through.test.ts runs those once more with `through.on`, and they come to the
// same.

import type { CloudNames } from "../src/cloud/names.ts";
import type { ProposalChannel, ProposalHub } from "../src/local/cloud-proposals.ts";
import { Hubs, type NamesPort, type OneHub } from "../src/local/hubs.ts";
import type { CloudLines } from "../src/local/store/cloud-lines.ts";
import type { Store } from "../src/local/store/store.ts";

export const through = { on: false };

/** The registration a test makes with parts of its own: those not given do nothing. */
export function oneHub(parts: Partial<OneHub>, lines: Pick<CloudLines, "hubOf">): Hubs {
  const nothing = {
    ...{ hub: "", outbox: {}, inbox: {}, declaredSeats: {}, existingSeats: {}, cloudSubs: {} },
    remote: { notices: { useNotify: () => {} } },
    statusReporter: { useStatus: () => {} },
  };
  const quiet = { deviceId: () => null, upstream: () => "the cloud", start() {}, stop() {} };
  const given = parts.cloud as object | undefined;
  // A real one as it is: what it does is its class's, which a copy has not.
  const cloud = given !== undefined && "start" in given ? given : { ...quiet, ...given };
  const one = { ...nothing, leaving: { has: () => false }, ...parts, cloud } as unknown as OneHub;
  return new Hubs([one], lines, { throughAlways: through.on });
}

/** What a local process is given of `hubs` (process.ts localParts). */
export function portsOf(hubs: Hubs) {
  const { cloudNames, declaredSeats, existingSeats, declaredHolds, cloudSubs } = hubs;
  const { remote, statusReporter, accountLink, cloudSync, leaving } = hubs;
  return {
    ...{ hubs, cloudNames, declaredSeats, existingSeats, declaredHolds, cloudSubs },
    ...{ remote, statusReporter, accountLink, cloudSync, leaving },
    ...{ confirmable: hubs.confirmable, waitingInvites: hubs.waitingInvites },
    lanInbox: hubs.lanInbox,
  };
}

/** The first registration's own parts, behind what is given out. */
export function firstOf(hubs: Hubs): OneHub {
  const all: OneHub[] = [];
  hubs.each((h) => void all.push(h));
  return all[0] as OneHub;
}

/** The parts of a local process (localParts), theirs asked by line when `through.on`. */
export function partsByLine<P extends { hubs: Hubs }>(
  parts: P,
  store: Pick<Store, "cloudLines">,
): P {
  if (!through.on) return parts;
  const hubs = oneHub(parts as unknown as Partial<OneHub>, store.cloudLines);
  return { ...parts, ...portsOf(hubs) };
}

/** What proposalHandlers asks, with one registration whose files are in `dir`: that one, always. */
export function soleHub(dir: string, channel: ProposalChannel | null) {
  const its = (): ProposalHub => ({ hub: "", dir, channel });
  return { unnamed: its, at: its, on: its };
}

export function byLine(
  names: CloudNames,
  lines: Pick<CloudLines, "hubOf">,
  deviceId: () => string | null,
): NamesPort {
  const cloud = { deviceId, upstream: () => "the cloud" } as OneHub["cloud"];
  return oneHub({ cloudNames: names, cloud }, lines).cloudNames;
}
