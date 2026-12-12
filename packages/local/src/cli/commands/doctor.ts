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

import { join } from "node:path";
import { RequestError } from "../../client.ts";
import { UNSEEN } from "../../cloud/join.ts";
import { isDisabled, resolveEndpoint } from "../../home.ts";
import { hookEntryProblems } from "../../hook-entry.ts";
import type { LocalStatus } from "../../local/admin.ts";
import { VERSION } from "../../version.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { hookChecks } from "../hook-check.ts";
import { deviceKeyIn, deviceKeyJson, deviceKeyText } from "./device.ts";
import { doctorProbe } from "./doctor-probe.ts";
import { type ConfiguredAccounts, hookDirs, hookOwner } from "./hook-setup.ts";
import { type CheckResult, checkExit, formatProblems } from "./rules.ts";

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

/** A warning: it does not change the exit code (4.13: only errors do). */
interface Warning {
  kind:
    | "no_adapter"
    | "unlisted"
    | "account_env_cleared"
    | "resident_env"
    | "not_registered"
    | "remote_follow_limit"
    | "turn_unavailable"
    | "hook_missing"
    | "hook_older"
    | "hook_entry"
    | "no_hook"
    | "name_mismatch"
    | "host_untrusted"
    | "version_differs"
    | "disabled"
    | "current_line_gone";
  /** The host kind; for not_registered the line; for version_differs `local`. */
  host: string;
  message: string;
}

/** local.status's cloud (4.14), as doctor reads it. */
interface CloudStatus {
  state: string;
  origin: string | null;
  device_id: string | null;
  problem?: string | null;
  skew_ms?: number | null;
  /** Remote seats whose $sys.seat is not followed for the cap (5.10, !237). */
  remote_follow_dropped?: { line: string; seat: string }[];
}

/** A finding of the cloud checks: an error changes the exit code (5), a warning does not. */
export interface CloudCheck {
  severity: "error" | "warning";
  message: string;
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
 * The resident processes' variables beyond the base ones (4.11 as of !268): a warning, with what
 * it does and what to do, only for those that change an instance's network or account (proxies
 * and certificates, the way to the model, the adapter's account_env, BATOLIN_*). The rest (a
 * terminal's, a desktop's) are notes with --verbose; --json has them all in local.status.
 */
export function residentChecks(
  resident: readonly ResidentStatus[],
  adapters: readonly { host: string; account_env: string[] }[],
  verbose: boolean,
): { warnings: Warning[]; notes: string[] } {
  const warnings: Warning[] = [];
  const notes: string[] = [];
  for (const r of resident) {
    if (r.env_read === "none") {
      notes.push(`cannot read the environment of the ${r.host} resident process ${r.pid}`);
      continue;
    }
    const account = new Set(
      adapters.filter((a) => a.host === r.host).flatMap((a) => a.account_env),
    );
    const kind = (name: string): string | null =>
      NETWORK_ENV.test(name)
        ? "network"
        : ACCESS_ENV.test(name)
          ? "access to the model"
          : account.has(name)
            ? "the account"
            : name.startsWith("BATOLIN_")
              ? "batolin"
              : null;
    // The account variables it carries are its host_env, not among the extra ones; a non-empty
    // one picks an account for every session it serves. Only their names are shown.
    const accountVars = Object.entries(r.host_env ?? {})
      .filter(([, v]) => v !== "")
      .map(([name]) => ({ name, session_only: false }));
    const flagged = [...accountVars, ...r.extra_env.filter((e) => kind(e.name) !== null)];
    const rest = r.extra_env.filter((e) => kind(e.name) === null);
    const how =
      r.env_read === "best_effort"
        ? " (read with ps on macOS as a best effort: a name may be missing or misread)"
        : "";
    if (flagged.length > 0) {
      const names = flagged.map((e) => `${e.name} (${kind(e.name)})`).join(", ");
      warnings.push({
        kind: "resident_env",
        host: r.host,
        message: `the ${r.host} resident process ${r.pid} carries ${names}${how}: every background session it serves gets them, and they change where it connects or which account it uses; stop the host's resident process and start it again from a clean terminal`,
      });
    }
    if (verbose && rest.length > 0) {
      const names = rest
        .map((e) =>
          e.session_only ? `${e.name} (a session variable, emptied for instances)` : e.name,
        )
        .join(", ");
      notes.push(`the ${r.host} resident process ${r.pid} also carries: ${names}${how}`);
    }
  }
  return { warnings, notes };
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
  builtins: readonly BuiltinAdapterStatus[],
  declaredHosts: readonly string[],
): CloudCheck[] {
  const found: CloudCheck[] = [];
  for (const b of builtins) {
    if (b.state !== "backoff" && b.state !== "unavailable") continue;
    const severity = declaredHosts.includes(b.host) ? "error" : "warning";
    const why =
      b.state === "unavailable"
        ? "its host's command is not on PATH"
        : `it exited (${b.last_exit ?? "?"}) and is started again at ${b.next_start_at ?? "?"}`;
    found.push({
      severity,
      message: `the built-in ${b.host} adapter is not running: ${why}; to use an external adapter instead, set adapters.${b.host}.builtin to false in config.json`,
    });
  }
  return found;
}

/** The cloud checks of 4.13 on local.status's cloud. */
export function cloudChecks(c: CloudStatus | undefined): CloudCheck[] {
  if (c === undefined || c.state === "none") return [];
  const out: CloudCheck[] = [];
  const at = c.origin ?? "the cloud";
  const problem = c.problem == null ? null : shown(c.problem);
  if (c.state === "unusable" || problem !== null) {
    out.push({
      severity: "error",
      message: `cloud.json or the device key cannot be used: ${problem ?? "unknown"}`,
    });
  }
  if (c.state === "revoked") {
    out.push({
      severity: "error",
      message: `this device is revoked on ${at}: batolin device reset-key, then batolin device join ${at}`,
    });
  } else if (c.state === "reregister_required") {
    out.push({
      severity: "error",
      message: `this device was offline longer than ${at} allows: join again with batolin device join ${at}`,
    });
  } else if (c.state === "replaced") {
    out.push({
      severity: "warning",
      message: "another connection replaced this device's: batolin device connect",
    });
  } else if (c.state === "not_admitted") {
    out.push({
      severity: "warning",
      message: `your account is not on ${at}'s admission list: suspended until it is again`,
    });
  }
  const skew = c.skew_ms ?? null;
  if (skew !== null && Math.abs(skew) > 30_000) {
    const s = Math.round(Math.abs(skew) / 1000);
    out.push({
      severity: Math.abs(skew) > 60_000 ? "error" : "warning",
      message: `this machine's clock is ${s} s ${skew > 0 ? "behind" : "ahead of"} ${at}'s (the cloud takes proofs within 60 s)`,
    });
  }
  return out;
}

/** The longest text from the cloud doctor shows. */
const SHOWN_MAX = 200;

/** Text from elsewhere, shown: no character that is not seen as it is, at most SHOWN_MAX. */
export function shown(text: string): string {
  const clean = text.replace(new RegExp(`[${UNSEEN}]`, "gu"), "?");
  return [...clean].length > SHOWN_MAX ? `${[...clean].slice(0, SHOWN_MAX).join("")}…` : clean;
}

/** A state object, with the fields doctor reads (4.14). */
interface SeatObject {
  line: string;
  seat: string;
  instance?: string | null;
  host?: string | null;
  open?: unknown;
  capabilities?: { take?: string[] } | null;
  launcher?: { code?: string; last_error?: string | null; cwd?: string } | null;
  name_mismatch?: string | null;
}

/**
 * The seat checks of 4.11 (as !260 gives them), all warnings: a session a person opened that
 * was taken for a seat (an instance with a host session and no `open`) whose hook has never
 * reported (`take` empty); a seat failed because the host was not trusted in its directory.
 */
export function seatChecks(objects: readonly SeatObject[]): Warning[] {
  const found: Warning[] = [];
  for (const o of objects) {
    const where = `seat ${o.seat} on line ${o.line}`;
    const take = o.capabilities?.take ?? [];
    if (o.instance && o.host && (o.open ?? null) === null && take.length === 0) {
      found.push({
        kind: "no_hook",
        host: o.host,
        message: `${where} is a session you opened without batolin's hook (or it has not had a turn since it was taken): messages it should take at the start of a turn are held, and it gets no hint at its start; install the hook with batolin hook install`,
      });
    }
    // 4.2: renamed, and still this seat: the new name could not be taken (yet), or this kind
    // of instance does not follow renames.
    if (typeof o.name_mismatch === "string") {
      found.push({
        kind: "name_mismatch",
        host: o.host ?? o.line,
        message: `${where} is a session now named ${shown(o.name_mismatch)}, and still this seat: the new name cannot be taken now (another instance has it, or the rules or the cloud do not allow it), or is not a valid <line>:<seat>, or this instance does not follow renames (batolin started it, it became the seat by seat register or seat rebind, or it was claimed before an upgrade to a batolin that follows renames); to move it, use batolin seat rebind or batolin seat unregister`,
      });
    }
    if (o.launcher?.code === "host_untrusted") {
      const dir = typeof o.launcher.cwd === "string" ? shown(o.launcher.cwd) : "its directory";
      found.push({
        kind: "host_untrusted",
        host: o.line,
        message: `${where} failed: the host has not been trusted in ${dir}; open the host there once and accept the trust prompt, then run batolin seat clear ${o.seat} --line ${o.line}`,
      });
    }
  }
  return found;
}

/**
 * An online adapter whose default capabilities lack `turn` (4.11: Claude Code on a version not
 * in the table of versions `later` was probed on): a warning, with the probe to run.
 */
export function turnChecks(adapters: readonly OnlineAdapter[]): Warning[] {
  return adapters
    .filter((a) => a.default_capabilities !== null && !a.default_capabilities.push.includes("turn"))
    .map((a) => ({
      kind: "turn_unavailable" as const,
      host: a.host,
      message: `turn is not available with this ${a.host} version (it was not probed): messages delivered at the end of a turn fall back to the start of the next one (with the hook) or interrupt; run batolin doctor --probe to probe it`,
    }));
}

/**
 * An account environment in words: its variables, or the default one (an empty value is the
 * default, 4.14).
 */
function envText(env: Record<string, string>): string {
  const vars = Object.entries(env)
    .filter(([, v]) => v !== "")
    .map(([k, v]) => `${k}=${v}`);
  return vars.length === 0 ? "the default environment" : vars.join(" ");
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
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    if (values["probe"] === true) return doctorProbe(ctx, values);
    if (
      values["yes"] !== undefined ||
      values["cwd"] !== undefined ||
      values["timeout"] !== undefined
    ) {
      throw new UsageError("--yes, --cwd and --timeout go with --probe");
    }
    // Connecting checks the data directory and the endpoint (4.2): a failure exits 4 with the
    // reason. It starts the local process if needed: whether it can start is part of the check.
    // doctor runs with the disabled mark too, and may start the local process (4.13 uninstall).
    const client = await ctx.connect({ ignoreDisabled: true });
    // A local process older than this command line may lack the newer fields: doctor still
    // reports what it has.
    const local = (await client.request("local.status")) as Omit<
      LocalStatus,
      "declared_hosts" | "session_only_env" | "resident_processes" | "builtin_adapters"
    > &
      Partial<Pick<LocalStatus, "declared_hosts" | "session_only_env" | "resident_processes">> & {
        adapters?: OnlineAdapter[];
        builtin_adapters?: BuiltinAdapterStatus[];
      };
    const rules = (await client.request("rules.check")) as CheckResult;
    const adapters = local.adapters ?? [];
    const warnings: Warning[] = [];
    // First: batolin uninstall left it disabled (4.13), until batolin start.
    const dataDir = resolveEndpoint(ctx.env).home;
    if (dataDir !== null && isDisabled(dataDir)) {
      warnings.push({
        kind: "disabled",
        host: "local",
        message:
          "batolin is disabled (batolin uninstall left it so): nothing starts the local process by itself, and hooks keep quiet; batolin start enables it again",
      });
    }

    // The hosts of declared seats with no adapter online: those seats are not started (4.14).
    const online = new Set(adapters.map((a) => a.host));
    for (const host of (local.declared_hosts ?? []).filter((h) => !online.has(h))) {
      warnings.push({
        kind: "no_adapter",
        host,
        message: `no ${host} adapter is online: the seats declared with kind ${host} will not be started`,
      });
    }
    for (const a of adapters) {
      for (const env of a.unlisted) {
        warnings.push({
          kind: "unlisted",
          host: a.host,
          message: `the ${a.host} adapter cannot list the sessions in ${envText(env)}: sessions there are not visible`,
        });
      }
    }

    // A session-only variable is cleared from every instance (4.11); one an adapter selects the
    // account by would start instances under the wrong account. Online adapters only: an offline
    // adapter's account_env is not in local.status.
    for (const a of adapters) {
      for (const e of (local.session_only_env ?? []).filter((x) =>
        a.account_env.includes(x.name),
      )) {
        warnings.push({
          kind: "account_env_cleared",
          host: e.host,
          message: e.builtin
            ? `${e.name} is in batolin's built-in list of ${e.host} session variables, but the ${a.host} adapter selects the account by it: it is cleared from every instance`
            : `the ${e.host} adapter declared ${e.name} session-only, but the ${a.host} adapter selects the account by it: it is cleared from every instance`,
        });
      }
    }

    // The resident processes (4.11): the variables beyond the base ones their environment passes
    // on to every background session. A warning only for those that change an instance's
    // network or account; the rest are notes with --verbose, and in --json (local.status).
    const resident = residentChecks(
      local.resident_processes ?? [],
      adapters,
      values["verbose"] === true,
    );
    warnings.push(...resident.warnings);
    const notes = [...resident.notes];

    // turn not available on the host's version (4.11).
    warnings.push(...turnChecks(adapters));

    // The hooks in the person's Claude Code settings (4.13): in each directory hook install
    // writes by default, there and runnable. Directories that are not there are not reported.
    const accounts = (local as { configured_accounts?: ConfiguredAccounts }).configured_accounts;
    const own = hookOwner(ctx);
    for (const dir of hookDirs(ctx, accounts).dirs) {
      for (const w of hookChecks(dir, own)) {
        warnings.push({ ...w, host: "claude-code" });
      }
    }
    // The fixed entry those hooks run (4.13): there, its Node.js and entry file there, not in a
    // temporary place, this command line's version, paths that pass the ownership check.
    for (const message of hookEntryProblems(own.home)) {
      warnings.push({ kind: "hook_entry", host: "claude-code", message });
    }

    // Each line's state objects (each line asked as that line): the seat checks (4.11), and on
    // lines on the cloud the declared seats that could not be registered (4.13).
    const cloud = (local as { cloud?: CloudStatus }).cloud;
    const cloudFound = cloudChecks(cloud);
    const lines = (await client.request("line.list")) as { line: string; seats?: number }[];
    for (const { line } of lines.filter((l) => (l.seats ?? 1) > 0)) {
      const there = await ctx.connect({ line });
      const objects = (await there.request("status.get")) as SeatObject[];
      warnings.push(...seatChecks(objects));
      if (cloud === undefined || cloud.state === "none") continue;
      for (const o of objects) {
        const l = o.launcher;
        if (l?.code !== "not_registered" || l.last_error == null) continue;
        warnings.push({
          kind: "not_registered",
          host: line,
          message: `seat ${o.seat} on line ${line} is declared but not registered on the cloud: ${shown(l.last_error)}`,
        });
      }
    }

    // Remote seats whose $sys.seat changes do not come, past the cloud follows' cap (5.10):
    // one warning per line, naming them.
    const dropped = new Map<string, string[]>();
    for (const d of cloud?.remote_follow_dropped ?? []) {
      dropped.set(d.line, [...(dropped.get(d.line) ?? []), d.seat]);
    }
    for (const [line, seats] of dropped) {
      warnings.push({
        kind: "remote_follow_limit",
        host: line,
        message: `on line ${line}, the $sys.seat of seats not on this device is not followed (too many subscribed to): ${seats.map(shown).join(", ")}`,
      });
    }

    // The local process started by another version than this command line's (4.13): after an
    // upgrade it runs its old code until it is stopped.
    if (local.version !== VERSION) {
      warnings.push({
        kind: "version_differs",
        host: "local",
        message: `the local process runs version ${local.version}, this command line is ${VERSION}: run batolin local stop, and the next command starts it with the installed version`,
      });
    }

    // The current line (4.13 "当前 line") no longer exists (retired, 4.15), or never did: the
    // setting stays, and commands without a line look at a line with nothing on it.
    const current = (local as { current_line?: unknown }).current_line;
    if (typeof current === "string" && current !== "default") {
      try {
        await client.request("rules.show", { line: current });
      } catch (err) {
        if (err instanceof RequestError && err.code === "unknown_name") {
          warnings.push({
            kind: "current_line_gone",
            host: current,
            // Never there and retired cannot be told apart here: one warning, worded for both.
            message: `line ${current} has nothing yet: it appears when a seat names it, or with batolin line init (it is the current line, which commands without a line look at; batolin line use <line> changes it)`,
          });
        }
      }
    }

    // The device key (5.1): its thumbprint, none yet, or refused (an error: it is not made again).
    const builtins = local.builtin_adapters ?? [];
    const builtinFound = builtinChecks(builtins, local.declared_hosts ?? []);

    const device = deviceKeyIn(ctx.env);
    const json = {
      command_line: { version: VERSION },
      local,
      rules,
      warnings,
      cloud: cloudFound,
      builtin_adapters: builtinFound,
      device_key: deviceKeyJson(device),
    };
    ctx.emit(json, () =>
      [
        `data directory: ${local.data_dir} (checks passed)`,
        `local process: pid ${local.pid}, version ${local.version}, started ${local.started_at}`,
        `command line: version ${VERSION}`,
        deviceKeyText(device),
        `cloud: ${cloud === undefined ? "unknown (local process too old)" : cloud.state === "none" ? "not joined" : `${cloud.state} (${cloud.origin ?? "?"})`}`,
        ...cloudFound.map((f) => `  ${f.severity}: ${f.message}`),
        `rules and config.json: ${rules.ok ? "ok" : "problems"}`,
        ...formatProblems(rules)
          .split("\n")
          .map((l) => `  ${l}`),
        ...builtins.map(
          (b) => `built-in adapter: ${b.host} ${b.state}${b.pid === null ? "" : ` (pid ${b.pid})`}`,
        ),
        ...builtinFound.map((f) => `  ${f.severity}: ${f.message}`),
        `adapters: ${adapters.length === 0 ? "none online" : `${adapters.length} online`}`,
        ...adapters.map(
          (a) =>
            `  ${a.host}${a.version === null ? "" : ` ${a.version}`}${a.builtin ? " (built in)" : ""}, online since ${a.online_since}`,
        ),
        ...warnings.map((w) => `warning: ${w.message}`),
        ...notes.map((n) => `note: ${n}`),
      ].join("\n"),
    );
    if (
      device.kind === "unusable" ||
      cloudFound.some((f) => f.severity === "error") ||
      builtinFound.some((f) => f.severity === "error")
    ) {
      return EXIT.problems;
    }
    return checkExit(rules);
  },
};
