// batolin doctor's checks for a LAN hub (5.11, 4.13 doctor): this device's side (the hub not
// online, a user.reset notice, two hubs advertising one network) and, on the hub's machine, the
// hub's own (enabled but not running, the same OS user with an account attached, idle sleep not
// held off, its LAN address lost). The levels are 5.11's; where it names none, as noted below.

import type { Check } from "../checks.ts";
import type { HubFollowed, OtherHub } from "../cloud/cloud-link.ts";
import { type LastFailure, mayBeKeptOff } from "../cloud/local-network.ts";
import { answered, type HubStatus, hubDir, hubStatus } from "../hub/lan/control.ts";
import { readHub } from "../hub/lan/hub-data.ts";
import { discover, type Found } from "../hub/lan/mdns/service.ts";
import { allDevicesFollowed, hubContents, hubStanding, leftHub } from "../local/hub-standing.ts";
import { VERSION } from "../version.ts";
import { mayStop, newerThanThis, opensStorage, startAgain } from "./hub-renew.ts";
import { copyKept } from "./kept-copy.ts";
import { localTime, personTime } from "./person-time.ts";
import { visible } from "./picker.ts";
import { inARow, type Language, ours } from "./words/catalogue.ts";
import { doctorWords } from "./words/doctor.ts";
import { sharedWords } from "./words/shared.ts";

type Finding = Check & { host: string };

/**
 * What to say of a hub, in `dir`, that runs another version than this command line's (5.11), and
 * what to do; null when it runs this one, or none runs.
 */
export function otherVersion(s: HubStatus, dir: string, language: Language): string | null {
  // One that does not answer says nothing of its version.
  if (!s.running || !answered(s) || s.version === VERSION) return null;
  const say = sharedWords(language);
  if (s.version === null) return say("hub_older", { ours: VERSION });
  const its = { its: visible(s.version), ours: VERSION };
  if (!newerThanThis(s.version)) return say("hub_other", its);
  // As batolin start says it (hub-renew.ts).
  if (!opensStorage(dir)) return say("hub_newer", its);
  return mayStop(s)
    ? say("hub_newer_opens", { ...its, start: ours(startAgain(s)) })
    : say("hub_newer_busy", { its: its.its });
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
  last_failure?: LastFailure | null;
  user_reset_at?: number | null;
  hub_went_back_at?: number | null;
  hub_superseded_at?: number | null;
  hub_waiting?: boolean;
  not_known?: boolean;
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
export function waitingProposals(language: Language, confirmable: unknown): string | null {
  if (typeof confirmable !== "number" || !Number.isSafeInteger(confirmable) || confirmable <= 0) {
    return null;
  }
  return doctorWords(language)("proposals_wait", { n: confirmable });
}

/**
 * What status (first) and start say on the computer of a hub that has seen another made with its
 * key, and not been answered (5.11, 0052). `works`: it goes on as before, met while it ran.
 */
export const hubWaits = (works: boolean, language: Language): string =>
  sharedWords(language)(works ? "hub_waits_works" : "hub_waits");

/** What status and doctor say on a device whose LAN hub, at `at`, waits for its person (0052). */
export const hubWaitsThere = (at: string, language: Language): string =>
  sharedWords(language)("hub_waits_there", { hub: at });

/** What status, doctor and device connect say where the hub at `at` has no such device (5.11). */
export const hubKnowsNot = (at: string, language: Language): string =>
  sharedWords(language)("hub_knows_not", { hub: at, address: at.replace(/^https:\/\//, "") });

/**
 * What status and doctor say on a device that is not with its LAN hub and has found another made
 * with its key (0052): what it waits for and until when, or that it went back from that one.
 */
export function otherHubs(
  others: readonly OtherHub[] | undefined,
  /** Where the hub it knows is. */
  hub: string,
  language: Language,
): string | null {
  const list = others ?? [];
  const o = list.find((x) => x.until !== null) ?? list[0];
  if (o === undefined) return null;
  const its = { hub, origin: visible(o.origin), code: visible(o.certificate) };
  const say = sharedWords(language);
  return o.until === null
    ? say("other_hub_left", its)
    : say("other_hub_waited", { ...its, time: personTime(Date.parse(o.until) / 1000) });
}

/**
 * What doctor, start and the device commands say where a Mac may be keeping batolin off the local
 * network (#1183); null where nothing points to that.
 */
export function keptOff(
  c: Pick<LanCloud, "origin" | "last_failure">,
  language: Language,
  on?: Parameters<typeof mayBeKeptOff>[1],
): string | null {
  const f = c.last_failure ?? null;
  if (f === null || !mayBeKeptOff({ code: f.code, afterMs: f.after_ms, origin: c.origin }, on))
    return null;
  return sharedWords(language)("kept_off", { address: visible(new URL(c.origin ?? "").host) });
}

/** Of a device that went over to a hub with another certificate: which, and how to go back. */
export const hubFollowedText = (
  f: { from: string; to: string; certificate: string; until: string },
  language: Language,
): string =>
  sharedWords(language)("hub_followed", {
    ...{ code: visible(f.certificate), origin: visible(f.to), before: visible(f.from) },
    time: personTime(Date.parse(f.until) / 1000),
  });

/**
 * This device on a LAN hub: offline is a warning (5.11 "中枢不在线"), with when it last connected
 * and where; offline past a hub.moved's life, the rejoin said too. Proposals waiting for this
 * device's confirmation (4.13): a warning. A user.reset notice (5.11 "忘了口令"; no level named: a
 * warning) for 7 days.
 */
export function lanCloudChecks(
  language: Language,
  c: LanCloud | undefined,
  now: number,
  /** The system it runs on; tests say which. */
  on?: Parameters<typeof mayBeKeptOff>[1],
): Finding[] {
  if (c === undefined || c.mode !== "lan") return [];
  const say = doctorWords(language);
  const out: Finding[] = [];
  const which = c.origin == null ? say("hub_nowhere") : say("hub_at", { hub: visible(c.origin) });
  const over = c.hub_followed ?? null;
  if (over !== null && !over.seen) {
    const message = hubFollowedText({ ...over, to: c.origin ?? "?" }, language);
    out.push({ level: "info", code: "hub_followed", host: "cloud", message });
  }
  if (c.hub_waiting === true) {
    const message = hubWaitsThere(visible(c.origin ?? "?"), language);
    out.push({ level: "warning", code: "hub_waiting", host: "cloud", message });
  } else if (c.not_known === true) {
    const message = hubKnowsNot(visible(c.origin ?? "?"), language);
    out.push({ level: "warning", code: "not_known", host: "cloud", message });
  } else if (c.state === "offline" || (c.state === "connecting" && c.last_failure != null)) {
    const other = otherHubs(c.other_hubs, visible(c.origin ?? "?"), language);
    const refused = other === null ? (c.not_followed ?? null) : null;
    const kept = other === null && refused === null ? keptOff(c, language, on) : null;
    const last = c.last_connected_at ?? null;
    const lastMs = last === null ? Number.NaN : Date.parse(last);
    const when =
      last === null ? say("never_connected") : say("last_connected", { time: localTime(last) });
    const long = !Number.isFinite(lastMs) || now - lastMs > MOVED_LIFE_MS;
    const off =
      other ??
      kept ??
      (refused !== null
        ? say("hub_not_followed", {
            ...{ which, when, other: visible(refused.origin), why: visible(refused.why) },
          })
        : say(long ? "hub_offline_long" : "hub_offline", { which, when }));
    out.push({
      level: "warning",
      code: kept === null ? "hub_offline" : "local_network",
      host: "cloud",
      message:
        // It told of another hub made with its key: started again, it waits for an answer.
        (c.hub_superseded_at ?? null) === null ? off : say("hub_may_wait", { off: ours(off) }),
    });
  }
  const waiting = waitingProposals(language, c.confirmable);
  if (waiting !== null) {
    out.push({
      level: "warning",
      code: "proposals_waiting",
      host: "cloud",
      message: say("proposals_expire", { waiting }),
    });
  }
  const reset = c.user_reset_at ?? null;
  if (reset !== null && now - reset * 1000 < USER_RESET_SHOWN_MS) {
    out.push({
      level: "warning",
      code: "user_reset",
      host: "cloud",
      message: say("user_reset", { time: localTime(reset * 1000) }),
    });
  }
  const back = c.hub_went_back_at ?? null;
  if (back !== null && now - back * 1000 < WENT_BACK_SHOWN_MS) {
    out.push({
      level: "info",
      code: "hub_restored",
      host: "cloud",
      message: say("hub_restored", { time: localTime(back * 1000), which }),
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
  language: Language,
  home: string,
  configuredAccounts: unknown,
  status: (dir: string) => Promise<HubStatus | null> = hubStatus,
  /** Run from a session: the hub's holder key is not read nor its status asked (operators only). */
  inSession = false,
  now: number = Date.now(),
): Promise<Finding[]> {
  const say = doctorWords(language);
  const dir = hubDir(home);
  const hub = readHub(dir);
  if (hub === null) return [];
  if (inSession) {
    return [
      {
        level: "info",
        code: "hub_unchecked",
        host: "hub",
        message: say("hub_unchecked"),
      },
    ];
  }
  const s = await status(dir);
  if (s === null) return [];
  const out: Finding[] = [];
  const host = "hub";
  const moved = s.moved_away?.state === "moved" ? s.moved_away : null;
  const allFollowed =
    moved !== null &&
    allDevicesFollowed(
      home,
      s.network_id,
      moved.device,
      typeof moved.epoch === "number" ? moved.epoch : s.epoch + 1,
    );
  const movedExpired = moved !== null && typeof moved.exp === "number" && now >= moved.exp * 1000;
  const standing = hubStanding(home);
  if (s.not_answering !== null) {
    out.push({
      level: "warning",
      code: "hub_not_answering",
      host,
      message: say("hub_not_answering", { pid: String(s.not_answering.pid), path: s.log }),
    });
  } else if (moved === null && (s.enabled || s.running) && standing.state === "left") {
    out.push({
      level: "warning",
      code: "hub_left",
      host,
      message: say(s.running ? "hub_left_running" : "hub_left_enabled", {
        what: leftHub(standing, language),
      }),
    });
  } else if (s.enabled && !s.running && !(allFollowed || movedExpired)) {
    out.push({
      level: "error",
      code: "hub_not_running",
      host,
      message: say("hub_not_running", { path: s.log }),
    });
  }
  if (moved !== null) {
    out.push({
      level: "info",
      code: "hub_handed_over",
      host,
      message: say(allFollowed ? "hub_handed_over_done" : "hub_handed_over"),
    });
  }
  // Not one handed over: that has a successor by right.
  for (const o of s.moved_away === null ? s.others : []) {
    const works = s.running && !s.waiting;
    out.push({
      level: "warning",
      code: "hub_superseded",
      host,
      message: say(
        o.not_mine ? "hub_other_not_yours" : works ? "hub_other_works" : "hub_other_waits",
        {
          ...{ code: o.code, origin: o.origin },
        },
      ),
    });
  }
  const other = otherVersion(s, hubDir(home), language);
  if (other !== null) {
    out.push({
      level: "warning",
      code: "hub_version",
      host,
      message: say("hub_says", { what: other }),
    });
  }
  // Unknown (config.json not adopted) is taken as attached, as hub start takes it.
  // A hub already handed over holds no active network data of its own, so neither same-user
  // isolation nor idle-sleep suppression applies to what is left of it (#1311).
  const attached = !Array.isArray(configuredAccounts) || configuredAccounts.length > 0;
  if (moved === null && attached) {
    out.push({
      level: "warning",
      code: "hub_same_user",
      host,
      message: say("hub_same_user"),
    });
  }
  if (moved === null && s.idle_sleep?.state === "unavailable") {
    out.push({
      level: "info",
      code: "hub_idle_sleep",
      host,
      message: say("hub_idle_sleep", { why: visible(s.idle_sleep.reason) }),
    });
  }
  // Only with other devices to lose it, and not one handed over.
  if (s.moved_away === null && (hubContents(home)?.others ?? 0) > 0) {
    const b = s.last_backup;
    const old = b !== null && now - Date.parse(b.at) > BACKUP_OLD_MS;
    const message =
      b === null
        ? say("hub_no_backup")
        : !b.current
          ? say("hub_backup_of_no_use")
          : old
            ? say("hub_backup_old", { time: localTime(b.at) })
            : null;
    if (message !== null) {
      out.push({
        level: "info",
        code: "hub_backup",
        host,
        message,
      });
    }
  }
  const kept = copyKept(home, language);
  if (kept !== null) out.push({ level: "info", code: "hub_copy_kept", host, message: kept });
  const listen = hub.file.listen;
  // Only an address it stopped listening on (listen.lost): a hub on loopback from the start
  // (--listen 127.0.0.1) has none. A hub already handed over only points the way, so losing its
  // old LAN address is not an error (#1311).
  if (moved === null && listen.address === null && typeof listen.lost === "string") {
    out.push({
      level: "error",
      code: "hub_lan_lost",
      host,
      message: listen.explicit
        ? say("hub_listen_lost", { address: visible(listen.lost) })
        : say("hub_address_lost", {
            address: visible(listen.lost),
            interface:
              listen.interface == null ? ours(say("its_interface")) : visible(listen.interface),
          }),
    });
  }
  return out;
}

/**
 * Two hubs advertising one network (5.11: the old one back after a restore): a warning. mDNS that
 * cannot be used: an info, the check skipped.
 */
export async function duplicateHubChecks(
  language: Language,
  networkId: string,
  find: () => Promise<Found[]> = () => doctorLanHooks.find(),
): Promise<Finding[]> {
  const say = doctorWords(language);
  let found: Found[];
  try {
    found = await find();
  } catch {
    return [
      {
        level: "info",
        code: "mdns_unavailable",
        host: "hub",
        message: say("mdns_unavailable"),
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
      message: say("hub_twice", {
        n: prints.length,
        list: inARow(
          prints.map((p) => `${visible(p)}…`),
          language,
        ),
      }),
    },
  ];
}
