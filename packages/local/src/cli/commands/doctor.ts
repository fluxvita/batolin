// `batolin doctor` (4.13, 4.15): the data directory and endpoint pass the checks of 4.2
// (connecting does them), the local process answers, the rules files and config.json (rules.check,
// which includes the host-dependent checks against what each adapter declared), and the adapters
// (local.status): which are online, the hosts of declared seats with no adapter online, the
// environments an adapter cannot list, and session-only variables that an adapter's account_env
// names, and the variables the hosts' resident processes carry beyond the base ones (4.11). Only
// the account_env of the adapters online is known (local.status lists no other), so an offline
// adapter's account variables are not checked. `doctor --probe` is not here.
//
// The cloud (4.13 "batolin doctor 的云端检查", 5.10), from local.status's cloud, rules.check and
// the seats' state objects: cloud.json or the device key unusable, revoked and
// reregister_required are errors; replaced and not_admitted warnings; a clock more than 30 s
// from the cloud's a warning, more than 60 s an error (the cloud takes proofs within 60 s). The
// rules files of lines on the cloud that differ from the cloud's come in rules.check; a declared
// seat that could not be registered, with its last_error, from its state object (asked of the
// lines with seats: line.list does not say which lines are on the cloud). What the cloud gives
// (a problem, a last_error) is shown without characters that are not seen as they are, and cut.
//
// Every finding has a level (4.13, checks.ts): error, warning or info; --json lists them all in
// `checks`, each {level, code, message, …}. Only errors change the exit code (5).

import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { DEFAULT_PERMISSION_MODE } from "../../adapters/codex/declaration.ts";
import { optionProblem, sandboxOption } from "../../adapters/codex/sandbox.ts";
import { type Check, countLevels, hasErrors, rulesChecks } from "../../checks.ts";
import { type Client, RequestError } from "../../client.ts";
import { type Upstream, upstreamOf } from "../../cloud/deployment.ts";
import type { Registering } from "../../cloud/existing.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { existingDataDirId } from "../../data-id.ts";
import { readOwnFile } from "../../files.ts";
import { isDisabled, resolveEndpoint, resolveHome } from "../../home.ts";
import { hookEntryProblems } from "../../hook-entry.ts";
import { hubDir } from "../../hub/lan/control.ts";
import { readHub } from "../../hub/lan/hub-data.ts";
import type { LocalStatus } from "../../local/admin.ts";
import { goneHost } from "../../local/host-exe.ts";
import type { HoursView } from "../../local/hours-requests.ts";
import {
  type Guarded,
  guardedBy,
  SANDBOX_COVERS,
  sandboxCovers,
} from "../../local/sandbox-cover.ts";
import { builtinSeatFacts } from "../../local/seat-session.ts";
import { readPasskey, SETUP_PASSKEY } from "../../local/setup-passkey.ts";
import type { RunEvent } from "../../local/store/store.ts";
import type { WildcardStatus } from "../../local/wildcard.ts";
import { NO_BATOLIN, type SandboxFacts, writingSandbox } from "../../local/writable.ts";
import { quoted } from "../../names.ts";
import { comeBack, dayOf, dayText, nearStep } from "../../near-limit.ts";
import {
  type Config,
  type DeclaredSeat,
  type Start,
  validateConfig,
} from "../../protocol/config.ts";
import { seen } from "../../seen.ts";
import { SETUP_ANSWERS, saidNo } from "../../setup-answers.ts";
import { VERSION } from "../../version.ts";
import { type PluginState, pluginState } from "../antigravity-plugin.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { accountChecks } from "../doctor-accounts.ts";
import { connectionChecks, refusedCheck, reservedCheck } from "../doctor-connections.ts";
import {
  duplicateHubChecks,
  hubMachineChecks,
  type LanCloud,
  lanCloudChecks,
} from "../doctor-lan.ts";
import { seatKey, type UntrustedSeat, untrustedSeats } from "../doctor-trust.ts";
import { wildcardChecks } from "../doctor-wildcard.ts";
import {
  endingLines,
  endingLineText,
  leftLines,
  leftLineText,
  stoppedRemovals,
  stoppedRemovalText,
  undeclaredSeats,
  undeclaredSeatText,
} from "../ending-lines.ts";
import { hookChecks } from "../hook-check.ts";
import { type HostNoteView, READ_ONLY_BATCHES, readOnlyFinding } from "../host-note.ts";
import { joinRefusedLine, joinsRefused } from "../joins-refused.ts";
import { chosenLanguage, PASSED_OVER } from "../language.ts";
import { otherPlugins } from "../loaded-plugins.ts";
import { neverSet } from "../no-confirm-key.ts";
import { putAwayOfLate } from "../notices.ts";
import { opensUnasked, waitingOpeningLine, waitingOpenings } from "../opened.ts";
import { localTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { blockedFinding, blockPasses } from "../reply-blocked.ts";
import { isSession } from "../setup-run.ts";
import { type SkillState, skillState } from "../skill.ts";
import { startFailure, turnStopped, waitingForSession } from "../text.ts";
import { NOT_BY_NAME, unclaimedNames } from "../unclaimed-names.ts";
import { paint, personLooks, signOf, waiting } from "../waiting.ts";
import { waitingInviteLine, waitingInvites } from "../waiting-invites.ts";
import { inARow, type Language, type Ours, ours } from "../words/catalogue.ts";
import { en as doctorEnglish, doctorWords } from "../words/doctor.ts";
import { hookState } from "./account.ts";
import { geminiConfigDir } from "./antigravity-setup.ts";
import { deviceKeyIn, deviceKeyJson, deviceKeyText } from "./device.ts";
import { doctorProbe } from "./doctor-probe.ts";
import { type ConfiguredAccounts, hookDirs, hookOwner } from "./hook-setup.ts";
import { ignoredHours, longWaits } from "./hours.ts";
import { type CheckResult, formatProblems } from "./rules.ts";

/** An online adapter as local.status gives it (4.14), with the fields doctor reads. */
interface OnlineAdapter {
  host: string;
  version: string | null;
  builtin: boolean;
  online_since: string;
  /** The environments of `scan` its last adapter.sessions did not list. */
  unlisted: Record<string, string>[];
  account_env: string[];
  /** What it declared it can do by default (4.14); null from an older local process. */
  default_capabilities: { push: string[] } | null;
}

/**
 * A finding of doctor's own checks: a Check with what it is about in `host` (the host kind; for
 * not_registered and the like the line; for version_differs `local`; for the cloud `cloud`).
 */
type Finding = Check & { host: string };

/** local.status's cloud (4.14), as doctor reads it. */
interface CloudStatus {
  state: string;
  origin: string | null;
  device_id: string | null;
  problem?: string | null;
  skew_ms?: number | null;
  /** cloud.json's mode (cloud, lan); absent from an older local process. */
  mode?: string | null;
  /** Remote seats whose $sys.seat is not followed for the cap (5.10, !237). */
  remote_follow_dropped?: { line: string; seat: string }[];
  /** Why leaving.json cannot be read (0035); absent from an older local process. */
  leaving_problem?: string | null;
  /** On the hub's list, and this computer has one of its own (5.0); absent from an older one. */
  not_asked?: string[];
  /** The names being registered on a line joined (5.0); absent from an older local process. */
  registering?: Registering[];
}

/** A resident process as local.status gives it (4.11), with the fields doctor reads. */
interface ResidentStatus {
  host: string;
  pid: number;
  /** Its account environment: the adapter's account_env variables it carries (4.11). */
  host_env?: Record<string, string> | null;
  env_read: string;
  extra_env: { name: string; session_only: boolean }[];
}

/** Proxies and certificates: they change where an instance's traffic goes and whom it trusts. */
const NETWORK_ENV =
  /^(https?_proxy|all_proxy|no_proxy|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|SSL_CERT_FILE|SSL_CERT_DIR|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE)$/i;
/** How an instance reaches the model: Anthropic's settings and the cloud providers' credentials. */
const ACCESS_ENV =
  /^(ANTHROPIC_\w+|CLAUDE_CODE_USE_\w+|AWS_\w+|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_CLOUD_\w+|CLOUD_ML_\w+|VERTEX_\w+|AZURE_\w+)$/;

/**
 * The resident processes' variables beyond the base ones (4.11), by what they do: the way to the
 * model and BATOLIN_* a warning, with what to do; proxies and certificates (either case) info:
 * background sessions go on using them, which is usually meant. The adapter's account_env
 * variables are not extra: info saying which account the process serves. The rest (a
 * terminal's, a desktop's) are notes with --verbose; --json has them all in local.status.
 */
export function residentChecks(
  language: Language,
  resident: readonly ResidentStatus[],
  adapters: readonly { host: string; account_env: string[] }[],
  verbose: boolean,
): { checks: Finding[]; notes: string[] } {
  const say = doctorWords(language);
  const checks: Finding[] = [];
  const notes: string[] = [];
  for (const r of resident) {
    const { host } = r;
    const pid = String(r.pid);
    if (r.env_read === "none") {
      notes.push(say("resident_unread", { host, pid }));
      continue;
    }
    const account = new Set(
      adapters.filter((a) => a.host === r.host).flatMap((a) => a.account_env),
    );
    const how = r.env_read === "best_effort" ? say("resident_best_effort") : "";
    // Which account it serves, when not the default one: its host_env (the account_env
    // variables it carries), with their values (a configuration directory, not a secret), shown
    // as text from elsewhere.
    const serves = Object.entries(r.host_env ?? {}).filter(([, v]) => v !== "");
    if (serves.length > 0) {
      checks.push({
        level: "info",
        code: "resident_account",
        host: r.host,
        message: say("resident_serves", {
          ...{ host, pid, how },
          env: serves.map(([k, v]) => `${k}=${shown(v)}`).join(" "),
        }),
      });
    }
    const extra = r.extra_env.filter((e) => !account.has(e.name));
    const access = extra.filter((e) => ACCESS_ENV.test(e.name) || e.name.startsWith("BATOLIN_"));
    const network = extra.filter((e) => NETWORK_ENV.test(e.name));
    const rest = extra.filter((e) => !access.includes(e) && !network.includes(e));
    if (access.length > 0) {
      checks.push({
        level: "warning",
        code: "resident_env",
        host: r.host,
        message: say("resident_env", {
          ...{ host, pid, how },
          names: inARow(
            access.map((e) => e.name),
            language,
          ),
        }),
      });
    }
    if (network.length > 0) {
      checks.push({
        level: "info",
        code: "resident_proxy",
        host: r.host,
        message: say("resident_proxy", {
          ...{ host, pid, how },
          names: inARow(
            network.map((e) => e.name),
            language,
          ),
        }),
      });
    }
    if (verbose && rest.length > 0) {
      const names = rest.map((e) =>
        e.session_only ? say("session_variable", { name: e.name }) : e.name,
      );
      notes.push(say("resident_also", { host, pid, how, names: inARow(names, language) }));
    }
  }
  return { checks, notes };
}

/** local.status's builtin_adapters (4.14), as doctor reads them. */
interface BuiltinAdapterStatus {
  host: string;
  state: string;
  pid: number | null;
  last_exit: number | string | null;
  next_start_at: string | null;
}

/**
 * The builtin adapters (4.13): one in backoff or unavailable is an error when seats of its host
 * are declared, else a warning; with the way to use an external adapter instead.
 */
export function builtinChecks(
  language: Language,
  builtins: readonly BuiltinAdapterStatus[],
  declaredHosts: readonly string[],
  /** The host's executable recorded in hosts.json, when its file is gone. */
  gone: (host: string) => string | null = () => null,
): Finding[] {
  const say = doctorWords(language);
  const found: Finding[] = [];
  for (const b of builtins) {
    if (b.state !== "backoff" && b.state !== "unavailable") continue;
    const level = declaredHosts.includes(b.host) ? "error" : "warning";
    const lost = b.state === "unavailable" ? gone(b.host) : null;
    const why =
      lost !== null
        ? say("builtin_gone", { path: lost })
        : b.state === "unavailable"
          ? say("builtin_not_on_path")
          : say("builtin_exited", {
              code: String(b.last_exit ?? "?"),
              time: localTime(b.next_start_at),
            });
    found.push({
      level,
      code: "builtin_adapter",
      host: b.host,
      message: say("builtin_down", { host: b.host, why }),
    });
  }
  return found;
}

/** A LAN hub's origin as device join --lan takes it: <host>[:<port>], 7443 left out. */
function lanHost(origin: string | null): string {
  const none = "<hub address>";
  if (origin === null) return none;
  try {
    const u = new URL(origin);
    return u.port === "" || u.port === "7443" ? u.hostname : `${u.hostname}:${u.port}`;
  } catch {
    return none;
  }
}

/** Why the hub or cloud does not take this device (5.10), or it cannot connect at all; or null. */
export function connectsNoMore(language: Language, c: CloudStatus): Finding | null {
  const host = "cloud";
  const say = doctorWords(language);
  const hub = c.origin ?? upstreamSaid(language, upstreamOf(c.mode));
  // How it joins again: a LAN hub's device with --lan <host>[:<port>] (7443 left out), a public
  // deployment's at its address.
  const command =
    c.mode === "lan"
      ? `batolin device join --lan ${lanHost(c.origin)}`
      : `batolin device join ${hub}`;
  const problem = c.problem == null ? null : shown(c.problem);
  if (c.state === "unusable" || problem !== null) {
    return {
      level: "error",
      code: "cloud_unusable",
      host,
      message: say("key_unusable", { why: problem ?? say("unknown") }),
    };
  }
  if (c.state === "revoked") {
    return {
      level: "error",
      code: "cloud_revoked",
      host,
      message: say("revoked", { hub, command }),
    };
  } else if (c.state === "reregister_required") {
    return {
      level: "error",
      code: "cloud_reregister_required",
      host,
      message: say("reregister", { hub, command }),
    };
  } else if (c.state === "replaced") {
    return {
      level: "warning",
      code: "cloud_replaced",
      host,
      message: say("replaced"),
    };
  } else if (c.state === "not_admitted") {
    return {
      level: "warning",
      code: "cloud_not_admitted",
      host,
      message: say("not_admitted", { hub }),
    };
  }
  return null;
}

/** Let in with an invitation, and no passphrase set yet (5.11 "第一把确认密钥"): nothing is wrong. */
export function noPassphraseYet(home: string, language: Language): Finding[] {
  if (!neverSet(theRegistration(home).dir)) return [];
  const message = doctorWords(language)("no_passphrase_yet");
  return [{ level: "info", code: "no_passphrase_yet", host: "cloud", message }];
}

/** The cloud checks of 4.13 on local.status's cloud. */
export function cloudChecks(language: Language, c: CloudStatus | undefined): Finding[] {
  if (c === undefined || c.state === "none") return [];
  const out: Finding[] = [];
  const host = "cloud";
  const say = doctorWords(language);
  const upstream = upstreamSaid(language, upstreamOf(c.mode));
  const hub = c.origin ?? upstream;
  const refused = connectsNoMore(language, c);
  if (refused?.code === "cloud_unusable") out.push(refused);
  if (typeof c.leaving_problem === "string") {
    out.push({
      level: "error",
      code: "cloud_leaving_unreadable",
      host,
      message: say("leaving", { why: shown(c.leaving_problem), hub }),
    });
  }
  // 5.0: this computer's own lines the hub names, which it takes no part in unasked.
  for (const line of c.not_asked ?? []) {
    out.push({
      level: "warning",
      code: "cloud_line_not_asked",
      host,
      message: say("not_asked", { line: shown(line), hub }),
    });
  }
  // 5.0: names from before a line was joined that could not be registered there yet.
  for (const r of c.registering ?? []) {
    if (r.last_error === null) continue;
    const unbound = r.kind === "source" && r.last_error === "not_allowed";
    const line = shown(r.line);
    const when =
      r.next_at === null
        ? ours(say("next_connection"))
        : say("at_time", { time: localTime(r.next_at) });
    out.push({
      level: "warning",
      code: "name_not_registered",
      host,
      message: say("name_not_registered", {
        kind: say(r.kind === "seat" ? "kind_seat" : "kind_source"),
        ...{ name: shown(r.name), line, hub, code: shown(r.last_error) },
        after: unbound
          ? say("unbound", { line })
          : say(r.kind === "seat" ? "no_thread_yet" : "no_sending_yet", { when }),
      }),
    });
  }
  if (refused !== null && refused.code !== "cloud_unusable") out.push(refused);
  const skew = c.skew_ms ?? null;
  if (skew !== null && Math.abs(skew) > 30_000) {
    const seconds = String(Math.round(Math.abs(skew) / 1000));
    out.push({
      level: Math.abs(skew) > 60_000 ? "error" : "warning",
      code: "clock_skew",
      host,
      message: say(skew > 0 ? "clock_behind" : "clock_ahead", { seconds, hub, upstream }),
    });
  }
  return out;
}

/** The hub or the cloud, as `language` has it. */
const upstreamSaid = (language: Language, upstream: Upstream) =>
  doctorWords(language)(upstream === "the hub" ? "the_hub" : "the_cloud");

/** The longest text from the cloud doctor shows. */
const SHOWN_MAX = 200;

/** Text from elsewhere, shown: no character that is not seen as it is, at most SHOWN_MAX. */
export function shown(text: string): string {
  const clean = seen(text);
  return [...clean].length > SHOWN_MAX ? `${[...clean].slice(0, SHOWN_MAX).join("")}…` : clean;
}

/** A state object, with the fields doctor reads (4.14). */
interface SeatObject {
  line: string;
  seat: string;
  instance?: string | null;
  host?: string | null;
  open?: unknown;
  capabilities?: { push?: string[]; take?: string[] } | null;
  launcher?: {
    code?: string;
    last_error?: string | null;
    cwd?: string;
    at?: string;
    reason?: string | null;
    retry?: string;
    message?: string;
    restarts?: number;
    window_ms?: number;
  } | null;
  name_mismatch?: string | null;
  follows_name?: boolean | null;
  reply_blocked?: string | null;
  attention?: unknown;
  session_not_found?: true;
  batches_full?: { batches: number; since: string; launched: boolean } | null;
  failed_deliveries?: number | null;
  /** An operator's object only (4.14): whether it asks, and whom it is open to. */
  asks?: string | null;
  opened_to?: { user: string; name: string }[] | null;
  host_note?: HostNoteView | null;
  /** The instance's account, its configuration directory (an operator's object, 4.14). */
  account?: string | null;
}

/** The line's wake-ups of the day, nearly used up or used up (4.10): said once for the line. */
export function dayCheck(language: Language, line: string, objects: readonly object[]): Finding[] {
  const say = doctorWords(language);
  const day = dayOf(objects);
  const text = day === null ? null : dayText(day, line, language);
  if (day === null || text === null) return [];
  const used = nearStep(day) === "used_up";
  return [
    {
      level: used ? "warning" : "info",
      code: "line_day",
      host: line,
      message: say(used ? "day_used" : "day_near", {
        day: used ? text : `${text}${comeBack(day, language)}`,
      }),
    },
  ];
}

/** The hours without work; null of an earlier batolin, which has none. */
async function hoursThere(client: Client): Promise<HoursView | null> {
  try {
    return (await client.request("hours.get")) as HoursView;
  } catch (err) {
    if (err instanceof RequestError) return null;
    throw err;
  }
}

/** What is set of them and is not in effect (4.13, 0061): its person counts on it. */
async function ignoredCheck(client: Client, language: Language): Promise<Finding[]> {
  const h = await hoursThere(client);
  return (h === null ? [] : ignoredHours(h, language)).map((message) => ({
    ...{ level: "warning", code: "hours_ignored", host: "local", message },
  }));
}

/** The seats of the line whose messages have waited long, as they take no work (4.13, 0061). */
async function longCheck(client: Client, line: string, language: Language): Promise<Finding[]> {
  const h = await hoursThere(client);
  if (h === null) return [];
  const waiting_long = h.waiting_long.filter((w) => w.line === line);
  return longWaits({ ...h, waiting_long }, language).map((message) => ({
    ...{ level: "warning", code: "hours_long", host: line, message },
  }));
}

/** Whether a session's name is a seat's, `<line>:<seat>` (4.2). */
export function namesSeat(name: string): boolean {
  const at = name.indexOf(":");
  return at >= 0 && isName(name.slice(0, at)) && isName(name.slice(at + 1));
}

/**
 * The hosts batolin puts a hook, or a plugin with one, into, by which a session takes messages at
 * the start of a turn. The seats of any other have no `take`, and nothing to be installed.
 */
const HOOKED: readonly string[] = ["claude-code", "antigravity"];
const takesByHook = (host: string | null | undefined): host is string =>
  typeof host === "string" && HOOKED.includes(host);

/**
 * The seat checks of 4.11 (as !260 gives them), all warnings: a session a person opened that
 * was taken for a seat (an instance with a host session and no `open`) whose hook has never
 * reported (`take` empty), of a host that has one; a seat failed because the host was not trusted
 * in its directory.
 */
export function seatChecks(
  language: Language,
  objects: readonly SeatObject[],
  upstream: Upstream = "the cloud",
  /**
   * Whether the instance's host brings messages in at a turn's start: batolin's hook in the
   * account at `configDir` (Claude Code, account ls), batolin's plugin of this version
   * (Antigravity, whose one login has no directory of its own here).
   */
  hookInstalled: (host: string, configDir: string | null) => boolean = () => false,
  /** The seats in a directory not trusted yet (doctor-trust.ts); those said here are taken out. */
  untrusted: Map<string, UntrustedSeat> = new Map(),
  /** Why the endpoint of a seat could not be made (4.14 `socket_failed`), from the run log. */
  causes: ReadonlyMap<string, string> = new Map(),
): Finding[] {
  const say = doctorWords(language);
  const found: Finding[] = [];
  for (const o of objects) {
    const { seat, line } = o;
    const where = say("where", { seat, line });
    // A seat named source or person from before the name was reserved (4.3, 0037, 0042): a seat's object has
    // `instance` (null or not); a source's has none, and a source may be named source.
    if ((o.seat === "source" || o.seat === "person") && "instance" in o) {
      found.push({
        level: "warning",
        code: "reserved_seat_name",
        host: o.host ?? o.line,
        message: say(o.seat === "source" ? "reserved_source" : "reserved_person", { where }),
      });
    }
    // Nothing reaches it, whatever its hook and name say: that alone is to be put right.
    if (o.session_not_found === true) {
      found.push({
        level: "warning",
        code: "session_not_found",
        host: o.host ?? o.line,
        message: say("session_not_found", { where }),
      });
      continue;
    }
    const take = o.capabilities?.take ?? [];
    // dsh has no hook, and its seats never take (4.11 "dsh"): batolin's plugin in the dsh that has
    // the session brings the messages. Not reached: closed, as any may be, or open without it.
    if (o.instance && o.host === "dsh") {
      // One that cannot answer is sent nothing either: said for that reason, below.
      if (o.capabilities?.push?.length === 0 && typeof o.reply_blocked !== "string") {
        found.push({
          level: "info",
          code: "not_reached",
          host: o.host,
          message: say("not_reached", { where }),
        });
      }
    } else if (
      o.instance &&
      takesByHook(o.host) &&
      (o.open ?? null) === null &&
      take.length === 0
    ) {
      // Its account has the hook (Antigravity: the plugin): a session just taken has not had a
      // turn yet, nothing to fix.
      if (hookInstalled(o.host, typeof o.account === "string" ? o.account : null)) {
        found.push({
          level: "info",
          code: "not_reported_yet",
          host: o.host,
          message: say("not_reported_yet", { where }),
        });
        continue;
      }
      // Antigravity has no hook command: its plugin is put there by account add --host.
      found.push({
        level: "warning",
        code: "no_hook",
        host: o.host,
        message: say(o.host === "antigravity" ? "no_plugin" : "no_hook", { where }),
      });
    }
    // 4.2: named as another seat, and did not go there though it follows its name. Any
    // other stays whatever it is named (0057): no mistake. An older local process does not say.
    if (
      typeof o.name_mismatch === "string" &&
      namesSeat(o.name_mismatch) &&
      (o.follows_name === undefined || o.follows_name === true)
    ) {
      found.push({
        level: "warning",
        code: "name_mismatch",
        host: o.host ?? o.line,
        message: say("name_mismatch", {
          ...{ where, name: shown(o.name_mismatch) },
          upstream: upstreamSaid(language, upstream),
        }),
      });
    }
    // It cannot answer: who writes to it would wait for nothing.
    if (typeof o.reply_blocked === "string") {
      const cause = causes.get(seatKey(o.line, o.seat));
      found.push({
        level: blockPasses(o.reply_blocked) ? "info" : "warning",
        code: "reply_blocked",
        host: o.host ?? o.line,
        line: o.line,
        seat: o.seat,
        message: say("where_is", {
          where,
          what: blockedFinding(
            o.reply_blocked,
            cause === undefined ? null : shown(cause),
            language,
            o.host ?? null,
          ),
        }),
      });
    }
    // Open to somebody, and it runs commands without asking (5.11, decision 0065): until it is not.
    if (opensUnasked(o)) {
      const users = (o.opened_to ?? []).map((u) => shown(u.name));
      found.push({
        level: "warning",
        code: "open_unasked",
        host: o.host ?? o.line,
        line: o.line,
        seat: o.seat,
        message: say("open_unasked", { seat, line, user: inARow(users, language) }),
      });
    }
    // 4.14 "送入": at the limit of batches handed and not finished, so nothing more is pushed.
    if (o.batches_full) {
      const { batches, since, launched } = o.batches_full;
      // Not by `open`: a host without an open command (dsh) has none for those batolin starts.
      const fix = launched ? say("stop_and_start", { seat, line }) : say("open_again");
      found.push({
        level: "warning",
        code: "batches_full",
        host: o.host ?? o.line,
        message: say("batches_full", {
          ...{ where, fix },
          batches: String(batches),
          time: localTime(since),
        }),
      });
    }
    // A seat that is to change files, and has not for some batches (4.11 "OpenCode").
    const noted = o.host_note;
    if (noted?.note === "read_only_for_now" && noted.batches >= READ_ONLY_BATCHES) {
      found.push({
        level: "warning",
        code: "read_only_for_now",
        host: o.host ?? o.line,
        message: readOnlyFinding(where, noted, language),
      });
    }
    // 4.16: its last turn ended in an error, and what it was given is not done.
    const stopped = turnStopped(o.attention, language);
    if (stopped !== null) {
      const { error, since } = stopped;
      const fix =
        error === "transient"
          ? null
          : error === "quota"
            ? say("turn_fix_quota")
            : error !== "account"
              ? say("turn_fix_look", { seat, line })
              : o.host === "dsh"
                ? say("turn_fix_dsh")
                : say("turn_fix_account", { host: shown(o.host ?? "") });
      found.push({
        level: "warning",
        code: "turn_stopped",
        host: o.host ?? o.line,
        message:
          fix === null
            ? say("turn_stopped_only", { where, what: ours(stopped.text), time: since })
            : say("turn_stopped", { where, what: ours(stopped.text), time: since, fix: ours(fix) }),
      });
    }
    // 4.14 "送不进去": stopped at failed.
    if (typeof o.failed_deliveries === "number" && o.failed_deliveries > 0) {
      const n = o.failed_deliveries;
      found.push({
        level: "warning",
        code: "failed_deliveries",
        host: o.host ?? o.line,
        message: say("failed_deliveries", { where, seat, line, n }),
      });
    }
    // 4.14: its last launch failed, whether the launcher tries again by itself or not.
    const failure = startFailure(o.launcher, o.seat, o.line, language);
    if (failure !== null && o.launcher !== null && o.launcher !== undefined) {
      const l = o.launcher;
      const covers = l.reason === SANDBOX_COVERS;
      found.push({
        level: covers ? "error" : "warning",
        code: covers ? SANDBOX_COVERS : "start_failed",
        host: o.line,
        ...(covers ? { line: o.line, seat: o.seat } : {}),
        message: say("where_does", { where, what: failure }),
      });
    } else if (o.launcher?.code === "too_many_restarts") {
      // Started, and gone again each time: nothing the launcher knows says why.
      found.push({
        level: "warning",
        code: "too_many_restarts",
        host: o.line,
        message: say("too_many_restarts", {
          ...{ where, seat, line },
          restarts: String(o.launcher.restarts),
          minutes: String(Number(o.launcher.window_ms) / 60_000),
        }),
      });
    }
    // 4.8: no failure, but nobody else ends it, and its messages wait.
    const waiting = waitingForSession(o.launcher, o.seat, o.line, language);
    if (waiting !== null) {
      found.push({
        level: "warning",
        code: "waiting_for_session",
        host: o.line,
        message: say("where_waits", { where, what: waiting }),
      });
    }
    if (o.launcher?.code === "host_untrusted") {
      const dir =
        typeof o.launcher.cwd === "string" ? shown(o.launcher.cwd) : ours(say("its_directory"));
      const u = untrusted.get(seatKey(o.line, o.seat));
      untrusted.delete(seatKey(o.line, o.seat));
      const why = u?.why ?? say("host_untrusted", { dir });
      const fix = u?.fix ?? say("trust_host");
      found.push({
        level: "warning",
        code: "host_untrusted",
        host: o.line,
        message: say("untrusted_failed", { where, why, fix, seat, line }),
      });
    }
  }
  return found;
}

/** The options of `codex exec` with which it does not ask for a git repository. */
const CODEX_NO_REPO = [
  "--skip-git-repo-check",
  "--dangerously-bypass-approvals-and-sandbox",
  "--yolo",
];

/** What codexRepoChecks reads of a declared seat. */
interface RepoSeat {
  line: string;
  name: string;
  kind: string;
  start: {
    argv: readonly string[];
    cwd: string;
    permission_mode?: string | null;
    env?: Readonly<Record<string, string>>;
  } | null;
}

/**
 * A declared Codex seat whose start.cwd is in no git repository: `codex exec` refuses it, and
 * accepting Codex's trust prompt there does not change that (research/codex-probes). Told before
 * the seat is started; batolin does not add the option by itself. A directory that is not there
 * is not this check's.
 */
export function codexRepoChecks(
  language: Language,
  config: {
    seats: readonly RepoSeat[];
    wildcards: readonly (Omit<RepoSeat, "name"> & { prefix: string })[];
  },
): Finding[] {
  const say = doctorWords(language);
  const seats = [
    ...config.seats.map((s) => ({ ...s, named: s.name })),
    ...config.wildcards.map((w) => ({ ...w, named: `${w.prefix}…` })),
  ];
  return seats.flatMap((s) => {
    if (s.kind !== "codex" || s.start === null) return [];
    const { argv, cwd } = s.start;
    if (argv.some((a) => CODEX_NO_REPO.includes(a)) || !existsSync(cwd)) return [];
    for (let at = realpathSync(cwd); ; at = dirname(at)) {
      if (existsSync(join(at, ".git"))) return [];
      if (dirname(at) === at) break;
    }
    return [
      {
        level: "warning" as const,
        code: "codex_no_repository",
        host: "codex",
        message: say("codex_no_repository", {
          where: say("where", { seat: s.named, line: s.line }),
          dir: shown(cwd),
        }),
      },
    ];
  });
}

/**
 * The sandbox of the declared Codex seats (4.11): why one is not started (sandbox options in
 * start.argv), and what a sandboxed one does without.
 */
export function codexSandboxChecks(language: Language, seats: readonly RepoSeat[]): Finding[] {
  const words = doctorWords(language);
  return seats.flatMap(({ line, name, kind, start }) => {
    if (kind !== "codex" || start === null) return [];
    const mode = start.permission_mode ?? DEFAULT_PERMISSION_MODE;
    const where = words("where", { seat: name, line });
    const say = (level: "warning" | "info", code: string, message: string) => [
      { level, code, host: "codex", message },
    ];
    const option = sandboxOption(start.argv.slice(1));
    if (option !== null) {
      return say(
        "warning",
        "codex_sandbox_option",
        words("cannot_start", { where, why: optionProblem(option) }),
      );
    }
    if (mode === "danger-full-access") return [];
    return [
      ...(mode === "workspace-write"
        ? say("info", "codex_no_network", words("codex_no_network", { where }))
        : []),
      ...(projectConfig(start.cwd)
        ? say("info", "codex_project_config", words("codex_project_config", { where }))
        : []),
    ];
  });
}

/** Whether the directory, or one above it up to its repository's, has a `.codex/config.toml`. */
function projectConfig(cwd: string): boolean {
  if (!existsSync(cwd)) return false;
  for (let at = realpathSync(cwd); ; at = dirname(at)) {
    if (existsSync(join(at, ".codex", "config.toml"))) return true;
    if (existsSync(join(at, ".git")) || dirname(at) === at) return false;
  }
}

/** A word of a variable's name that says it holds a key, and those that say it only points at one. */
const SECRET_WORD = /^(?:(?:api)?key|secret|token|password|passwd)$/i;
const POINTS_AT = /^(?:id|name|path|file|dir|url)$/i;

/** By the name alone: `ANTHROPIC_AUTH_TOKEN`, not `MAX_OUTPUT_TOKENS` or `SSH_KEY_PATH`. */
function namesASecret(variable: string): boolean {
  const words = variable.split("_");
  if (words.some((w) => /^public$/i.test(w))) return false;
  return words.some((w) => SECRET_WORD.test(w)) && !POINTS_AT.test(words.at(-1) ?? "");
}

/**
 * Keys written as values into the start.env of declared seats (4.11): they stay in config.json and
 * its copy. The variables are named, never their values.
 */
export function keyInEnvChecks(
  language: Language,
  config: {
    seats: readonly RepoSeat[];
    wildcards: readonly (Omit<RepoSeat, "name"> & { prefix: string })[];
  },
): Finding[] {
  const say = doctorWords(language);
  const seats = [
    ...config.seats.map((s) => ({ ...s, named: s.name })),
    ...config.wildcards.map((w) => ({ ...w, named: `${w.prefix}…` })),
  ];
  return seats.flatMap(({ line, kind, named, start }) => {
    const found = Object.entries(start?.env ?? {})
      .filter(([name, value]) => value !== "" && namesASecret(name))
      .map(([name]) => name);
    if (found.length === 0) return [];
    const where = say("where", { seat: named, line });
    const variables = ours(inARow(found, language));
    return [
      {
        level: "warning" as const,
        code: "key_in_env",
        host: kind,
        message: say("key_in_env", { where, variables }),
      },
    ];
  });
}

/**
 * Seats whose start.argv gives Claude Code a permission mode that start.permission_mode does not
 * say (4.13): batolin does not read a host's options, so it does not know a read-only one.
 */
export function modeInArgvChecks(
  language: Language,
  seats: readonly Pick<DeclaredSeat, "line" | "name" | "kind" | "start">[],
): Finding[] {
  return seats
    .filter(
      ({ kind, start }) =>
        kind === "claude-code" &&
        start !== null &&
        start.permission_mode === null &&
        start.argv.some((a) => a === "--permission-mode" || a.startsWith("--permission-mode=")),
    )
    .map(({ line, name }) => ({
      level: "warning",
      code: "permission_mode_in_argv",
      host: "claude-code",
      message: doctorWords(language)("mode_in_argv", { seat: `${line}:${name}` }),
    }));
}

/**
 * Declared seats, wildcard ones too, whose sandbox could write batolin's own: not started (4.8).
 * Before one is tried; the state object of one that is declared says the same.
 */
export function coveringChecks(
  language: Language,
  config: Pick<Config, "seats" | "wildcards">,
  guarded: Guarded,
  factsOf: (host: string) => SandboxFacts | undefined = builtinSeatFacts,
): Finding[] {
  const say = doctorWords(language);
  return [
    ...config.seats.map((s) => ({ ...s, named: s.name })),
    ...config.wildcards.map((w) => ({ ...w, named: `${w.prefix}…` })),
  ].flatMap(({ line, named, kind, start }) => {
    const why = start === null ? null : sandboxCovers(kind, factsOf(kind), start, guarded);
    return why === null
      ? []
      : [
          {
            level: "error" as const,
            code: SANDBOX_COVERS,
            host: kind,
            line,
            seat: named,
            message: say("not_started", {
              where: say("where", { seat: shown(named), line }),
              why: seen(why),
            }),
          },
        ];
  });
}

/** How far back doctor looks for callers whose processes could not be read. */
const LOOKUP_WINDOW_MS = 60 * 60 * 1000;
/** So many failures and no more, all over by now, are a busy moment, not a warning. */
const LOOKUP_FEW = 2;

/**
 * Callers whose processes could not be read (4.14 `process_lookup_failed`): they counted as
 * sessions, a person's own commands too. One finding, with the last one's reason: a warning, or
 * info when there were few and none since `started`, when this doctor began to connect itself.
 */
export function lookupChecks(
  language: Language,
  events: readonly RunEvent[],
  started: string,
): Finding[] {
  const say = doctorWords(language);
  const last = [...events].sort((a, b) => (a.ts < b.ts ? -1 : 1)).at(-1);
  if (last === undefined) return [];
  const why = last.message ?? say("ps_failed");
  if (events.length <= LOOKUP_FEW && last.ts < started) {
    return [
      {
        level: "info",
        code: "process_lookup_failed",
        host: "local",
        message: say("lookup_over", { n: events.length, time: localTime(last.ts), why }),
      },
    ];
  }
  return [
    {
      level: "warning",
      code: "process_lookup_failed",
      host: "local",
      message: say("lookup_failed", { n: events.length, time: localTime(last.ts), why }),
    },
  ];
}

/**
 * Seats run without some entries of PATH, as their session can write there (4.11), by what was
 * recorded last. Said with what
 * to do in the session; a warning when it does not find batolin, and so cannot answer.
 */
export function shortenedChecks(language: Language, events: readonly RunEvent[]): Finding[] {
  const say = doctorWords(language);
  const last = new Map<string, RunEvent>();
  for (const e of [...events].sort((a, b) => (a.ts < b.ts ? -1 : 1))) {
    if (e.reason === "path_shortened") last.set(seatKey(e.line ?? "", e.seat ?? ""), e);
  }
  return [...last.values()].flatMap((e) => {
    const left = e.message ?? "";
    if (left === "") return [];
    const mute = left.endsWith(NO_BATOLIN);
    const text = {
      where: say("where", { seat: e.seat ?? "", line: e.line ?? "" }),
      time: localTime(e.ts),
      // What the run log says after them, in English, is in the Chinese sentence itself.
      paths: shown(mute && language === "zh" ? left.slice(0, -NO_BATOLIN.length - 2) : left),
    };
    return [
      {
        level: mute ? ("warning" as const) : ("info" as const),
        code: "path_shortened",
        host: e.line ?? "default",
        message: say(mute ? "path_mute" : "path_shortened", text),
      },
    ];
  });
}

/** A seat's last record of `reason` since `from`, however much it has done since: newest first. */
async function lastOf(on: Client, seat: string, reason: string, from: string): Promise<RunEvent[]> {
  for (let before: string | null | undefined; before !== null; ) {
    const page = (await on.request("log.query", {
      ...{ seat, from, limit: 1000 },
      ...(before === undefined ? {} : { before }),
    })) as { events: RunEvent[]; next: string | null };
    const found = page.events.filter((e) => e.reason === reason);
    if (found.length > 0) return found;
    before = page.next ?? null;
  }
  return [];
}

/**
 * An online adapter whose default capabilities lack `turn` (4.11: Claude Code on a version not
 * in the table of versions `later` was probed on): info, worded by what it means for the person
 * first, with the probe to run if they want it.
 */
export function turnChecks(language: Language, adapters: readonly OnlineAdapter[]): Finding[] {
  return adapters
    .filter((a) => a.default_capabilities !== null && !a.default_capabilities.push.includes("turn"))
    .map((a) => ({
      level: "info" as const,
      code: "turn_unavailable",
      host: a.host,
      message: doctorWords(language)("turn_unavailable", { host: a.host }),
    }));
}

/**
 * An account environment in words: its variables, or the default one (an empty value is the
 * default, 4.14).
 */
function envText(language: Language, env: Record<string, string>): string | Ours {
  const vars = Object.entries(env)
    .filter(([, v]) => v !== "")
    .map(([k, v]) => `${k}=${shown(v)}`);
  return vars.length === 0 ? ours(doctorWords(language)("default_env")) : vars.join(" ");
}

/** doctor --json's result (4.13). */
export interface DoctorJson {
  command_line: { version: string };
  local: unknown;
  /** Null when the local process could not be asked (its connections at their cap). */
  rules: CheckResult | null;
  checks: Check[];
  device_key: ReturnType<typeof deviceKeyJson>;
}

/** The rules of Antigravity's command line that let all of batolin's commands through. */
const AGY_RULES = ["batolin", "btl"].flatMap((n) => [`command(${n})`, `unsandboxed(${n})`]);
/** Antigravity's settings are read up to this. */
const AGY_SETTINGS_MAX = 4 * 1024 * 1024;

/** The text of `file` when it is an ordinary file of a likely size; else null, never waited for. */
function ordinaryText(file: string): string | null {
  let fd: number;
  try {
    // A FIFO would keep a plain open waiting for somebody to write to it.
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    return st.isFile() && st.size <= AGY_SETTINGS_MAX ? readFileSync(fd, "utf8") : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * doctor's warning where a person has allowed all of batolin's commands in Antigravity's own
 * settings (its command line's settings.json, `file`; 4.13, 8.2): such a rule lets a redirection
 * through as well. Only whether `permissions.allow` has one of them is taken from the file, and
 * nothing is changed in it. Null when it has none, or cannot be read or understood: Antigravity
 * says so itself. Rules added in its other scopes are not looked at.
 */
export function agyRuleCheck(language: Language, file: string): Finding | null {
  let allow: unknown;
  try {
    const { permissions } = JSON.parse(ordinaryText(file) ?? "{}") as {
      permissions?: { allow?: unknown };
    };
    allow = permissions?.allow;
  } catch {
    return null;
  }
  if (!Array.isArray(allow)) return null;
  const found = AGY_RULES.filter((r) => allow.some((x) => typeof x === "string" && x.trim() === r));
  if (found.length === 0) return null;
  return {
    level: "warning",
    code: "agy_allow_rule",
    host: "antigravity",
    message: doctorWords(language)(found.length === 1 ? "agy_rule" : "agy_rules", {
      rules: found.join(language === "zh" ? "、" : " and "),
      file,
    }),
  };
}

/**
 * doctor's finding on batolin's Antigravity plugin (4.13), given whether config.json enables
 * Antigravity and the plugin's state (null: ~/.gemini/config is not there); null when fine.
 */
export function pluginCheck(
  language: Language,
  dir: string,
  enabled: boolean,
  state: PluginState | null,
): Finding | null {
  const host = "antigravity";
  const say = doctorWords(language);
  const path = join(dir, "plugins", "batolin");
  if (state === "occupied") {
    return {
      level: "warning",
      code: "plugin_occupied",
      host,
      message: say("plugin_occupied", { path }),
    };
  }
  if (state === "linked") {
    return {
      level: "warning",
      code: "plugin_linked",
      host,
      message: say("plugin_linked", { dir, path }),
    };
  }
  if (!enabled) {
    return state === "current" || state === "older"
      ? {
          level: "info",
          code: "plugin_unused",
          host,
          message: say("plugin_unused", { path }),
        }
      : null;
  }
  if (state === null) {
    return {
      level: "info",
      code: "plugin_no_config",
      host,
      message: say("plugin_no_config", { dir }),
    };
  }
  if (state === "absent") {
    return {
      level: "warning",
      code: "plugin_missing",
      host,
      message: say("plugin_missing", { path }),
    };
  }
  if (state === "older") {
    return {
      level: "info",
      code: "plugin_older",
      host,
      message: say("plugin_older", { path }),
    };
  }
  return null;
}

/** doctor's finding on batolin's skill in an account directory (4.13), or null when fine. */
export function skillCheck(
  language: Language,
  dir: string,
  state: SkillState | null,
): Finding | null {
  const say = doctorWords(language);
  const file = join(dir, "skills", "batolin", "SKILL.md");
  switch (state) {
    case "absent":
      return {
        level: "warning",
        code: "skill_missing",
        host: "claude-code",
        message: say("skill_missing", { dir }),
      };
    case "older":
      return {
        level: "info",
        code: "skill_older",
        host: "claude-code",
        message: say("skill_older", { file }),
      };
    case "occupied":
      return {
        level: "warning",
        code: "skill_occupied",
        host: "claude-code",
        message: say("skill_occupied", { file }),
      };
    case "linked":
      return {
        level: "warning",
        code: "skill_linked",
        host: "claude-code",
        message: say("skill_linked", { dir: join(dir, "skills") }),
      };
    default:
      return null;
  }
}

/** What the page of doctor is drawn from. */
interface Drawn {
  local: {
    data_dir: string;
    pid: number;
    version: string;
    started_at: string;
    adapters?: Pick<OnlineAdapter, "host" | "version" | "builtin" | "online_since">[];
    builtin_adapters?: Pick<BuiltinAdapterStatus, "host" | "state" | "pid">[];
  };
  device: ReturnType<typeof deviceKeyIn>;
  cloud: Pick<CloudStatus, "state" | "origin" | "mode"> | undefined;
  rules: CheckResult;
  checks: readonly Check[];
  notes: readonly string[];
}

/** As lineOf, with the file a problem is in (checks.ts checkText): start lists what was found. */
export function findingLine(language: Language, c: Check): string {
  const file = c["file"];
  const where = typeof file === "string" ? `${file}: ` : "";
  return seen(doctorWords(language)(c.level, { text: where + c.message }));
}

/** One finding as a line. */
const lineOf = (language: Language, c: Check) =>
  seen(doctorWords(language)(c.level, { text: c.message }));

/** rules.check's problems as findings, a draft unlike the rules in effect in `language`'s words. */
function rulesFindings(problems: CheckResult["problems"], language: Language): Check[] {
  const say = doctorWords(language);
  return rulesChecks({ problems }).map((c, i) => {
    const drift = problems[i]?.drift;
    if (drift === undefined) return c;
    const upstream = ours(upstreamSaid(language, drift.at));
    const keys = inARow(drift.keys, language);
    const its = { upstream, line: drift.line, keys };
    return { ...c, message: say(drift.behind ? "draft_behind" : "draft_differs", its) };
  });
}

/** The drafts unlike the rules in effect, a line each, then what to do, once for all of them. */
function draftLines(drafts: CheckResult["problems"], language: Language): string[] {
  const say = doctorWords(language);
  const first = drafts[0]?.drift;
  if (first === undefined) return [];
  return [
    ...rulesFindings(drafts, language).map((c) => findingLine(language, c)),
    ...(drafts.some((p) => p.drift?.behind === false) ? [say("draft_push")] : []),
    say("draft_pull", { upstream: ours(upstreamSaid(language, first.at)) }),
  ];
}

/** The page a person reads, whole. */
export function doctorPage(
  language: Language,
  { local, device, cloud, rules, checks, notes }: Drawn,
): string {
  const say = doctorWords(language);
  const adapters = local.adapters ?? [];
  const builtins = local.builtin_adapters ?? [];
  const counts = countLevels(checks);
  const drafts = rules.problems.filter((p) => p.drift !== undefined);
  const others = rules.problems.filter((p) => p.drift === undefined);
  // The rules checker says the others in English; that there is none has been said.
  const othersSaid =
    others.length === 0 && (language === "zh" || drafts.length > 0)
      ? []
      : formatProblems({ ...rules, problems: others }).split("\n");
  /** A state in the page's language; one this command does not know, as it is. */
  const word = (of: "state" | "builtin", state: string) => {
    const key = `${of}_${state}`;
    return Object.hasOwn(doctorEnglish, key) ? ours(say(key as "state_connected")) : state;
  };
  const state = (() => {
    if (cloud === undefined) return say("cloud_unknown");
    if (cloud.state === "none") return say("not_joined");
    return say("state_at", { state: word("state", cloud.state), origin: cloud.origin ?? "?" });
  })();
  return [
    say("data_dir", { dir: local.data_dir }),
    say("local_process", {
      ...{ pid: String(local.pid), version: local.version, time: localTime(local.started_at) },
    }),
    say("command_line", { version: VERSION }),
    // Unusable, it is among the findings below, as an error.
    ...(device.kind === "unusable" ? [] : [deviceKeyText(language, device)]),
    say(cloud?.mode === "lan" ? "hub_is" : "cloud_is", { state }),
    say(rules.ok ? (drafts.length > 0 ? "rules_drafts" : "rules_ok") : "rules_problems"),
    ...[...draftLines(drafts, language), ...othersSaid].map((l) => `  ${l}`),
    ...builtins.map(({ host, state, pid }) =>
      pid === null
        ? say("builtin_is", { host, state: word("builtin", state) })
        : say("builtin_pid", { host, state: word("builtin", state), pid: String(pid) }),
    ),
    adapters.length === 0 ? say("adapters_none") : say("adapters_online", { n: adapters.length }),
    ...adapters.map((a) =>
      say(a.builtin ? "adapter_builtin" : "adapter", {
        adapter: a.version === null ? a.host : `${a.host} ${a.version}`,
        time: localTime(a.online_since),
      }),
    ),
    // The rules files' are listed above, with where they are.
    ...checks.filter((c) => c.code !== "rules").map((c) => lineOf(language, c)),
    ...notes.map((n) => say("note", { text: seen(n) })),
    say("counts", {
      errors: say("n_errors", { n: counts.error }),
      warnings: say("n_warnings", { n: counts.warning }),
      n: counts.info,
    }),
  ].join("\n");
}

/**
 * What doctor finds (4.13): the --json result, and its text. The command line's and batolin
 * ui's ("doctor 的结果": the checks are the command line's library, shared).
 */
export async function doctorReport(
  language: Language,
  ctx: CommandContext,
  verbose: boolean,
): Promise<{ json: DoctorJson; text: () => string; problems: boolean }> {
  const say = doctorWords(language);
  // Connecting checks the data directory and the endpoint (4.2): a failure exits 4 with the
  // reason. It starts the local process if needed: whether it can start is part of the check.
  // doctor runs with the disabled mark too, and may start the local process (4.13 uninstall);
  // not for a session: it could then install the hooks back (4.13 "接入命令").
  const started = new Date().toISOString();
  const home = resolveHome(ctx.env);
  const sessionWhileDisabled = isDisabled(home) && (await isSession(ctx, null));
  let client: Client;
  try {
    client = await ctx.connect(
      sessionWhileDisabled ? { autospawn: false, ignoreDisabled: true } : { ignoreDisabled: true },
    );
  } catch (err) {
    // Refused at a cap (4.14): running, and that is the finding.
    if (!(err instanceof RequestError && err.code === "limit_reached")) throw err;
    const check = refusedCheck(language, err);
    const json: DoctorJson = {
      command_line: { version: VERSION },
      local: null,
      rules: null,
      checks: [check],
      device_key: deviceKeyJson(deviceKeyIn(ctx.env)),
    };
    return { json, text: () => lineOf(language, check), problems: true };
  }
  // A local process older than this command line may lack the newer fields: doctor still
  // reports what it has.
  const local = (await client.request("local.status")) as Omit<
    LocalStatus,
    | "declared_hosts"
    | "session_only_env"
    | "resident_processes"
    | "builtin_adapters"
    | "connections"
  > &
    Partial<
      Pick<
        LocalStatus,
        "declared_hosts" | "session_only_env" | "resident_processes" | "connections"
      >
    > & {
      adapters?: OnlineAdapter[];
      builtin_adapters?: BuiltinAdapterStatus[];
    };
  // 5.11's LAN checks: the look for two hubs advertising this network goes on while the rest
  // are made (2 s of mDNS), for a device on a LAN hub or the hub's machine.
  const lanNetwork = (() => {
    const c = theRegistration(home).cloud;
    if (c.kind === "present" && c.file.mode === "lan" && c.file.network_id)
      return c.file.network_id;
    return readHub(hubDir(home))?.file.network_id ?? null;
  })();
  const twice =
    lanNetwork === null ? Promise.resolve([]) : duplicateHubChecks(language, lanNetwork);
  if (client.reserved) {
    // The operator's are full (4.14): it may ask nothing but this.
    const check = reservedCheck(language, local.connections);
    const json: DoctorJson = {
      command_line: { version: VERSION },
      local,
      rules: null,
      checks: [check],
      device_key: deviceKeyJson(deviceKeyIn(ctx.env)),
    };
    return { json, text: () => lineOf(language, check), problems: true };
  }
  const rules = (await client.request("rules.check")) as CheckResult;
  const adapters = local.adapters ?? [];
  const checks: Finding[] = [];
  // First: batolin uninstall left it disabled (4.13), until batolin start.
  const dataDir = resolveEndpoint(ctx.env).home;
  if (dataDir !== null && isDisabled(dataDir)) {
    checks.push({
      level: "warning",
      code: "disabled",
      host: "local",
      message: say("disabled"),
    });
  }

  // Passed over, and the next setting taken (4.13 "终端里的语言"): the person may wonder why.
  const { passedOver } = chosenLanguage(ctx.env, dataDir ?? resolveHome(ctx.env));
  for (const what of ["env", "unreadable", "none"] as const) {
    if (!passedOver.includes(PASSED_OVER[what])) continue;
    checks.push({
      level: "info",
      code: "language_unknown",
      host: "local",
      message: say(`language_${what}`),
    });
  }

  for (const i of waitingInvites(local)) {
    checks.push({
      level: "info",
      code: "invite_waiting",
      host: "local",
      message: waitingInviteLine(i, language),
    });
  }
  for (const o of waitingOpenings(local)) {
    checks.push({
      level: "info",
      code: "opening_waiting",
      host: "local",
      message: waitingOpeningLine(o, language),
    });
  }

  // The hosts of declared seats with no adapter online: those seats are not started (4.14).
  const online = new Set(adapters.map((a) => a.host));
  for (const host of (local.declared_hosts ?? []).filter((h) => !online.has(h))) {
    checks.push({
      level: "warning",
      code: "no_adapter",
      host,
      message: say("no_adapter", { host }),
    });
  }
  for (const a of adapters) {
    for (const env of a.unlisted) {
      checks.push({
        level: "warning",
        code: "unlisted",
        host: a.host,
        message: say("unlisted", { host: a.host, env: envText(language, env) }),
      });
    }
  }

  // A session-only variable is cleared from every instance (4.11); one an adapter selects the
  // account by would start instances under the wrong account. Online adapters only: an offline
  // adapter's account_env is not in local.status.
  for (const a of adapters) {
    for (const e of (local.session_only_env ?? []).filter((x) => a.account_env.includes(x.name))) {
      checks.push({
        level: "warning",
        code: "account_env_cleared",
        host: e.host,
        message: say(e.builtin ? "cleared_builtin" : "cleared", {
          ...{ name: e.name, host: e.host, other: a.host },
        }),
      });
    }
  }

  // The resident processes (4.11): the variables beyond the base ones their environment passes
  // on to every background session. A warning only for those that change an instance's
  // network or account; the rest are notes with --verbose, and in --json (local.status).
  const resident = residentChecks(language, local.resident_processes ?? [], adapters, verbose);
  checks.push(...resident.checks);
  const notes = [...resident.notes];

  // turn not available on the host's version (4.11).
  checks.push(...turnChecks(language, adapters));

  // Lines removed on another computer, still here (5.0): one that goes by itself is warned of.
  for (const e of endingLines(local)) {
    checks.push({
      level: e.clears_at === null ? "info" : "warning",
      code: "line_removed_elsewhere",
      host: "local",
      message: endingLineText(e, language),
    });
  }
  // Another person's lines this user is no longer on, still here (5.0): nothing goes by itself.
  for (const l of leftLines(local)) {
    const message = leftLineText(l, language);
    checks.push({ level: "info", code: "line_left", host: "local", message });
  }
  // A removal that stopped half-way (4.13): the line takes nothing meanwhile.
  for (const r of stoppedRemovals(local)) {
    const message = stoppedRemovalText(r, language);
    checks.push({ level: "error", code: "line_removal_stopped", host: "local", message });
  }
  // Seats somebody took out of config.json by hand, their messages here for a while (4.8).
  for (const u of undeclaredSeats(local)) {
    const message = undeclaredSeatText(u, language);
    checks.push({ level: "info", code: "seat_undeclared", host: "local", message });
  }
  // The old records could not be cleared of the values of start.env yet (4.8).
  const old = local.old_values ?? null;
  if (old !== null) {
    const say = doctorWords(language);
    const why = old.why === "space" ? ours(say("old_values_space", { n: old.mb })) : old.message;
    const message = say("old_values", { why });
    checks.push({ level: "info", code: "old_values", host: "local", message });
  }
  // Seats taken out by hand, old values, loaded plugins and joins refused are given to the operator
  // alone (4.14): said, or a session's doctor passes for one that found nothing.
  if (client.caller.kind !== "operator") {
    const message = doctorWords(language)("asked_by_session");
    checks.push({ level: "info", code: "asked_by_session", host: "local", message });
  }
  // An open dsh that goes on with another plugin than this batolin's (4.13).
  for (const { refused, message } of otherPlugins(language, local, VERSION)) {
    checks.push({
      level: refused ? "warning" : "info",
      code: refused ? "plugin_refused" : "plugin_not_reloaded",
      host: "dsh",
      message,
    });
  }

  // Named as seats were made once, where names make none (4.2): or it looks broken.
  for (const { host, name, reason } of unclaimedNames(local)) {
    if (reason !== NOT_BY_NAME) continue;
    const message = doctorWords(language)("not_by_name", { name: shown(name) });
    checks.push({ level: "info", code: "not_by_name", host, message });
  }

  // Sessions that joined a seat and are not that seat (4.2): one whose seat went to another is
  // nothing wrong.
  for (const r of joinsRefused(local)) {
    checks.push({
      level: ["superseded", "rebound", "unregistered", "left"].includes(r.reason)
        ? "info"
        : "warning",
      code: "join_refused",
      host: r.host,
      message: joinRefusedLine(r, null, language),
    });
  }

  // The hooks in the person's Claude Code settings (4.13): in each directory hook install
  // writes by default, there and runnable. Directories that are not there are not reported.
  const accounts = (local as { configured_accounts?: ConfiguredAccounts }).configured_accounts;
  const own = hookOwner(ctx);
  // batolin's skill in each of them (4.13 "会话怎么知道 batolin"): this data directory's, by its
  // identifier (read only: doctor makes none).
  let dataId: string | null = null;
  try {
    dataId = existingDataDirId(own.home);
  } catch {
    // Unreadable: as if none; data directory checks say why.
  }
  for (const dir of hookDirs(ctx, accounts).dirs) {
    for (const w of hookChecks(language, dir, own)) {
      checks.push({ level: "warning", code: w.kind, host: "claude-code", message: w.message });
    }
    const skill = skillCheck(language, dir, skillState(dir, "claude-code", VERSION, dataId));
    if (skill !== null) checks.push(skill);
  }
  // batolin's Antigravity plugin (4.13): read only, as the skill; whether Antigravity is enabled
  // from config.json as it is now.
  let pluginCurrent = false;
  let config: Config | null = null;
  {
    let enabled = false;
    try {
      const text = readOwnFile(join(own.home, "config.json"));
      config = text === null ? null : (validateConfig(text).config ?? null);
      enabled = config?.adapters.get("antigravity")?.enabled === true;
      if (config !== null) checks.push(...codexRepoChecks(language, config));
      if (config !== null) checks.push(...codexSandboxChecks(language, config.seats));
      checks.push(...accountChecks(language, config, ctx.env));
      checks.push(...modeInArgvChecks(language, config?.seats ?? []));
      if (config !== null) checks.push(...keyInEnvChecks(language, config));
    } catch {
      // Not readable: the rules checks say why.
    }
    const gemini = geminiConfigDir(ctx);
    const state = pluginState(gemini, VERSION, dataId);
    pluginCurrent = state === "current";
    const plugin = pluginCheck(language, gemini, enabled, state);
    if (plugin !== null) checks.push(plugin);
    // Only under this command's own HOME: a person's settings are not looked for elsewhere.
    const rule = ctx.env["HOME"]
      ? agyRuleCheck(language, join(ctx.env["HOME"], ".gemini", "antigravity-cli", "settings.json"))
      : null;
    if (rule !== null) checks.push(rule);
  }
  // The fixed entry those hooks run (4.13): there, its Node.js and entry file there, not in a
  // temporary place, this command line's version, paths that pass the ownership check.
  for (const message of hookEntryProblems(language, own.home)) {
    checks.push({ level: "warning", code: "hook_entry", host: "claude-code", message });
  }
  // Always said: a program of the same user could have registered one of its own (8.2).
  const passkey = readPasskey(join(own.home, SETUP_PASSKEY));
  if (passkey !== null) {
    const file = seen(join(own.home, SETUP_PASSKEY));
    const unread = "why" in passkey;
    checks.push({
      ...{ level: unread ? "warning" : "info", code: "setup_passkey", host: "batolin" },
      message: unread
        ? say("setup_passkey_unread", { file, why: shown(passkey.why) })
        : say("setup_passkey", { time: localTime(passkey.made * 1000) }),
    });
  }
  // What was said no to on the page after setup (4.13): not known, nobody is asked.
  const said = saidNo(own.home);
  if ("why" in said) {
    const file = seen(join(own.home, SETUP_ANSWERS));
    const message = say("setup_answers", { file, why: shown(said.why) });
    checks.push({ level: "warning", code: "setup_answers", host: "batolin", message });
  }

  // Each line's state objects (each line asked as that line): the seat checks (4.11), and on
  // lines on the cloud the declared seats that could not be registered (4.13).
  const cloud = (local as { cloud?: CloudStatus }).cloud;
  const lines = (await client.request("line.list")) as { line: string; seats?: number }[];
  // Callers whose processes could not be read lately (4.2, 4.14): recorded on the line each
  // named, or on the default one, asked last if it has no seats.
  const since = new Date(Date.now() - LOOKUP_WINDOW_MS).toISOString();
  const failed: RunEvent[] = [];
  const failedOn = async (on: Client) => {
    const log = (await on.request("log.query", { from: since, limit: 1000 })) as {
      events: RunEvent[];
    };
    failed.push(...log.events.filter((e) => e.reason === "process_lookup_failed"));
  };
  const seated = lines.filter((l) => (l.seats ?? 1) > 0);
  // Declared seats in a directory nobody trusted yet (4.13), before they fail for it: one that
  // has failed is said once, by seatChecks.
  const untrusted = untrustedSeats(language, config, ctx.env);
  const causes = new Map<string, string>();
  /** One line looked at; what refuses that is said, and the rest goes on. */
  const onLine = async (line: string, look: (there: Client) => Promise<void>) => {
    try {
      await look(await ctx.connect({ line }));
    } catch (err) {
      if (!(err instanceof RequestError)) throw err;
      checks.push({
        level: "warning",
        code: "line_not_checked",
        host: line,
        message: say("line_not_checked", { line, why: shown(err.message) }),
      });
    }
  };
  const lookAt = (line: string) => async (there: Client) => {
    await failedOn(there);
    const objects = (await there.request("status.get")) as SeatObject[];
    // What was left out of the PATH of its seats whose sandbox writes (4.11), each from its own
    // last events.
    for (const { seat } of objects) {
      const mine = (d: { line: string; start: Start | null; kind: string }) =>
        d.line === line &&
        d.start !== null &&
        writingSandbox(builtinSeatFacts(d.kind), d.start.permission_mode) !== null;
      const declared =
        config?.seats.some((d) => d.name === seat && mine(d)) ||
        config?.wildcards.some((d) => seat.startsWith(d.prefix) && mine(d));
      if (!declared) continue;
      checks.push(
        ...shortenedChecks(
          language,
          await lastOf(there, seat, "path_shortened", String(local.started_at)),
        ),
      );
    }
    // Why an endpoint could not be made (4.14): the cause is in the run log only.
    for (const o of objects) {
      if (o.reply_blocked !== "socket_failed") continue;
      const [e] = await lastOf(there, o.seat, "reply_blocked", String(local.started_at));
      if (e?.message !== undefined) causes.set(seatKey(line, o.seat), e.message);
    }
    checks.push(...dayCheck(language, line, objects));
    checks.push(...(await longCheck(there, line, language)));
    checks.push(
      ...seatChecks(
        language,
        objects,
        upstreamOf(cloud?.mode),
        (host, dir) =>
          host === "antigravity"
            ? pluginCurrent
            : dir !== null && hookState(ctx, dir) === "installed",
        untrusted,
        causes,
      ),
    );
    if (cloud === undefined || cloud.state === "none") return;
    for (const o of objects) {
      const l = o.launcher;
      if (l?.code !== "not_registered" || l.last_error == null) continue;
      checks.push({
        level: "warning",
        code: "not_registered",
        host: line,
        message: say("not_registered", {
          where: say("where", { seat: o.seat, line }),
          upstream: upstreamSaid(language, upstreamOf(cloud.mode)),
          why: shown(l.last_error),
        }),
      });
    }
  };
  for (const { line } of seated) await onLine(line, lookAt(line));
  // Seats whose rules do not let them answer their person (4.13, 0042): said before one is asked.
  for (const { line } of seated) {
    const shown = (await client.request("rules.show", { line }).catch((err: unknown) => {
      // Said elsewhere: a line not to be looked at, rules that cannot be read.
      if (err instanceof RequestError) return {};
      throw err;
    })) as { cannot_answer?: string[] } | undefined;
    const none = shown?.cannot_answer ?? [];
    if (none.length === 0) continue;
    checks.push({
      level: "info",
      code: "cannot_answer_you",
      host: line,
      message: say(none.length === 1 ? "cannot_answer_one" : "cannot_answer", {
        line,
        names: inARow(
          none.map((s) => visible(s)),
          language,
        ),
      }),
    });
  }

  checks.push(...(await ignoredCheck(client, language)));

  // Declared here, the name another device's: the seat's state is that device's, so this is
  // told apart from the lines' state objects (4.14 declared_elsewhere).
  const elsewhere = (
    local as {
      declared_elsewhere?: { line: string; seat: string; device_name?: string | null }[];
    }
  ).declared_elsewhere;
  for (const { line, seat, device_name } of elsewhere ?? []) {
    const holder =
      device_name == null
        ? say("another_device")
        : say("your_device", { name: quoted(device_name) });
    checks.push({
      level: "warning",
      code: "not_registered",
      host: line,
      message: say("declared_elsewhere", {
        ...{ where: say("where", { seat, line }), holder, seat, line },
      }),
    });
  }

  for (const u of untrusted.values()) {
    checks.push({
      level: "warning",
      code: "host_untrusted",
      host: u.line,
      message: say("cannot_start_yet", {
        ...{ where: say("where", { seat: u.seat, line: u.line }), why: u.why, fix: u.fix },
      }),
    });
  }

  // Remote seats whose $sys.seat changes do not come, past the cloud follows' cap (5.10):
  // one warning per line, naming them.
  const dropped = new Map<string, string[]>();
  for (const d of cloud?.remote_follow_dropped ?? []) {
    dropped.set(d.line, [...(dropped.get(d.line) ?? []), d.seat]);
  }
  for (const [line, seats] of dropped) {
    checks.push({
      level: "warning",
      code: "remote_follow_limit",
      host: line,
      message: say("not_followed", { line, seats: inARow(seats.map(shown), language) }),
    });
  }

  // The local process started by another version than this command line's (4.13): after an
  // upgrade it runs its old code until it is stopped.
  if (local.version !== VERSION) {
    checks.push({
      level: "warning",
      code: "version_differs",
      host: "local",
      message: say("version_differs", { was: local.version, version: VERSION }),
    });
  }

  // Every declared seat, wildcard ones too, in full: a state object keeps the beginning only.
  if (config !== null) {
    const covering = coveringChecks(language, config, guardedBy(own.home, ctx.env));
    const said = new Set(covering.map((c) => `${c["line"]}:${c["seat"]}`));
    const others = checks.filter(
      (c) => c.code !== SANDBOX_COVERS || !said.has(`${c["line"]}:${c["seat"]}`),
    );
    checks.splice(0, checks.length, ...others, ...covering);
  }
  // Recorded on `default` too where a caller named no line; a seat's caller is on its own alone.
  const { caller } = client;
  const bound = caller.kind === "seat" || caller.kind === "source";
  if (!bound && !seated.some((l) => l.line === "default")) await onLine("default", failedOn);
  checks.push(...lookupChecks(language, failed, started));

  // The current line (4.13 "当前 line") no longer exists (retired, 4.15), or never did: the
  // setting stays, and commands without a line look at a line with nothing on it.
  const current = (local as { current_line?: unknown }).current_line;
  if (typeof current === "string" && current !== "default") {
    try {
      await client.request("rules.show", { line: current });
    } catch (err) {
      if (err instanceof RequestError && err.code === "unknown_name") {
        checks.push({
          level: "warning",
          code: "current_line_gone",
          host: current,
          // Never there and retired cannot be told apart here: one warning, worded for both.
          message: say("line_nothing", { line: current }),
        });
      }
    }
  }

  // The device key (5.1): its thumbprint, none yet, or refused (an error: it is not made again).
  const builtins = local.builtin_adapters ?? [];
  const device = deviceKeyIn(ctx.env);
  // Everything found, by level within each kind of check (4.13): the cloud's, the built-in
  // adapters', the device key's, the rules files' and config.json's (rules.check), then the
  // rest above.
  const onMachine = await hubMachineChecks(
    language,
    home,
    local.configured_accounts,
    undefined,
    await isSession(ctx, null),
  );
  const putAway = await putAwayOfLate(client, ctx.signal, upstreamOf(cloud?.mode), language);
  const all: Check[] = [
    ...cloudChecks(language, cloud),
    ...lanCloudChecks(language, cloud as LanCloud | undefined, Date.now()),
    ...noPassphraseYet(home, language),
    ...putAway.map(({ time, text, advice }) => ({
      ...{ level: "info" as const, code: "notice_put_away", host: "cloud" },
      message:
        advice === undefined
          ? say("notice_put_away", { time, text: ours(text) })
          : say("notice_put_away_advice", { time, text: ours(text), advice: ours(advice) }),
    })),
    ...wildcardChecks(
      (local as { wildcard_seats?: WildcardStatus[] }).wildcard_seats,
      (local.adapters ?? []) as { host: string; skip_permission_modes?: string[] }[],
      language,
    ),
    ...onMachine,
    // The hub here has seen the other, and says more of it.
    ...(onMachine.some((f) => f.code === "hub_superseded") ? [] : await twice),
    ...builtinChecks(language, builtins, local.declared_hosts ?? [], (host) =>
      goneHost(home, host),
    ),
    ...(device.kind === "unusable"
      ? [
          {
            level: "error" as const,
            code: "device_key",
            message: deviceKeyText(language, device),
          },
        ]
      : []),
    ...rulesFindings(rules.problems, language),
    ...connectionChecks(language, local.connections),
    ...checks,
  ];
  const json: DoctorJson = {
    command_line: { version: VERSION },
    local,
    rules,
    checks: all,
    device_key: deviceKeyJson(device),
  };
  const text = () => doctorPage(language, { local, device, cloud, rules, checks: all, notes });
  return { json, text, problems: hasErrors(all) };
}

/**
 * doctor's lines, in either language, with the mark of how each stands; an info has none. A problem of a rules file, or
 * of config.json, has where it is before its level (formatProblems), and its mark before both.
 */
export function marked(text: string, env: Readonly<Record<string, string | undefined>>): string {
  const [bad, look] = [signOf("failed", env), signOf("attention", env)];
  return text
    .replace(/^(?:error: |错误：)/gm, (level) => `${bad} ${level}`)
    .replace(/^(?:warning: |警告：)/gm, (level) => `${look} ${level}`)
    .replace(/^ {2}(?=\S+\.json(:\d+)*: error: )/gm, `  ${bad} `)
    .replace(/^ {2}(?=\S+\.json(:\d+)*: warning: )/gm, `  ${look} `)
    .replace(
      /^(\d+) (?:errors?, |个错误，)(\d+) (?:warnings?, |个警告，)\d+ (?:info|条说明)$/gm,
      (all, errors, warnings) => {
        // The last line counts them: marked as the worst it counts.
        const good = signOf("done", env);
        return `${errors !== "0" ? bad : warnings !== "0" ? look : good} ${all}`;
      },
    );
}

export const doctor: Command = {
  name: "doctor",
  summary:
    "check the data directory, the local process, the rules files and config.json, and the adapters",
  usage: "batolin doctor [--verbose] [--probe [--yes] [--cwd <dir>] [--timeout <seconds>]]",
  options: {
    verbose: { type: "boolean" },
    probe: { type: "boolean" },
    yes: { type: "boolean" },
    cwd: { type: "string" },
    timeout: { type: "string" },
  },
  chinese: true,
  async run(ctx, { values, positionals }) {
    // In JSON, a command that runs this one (start) reads it, whatever the terminal's language.
    const [asks, tells]: [Language, Language] = ctx.json
      ? ["en", "en"]
      : [await ctx.language("stderr"), await ctx.language("stdout")];
    const say = doctorWords(asks);
    if (positionals.length > 0) throw new UsageError(say("no_arguments"));
    if (values["probe"] === true) return doctorProbe(ctx, values, { asks, tells });
    if (
      values["yes"] !== undefined ||
      values["cwd"] !== undefined ||
      values["timeout"] !== undefined
    ) {
      throw new UsageError(say("with_probe"));
    }
    const report = await waiting(ctx, say("checking"), () =>
      doctorReport(tells, ctx, values["verbose"] === true),
    );
    // Beside the words, for a person: which of the lines to look at (4.13).
    const marks = await personLooks(ctx);
    ctx.emit(
      report.json,
      () => (marks ? marked(report.text(), ctx.env) : report.text()),
      marks ? paint(ctx.env, "(?: {2})?") : undefined,
    );
    return report.problems ? EXIT.problems : EXIT.ok;
  },
};
