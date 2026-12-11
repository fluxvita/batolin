// `batolin uninstall` (4.13; decision record 0021): start's other side, taking out what batolin
// added. What it will do is listed first and asked once (--yes when not in a terminal). In order:
//
// 1. The hooks: this data directory's entries taken out of the settings files of the accounts
//    config.json lists (read directly, not through the local process), and those start looks for
//    (the resident processes', directories under the home directory that look like accounts),
//    each once by real path. First, so no session runs a program that is being taken away.
// 2. Revoking (only with --purge and cloud.json): the device revoked first, as device reset-key's
//    first step, through the local process. Not confirmed and no --force: the data directory is
//    not deleted, the rest goes on. --force: not waited for, its consequences said loudly.
// 3. Stopping: the disabled mark written first (from then on nothing starts the local process by
//    itself, and hooks keep quiet), then local.stop with instances: the launcher, then the
//    instances batolin started, then the local process; no seat's settings change. Sessions a
//    person opened are not touched; those still claimed are named.
// 4. The data directory: kept (config, rules, run log, device key, the mark) unless --purge; the
//    next start takes the mark away and carries on.
//
// Operators only, also while no local process is running.

import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Client, LocalUnavailable, RequestError } from "../../client.ts";
import { type CloudFile, readCloudFile } from "../../cloud/cloud-file.ts";
import { DISABLED_FILE, prepareHome, resolveHome } from "../../home.ts";
import { Store } from "../../local/store/store.ts";
import {
  type Command,
  type CommandContext,
  EXIT,
  type OptionValues,
  UsageError,
} from "../command.ts";
import { printable, type WaitDeps, waitForProposal } from "../proposal-wait.ts";
import { sessionVarsInEnv } from "../session-env.ts";
import { revoked } from "./device-reset-key.ts";
import { hookUninstall, uninstallDirs } from "./hook-setup.ts";
import { homeAccounts } from "./start.ts";

/** What the command uses that tests replace. */
export interface UninstallDeps extends WaitDeps {
  /** How long to wait for the local process to go after local.stop (ms). */
  stopWaitMs?: number;
}

/** The warning --force gives (as device reset-key's): the device stays known to the cloud. */
const UNREVOKED =
  "batolin: WARNING: this device is not revoked. The cloud keeps it, its names stay taken, and whoever has its private key can still connect as it, until the revocation is confirmed (8.2).";

/** Asks on the terminal, yes by default. */
async function confirm(ctx: CommandContext, question: string): Promise<boolean> {
  ctx.stderr.write(`${question} [Y/n] `);
  const answer = await new Promise<string>((done) => {
    let text = "";
    const onData = (chunk: Buffer | string) => {
      text += chunk.toString();
      if (text.includes("\n")) finish(text.slice(0, text.indexOf("\n")));
    };
    const onEnd = () => finish(text);
    const finish = (a: string) => {
      ctx.stdin.off("data", onData);
      ctx.stdin.off("end", onEnd);
      ctx.stdin.pause();
      done(a.trim().toLowerCase());
    };
    ctx.stdin.on("data", onData);
    ctx.stdin.on("end", onEnd);
    ctx.stdin.resume();
  });
  return answer === "" || answer === "y" || answer === "yes";
}

/** The local process if it is running (never started: the disabled mark may be there). */
async function running(ctx: CommandContext): Promise<Client | null> {
  try {
    return await ctx.connect({ autospawn: false, ignoreDisabled: true });
  } catch (err) {
    if (err instanceof LocalUnavailable) return null;
    throw err;
  }
}

/** A seat of this device with a live instance in a host session (from status.get). */
export interface LiveSeat {
  line: string;
  seat: string;
  session_id: string;
}

/** The seats of this device with a live instance in a host session, on every line. */
async function liveSeats(ctx: CommandContext, client: Client): Promise<LiveSeat[]> {
  const out: LiveSeat[] = [];
  const lines = (await client.request("line.list", {}, { signal: ctx.signal })) as {
    line: string;
  }[];
  for (const { line } of lines) {
    const c = await ctx.connect({ line, autospawn: false, ignoreDisabled: true });
    try {
      const objects = (await c.request("status.get", {}, { signal: ctx.signal })) as Record<
        string,
        unknown
      >[];
      for (const o of objects) {
        if (typeof o["instance"] === "string" && typeof o["session_id"] === "string") {
          out.push({ line, seat: o["seat"] as string, session_id: o["session_id"] });
        }
      }
    } finally {
      c.close();
    }
  }
  return out;
}

/**
 * The seats left claimed once local.stop has stopped what batolin started (4.13 uninstall step
 * 3): those with a live instance that local.stop is not stopping, sessions a person opened.
 */
export function claimedLeft(
  live: readonly LiveSeat[],
  stopping: readonly { line: string; seat: string }[],
): LiveSeat[] {
  const stopped = new Set(stopping.map((s) => `${s.line}:${s.seat}`));
  return live.filter((l) => !stopped.has(`${l.line}:${l.seat}`));
}

/** Whether the local process is still there (one that is stopping answers with an error). */
async function stillRunning(ctx: CommandContext): Promise<boolean> {
  try {
    (await ctx.connect({ autospawn: false, ignoreDisabled: true })).close();
    return true;
  } catch (err) {
    return !(err instanceof LocalUnavailable);
  }
}

export function uninstallCommand(deps: UninstallDeps = {}): Command {
  return {
    name: "uninstall",
    summary: "take out what batolin added: hooks, the local process; --purge the data too",
    usage: "batolin uninstall [--yes] [--purge] [--force]",
    options: {
      yes: { type: "boolean" },
      purge: { type: "boolean" },
      force: { type: "boolean" },
    },
    async run(ctx, { values, positionals }) {
      if (positionals.length > 0) throw new UsageError("takes no arguments");
      const vars = sessionVarsInEnv(ctx.env);
      if (vars.length > 0) {
        throw new RequestError({
          code: "not_allowed",
          message: `batolin uninstall is for operators, not sessions (this environment has ${vars.join(", ")}): run it in a terminal not started from a session, or clear those variables`,
        });
      }
      const purge = values["purge"] === true;
      const force = values["force"] === true;
      const interactive = (ctx.stdin as { isTTY?: boolean }).isTTY === true;
      if (!interactive && values["yes"] !== true) {
        throw new UsageError("batolin uninstall needs --yes when not run in a terminal");
      }
      const home = prepareHome(resolveHome(ctx.env)).path;
      const say = (text: string) => {
        if (!ctx.json) ctx.stdout.write(`${text}\n`);
      };
      let client = await running(ctx);
      if (client !== null && client.caller.kind !== "operator") {
        throw new RequestError({
          code: "not_allowed",
          message: "batolin uninstall is for operators",
        });
      }

      // The directories whose hooks go: config.json's accounts, the resident processes', and
      // what start finds under the home directory.
      const found = uninstallDirs(ctx, home);
      const dirs = [...found.dirs];
      if (client !== null) {
        const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
          resident_processes?: { host: string; host_env: Record<string, string> | null }[];
        };
        for (const r of status.resident_processes ?? []) {
          const dir = r.host_env?.["CLAUDE_CONFIG_DIR"];
          if (dir !== undefined && dir !== "") dirs.push(dir);
        }
      }
      const homeDir = ctx.env["HOME"] ?? "";
      if (homeDir !== "") dirs.push(...homeAccounts(homeDir));
      const cloud = readCloudFile(home);
      const revoke = purge && cloud.kind === "present";

      say("batolin uninstall will:");
      say("  1. take this data directory's hooks out of the settings files of these accounts:");
      for (const d of [...new Set(dirs)]) say(`     ${d}`);
      if (revoke) say("  2. revoke this device on its cloud (you confirm it in the browser)");
      say("  3. stop the local process and the instances batolin started");
      say(
        purge
          ? `  4. delete the data directory ${home}`
          : `  4. keep the data directory ${home} (batolin start carries on from it)`,
      );
      if (interactive && values["yes"] !== true && !(await confirm(ctx, "Go on?"))) {
        say("nothing done");
        return EXIT.ok;
      }

      // 1. The hooks.
      const hooks = await hookUninstall.run(
        { ...ctx, json: false },
        {
          values: { "config-dir": [...new Set(dirs)], yes: true } as OptionValues,
          positionals: [],
        },
      );
      let failed = hooks !== EXIT.ok;

      // 2. Revoking.
      let keep = !purge;
      let exit: number = EXIT.ok;
      if (revoke && cloud.kind === "present") {
        const outcome = await revokeDevice(ctx, client, cloud.file, force, deps, say);
        if (outcome !== "confirmed" && outcome !== "forced") {
          keep = true;
          exit = outcome;
          say("the data directory is kept: the device is not revoked");
        }
      }

      // 3. Stopping: the mark first, then the local process (with the instances it started).
      writeFileSync(join(home, DISABLED_FILE), "");
      client = client ?? (await running(ctx));
      if (client !== null) {
        const live = await liveSeats(ctx, client);
        const since = new Date().toISOString();
        const r = (await client.request(
          "local.stop",
          { instances: true },
          { signal: ctx.signal },
        )) as {
          stopping?: { line: string; seat: string; instance: string }[];
        };
        for (const s of r.stopping ?? []) say(`stopping ${s.line}:${s.seat} (${s.instance})`);
        // Sessions a person opened are not touched: those still claimed are named.
        for (const c of claimedLeft(live, r.stopping ?? [])) {
          say(
            `still claimed: ${c.line}:${c.seat} (a session you opened, ${c.session_id}): close it or rename it`,
          );
        }
        client.close();
        const deadline = Date.now() + (deps.stopWaitMs ?? 40_000);
        while (await stillRunning(ctx)) {
          if (Date.now() > deadline) {
            say("the local process has not stopped yet");
            failed = true;
            break;
          }
          await new Promise((t) => setTimeout(t, 200));
        }
        const left = failed ? [] : notStopped(home, since);
        for (const l of left) say(`not stopped: ${l}: close it yourself`);
      }
      say("batolin is stopped and disabled: batolin start enables it again");

      // 4. The data directory.
      if (!keep) {
        rmSync(home, { recursive: true, force: true });
        say(`deleted ${home}`);
      }
      say("to remove the command itself: npm uninstall --global @fluxvita/batolin");
      if (exit !== EXIT.ok) return exit;
      return failed ? EXIT.error : EXIT.ok;
    },
  };
}

export const uninstall: Command = uninstallCommand();

/**
 * Step 2: device.revoke through the local process, waited for as device reset-key waits.
 * Returns confirmed, forced, or the exit code to end with (1, 3, 130 as 4.13).
 */
async function revokeDevice(
  ctx: CommandContext,
  client: Client | null,
  file: CloudFile,
  force: boolean,
  deps: WaitDeps,
  say: (text: string) => void,
): Promise<"confirmed" | "forced" | number> {
  const c = client ?? (await ctx.connect({ ignoreDisabled: true }));
  let submitted: { proposal_id: string; confirm_url: string };
  try {
    submitted = (await c.request(
      "cloud.propose",
      { kind: "device.revoke", params: { device: file.device_id } },
      { signal: ctx.signal },
    )) as typeof submitted;
  } catch (err) {
    say(`the revocation could not be submitted: ${(err as Error).message}`);
    if (force) {
      ctx.stderr.write(`${UNREVOKED}\n`);
      return "forced";
    }
    return EXIT.error;
  }
  if (!printable(submitted.confirm_url)) return EXIT.error;
  say(`To revoke this device (${file.device_id}) on ${file.origin}, confirm at:`);
  say(`  ${submitted.confirm_url}`);
  if (force) {
    ctx.stderr.write(`${UNREVOKED}\n`);
    return "forced";
  }
  try {
    await waitForProposal(
      ctx,
      c,
      submitted.proposal_id,
      {
        what: "the revocation",
        unchanged: "the data directory is kept",
        ms: 0,
        confirmedWhenOffline: () => revoked(ctx, c, file),
      },
      deps,
    );
    return "confirmed";
  } catch (err) {
    if (err instanceof RequestError) {
      say(err.message);
      return err.code === "timeout" ? EXIT.timeout : EXIT.error;
    }
    throw err;
  }
}

/**
 * The instances local.stop could not stop (degraded instance_not_stopped since `since`), read
 * from the store once the local process is gone.
 */
function notStopped(home: string, since: string): string[] {
  const path = join(home, "local.db");
  if (!existsSync(path)) return [];
  let store: Store | null = null;
  try {
    store = Store.open(path);
    return store
      .events()
      .filter((e) => e.type === "degraded" && e.reason === "instance_not_stopped" && e.ts >= since)
      .map((e) => `${e.line}:${e.seat}${e.instance === undefined ? "" : ` (${e.instance})`}`);
  } catch {
    return [];
  } finally {
    store?.close();
  }
}
