// A hub's storage version (decision 0040, 5.10 hello, 5.11 "移交中枢"): how far each of its three
// migration chains runs, `{core, lan, relay}`. A device reports the one its batolin builds a new
// hub at (device.hub_schema in its hello); a LAN hub reports its own (`hub` in hello's reply). A
// LAN hub is handed over only between equal ones, checked before anything freezes, and told
// otherwise as schema_mismatch naming the device whose batolin to upgrade first. Nothing is
// migrated on the way.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { quoted } from "../../names.ts";
import { CONTROL_MIGRATIONS, RELAY_MIGRATIONS, VERSIONS_FLOOR } from "../storage.ts";
import { LAN_CHAIN } from "./accounts.ts";

export interface HubSchema {
  core: number;
  lan: number;
  relay: number;
}

/**
 * This batolin's: the chains' lengths, what a new hub is built at and a running one is at. A
 * function, read when asked: the LAN chain's module imports this one's neighbours.
 */
export function hubSchema(): HubSchema {
  return {
    core: CONTROL_MIGRATIONS.length,
    lan: LAN_CHAIN.steps.length,
    relay: RELAY_MIGRATIONS.length,
  };
}

const KEYS = ["core", "lan", "relay"] as const;

/**
 * A reported hub_schema read: the schema; null when not given, or not `{core, lan, relay}` of
 * non-negative integers (taken as not said: a hand-over then counts it as differing). Keys beyond
 * these are ignored: a later batolin may report a fourth chain, and its hello is still taken.
 */
export function parseHubSchema(v: unknown): HubSchema | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  for (const k of KEYS) {
    const n = o[k];
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) return null;
  }
  return { core: o["core"] as number, lan: o["lan"] as number, relay: o["relay"] as number };
}

/**
 * Whether a device whose batolin reports `s` stays out of the lines removed on it when the hub's
 * storage has gone back (decision 0052, section 4). That came with the storage step a restore
 * needs, so the step says it, in whichever version both are released. Not said: no.
 */
export function keepsRemovedLinesOut(s: HubSchema | null): boolean {
  return s !== null && s.core > CONTROL_MIGRATIONS.indexOf(VERSIONS_FLOOR);
}

/** The longest batolin version kept or shown (0040's details; guardrail). */
export const VERSION_MAX = 64;

/**
 * A reported batolin version as kept and shown: printable ASCII, at most VERSION_MAX characters;
 * anything else null (not said), never stored or put in a message as it came.
 */
export function reportedVersion(v: unknown): string | null {
  return typeof v === "string" && v.length <= VERSION_MAX && /^[\x20-\x7e]+$/.test(v) ? v : null;
}

/** One side of a hand-over, as schema_mismatch's details name it. */
export interface Side {
  device_name: string | null;
  version: string | null;
  /** Null: not reported (a batolin from before 0040). */
  hub_schema: HubSchema | null;
}

export interface Mismatch {
  hub: Side;
  target: Side;
  /** The devices whose batolin to upgrade first, by name. */
  upgrade: string[];
}

/**
 * Null when the hub's and the target's storage versions are equal; otherwise who upgrades: the
 * side not reported; else the side no number of which is greater than the other's; both when
 * each is greater somewhere. Both not reported: null (neither side checks, 0040).
 */
export function mismatch(hub: Side, target: Side): Mismatch | null {
  const a = hub.hub_schema;
  const b = target.hub_schema;
  if (a === null && b === null) return null;
  const name = (s: Side, fallback: string) => s.device_name ?? fallback;
  let upgradeHub: boolean;
  let upgradeTarget: boolean;
  if (a === null || b === null) {
    upgradeHub = a === null;
    upgradeTarget = b === null;
  } else {
    const hubLow = KEYS.every((k) => a[k] <= b[k]);
    const targetLow = KEYS.every((k) => b[k] <= a[k]);
    if (hubLow && targetLow) return null;
    upgradeHub = hubLow || !targetLow;
    upgradeTarget = targetLow || !hubLow;
  }
  return {
    hub,
    target,
    upgrade: [
      ...(upgradeHub ? [name(hub, "the hub's device")] : []),
      ...(upgradeTarget ? [name(target, "the target device")] : []),
    ],
  };
}

function shown(s: HubSchema | null): string {
  return s === null ? "not reported" : `core ${s.core}, lan ${s.lan}, relay ${s.relay}`;
}

/** schema_mismatch for `m` (0040): who to upgrade first, both sides' versions; details `m`. */
export function mismatchError(m: Mismatch): ProtocolError {
  const side = (s: Side) =>
    `${s.device_name === null ? "?" : quoted(s.device_name)} (batolin ${s.version ?? "?"}, hub storage ${shown(s.hub_schema)})`;
  const names = [m.hub.device_name, m.target.device_name];
  const which = (u: string) => (names.includes(u) ? quoted(u) : u);
  return new ProtocolError(
    "schema_mismatch",
    `the hub and the target device keep the hub's data at different versions: upgrade batolin on ${m.upgrade.map(which).join(" and ")} first (batolin start); the hub: ${side(m.hub)}; the target: ${side(m.target)}`,
    { details: m },
  );
}
