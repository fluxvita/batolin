// `batolin uninstall` (4.13; decision record 0021): start's other side, taking out what batolin
// added. What it will do is listed first and asked once (--yes when not in a terminal). In order:
//
// 1. The hooks: this data directory's entries taken out of the settings files of the accounts
//    config.json lists (read directly, not through the local process), and those start looks for
//    (the resident processes', directories under the home directory that look like accounts),
//    each once by real path. First, so no session runs a program that is being taken away.
// 2. Revoking (only with --purge and cloud.json, and not on this computer's own hub when that
//    stays, no --purge-hub): the device revoked first, as device reset-key's
//    first step, through the local process. Not confirmed and no --force: the data directory is
//    not deleted, the rest goes on. --force: not waited for, its consequences said loudly. The
//    cloud not reached (offline, or not connected within REACH_MS): not revoked, and the data
//    directory deleted all the same, once it is said that the device stays registered there and
//    how to revoke it from another device (decision record 0035).
// 3. Stopping: the disabled mark written first (from then on nothing starts the local process by
//    itself, and hooks keep quiet), then local.stop with instances: the launcher, then the
//    instances batolin started, then the local process; no seat's settings change. Sessions a
//    person opened are not touched; those still claimed are named.
// 4. The data directory: kept (config, rules, run log, device key, the mark) unless --purge; the
//    next start takes the mark away and carries on.
//
// Operators only, also while no local process is running.

import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { PassThrough } from "node:stream";
import { readAllowed } from "../../allowed-record.ts";
import { AbortedError, type Client, LocalUnavailable, RequestError } from "../../client.ts";
import { forgetJoinAsk } from "../../cloud/admission-wait.ts";
import type { CloudFile } from "../../cloud/cloud-file.ts";
import { upstreamForEnv } from "../../cloud/deployment.ts";
import { abortableSleep } from "../../cloud/join.ts";
import { ownHub } from "../../cloud/own-hub.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { existingDataDirId } from "../../data-id.ts";
import { readOwnFile } from "../../files.ts";
import { DISABLED_FILE, pathsFor, prepareHome, resolveHome } from "../../home.ts";
import { type HubStatus, hubDir, hubStatus, stopHubProcess } from "../../hub/lan/control.ts";
import { readHandedOver } from "../../hub/lan/handed-over.ts";
import { readLastBackup } from "../../hub/lan/last-backup.ts";
import { ACCOUNTS_FILE, PROFILE_NAME } from "../../local/account-refs.ts";
import { processAlive } from "../../local/lock.ts";
import type { ProcessSnapshots } from "../../local/proctree.ts";
import { exited, lockingProcess } from "../../local/stop.ts";
import { Store } from "../../local/store/store.ts";
import { quoted } from "../../names.ts";
import { seen } from "../../seen.ts";
import {
  applyPlugin,
  type PluginPlan,
  type PluginRemove,
  planPluginRemove,
} from "../antigravity-plugin.ts";
import { yesNoIn } from "../asking.ts";
import {
  type Command,
  type CommandContext,
  EXIT,
  type OptionValues,
  UsageError,
} from "../command.ts";
import { localTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import {
  confirmWhere,
  type Submitted,
  showable,
  shownUpstream,
  type WaitDeps,
  waitForProposal,
} from "../proposal-wait.ts";
import { sessionVarsInEnv } from "../session-env.ts";
import { type Language, ours } from "../words/catalogue.ts";
import { type UninstallWords, uninstallWords } from "../words/uninstall.ts";
import { geminiConfigDir } from "./antigravity-setup.ts";
import { revoked } from "./device-reset-key.ts";
import { findDsh, removeCommand, removePlugin } from "./dsh-account.ts";
import { type DirResult, hookUninstall, uninstallDirs } from "./hook-setup.ts";
import { askAgain, stopBy } from "./local.ts";
import { homeAccounts } from "./start.ts";

/** What the command uses that tests replace. */
export interface UninstallDeps extends WaitDeps {
  /** How long to wait for the local process to go after local.stop (ms). */
  stopWaitMs?: number;
  /** The process table, to tell a local process from another program with its pid. */
  snapshots?: ProcessSnapshots;
  /** How long to wait for the cloud to be connected before revoking (ms); REACH_MS. */
  reachMs?: number;
}

/** How long --purge waits for the cloud before deleting without the revocation (4.13). */
export const REACH_MS = 10_000;

/** The local process if it is running (never started: the disabled mark may be there). */
async function running(ctx: CommandContext): Promise<Client | null> {
  try {
    return await ctx.connect({ autospawn: false, ignoreDisabled: true });
  } catch (err) {
    if (err instanceof LocalUnavailable) return null;
    throw err;
  }
}

/**
 * With no local process answering: null once it is certain that none runs, else why it is not.
 * Not answering is not enough (a connection lost, one that is stopping): what holds the data
 * directory's lock has it open, and is waited for up to `ms` to exit.
 */
async function notGone(
  ctx: CommandContext,
  home: string,
  refused: string | null,
  deps: UninstallDeps,
  silent: string,
): Promise<{ why: string; holder: number | null } | null> {
  let holder: number | null;
  try {
    holder = await lockingProcess(home, deps.snapshots);
  } catch (err) {
    return { why: (err as Error).message, holder: null };
  }
  if (holder === null) return refused === null ? null : { why: refused, holder };
  if (await exited(holder, deps.stopWaitMs ?? 40_000, ctx.signal)) return null;
  if (ctx.signal.aborted) throw new AbortedError("batolin uninstall", ctx.signal.reason);
  return { why: refused ?? silent, holder };
}

/** A seat of this device with a live instance in a host session (from status.get). */
export interface LiveSeat {
  line: string;
  seat: string;
  session_id: string;
}

/** The seats of this device with a live instance in a host session, on every line. */
export async function liveSeats(ctx: CommandContext, client: Client): Promise<LiveSeat[]> {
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

/**
 * Whether the local process is still there: its process (it has files of the data directory to
 * finish with after its socket is gone), or one that answers (one stopping, with an error).
 */
async function stillRunning(ctx: CommandContext, pid: number | null): Promise<boolean> {
  if (pid !== null && pid !== process.pid && processAlive(pid)) return true;
  try {
    (await ctx.connect({ autospawn: false, ignoreDisabled: true, stoppingWaitMs: 0 })).close();
    return true;
  } catch (err) {
    return !(err instanceof LocalUnavailable);
  }
}

/** What `--json` gives (4.13 uninstall): each step's result, in order. */
export interface UninstallResult {
  hooks: {
    dirs: string[];
    ok: boolean;
    note: string | null;
    /** batolin's Antigravity plugin (4.13): absent when it could not be looked at. */
    plugin?: { dir: string; result: string; message: string };
    /** batolin's dsh plugin, by account and profile (4.11 "dsh"): absent when there is none. */
    dsh?: { dsh_home: string; profile: string; removed: boolean; message: string | null }[];
  };
  /**
   * Step 2: null when not done (no --purge, no cloud.json, or its own hub, which stays);
   * unreachable: the cloud could not be reached, the device not revoked and the data directory
   * deleted all the same.
   */
  revoke: "confirmed" | "forced" | "unreachable" | "failed" | "timeout" | null;
  stop: {
    ok: boolean;
    stopping: { line: string; seat: string; instance: string }[];
    still_claimed: LiveSeat[];
    not_stopped: string[];
  };
  data_dir: { path: string; deleted: boolean };
  /**
   * This computer as a LAN hub (5.11): whether its process stopped (or was not running), and
   * whether its data was kept (no --purge-hub); null when it is no hub.
   */
  hub: { stopped: boolean; kept: boolean } | null;
}

/** Distinct by real path (the first spelling kept). */
function distinctReal(dirs: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of dirs) {
    let key: string;
    try {
      key = realpathSync(d);
    } catch {
      key = resolve(d);
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/** The LAN hub here that is over, handed to another computer: whom to, and what still goes by it. */
interface HandedOn {
  to: string;
  /** It tells the devices that have not gone over yet where the hub went (hub.moved), still. */
  points: boolean;
}

/** Null when it was not handed over, that is under way, or it cannot be told. */
export function handedOn(
  dir: string,
  s: HubStatus | null,
  language: Language = "en",
): HandedOn | null {
  if (s?.moved_away?.state === "moved") {
    const { device, device_name: name } = s.moved_away;
    return { to: name === null ? visible(device) : quoted(name), points: true };
  }
  const left = s === null ? readHandedOver(dir)?.to : undefined;
  if (left === undefined) return null;
  const { device_name: name, address } = left;
  return {
    to: name !== null ? quoted(name) : visible(address ?? uninstallWords(language)("another")),
    points: false,
  };
}

/**
 * The last step of --purge --purge-hub, as a person reads it before the question: whether the
 * network can be brought back afterwards (5.11), and by what. Each line but the first is indented.
 */
export function hubGoes(home: string, s: HubStatus | null, language: Language = "en"): string {
  const say = uninstallWords(language);
  const dir = hubDir(home);
  const on = handedOn(dir, s, language);
  if (on !== null) {
    return say(on.points ? "delete_hub_points" : "delete_hub_left", { dir: home, to: on.to });
  }
  const last = readLastBackup(dir);
  if (last === null) return say("delete_hub_no_backup", { dir: home });
  // Its files do not agree when nothing is known of it: the last backup may be all there is.
  const old = s !== null && s.fingerprint !== last.fingerprint;
  const its = { dir: home, time: localTime(last.at) };
  const made = say(old ? "delete_hub_old_backup" : "delete_hub_backup", its);
  if (last.path === undefined) return made;
  const path = visible(last.path);
  if (!existsSync(last.path)) {
    return old ? say("delete_hub_old_backup_gone", { ...its, path }) : made;
  }
  if (isWithin(home, last.path)) return `${made}\n     ${say("backup_inside", { path })}`;
  return say(old ? "delete_hub_old_backup_at" : "delete_hub_backup_at", { ...its, path });
}

/** What the hooks' step did in each account's directory, as a person reads it. */
export function hooksText(results: readonly DirResult[], language: Language): string[] {
  const say = uninstallWords(language);
  return results.flatMap((r) => [
    r.result === "removed"
      ? say("hook_removed", { file: r.settings, backup: r.backup ?? "-" })
      : r.result === "unchanged"
        ? say("hook_none", { file: r.settings })
        : say("hook_failed", { file: r.settings, result: r.result, why: r.message }),
    // Changed though no hook was in it: batolin's permission alone was taken out.
    ...(r.result !== "removed" && r.backup !== null
      ? [say("backup_at", { backup: r.backup })]
      : []),
    ...(r.skill === "unchanged" || (r.skill === "skipped" && r.result === "skipped")
      ? []
      : [r.skill === "removed" ? say("skill_removed") : say("skill_other", { result: r.skill })]),
    ...(r.allowed === "removed" || r.allowed === "kept" || r.allowed === "failed"
      ? [say(`allowed_${r.allowed}`)]
      : []),
  ]);
}

/** Whether the file `path` is there, in the directory `dir`. */
function isWithin(dir: string, path: string): boolean {
  try {
    return realpathSync(path).startsWith(`${realpathSync(dir)}${sep}`);
  } catch {
    return false;
  }
}

export function uninstallCommand(deps: UninstallDeps = {}): Command {
  return {
    name: "uninstall",
    summary: "take out what batolin added: hooks, the local process; --purge the data too",
    usage: "batolin uninstall [--yes] [--purge [--purge-hub]] [--force] [--dsh <path>]",
    options: {
      yes: { type: "boolean" },
      dsh: { type: "string" },
      purge: { type: "boolean" },
      "purge-hub": { type: "boolean" },
      force: { type: "boolean" },
    },
    chinese: true,
    async run(ctx, { values, positionals }) {
      const language = await ctx.language("stderr");
      const out = await ctx.language("stdout");
      const its = uninstallWords(language);
      const words = uninstallWords(out);
      if (positionals.length > 0) throw new UsageError(its("no_arguments"));
      const vars = sessionVarsInEnv(ctx.env);
      if (vars.length > 0) {
        throw new RequestError({
          code: "not_allowed",
          message: `batolin uninstall is for operators, not sessions (this environment has ${vars.join(", ")}, as a terminal started from a session, tmux say, has too): run it in your own terminal`,
        });
      }
      const purge = values["purge"] === true;
      const purgeHub = values["purge-hub"] === true;
      if (purgeHub && !purge) throw new UsageError(its("hub_with_purge"));
      const force = values["force"] === true;
      const interactive = (ctx.stdin as { isTTY?: boolean }).isTTY === true;
      if (!interactive && values["yes"] !== true) {
        throw new UsageError(its("needs_yes"));
      }
      const home = prepareHome(resolveHome(ctx.env)).path;
      const say = (text: string) => {
        if (!ctx.json) ctx.stdout.write(`${seen(text)}\n`);
      };
      const warn = (what: string) =>
        ctx.stderr.write(`${seen(its("warning", { what: ours(what) }))}\n`);
      let client = await running(ctx);
      if (client !== null && client.caller.kind !== "operator") {
        throw new RequestError({ code: "not_allowed", message: its("for_operators") });
      }

      // The directories whose hooks go: config.json's accounts (read directly; when it cannot
      // be read that source is skipped, and said), the resident processes', and what start
      // finds under the home directory.
      const found = uninstallDirs(ctx, home);
      if (found.note !== null) warn(found.note);
      const all = [...found.dirs];
      if (client !== null) {
        try {
          const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
            resident_processes?: { host: string; host_env: Record<string, string> | null }[];
          };
          for (const r of status.resident_processes ?? []) {
            const dir = r.host_env?.["CLAUDE_CONFIG_DIR"];
            if (dir !== undefined && dir !== "") all.push(dir);
          }
        } catch (err) {
          if (err instanceof AbortedError) throw err;
          warn(its("accounts_unknown", { why: (err as Error).message }));
        }
      }
      const homeDir = ctx.env["HOME"] ?? "";
      if (homeDir !== "") all.push(...homeAccounts(homeDir));
      // Those batolin allowed its commands in (allowed.json): hook install --config-dir may have
      // written into one that none of the above names. Read here, before --purge deletes it.
      const allowed = readAllowed(home);
      if ("dirs" in allowed) all.push(...allowed.dirs);
      const dirs = distinctReal(all);
      // batolin's plugin in Antigravity's configuration, this data directory's only (4.13): taken
      // out with the hooks, whether Antigravity is enabled or not.
      const gemini = geminiConfigDir(ctx);
      let plugin: PluginPlan<PluginRemove> | null = null;
      try {
        plugin = planPluginRemove(gemini, existingDataDirId(home));
      } catch (err) {
        warn(its("agy_not_looked", { why: (err as Error).message }));
      }
      // batolin's dsh plugin, in the profiles accounts.json records (read directly, 4.11 "dsh").
      const dshPlugins = recordedDshProfiles(home, warn, its);
      const cloud = theRegistration(home).cloud;
      // 5.11: this computer is a LAN hub (hub/ here). Its process is stopped with the local
      // process, its enabled mark kept; its data stays unless --purge-hub: deleting it ends the
      // network, but for a backup of it.
      const hub = existsSync(hubDir(home));
      const standing = hub ? await hubStatus(hubDir(home)).catch(() => null) : null;
      const over = hub ? handedOn(hubDir(home), standing, out) : null;
      const keepHub = hub && !purgeHub;

      const onHub = upstreamForEnv(ctx.env) === "the hub";
      const own = cloud.kind === "present" && ownHub(home, cloud.file) !== null;
      // Not on the hub in this very directory where both stay (#1291): the next start goes on with
      // them, and would find itself revoked.
      const revoke = purge && cloud.kind === "present" && !(own && keepHub);
      // Numbered as they will be done.
      const steps = [
        words("hooks"),
        ...(revoke ? [words(onHub ? "revoke_hub" : "revoke_cloud")] : []),
        words("stop"),
        ...(hub ? [words(keepHub ? "stop_hub" : "stop_hub_goes")] : []),
        !purge
          ? words("keep", { dir: home })
          : keepHub
            ? words(over === null ? "keep_hub" : "keep_hub_left", { dir: home })
            : hub
              ? hubGoes(home, standing, out)
              : words("delete", { dir: home }),
      ];
      // What cannot be brought back, before anything else.
      if (purge && !keepHub) say(words("purge"));
      // Revoked also where the data directory stays, for the hub/ that is in it.
      if (revoke && !own) say(words(force ? "purge_joined_forced" : "purge_joined"));
      if (over !== null) say(words("over_to", { to: over.to }));
      else if (hub) {
        say(words("is_hub"));
        say(words("hand_over"));
      }
      say(words("will"));
      steps.forEach((step, i) => {
        say(`  ${i + 1}. ${step}`);
        if (i === 0) {
          for (const d of dirs) say(`     ${d}`);
          if (plugin?.changes != null) say(`     ${words("and_agy", { dir: plugin.dir })}`);
          for (const d of dshPlugins) {
            say(`     ${words("and_dsh", { profile: d.profile, dir: d.dshHome })}`);
          }
        }
      });
      // Deleting the data directory is not undone: asked with no as the default.
      const ask = yesNoIn(language);
      if (interactive && values["yes"] !== true && !(await ask(ctx, its("go_on"), !purge))) {
        say(words("nothing_done"));
        return EXIT.ok;
      }
      const result: UninstallResult = {
        hooks: { dirs, ok: true, note: found.note },
        revoke: null,
        stop: { ok: true, stopping: [], still_claimed: [], not_stopped: [] },
        data_dir: { path: home, deleted: false },
        hub: hub ? { stopped: false, kept: keepHub } : null,
      };

      // 1. The hooks.
      // Its own text is of installing and taking out alike: what it did is said here instead.
      let done: readonly DirResult[] = [];
      const hooks = await hookUninstall.run(
        {
          ...{ ...ctx, json: false, stdout: quiet() },
          emit: (r: unknown) => {
            done = r as readonly DirResult[];
          },
        },
        { values: { "config-dir": dirs, yes: true } as OptionValues, positionals: [] },
      );
      result.hooks.ok = hooks === EXIT.ok;
      for (const line of hooksText(done, out)) say(line);
      if (plugin !== null) {
        applyPlugin(plugin, gemini);
        result.hooks.plugin = { dir: plugin.dir, result: plugin.result, message: plugin.message };
        if (plugin.result === "removed") say(words("agy_removed", { dir: plugin.dir }));
        if (plugin.result === "failed") {
          warn(`${plugin.dir}: ${plugin.message}`);
          result.hooks.ok = false;
        }
      }
      if (dshPlugins.length > 0) {
        result.hooks.dsh = [];
        for (const d of dshPlugins) {
          // --dsh, else the dsh recorded for the account, hosts.json's, the fixed places (4.13).
          const found = await findDsh(ctx, values["dsh"], d.dsh);
          const message =
            "exe" in found
              ? await removePlugin(ctx, found.exe, d.dshHome, d.profile)
              : its("dsh_by_hand", {
                  ...{ why: found.problem, command: removeCommand(d.dshHome, d.profile) },
                });
          result.hooks.dsh.push({
            dsh_home: d.dshHome,
            profile: d.profile,
            removed: message === null,
            message,
          });
          const at = { profile: d.profile, dir: d.dshHome };
          if (message === null) say(words("dsh_removed", at));
          else {
            warn(its("dsh_still", { ...at, why: message }));
            result.hooks.ok = false;
          }
        }
      }
      let failed = !result.hooks.ok;

      // 2. Revoking.
      let keep = !purge;
      let exit: number = EXIT.ok;
      if (revoke && cloud.kind === "present") {
        const outcome = await revokeDevice(ctx, client, cloud.file, force, deps, say, {
          language,
          out,
        });
        result.revoke =
          outcome === "confirmed" || outcome === "forced" || outcome === "unreachable"
            ? outcome
            : outcome === EXIT.timeout
              ? "timeout"
              : "failed";
        if (outcome !== "confirmed" && outcome !== "forced" && outcome !== "unreachable") {
          keep = true;
          exit = outcome;
          say(words("kept_not_revoked"));
        }
        // Not revoked, the data deleted all the same (0035): what is left for the person to do
        // makes it 1, and is said again last.
        if (outcome === "unreachable") failed = true;
      }

      // 3. Stopping: the mark first, then the local process (with the instances it started).
      // A step that fails is said and the next ones still done (4.13).
      writeFileSync(join(home, DISABLED_FILE), "");
      let refused: string | null = null;
      // Not answering and not gone: the process the data directory's lock names.
      let holder: number | null = null;
      // On one of the few reserved connections (4.14) that has asked its one question by now, or
      // was closed while the person read the list: a new one to stop it by.
      if (client?.reserved === true) {
        client.close();
        client = null;
      }
      if (client === null) {
        // Started since the first look, perhaps, or on its way out: only certain is certain.
        try {
          client = await running(ctx);
        } catch (err) {
          if (err instanceof AbortedError) throw err;
          refused = (err as Error).message;
        }
        const left =
          client === null ? await notGone(ctx, home, refused, deps, words("no_answer")) : null;
        if (left !== null) {
          say(words("not_asked", { why: left.why }));
          holder = left.holder;
          result.stop.ok = false;
        }
      }
      if (client !== null) {
        let live: LiveSeat[] = [];
        try {
          if (client.reserved) warn(its("sessions_full"));
          else live = await liveSeats(ctx, client);
        } catch (err) {
          if (err instanceof AbortedError) throw err;
          warn(its("sessions_unknown", { why: (err as Error).message }));
        }
        const since = new Date().toISOString();
        let asked = false;
        let pid: number | null = null;
        try {
          let next: Client | null = client;
          const { result: stopped } = await askAgain(
            async () => {
              const c = next ?? (await ctx.connect({ autospawn: false, ignoreDisabled: true }));
              next = null;
              return c;
            },
            (c) =>
              stopBy(c, { instances: true }, ctx.signal, (p) => {
                pid = p;
              }),
          );
          const r = stopped as { stopping?: { line: string; seat: string; instance: string }[] };
          asked = true;
          result.stop.stopping = r.stopping ?? [];
        } catch (err) {
          if (err instanceof AbortedError) throw err;
          say(words("not_asked", { why: (err as Error).message }));
          result.stop.ok = false;
        }
        for (const s of result.stop.stopping) {
          say(words("stopping", { seat: `${s.line}:${s.seat}`, instance: s.instance }));
        }
        // Sessions a person opened are not touched: those still claimed are named.
        result.stop.still_claimed = asked ? claimedLeft(live, result.stop.stopping) : [];
        for (const c of result.stop.still_claimed) {
          say(words("still_seat", { seat: `${c.line}:${c.seat}`, id: c.session_id }));
        }
        client.close();
        const deadline = Date.now() + (deps.stopWaitMs ?? 40_000);
        while (await stillRunning(ctx, pid)) {
          if (!asked || Date.now() > deadline) {
            say(words("local_not_stopped"));
            result.stop.ok = false;
            break;
          }
          await new Promise((t) => setTimeout(t, 200));
        }
        if (result.stop.ok) result.stop.not_stopped = notStopped(home, since);
        for (const seat of result.stop.not_stopped) say(words("not_stopped", { seat }));
      }
      // The LAN hub's process, its enabled mark kept (5.11).
      if (hub && result.hub !== null) {
        const stopped = await stopHubProcess(hubDir(home), deps.stopWaitMs ?? 40_000);
        const there = stopped.state === "timeout" || stopped.state === "unsure";
        result.hub.stopped = !there;
        if (there) {
          say(words("hub_not_stopped", { pid: String(stopped.pid) }));
          failed = true;
        } else if (stopped.state === "stopped") {
          say(words(keepHub ? "hub_stopped" : "hub_stopped_goes"));
        }
      }
      if (!result.stop.ok) failed = true;
      say(
        result.stop.ok
          ? words("disabled")
          : holder === null
            ? words("still_running")
            : // local stop would say that none runs: it does not answer.
              words("holder", { pid: String(holder), lock: pathsFor(home).pid }),
      );

      // 4. The data directory: not deleted under a local process still running.
      // Nobody is let in for a batolin that is gone: what was asked for is given up. That no confirm
      // key was set yet (confirm-key-none.json) stays with the registration it is of.
      forgetJoinAsk(home);
      if (!keep && !result.stop.ok) {
        keep = true;
        say(words("kept_not_stopped"));
      }
      if (!keep && keepHub) {
        keep = true;
        say(words("kept_hub"));
      }
      if (!keep && hub && result.hub?.stopped !== true) {
        keep = true;
        say(words("kept_hub_runs"));
      }
      if (!keep) {
        rmSync(home, { recursive: true, force: true });
        result.data_dir.deleted = true;
        say(words("deleted", { dir: home }));
      }
      say(words("npm"));
      if (result.revoke === "unreachable" && cloud.kind === "present") {
        say(
          words(result.data_dir.deleted ? "deleted_not_revoked" : "not_revoked_yet", {
            name: cloud.file.device_name,
          }),
        );
      }
      if (ctx.json) ctx.emit(result, () => "");
      if (exit !== EXIT.ok) return exit;
      return failed ? EXIT.error : EXIT.ok;
    },
  };
}

export const uninstall: Command = uninstallCommand();

/** A sink for a step's own output under --json. */
function quiet(): PassThrough {
  const sink = new PassThrough();
  sink.resume();
  return sink;
}

/**
 * Step 2: device.revoke through the local process, waited for as device reset-key waits.
 * Returns confirmed, forced, or the exit code to end with (1, 3 as 4.13); interrupted, the
 * AbortedError goes on (130).
 */
async function revokeDevice(
  ctx: CommandContext,
  client: Client | null,
  file: CloudFile,
  force: boolean,
  deps: UninstallDeps,
  say: (text: string) => void,
  { language, out }: { language: Language; out: Language },
): Promise<"confirmed" | "forced" | "unreachable" | number> {
  const upstream = upstreamForEnv(ctx.env);
  const its = uninstallWords(language);
  const words = uninstallWords(out);
  const at = ours(shownUpstream(upstream, language));
  const warn = () =>
    ctx.stderr.write(`${its(upstream === "the hub" ? "unrevoked_hub" : "unrevoked_cloud")}\n`);
  // Not reached: the owner's own device is not held back by a cloud that is not there (0035).
  const unreachable = (why: string): "unreachable" => {
    const where = { origin: file.origin, name: file.device_name };
    ctx.stderr.write(`${its("stays_registered", { why: ours(why), ...where })}\n`);
    return "unreachable";
  };
  const unrevoked = (why: string): "forced" | number => {
    if (force) {
      ctx.stderr.write(`batolin: ${why}\n`);
      warn();
      return "forced";
    }
    say(why);
    return EXIT.error;
  };
  let c: Client;
  try {
    c = client ?? (await ctx.connect({ ignoreDisabled: true }));
  } catch (err) {
    if (err instanceof AbortedError) throw err;
    return unrevoked(its("not_submitted", { id: file.device_id, why: (err as Error).message }));
  }
  const reached = await connected(c, ctx.signal, deps);
  if (reached !== "connected") {
    // Said as it is: refused or gone now (offline), or not connected in the time waited.
    return unreachable(
      reached === "offline"
        ? its("offline", { at })
        : its("slow", { at, seconds: String((deps.reachMs ?? REACH_MS) / 1000) }),
    );
  }
  let submitted: Submitted;
  try {
    submitted = (await c.request(
      "cloud.propose",
      { kind: "device.revoke", params: { device: file.device_id } },
      { signal: ctx.signal },
    )) as typeof submitted;
  } catch (err) {
    if (err instanceof AbortedError) throw err;
    const why = (err as Error).message;
    // Offline after the request went out: the proposal may be on the cloud already.
    const maybe = err instanceof RequestError && err.details["sent"] === true;
    // Gone offline before it went out: as not reached.
    if (!maybe && err instanceof RequestError && err.code === "offline") {
      return unreachable(its("unreached", { at, why }));
    }
    return unrevoked(
      its(maybe ? (upstream === "the hub" ? "maybe_hub" : "maybe_cloud") : "not_submitted", {
        ...{ id: file.device_id, why },
      }),
    );
  }
  if (!showable(submitted)) {
    return unrevoked(its("not_shown"));
  }
  say(words("confirm_at", { id: file.device_id, origin: file.origin }));
  say(`  ${confirmWhere(submitted, out)}`);
  if (force) {
    warn();
    return "forced";
  }
  try {
    await waitForProposal(
      ctx,
      c,
      submitted.proposal_id,
      {
        ...{ language: out, what: words("revocation"), unchanged: words("kept") },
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
 * Whether the local process's connection to the cloud is up (local.status cloud.state), waited
 * for at most `reachMs` (REACH_MS) while it is connecting: a local process just started needs a
 * moment. Offline: not up, at once.
 */
/**
 * Whether the cloud or hub is connected, as local.status says: at once when it is, or when the
 * link already finds it offline (backing off); otherwise asked again until REACH_MS has passed.
 */
async function connected(
  c: Client,
  signal: AbortSignal,
  deps: UninstallDeps,
): Promise<"connected" | "offline" | "timeout"> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? abortableSleep;
  const deadline = now() + (deps.reachMs ?? REACH_MS);
  for (;;) {
    let state: unknown = null;
    try {
      const status = (await c.request("local.status", {}, { signal })) as {
        cloud?: { state?: unknown };
      };
      state = status.cloud?.state;
    } catch (err) {
      if (err instanceof AbortedError) throw err;
    }
    if (state === "connected") return "connected";
    // offline: the link found it cannot reach the cloud (it is backing off); waiting is for a
    // link still connecting (a local process just started).
    if (state === "offline") return "offline";
    if (now() >= deadline) return "timeout";
    await sleep(Math.min(deps.pollMs ?? 250, Math.max(0, deadline - now())), signal);
  }
}

/**
 * The instances local.stop could not stop (degraded instance_not_stopped since `since`), read
 * from the store once the local process is gone.
 */
export function notStopped(home: string, since: string): string[] {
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

/** The dsh accounts' plugin profiles accounts.json records; what cannot be read is said. */
function recordedDshProfiles(home: string, warn: (text: string) => void, say: UninstallWords) {
  const out: { dshHome: string; profile: string; dsh: string | null }[] = [];
  let text: string | null;
  try {
    text = readOwnFile(join(home, ACCOUNTS_FILE));
  } catch (err) {
    warn(say("dsh_not_looked", { why: (err as Error).message }));
    return out;
  }
  if (text === null) return out;
  try {
    const doc = JSON.parse(text) as { accounts?: unknown };
    for (const a of Array.isArray(doc.accounts) ? doc.accounts : []) {
      const e = a as { host?: unknown; config_dir?: unknown; profiles?: unknown; dsh?: unknown };
      const dsh = typeof e.dsh === "string" && isAbsolute(e.dsh) ? e.dsh : null;
      if (e.host !== "dsh" || typeof e.config_dir !== "string" || !Array.isArray(e.profiles))
        continue;
      for (const p of e.profiles) {
        if (typeof p === "string" && PROFILE_NAME.test(p))
          out.push({ dshHome: e.config_dir, profile: p, dsh });
      }
    }
  } catch {
    warn(say("dsh_not_json", { file: ACCOUNTS_FILE }));
  }
  return out;
}
