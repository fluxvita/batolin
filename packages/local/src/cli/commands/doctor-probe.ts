// `batolin doctor --probe` (specification 4.11, 4.13): probes whether `"priority":"later"` waits
// for the end of the turn on the installed Claude Code, and records the version in
// `<data dir>/claude-code-later.json` when it does. It starts a test session (which uses some of
// the person's usage), so it asks first, or needs --yes when not run in a terminal; and only an
// operator may run it, never a session (4.13). The command line runs it itself with the built-in
// adapter's host functions; the local process only identifies the caller.

import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execHost } from "../../adapters/claude-code/host.ts";
import { recordLaterVersion } from "../../adapters/claude-code/later-table.ts";
import type { Host } from "../../adapters/claude-code/link.ts";
import {
  type ProbeResult,
  type ProbeTimeouts,
  runProbe,
} from "../../adapters/claude-code/probe.ts";
import { probeDir, probeId, takeProbeLock } from "../../adapters/claude-code/probe-files.ts";
import { claudeProbeDeps, cleanUpEarlierProbes } from "../../adapters/claude-code/probe-host.ts";
import { RequestError } from "../../client.ts";
import { BASE_VARIABLES } from "../../env.ts";
import { readOwnFile } from "../../files.ts";
import { checkHome, resolveHome } from "../../home.ts";
import { validateConfig } from "../../protocol/config.ts";
import { type CommandContext, EXIT, type OptionValues, UsageError } from "../command.ts";
import { formatProblems } from "./rules.ts";

/** The probe's whole budget, in seconds, unless --timeout says otherwise (4.11). */
export const PROBE_TIMEOUT_SECONDS = 180;

/** The cleanup's own time limit, apart from the probe's deadline (4.11). */
export const PROBE_CLEANUP_MS = 30_000;

/** How long the first turn must still run after the line was written (probe.ts marginMs). */
export const PROBE_MARGIN_MS = 1500;

/** For tests: the host, the clock and the CLI's argv in place of the real ones. */
export const probeTestHooks: {
  host: Host | null;
  now: (() => number) | null;
  sleep: ((ms: number) => Promise<void>) | null;
  batolinArgv: string[] | null;
} = { host: null, now: null, sleep: null, batolinArgv: null };

/** This command line's own program, for the test session's hooks and command. */
const CLI_MAIN = fileURLToPath(
  new URL(`../main${extname(fileURLToPath(import.meta.url))}`, import.meta.url),
);

/** How a `total` budget (ms) is shared between the steps. */
export function probeTimeouts(totalMs: number): ProbeTimeouts & { appearMs: number } {
  return {
    appearMs: Math.floor(totalMs * 0.1),
    turnStartedMs: Math.floor(totalMs * 0.2),
    turnEndedMs: Math.floor(totalMs * 0.4),
    commandMs: Math.floor(totalMs * 0.3),
    pollMs: Math.min(500, Math.max(1, Math.floor(totalMs / 360))),
    // Fixed, whatever the budget: a hook slow to start must not let a late write pass.
    marginMs: PROBE_MARGIN_MS,
  };
}

/** Asks on the terminal; true for y or yes. */
async function confirm(ctx: CommandContext): Promise<boolean> {
  ctx.stderr.write(
    "doctor --probe starts a test Claude Code session, which uses some of your usage. Continue? [y/N] ",
  );
  // Ctrl-C at the prompt is a no.
  const line = await new Promise<string>((resolve) => {
    let text = "";
    const onData = (chunk: Buffer | string) => {
      text += String(chunk);
      if (text.includes("\n")) done();
    };
    const onAbort = () => {
      text = "";
      done();
    };
    const done = () => {
      ctx.stdin.off("data", onData);
      ctx.stdin.off("end", done);
      ctx.signal.removeEventListener("abort", onAbort);
      ctx.stdin.pause();
      resolve(text);
    };
    if (ctx.signal.aborted) return resolve("");
    ctx.stdin.on("data", onData);
    ctx.stdin.on("end", done);
    ctx.signal.addEventListener("abort", onAbort);
    // One question before may have paused it, and listening alone does not start it again.
    ctx.stdin.resume();
  });
  return /^\s*y(es)?\s*$/i.test(line.split("\n")[0] ?? "");
}

/** The outcomes of 4.11: passed 0, not_supported 5, step_failed 5, declined 0. */
type Outcome = "passed" | "not_supported" | "step_failed" | "declined";

/** The steps a failure names (4.11). */
type Step =
  | "lock"
  | "config"
  | "version"
  | "sweep"
  | "start"
  | "turn"
  | "send"
  | "compare"
  | "record";

/** What doctor --probe reports (`--json`: 4.11's shape, with a few fields more). */
interface ProbeReport {
  outcome: Outcome;
  recorded: boolean;
  host_version: string | null;
  /** Only for step_failed. */
  step: Step | null;
  warnings: string[];
  detail?: string;
  cleaned_up_earlier?: string[];
  problems?: unknown[];
}

function emitReport(ctx: CommandContext, r: ProbeReport): number {
  ctx.emit(r, () => {
    const v = r.host_version === null ? "" : ` on Claude Code ${r.host_version}`;
    const head =
      r.outcome === "passed"
        ? `probe passed${v}: "priority":"later" waits for the end of the turn; recorded`
        : r.outcome === "not_supported"
          ? `probe${v}: "priority":"later" does not wait for the end of the turn (${r.detail}); nothing recorded`
          : r.outcome === "declined"
            ? "probe not run"
            : `probe failed at ${r.step}${v}: ${r.detail}; nothing recorded`;
    return [
      head,
      ...(r.cleaned_up_earlier ?? []).map((n) => `removed a session an earlier probe left: ${n}`),
      ...r.warnings.map((w) => `warning: ${w}`),
    ].join("\n");
  });
  return r.outcome === "passed" || r.outcome === "declined" ? EXIT.ok : EXIT.problems;
}

/** Runs `doctor --probe`; resolves the exit code. */
export async function doctorProbe(ctx: CommandContext, values: OptionValues): Promise<number> {
  let totalMs = PROBE_TIMEOUT_SECONDS * 1000;
  if (values["timeout"] !== undefined) {
    const s = String(values["timeout"]);
    if (!/^[1-9]\d*$/.test(s)) throw new UsageError("--timeout takes a whole number of seconds");
    totalMs = Number(s) * 1000;
  }
  const report = (r: Partial<ProbeReport> & Pick<ProbeReport, "outcome">) =>
    emitReport(ctx, { recorded: false, host_version: null, step: null, warnings: [], ...r });
  const failed = (step: Step, detail: string, more: Partial<ProbeReport> = {}) =>
    report({ outcome: "step_failed", step, detail, ...more });

  const interactive = (ctx.stdin as { isTTY?: boolean }).isTTY === true;
  if (values["yes"] !== true) {
    if (!interactive) throw new UsageError("--probe needs --yes when not run in a terminal");
    if (!(await confirm(ctx))) return report({ outcome: "declined" });
  }

  // Operators only (4.13): the local process identifies the caller.
  const client = await ctx.connect();
  if (client.caller.kind !== "operator") {
    throw new RequestError({
      code: "not_allowed",
      message: "doctor --probe is for operators, not sessions",
    });
  }

  const home = checkHome(resolveHome(ctx.env)).path;
  const host = probeTestHooks.host ?? execHost();
  const now = probeTestHooks.now ?? Date.now;
  const sleep =
    probeTestHooks.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const batolinArgv = probeTestHooks.batolinArgv ?? [process.execPath, CLI_MAIN];

  // One probe at a time: a second one would remove the first one's session and files.
  const lock = takeProbeLock(home);
  if (!lock.ok) return failed("lock", lock.detail);
  try {
    // One deadline from here to the comparison's result: reading the config and the version,
    // the sweep, the start, each wait (4.11). The cleanup is not bounded by it.
    const deadline = now() + totalMs;

    // The test session's account: config.json's adapters.claude-code.env, read as the local
    // process reads it.
    const text = readOwnFile(join(home, "config.json"));
    const validated = text === null ? null : validateConfig(text);
    if (validated !== null && validated.config === null) {
      return failed("config", formatProblems({ ok: false, problems: validated.problems }), {
        problems: validated.problems,
      });
    }
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(ctx.env)) {
      if (v !== undefined && (BASE_VARIABLES.includes(k) || k.startsWith("LC_"))) env[k] = v;
    }
    Object.assign(env, validated?.config?.adapters.get("claude-code")?.env ?? {});
    const cwd = typeof values["cwd"] === "string" ? values["cwd"] : probeDir(home);

    /** Why the probe must stop before its next step, or null. */
    const stop = () =>
      ctx.signal.aborted
        ? "interrupted"
        : now() >= deadline
          ? "the probe's time limit passed"
          : null;

    const version = await host.version(env).catch(() => null);
    if (version === null) return failed("version", "cannot read the Claude Code version");
    const afterVersion = stop();
    if (afterVersion !== null) return failed("version", afterVersion, { host_version: version });

    let leftovers: string[];
    const warnings: string[] = [];
    try {
      const swept = await cleanUpEarlierProbes({ host, home, env, cwd });
      leftovers = swept.removed;
      warnings.push(...swept.warnings);
    } catch (error) {
      return failed("sweep", (error as Error).message, { host_version: version, warnings });
    }
    const afterSweep = stop();
    if (afterSweep !== null)
      return failed("sweep", afterSweep, { host_version: version, warnings });

    const timeouts = probeTimeouts(totalMs);
    const result: ProbeResult = await runProbe(
      claudeProbeDeps({
        host,
        home,
        id: probeId(),
        batolinArgv,
        env,
        cwd,
        appearMs: Math.min(timeouts.appearMs, Math.max(0, deadline - now())),
        cleanupMs: PROBE_CLEANUP_MS,
        pollMs: timeouts.pollMs,
        now,
        sleep,
      }),
      timeouts,
      { deadline, signal: ctx.signal },
    );

    // Recording depends on the measurement alone: a cleanup that failed is a warning, and its
    // leftovers are swept next time (4.11).
    if (!result.ok && result.warning !== undefined) warnings.push(result.warning);
    if (result.cleanup !== null && !result.cleanup.ok) {
      warnings.push(`the test session was not cleaned up: ${result.cleanup.detail}`);
    }
    // A comparison that passed but could not be written down changed nothing: the record step
    // failed (4.11), so passed always means recorded.
    if (result.ok) {
      try {
        recordLaterVersion(home, version, new Date(now()));
      } catch (error) {
        return failed("record", `the version could not be recorded: ${(error as Error).message}`, {
          host_version: version,
          warnings,
          cleaned_up_earlier: leftovers,
        });
      }
    }
    return report({
      outcome: result.ok ? "passed" : result.step === "compare" ? "not_supported" : "step_failed",
      recorded: result.ok,
      host_version: version,
      step: result.ok || result.step === "compare" ? null : result.step,
      warnings,
      ...(result.ok ? {} : { detail: result.detail }),
      cleaned_up_earlier: leftovers,
    });
  } finally {
    lock.release();
  }
}
