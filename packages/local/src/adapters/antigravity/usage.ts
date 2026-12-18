// Antigravity's quota (4.11 "Antigravity · 额度"; research/antigravity-probes §9): `agy usage`
// prints one line per model group and window, tab-separated: the group, the window
// (`Weekly Limit Remaining`, `Five Hour Limit Remaining`), the percentage left (`87%`) and when
// it resets (ISO 8601 UTC, empty while the window has not started). Read into the account's quota
// (4.14 `local.status` `accounts`): used_percent is 100 minus what is left. Anything not shaped
// so (the columns, a window's name, the percentage, the time) makes the whole reading unknown:
// nothing is guessed. The adapter reports it with `adapter.quota`.

import { spawn } from "node:child_process";

/** The windows `agy usage` names, as 4.14 names them. */
const WINDOWS: Readonly<Record<string, string>> = {
  "Five Hour Limit Remaining": "five_hour",
  "Weekly Limit Remaining": "weekly",
};

/** A window's use at or past this percentage is `near` (4.14, initial value). */
export const NEAR_PERCENT = 80;

export interface QuotaWindow {
  group: string;
  name: string;
  used_percent: number;
  resets_at: string | null;
}

export type Quota =
  | {
      state: "known";
      windows: QuotaWindow[];
      level: "ok" | "near" | "at";
      source: "agy_usage";
      observed_at: string;
    }
  | { state: "unknown"; reason: string };

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** The tightest window's level (4.14): at 100 `at`, past NEAR_PERCENT `near`, else `ok`. */
export function levelOf(windows: readonly QuotaWindow[]): "ok" | "near" | "at" {
  const most = Math.max(0, ...windows.map((w) => w.used_percent));
  return most >= 100 ? "at" : most > NEAR_PERCENT ? "near" : "ok";
}

/** `agy usage`'s output as the account's quota, observed at `now`; unknown when not so shaped. */
export function parseUsage(stdout: string, now: Date): Quota {
  const unknown = (reason: string): Quota => ({ state: "unknown", reason });
  const lines = stdout
    .split("\n")
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.trim() !== "");
  if (lines.length === 0) return unknown("agy usage printed nothing");
  const windows: QuotaWindow[] = [];
  for (const line of lines) {
    const cols = line.split("\t");
    // The reset column is empty while the window has not started; a trailing tab may be gone.
    if (cols.length === 3) cols.push("");
    if (cols.length !== 4) return unknown(`a line of agy usage has ${cols.length} columns`);
    const [group, window, left, resets] = cols.map((c) => c.trim()) as [
      string,
      string,
      string,
      string,
    ];
    const name = WINDOWS[window];
    if (group === "" || name === undefined) {
      return unknown(`agy usage names a window batolin does not know: ${window.slice(0, 64)}`);
    }
    const m = /^(\d{1,3})%$/.exec(left);
    const remaining = m === null ? Number.NaN : Number(m[1]);
    if (!(remaining >= 0 && remaining <= 100)) {
      return unknown(`agy usage gives a percentage batolin does not read: ${left.slice(0, 16)}`);
    }
    if (resets !== "" && !ISO_UTC.test(resets)) {
      return unknown(`agy usage gives a reset time batolin does not read: ${resets.slice(0, 32)}`);
    }
    windows.push({
      group,
      name,
      used_percent: 100 - remaining,
      resets_at: resets === "" ? null : new Date(resets).toISOString(),
    });
  }
  return {
    state: "known",
    windows,
    level: levelOf(windows),
    source: "agy_usage",
    observed_at: now.toISOString(),
  };
}

/** The most `agy usage` may take before it is ended. */
export const USAGE_TIMEOUT_MS = 30_000;

/**
 * Runs `<exe> usage` with `env` and resolves its standard output, or null when it could not be
 * run, failed or took too long (then it is ended). Never rejects. Nothing goes in on stdin.
 */
export function runUsage(
  exe: string,
  env: Readonly<Record<string, string>>,
  timeoutMs = USAGE_TIMEOUT_MS,
): Promise<string | null> {
  return new Promise((resolve) => {
    let out = "";
    let settled = false;
    let child: ReturnType<typeof spawn> | undefined;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child?.kill("SIGKILL");
      done(null);
    }, timeoutMs);
    timer.unref();
    try {
      child = spawn(exe, ["usage"], { env: { ...env }, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      done(null);
      return;
    }
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (out.length < 64 * 1024) out += chunk;
    });
    child.on("error", () => done(null));
    child.on("close", (code) => done(code === 0 ? out : null));
  });
}
