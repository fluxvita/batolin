// `batolin doctor` (4.13, 4.15): the data directory and endpoint pass the checks of 4.2
// (connecting does them), the local process answers, the rules files and config.json (rules.check,
// which includes the host-dependent checks against what each adapter declared), and the adapters
// (local.status): which are online, the hosts of declared seats with no adapter online, the
// environments an adapter cannot list, and session-only variables that an adapter's account_env
// names, and the variables the hosts' resident processes carry beyond the base ones (4.11). Only
// the account_env of the adapters online is known (local.status lists no other), so an offline
// adapter's account variables are not checked. `doctor --probe` is not here.

import type { LocalStatus } from "../../local/admin.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { deviceKeyIn, deviceKeyJson, deviceKeyText } from "./device.ts";
import { doctorProbe } from "./doctor-probe.ts";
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
}

/** A warning: it does not change the exit code (4.13: only errors do). */
interface Warning {
  kind: "no_adapter" | "unlisted" | "account_env_cleared" | "resident_env";
  host: string;
  message: string;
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
  usage: "batolin doctor [--probe [--yes] [--cwd <dir>] [--timeout <seconds>]]",
  options: {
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
    const client = await ctx.connect();
    // A local process older than this command line may lack the newer fields: doctor still
    // reports what it has.
    const local = (await client.request("local.status")) as Omit<
      LocalStatus,
      "declared_hosts" | "session_only_env" | "resident_processes"
    > &
      Partial<Pick<LocalStatus, "declared_hosts" | "session_only_env" | "resident_processes">> & {
        adapters?: OnlineAdapter[];
      };
    const rules = (await client.request("rules.check")) as CheckResult;
    const adapters = local.adapters ?? [];
    const warnings: Warning[] = [];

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
    // on to every background session. A hint, not a check's conclusion; one whose environment
    // cannot be read is only noted, as no problem.
    const notes: string[] = [];
    for (const r of local.resident_processes ?? []) {
      if (r.env_read === "none") {
        notes.push(`cannot read the environment of the ${r.host} resident process ${r.pid}`);
        continue;
      }
      if (r.extra_env.length === 0) continue;
      const names = r.extra_env
        .map((e) =>
          e.session_only ? `${e.name} (a session variable, emptied for instances)` : e.name,
        )
        .join(", ");
      const how =
        r.env_read === "best_effort"
          ? " (read with ps on macOS as a best effort: a name may be missing or misread)"
          : "";
      warnings.push({
        kind: "resident_env",
        host: r.host,
        message: `the ${r.host} resident process ${r.pid} carries variables beyond the base ones: ${names}${how}`,
      });
    }

    // The device key (5.1): its thumbprint, none yet, or refused (an error: it is not made again).
    const device = deviceKeyIn(ctx.env);
    ctx.emit({ local, rules, warnings, device_key: deviceKeyJson(device) }, () =>
      [
        `data directory: ${local.data_dir} (checks passed)`,
        `local process: pid ${local.pid}, version ${local.version}, started ${local.started_at}`,
        deviceKeyText(device),
        `rules and config.json: ${rules.ok ? "ok" : "problems"}`,
        ...formatProblems(rules)
          .split("\n")
          .map((l) => `  ${l}`),
        `adapters: ${adapters.length === 0 ? "none online" : `${adapters.length} online`}`,
        ...adapters.map(
          (a) =>
            `  ${a.host}${a.version === null ? "" : ` ${a.version}`}${a.builtin ? " (built in)" : ""}, online since ${a.online_since}`,
        ),
        ...warnings.map((w) => `warning: ${w.message}`),
        ...notes.map((n) => `note: ${n}`),
      ].join("\n"),
    );
    return device.kind === "unusable" ? EXIT.problems : checkExit(rules);
  },
};
