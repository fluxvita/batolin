// batolin doctor's checks for a LAN hub (5.11, 4.13 doctor): this device's side (the hub not
// online, a user.reset notice, two hubs advertising one network) and, on the hub's machine, the
// hub's own (enabled but not running, the same OS user with an account attached, idle sleep not
// held off, its LAN address lost). The levels are 5.11's; where it names none, as noted below.

import type { Check } from "../checks.ts";
import type { HubFollowed, OtherHub } from "../cloud/cloud-link.ts";
import { answered, type HubStatus, hubDir, hubStatus } from "../hub/lan/control.ts";
import { readHub } from "../hub/lan/hub-data.ts";
import { discover, type Found } from "../hub/lan/mdns/service.ts";
import { hubContents, hubStanding, leftHub } from "../local/hub-standing.ts";
import { VERSION } from "../version.ts";
import { newerThanThis } from "./hub-renew.ts";
import { visible } from "./picker.ts";
import { localTime } from "./text.ts";

type Finding = Check & { host: string };

/**
 * What to say of a hub that runs another version than this command line's (5.11), and what to do;
 * null when it runs this one, or none runs.
 */
export function otherVersion(s: HubStatus): string | null {
  // One that does not answer says nothing of its version.
  if (!s.running || !answered(s) || s.version === VERSION) return null;
  const its = s.version === null ? "an older version" : `version ${visible(s.version)}`;
  if (newerThanThis(s.version)) {
    return `it runs ${its}, newer than this batolin (${VERSION}): update batolin here`;
  }
  return `it runs ${its}, this batolin is ${VERSION}: batolin start restarts it (the devices connect again by themselves)`;
}

/** Tests only: how doctor looks for hubs by mDNS (a test never sends to the LAN, 5.11). */
export const doctorLanHooks = {
  find: (): Promise<Found[]> => discover({ strict: true }),
};

/** hub.moved's life (5.11: 7 days): offline past it, a hand-over may have left this device. */
const MOVED_LIFE_MS = 7 * 24 * 3600_000;
/** How long a user.reset notice is reported (orch: 7 days). */
const USER_RESET_SHOWN_MS = 7 * 24 * 3600_000;
/** How long a hub seen restored from a backup is reported. */
const WENT_BACK_SHOWN_MS = 7 * 24 * 3600_000;
/** A backup older than this is said (0052: initial value 30 days). */
const BACKUP_OLD_MS = 30 * 24 * 3600_000;

/** local.status's cloud, as these checks read it. */
export interface LanCloud {
  state: string;
  mode?: string | null;
  origin: string | null;
  last_connected_at?: string | null;
  user_reset_at?: number | null;
  hub_went_back_at?: number | null;
  hub_superseded_at?: number | null;
  hub_waiting?: boolean;
  other_hubs?: OtherHub[];
  hub_followed?: HubFollowed | null;
  not_followed?: { origin: string; why: string } | null;
  /** Proposals waiting for this device's confirmation (4.13); null: not known. */
  confirmable?: number | null;
}

/**
 * What status (its first line) and doctor (a warning) say of the proposals waiting for this
 * device's confirmation (4.13 "等这台设备确认的提案"); null for none or not known.
 */
export function waitingProposals(confirmable: unknown): string | null {
  if (typeof confirmable !== "number" || !Number.isSafeInteger(confirmable) || confirmable <= 0) {
    return null;
  }
  return `${confirmable} ${confirmable === 1 ? "proposal waits" : "proposals wait"} for this device's confirmation: batolin confirm`;
}

/**
 * What status (first) and start say on the computer of a hub that has seen another made with its
 * key, and not been answered (5.11, 0052). `works`: it goes on as before, met while it ran.
 */
export function hubWaits(works: boolean): string {
  const how = works
    ? "it goes on meanwhile, and does not start again before you answer"
    : "and takes nothing until then";
  return `this computer's hub waits for your answer, ${how}: another hub was made with its key, by you or by somebody else. Run batolin hub superseded in your own terminal`;
}

/** What status and doctor say on a device whose LAN hub, at `at`, waits for its person (0052). */
export const hubWaitsThere = (at: string): string =>
  `the LAN hub at ${at} waits for its person's answer and takes nothing until then: another hub was made with its key. On the hub's computer: batolin hub superseded`;

/**
 * What status and doctor say on a device that is not with its LAN hub and has found another made
 * with its key (0052): what it waits for and until when, or that it went back from that one.
 */
export function otherHubs(others: readonly OtherHub[] | undefined): string | null {
  const list = others ?? [];
  const waited = list.find((o) => o.until !== null);
  const o = waited ?? list[0];
  if (o === undefined) return null;
  const its = `Another hub made with its key is at ${visible(o.origin)}, certificate ${visible(o.certificate)}`;
  const now =
    "If batolin hub status on that computer shows the same code, batolin device connect here goes to it now";
  return o.until === null
    ? `${its}: this device went back from it, and does not follow it by itself. ${now}`
    : `${its}: this device looks for the hub it knows first, and goes to the other one after ${localTime(Date.parse(o.until) / 1000)} at the soonest. ${now}`;
}

/** Of a device that went over to a hub with another certificate: which, and how to go back. */
export const hubFollowedText = (f: {
  from: string;
  to: string;
  certificate: string;
  until: string;
}): string =>
  `this device went over to another hub of your network, made with your hub's key: certificate ${visible(f.certificate)}, at ${visible(f.to)} (before: ${visible(f.from)}). It is yours if batolin hub status on that computer shows the same code. If not, somebody has a backup of your hub and can read what this device sends: batolin device connect --back here, until ${localTime(Date.parse(f.until) / 1000)}`;

/**
 * This device on a LAN hub: offline is a warning (5.11 "中枢不在线"), with when it last connected
 * and where; offline past a hub.moved's life, the rejoin said too. Proposals waiting for this
 * device's confirmation (4.13): a warning. A user.reset notice (5.11 "忘了口令"; no level named: a
 * warning) for 7 days.
 */
export function lanCloudChecks(c: LanCloud | undefined, now: number): Finding[] {
  if (c === undefined || c.mode !== "lan") return [];
  const out: Finding[] = [];
  const at = visible(c.origin ?? "the hub");
  const over = c.hub_followed ?? null;
  if (over !== null && !over.seen) {
    const message = hubFollowedText({ ...over, to: c.origin ?? "?" });
    out.push({ level: "info", code: "hub_followed", host: "cloud", message });
  }
  if (c.hub_waiting === true) {
    out.push({ level: "warning", code: "hub_waiting", host: "cloud", message: hubWaitsThere(at) });
  } else if (c.state === "offline") {
    const other = otherHubs(c.other_hubs);
    const refused = other === null ? (c.not_followed ?? null) : null;
    const last = c.last_connected_at ?? null;
    const lastMs = last === null ? Number.NaN : Date.parse(last);
    const when = last === null ? "never connected yet" : `last connected ${visible(last)}`;
    const long = !Number.isFinite(lastMs) || now - lastMs > MOVED_LIFE_MS;
    out.push({
      level: "warning",
      code: "hub_offline",
      host: "cloud",
      message:
        `the LAN hub at ${at} is not online (${when}): its machine may be asleep or off` +
        // It told of another hub made with its key: started again, it waits for an answer.
        ((c.hub_superseded_at ?? null) !== null
          ? ", or it waits for an answer: batolin hub superseded, on the hub's computer"
          : "") +
        (other !== null
          ? `. ${other}`
          : refused !== null
            ? `. A hub of its network at ${visible(refused.origin)} was found and is not followed (${visible(refused.why)}): waiting does not help. If it is yours, have this device marked to join again (batolin device rejoin on another of your devices), then batolin device join --lan <address> --rejoin here`
            : long
              ? "; if the hub was handed over meanwhile, have this device marked to join again (batolin device rejoin on another of your devices), then batolin device join --lan <address> --rejoin here"
              : ". It is looked for on the network at intervals; batolin device connect looks now"),
    });
  }
  const waiting = waitingProposals(c.confirmable);
  if (waiting !== null) {
    out.push({
      level: "warning",
      code: "proposals_waiting",
      host: "cloud",
      message: `${waiting} (a proposal expires: then whoever submitted it has to submit it again)`,
    });
  }
  const reset = c.user_reset_at ?? null;
  if (reset !== null && now - reset * 1000 < USER_RESET_SHOWN_MS) {
    out.push({
      level: "warning",
      code: "user_reset",
      host: "cloud",
      message: `the administrator's confirm key was reset locally on the hub's machine (${new Date(reset * 1000).toISOString()}): if it was not you, look at that machine`,
    });
  }
  const back = c.hub_went_back_at ?? null;
  if (back !== null && now - back * 1000 < WENT_BACK_SHOWN_MS) {
    out.push({
      level: "info",
      code: "hub_restored",
      host: "cloud",
      message: `the LAN hub was restored from a backup (seen ${new Date(back * 1000).toISOString()}), now at ${at}: what was changed on it after the backup (a device revoked, rules, a line shared or removed) may have to be done again`,
    });
  }
  return out;
}

/**
 * On the hub's machine (its directory under this data directory): enabled and not running is
 * an error (5.11); the same OS user with a host account attached a warning (5.11 "中枢"); idle
 * sleep not held off an info (5.11 "睡眠"); its LAN address lost an error, for a followed one
 * (5.11 "地址与监听") and, a level 5.11 does not name, for one written with --listen too.
 */
export async function hubMachineChecks(
  home: string,
  configuredAccounts: unknown,
  status: (dir: string) => Promise<HubStatus | null> = hubStatus,
  /** Run from a session: the hub's holder key is not read nor its status asked (operators only). */
  inSession = false,
  now: number = Date.now(),
): Promise<Finding[]> {
  const dir = hubDir(home);
  const hub = readHub(dir);
  if (hub === null) return [];
  if (inSession) {
    return [
      {
        level: "info",
        code: "hub_unchecked",
        host: "hub",
        message:
          "this machine has a LAN hub: it is checked when batolin doctor runs in your own terminal",
      },
    ];
  }
  const s = await status(dir);
  if (s === null) return [];
  const out: Finding[] = [];
  const host = "hub";
  const standing = hubStanding(home);
  if (s.not_answering !== null) {
    out.push({
      level: "warning",
      code: "hub_not_answering",
      host,
      message: `the LAN hub's process (pid ${s.not_answering.pid}) is there and does not answer: busy, or stuck. If it stays so: batolin hub stop, then batolin hub start (its log: ${s.log})`,
    });
  } else if ((s.enabled || s.running) && standing.state === "left") {
    out.push({
      level: "warning",
      code: "hub_left",
      host,
      message: `the LAN hub here is ${s.running ? "running" : "enabled, and not started"}: ${leftHub(standing)}. If it is not wanted: ${s.running ? "batolin hub stop, then " : ""}batolin hub remove`,
    });
  } else if (s.enabled && !s.running) {
    out.push({
      level: "error",
      code: "hub_not_running",
      host,
      message: `the LAN hub is enabled on this machine but not running: batolin hub start (its log: ${s.log})`,
    });
  }
  // Not one handed over: that has a successor by right.
  for (const o of s.moved_away === null ? s.others : []) {
    const which = `another hub of this network was made with this one's key (certificate ${o.code}, at ${o.origin})`;
    out.push({
      level: "warning",
      code: "hub_superseded",
      host,
      message: o.not_mine
        ? `${which}, and you said it is not yours: somebody has a backup of this hub. batolin hub rekey, on a device of the administrator, gives it a new certificate`
        : `${which}: ${s.running && !s.waiting ? "this one goes on as it was" : "this one takes nothing until you answer"}. batolin hub superseded asks whether it is one you restored`,
    });
  }
  const other = otherVersion(s);
  if (other !== null) {
    out.push({ level: "warning", code: "hub_version", host, message: `the LAN hub: ${other}` });
  }
  // Unknown (config.json not adopted) is taken as attached, as hub start takes it.
  const attached = !Array.isArray(configuredAccounts) || configuredAccounts.length > 0;
  if (attached) {
    out.push({
      level: "warning",
      code: "hub_same_user",
      host,
      message:
        "the LAN hub's data is this user's, and this user's sessions (attached to a host account) can change it directly: a separate operating system user for the hub is recommended",
    });
  }
  if (s.idle_sleep?.state === "unavailable") {
    out.push({
      level: "info",
      code: "hub_idle_sleep",
      host,
      message: `the hub could not ask the system not to sleep while idle: ${visible(s.idle_sleep.reason)}`,
    });
  }
  // Only with other devices to lose it, and not one handed over.
  if (s.moved_away === null && (hubContents(home)?.others ?? 0) > 0) {
    const b = s.last_backup;
    const old = b !== null && now - Date.parse(b.at) > BACKUP_OLD_MS;
    const why =
      b === null
        ? "has never been backed up"
        : !b.current
          ? "has a new certificate since its last backup, which is of no use now"
          : old
            ? `was last backed up at ${visible(b.at)}`
            : null;
    if (why !== null) {
      out.push({
        level: "info",
        code: "hub_backup",
        host,
        message: `the LAN hub ${why}: should this machine be lost, every device joins a new network. batolin hub backup <file>, kept on another machine`,
      });
    }
  }
  const listen = hub.file.listen;
  // Only an address it stopped listening on (listen.lost): a hub on loopback from the start
  // (--listen 127.0.0.1) has none.
  if (listen.address === null && typeof listen.lost === "string") {
    out.push({
      level: "error",
      code: "hub_lan_lost",
      host,
      message: listen.explicit
        ? `the hub's LAN address ${visible(listen.lost)} (given with --listen) is not this machine's any more: it listens on 127.0.0.1 only; batolin hub start --listen <address>`
        : `the hub's LAN address ${visible(listen.lost)} on ${visible(listen.interface ?? "its interface")} is gone or no longer qualifies: it listens on 127.0.0.1 only; batolin hub start --listen <address>`,
    });
  }
  return out;
}

/**
 * Two hubs advertising one network (5.11: the old one back after a restore, a network split
 * after a forced takeover): a warning. mDNS that cannot be used: an info, the check skipped.
 */
export async function duplicateHubChecks(
  networkId: string,
  find: () => Promise<Found[]> = () => doctorLanHooks.find(),
): Promise<Finding[]> {
  let found: Found[];
  try {
    found = await find();
  } catch {
    return [
      {
        level: "info",
        code: "mdns_unavailable",
        host: "hub",
        message:
          "mDNS cannot be used here: whether two hubs advertise this network was not checked",
      },
    ];
  }
  const prints = [
    ...new Set(found.filter((f) => f.networkId === networkId).map((f) => f.fingerprint10)),
  ];
  if (prints.length < 2) return [];
  return [
    {
      level: "warning",
      code: "hub_twice",
      host: "hub",
      message: `${prints.length} hubs advertise this network (certificates ${prints.map((p) => `${visible(p)}…`).join(", ")}): an old hub back after a restore, or the network split; stop the one that should not run`,
    },
  ];
}
