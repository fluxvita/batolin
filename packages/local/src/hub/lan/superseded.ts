// Another hub of this network, made with this one's key (5.11, decision 0052 section 6): somebody
// restored one from its backup, or somebody who should not have the backup passes for it. The two
// look the same from here, so this hub never gives way by itself, points no device there and
// removes nothing: it is said, and a person answers (`batolin hub superseded`).
//
// What was seen is kept in the hub's directory, `superseded.json`, each with the very hub.moved it
// showed: signed by this hub's key, it holds whether the other one is found again or not. It is of
// one certificate of this hub: with a new one (hub rekey) nothing in it counts any more.
//
// Found by mDNS alone: a guardrail. Where multicast does not pass, nothing is seen.

import { join } from "node:path";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import { fingerprintOf } from "./certificate.ts";
import type { Hub } from "./hub-data.ts";
import { certificateCode } from "./join-check-code.ts";
import type { Found } from "./mdns/service.ts";
import { type AddressCheck, type Moved, madeFrom, movedAddressProblem } from "./moved.ts";
import type { ObservedHub } from "./observe.ts";

export const SUPERSEDED_FILE = "superseded.json";

/** How often a running hub looks (initial value). */
export const LOOK_MS = 10 * 60_000;

/**
 * The most kept unanswered, and the most tried in one look: whoever has the key can make any number.
 * Those a person has answered for are not looked at again, and take no place.
 */
const MOST = 8;

/** Another hub made with this one's key. All but the certificate is by its own word. */
export interface Other {
  /** Its certificate's fingerprint, and the code a person compares (certificateCode). */
  fingerprint: string;
  code: string;
  /** Where it answered (https://<address>:<port>). */
  origin: string;
  epoch: number;
  /** When it says it was made, and until when devices follow its hub.moved (Unix seconds). */
  at: number;
  exp: number;
  /** Its certificate (DER, base64url). */
  certificate: string;
  /** When it was first seen here (Unix ms). */
  seen: number;
  /** A person said that it is not theirs. */
  not_mine: boolean;
}

interface Kept {
  v: 1;
  /** The certificate of this hub it is about. */
  of: string;
  others: { origin: string; seen: number; not_mine: boolean; moved: Moved }[];
}

type Own = Pick<Hub, "der" | "file">;

const pinnedOf = (hub: Own) => ({
  certificate: hub.der,
  network_id: hub.file.network_id,
  epoch: hub.file.epoch,
});

function otherOf(
  hub: Own,
  k: Kept["others"][number],
  addressCheck: AddressCheck | undefined,
): Other | null {
  const c = madeFrom(k.moved, pinnedOf(hub), addressCheck);
  if (c === null || typeof k.origin !== "string" || typeof k.seen !== "number") return null;
  const { fingerprint, epoch, at, exp, certificate } = c;
  return {
    ...{ fingerprint, code: certificateCode(fingerprint), origin: k.origin, epoch, at, exp },
    ...{ certificate, seen: k.seen, not_mine: k.not_mine === true },
  };
}

function readKept(dir: string, hub: Own): Kept["others"] {
  try {
    const k = JSON.parse(readOwnFile(join(dir, SUPERSEDED_FILE)) ?? "null") as Kept | null;
    const ours = k?.v === 1 && k.of === hub.file.certificate.fingerprint;
    return ours && Array.isArray(k.others) ? k.others : [];
  } catch {
    return [];
  }
}

/** The other hubs seen so far, each checked again by its signature. */
export function othersSeen(
  dir: string,
  hub: Own,
  addressCheck: AddressCheck = movedAddressProblem,
): Other[] {
  return readKept(dir, hub).flatMap((k) => otherOf(hub, k, addressCheck) ?? []);
}

/** Those nobody has answered for. */
export const unanswered = (others: readonly Other[]): Other[] => others.filter((o) => !o.not_mine);

function write(dir: string, hub: Own, others: Kept["others"]): void {
  const kept: Kept = { v: 1, of: hub.file.certificate.fingerprint, others };
  replaceOwnFile(dir, SUPERSEDED_FILE, `${JSON.stringify(kept)}\n`);
}

/**
 * For the hub that waits (waiting.ts): whether a person has answered, asked again and again. Only a
 * record in which every one is answered for is an answer. One that is gone or cannot be read is
 * none: it is put back as it was, so that it can be answered. Throws when there is none to begin
 * with.
 */
export function answerTo(dir: string, hub: Own, addressCheck?: AddressCheck): () => boolean {
  const first = readKept(dir, hub);
  if (first.length === 0) throw new Error(`${SUPERSEDED_FILE} cannot be read`);
  return () => {
    const others = othersSeen(dir, hub, addressCheck);
    if (others.length > 0) return unanswered(others).length === 0;
    write(dir, hub, first);
    return false;
  };
}

/** A person said that none of the hubs in `fingerprints` is theirs. */
export function answerNotMine(
  dir: string,
  hub: Own,
  fingerprints: readonly string[],
  addressCheck: AddressCheck = movedAddressProblem,
): void {
  write(
    dir,
    hub,
    readKept(dir, hub).map((k) => {
      const o = otherOf(hub, k, addressCheck);
      return o !== null && fingerprints.includes(o.fingerprint) ? { ...k, not_mine: true } : k;
    }),
  );
}

export interface Looking {
  discover: () => Promise<Found[]>;
  observe: (origin: string) => Promise<ObservedHub>;
  addressCheck?: AddressCheck;
  now?: () => number;
}

/**
 * Looks for other hubs of this network and keeps those made with this hub's key; the ones not seen
 * before. A hub counts only when it shows, on the one connection, a hub.moved to the very
 * certificate it presents: one that only copies another's is nobody.
 */
export async function lookForOthers(dir: string, hub: Own, o: Looking): Promise<Other[]> {
  const addressCheck = o.addressCheck ?? movedAddressProblem;
  const known = new Map(othersSeen(dir, hub, addressCheck).map((x) => [x.fingerprint, x]));
  const own10 = hub.file.certificate.fingerprint.slice(0, 10);
  const answered = new Set(
    [...known.values()].filter((x) => x.not_mine).map((x) => x.fingerprint.slice(0, 10)),
  );
  const found = (await o.discover()).filter(
    (f) =>
      f.networkId === hub.file.network_id &&
      f.fingerprint10 !== own10 &&
      !answered.has(f.fingerprint10),
  );
  const origins = [
    ...new Set(
      found.map(
        (f) => `https://${f.address.includes(":") ? `[${f.address}]` : f.address}:${f.port}`,
      ),
    ),
  ].filter((origin) => addressCheck(origin) === null);
  const seen = await Promise.all(
    origins.slice(0, MOST).map(async (origin) => {
      const at = await o.observe(origin).catch(() => null);
      if (at === null) return null;
      try {
        const shown = await at.moved().catch(() => null);
        const moved = [shown, ...alsoOf(shown)].find((m) => {
          const c = madeFrom(m, pinnedOf(hub), addressCheck);
          return c !== null && c.fingerprint === fingerprintOf(at.certificate);
        });
        return moved === undefined ? null : { origin, moved: moved as Moved };
      } finally {
        at.close();
      }
    }),
  );
  const fresh: Other[] = [];
  // Read again: a person may have answered meanwhile.
  const kept = readKept(dir, hub);
  for (const s of seen) {
    if (s === null || kept.filter((k) => !k.not_mine).length >= MOST) continue;
    const { content, signature } = s.moved;
    const k = {
      ...{ origin: s.origin, seen: (o.now ?? Date.now)(), not_mine: false },
      moved: { content, signature },
    };
    const other = otherOf(hub, k, addressCheck);
    if (other === null) continue;
    const had = kept.findIndex(
      (x) => otherOf(hub, x, addressCheck)?.fingerprint === other.fingerprint,
    );
    if (had === -1) {
      kept.push(k);
      fresh.push(other);
    } else {
      // Its address may be another now.
      kept[had] = { ...(kept[had] as (typeof kept)[number]), origin: s.origin };
    }
  }
  if (seen.some((s) => s !== null)) write(dir, hub, kept);
  return fresh;
}

const alsoOf = (shown: unknown): unknown[] => {
  const also = (shown as { also?: unknown } | null)?.also;
  return Array.isArray(also) ? also.slice(0, MOST) : [];
};
