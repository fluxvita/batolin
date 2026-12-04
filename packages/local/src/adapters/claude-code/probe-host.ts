// What `batolin doctor --probe` does with Claude Code (specification 4.11): the test session and
// the line written into it, through the adapter's own host functions. The session is named
// `batolin-probe-<id>`, which is never claimed, gets no credential, runs on the cheapest model,
// and in no mode that skips confirmation (a socket write would then be held for a person, 4.11):
// its settings file allows exactly the two commands it is asked to run. Its hooks and the command
// record into `<data dir>/probe/` through `batolin probe-mark`.

import { replaceOwnFile } from "../../files.ts";
import { SESSION_ONLY_ENV } from "./declaration.ts";
import { commandEnv, findStarted, parseBackgroundOutput, shellQuote } from "./launch.ts";
import type { Host } from "./link.ts";
import type { ProbeDeps, ProbeLimits, ProbeSession } from "./probe.ts";
import {
  probeDir,
  probeId,
  probeSettingsPath,
  readProbeEvents,
  removeProbeFiles,
} from "./probe-files.ts";

/** The prefix of a probe session's name. */
export const PROBE_NAME_PREFIX = "batolin-probe-";

/**
 * A probe session's name exactly (the prefix and a probeId): the leftovers of an earlier probe
 * are found by it. A line may be named `batolin-probe-…` too, so its seats' sessions
 * (`batolin-probe-ops:dev`) must never match.
 */
export const PROBE_NAME = /^batolin-probe-[0-9a-f]{16}$/;

/**
 * How long the session's first turn is kept busy, in seconds: by `batolin probe-mark hold`, not
 * `sleep`, which Claude Code 2.1.330 blocks when run on its own in the foreground.
 */
export const PROBE_HOLD_SECONDS = 20;

export interface ClaudeProbeOptions {
  host: Host;
  home: string;
  /** This probe's id (probe-files.ts probeId). */
  id: string;
  /** The absolute argv of the batolin CLI, for the hooks and the command. */
  batolinArgv: readonly string[];
  /** The environment for host commands: base variables and `adapters.claude-code.env`. */
  env: Record<string, string>;
  /** The test session's working directory. */
  cwd: string;
  /** How long a started session may take to appear in the list. */
  appearMs: number;
  /** The cleanup's own time limit (4.11: 30 s). */
  cleanupMs: number;
  pollMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/** The command line `batolin probe-mark …` as the session's shell runs it. */
function markCommand(batolinArgv: readonly string[], args: string[]): string {
  return [...batolinArgv, "probe-mark", ...args].map(shellQuote).join(" ");
}

/**
 * The test session's settings: hooks recording each turn's start and end; the default
 * permission mode (above the person's and the project's settings: a mode that skips confirmation
 * would hold the socket write for a person, 4.11); exactly the two commands allowed, the hold
 * and the probe's command with its token, each matched as a whole command line; and the
 * environment `probe-mark` needs (the data directory, the probe id), with the known session
 * variables emptied (4.11).
 */
export function probeSettings(
  o: Pick<ClaudeProbeOptions, "home" | "id" | "batolinArgv">,
  token: string,
): string {
  const hook = (kind: string) => [
    { hooks: [{ type: "command", command: markCommand(o.batolinArgv, [kind]), timeout: 10 }] },
  ];
  const env: Record<string, string> = {};
  for (const name of SESSION_ONLY_ENV) env[name] = "";
  env["BATOLIN_HOME"] = o.home;
  env["BATOLIN_PROBE"] = o.id;
  return `${JSON.stringify(
    {
      hooks: {
        UserPromptSubmit: hook("turn_start"),
        Stop: hook("turn_end"),
        StopFailure: hook("turn_end"),
      },
      permissions: {
        defaultMode: "default",
        allow: [
          `Bash(${markCommand(o.batolinArgv, ["hold", String(PROBE_HOLD_SECONDS)])})`,
          `Bash(${markCommand(o.batolinArgv, ["command", token])})`,
        ],
      },
      env,
    },
    null,
    2,
  )}\n`;
}

/** The startup prompt: one tool call, in the foreground, that keeps the first turn busy. */
export function probePrompt(batolinArgv: readonly string[]): string {
  const hold = markCommand(batolinArgv, ["hold", String(PROBE_HOLD_SECONDS)]);
  return `Run the shell command \`${hold}\` with the Bash tool in the foreground (not in the background) and wait for it to finish; it takes ${PROBE_HOLD_SECONDS} seconds. Then reply with the single word DONE. Do nothing else.`;
}

/** The line written while that turn runs. */
export function probeLine(batolinArgv: readonly string[], token: string): string {
  return `Run the shell command \`${markCommand(batolinArgv, ["command", token])}\` with the Bash tool, then reply with the single word DONE. Do nothing else.`;
}

/** The probe's dependencies on Claude Code. */
export function claudeProbeDeps(o: ClaudeProbeOptions): ProbeDeps {
  const env = commandEnv(o.env);
  let short: string | null = null;
  const run = (args: string[]) => o.host.run({ exe: "claude", args, cwd: o.cwd, env });
  /** Stops and removes the session, if it was started; the errors, joined. */
  const removeSession = async (): Promise<void> => {
    if (short === null) return;
    const errors: string[] = [];
    // The cleanup has its own time limit (4.11): a command not begun by then is skipped and
    // reported; one running is bounded by its own timeout.
    const deadline = o.now() + o.cleanupMs;
    for (const args of [
      ["stop", short],
      ["rm", short],
    ]) {
      if (o.now() >= deadline) {
        errors.push(`claude ${args.join(" ")}: skipped, the cleanup's time limit passed`);
        continue;
      }
      try {
        await run(args);
      } catch (error) {
        errors.push(`claude ${args.join(" ")}: ${(error as Error).message}`);
      }
    }
    if (errors.length > 0) throw new Error(errors.join("; "));
  };
  const start = async (token: string, limits: ProbeLimits): Promise<ProbeSession> => {
    const settings = probeSettingsPath(o.home, o.id);
    replaceOwnFile(probeDir(o.home), `${o.id}.settings.json`, probeSettings(o, token));
    let output: string;
    try {
      output = await run([
        "--bg",
        "--name",
        `${PROBE_NAME_PREFIX}${o.id}`,
        "--settings",
        settings,
        "--permission-mode",
        "default",
        "--model",
        "haiku",
        "--",
        probePrompt(o.batolinArgv),
      ]);
    } catch (error) {
      const text = (error as Error).message;
      // The host's own trust prompt is not answered for the person (4.8).
      throw new Error(
        /not trusted/i.test(text)
          ? `${text}: accept the workspace trust prompt in ${o.cwd} with claude yourself, or give --cwd`
          : text,
      );
    }
    short = parseBackgroundOutput(output);
    if (short === null) throw new Error("no session id in the host's output");
    const deadline = Math.min(o.now() + o.appearMs, limits.deadline);
    for (;;) {
      const found = findStarted(await o.host.list(env), short);
      if (found !== null) return { sessionId: found.session_id, pid: found.pid };
      if (limits.signal?.aborted) throw new Error("interrupted");
      if (o.now() >= deadline) {
        throw new Error(
          o.now() >= limits.deadline
            ? "the test session did not appear in the session list (the probe's time limit passed)"
            : "the test session did not appear in the session list",
        );
      }
      await o.sleep(o.pollMs);
    }
  };
  return {
    start: async (token, limits): Promise<ProbeSession> => {
      try {
        return await start(token, limits);
      } catch (error) {
        // Whatever was made goes before the failure is reported: the session if it came up,
        // the settings file and any record (4.11).
        await removeSession().catch(() => {});
        removeProbeFiles(o.home, o.id);
        throw error;
      }
    },
    write: async (session, token) => {
      const r = await o.host.writeInbox({
        pid: session.pid,
        mode: "turn",
        text: probeLine(o.batolinArgv, token),
        turnSupported: true,
      });
      if (r.status !== "written") throw new Error(`${r.status}: ${r.reason}: ${r.detail}`);
    },
    events: async () => readProbeEvents(o.home, o.id),
    cleanup: async () => {
      try {
        await removeSession();
      } finally {
        removeProbeFiles(o.home, o.id);
      }
    },
    token: probeId,
    now: o.now,
    sleep: o.sleep,
  };
}

/**
 * Removes what an earlier probe left (4.11): sessions named exactly as a probe names them,
 * stopped and removed, and every probe file but the lock. A session counts as removed only when
 * `claude rm` succeeded; the commands that failed come back as warnings.
 */
export async function cleanUpEarlierProbes(
  o: Pick<ClaudeProbeOptions, "host" | "home" | "env" | "cwd">,
): Promise<{ removed: string[]; warnings: string[] }> {
  const env = commandEnv(o.env);
  const removed: string[] = [];
  const warnings: string[] = [];
  for (const s of await o.host.list(env)) {
    if (!PROBE_NAME.test(s.name ?? "") || s.shortId === null) continue;
    const name = s.name ?? s.shortId;
    let gone = false;
    for (const args of [
      ["stop", s.shortId],
      ["rm", s.shortId],
    ]) {
      try {
        await o.host.run({ exe: "claude", args, cwd: o.cwd, env });
        if (args[0] === "rm") gone = true;
      } catch (error) {
        warnings.push(
          `an earlier probe's session ${name} was not removed: claude ${args.join(" ")}: ${(error as Error).message}`,
        );
      }
    }
    if (gone) removed.push(name);
  }
  removeProbeFiles(o.home, null);
  return { removed, warnings };
}
