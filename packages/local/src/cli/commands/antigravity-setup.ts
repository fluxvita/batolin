// The plugin half of `account add --host antigravity` and `account rm --host antigravity` (4.13
// "batolin account"): batolin's plugin put into, or taken out of, Antigravity's shared
// configuration (`~/.gemini/config`, from this command's HOME), after config.json was changed.
// As hook install does: what will change is shown, asked once in a terminal (else --yes), and
// recorded first; a session's change that cannot be recorded is not made (4.13 "接入命令").

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataDirId, existingDataDirId } from "../../data-id.ts";
import { hookEntryPath } from "../../hook-entry.ts";
import { VERSION } from "../../version.ts";
import {
  applyPlugin,
  type PluginInstall,
  type PluginPlan,
  type PluginRemove,
  planPluginInstall,
  planPluginRemove,
} from "../antigravity-plugin.ts";
import { yesNo } from "../asking.ts";
import { type CommandContext, EXIT, UsageError } from "../command.ts";
import type { SetupRecorder } from "../setup-run.ts";
import { entryNote, hookOwner } from "./hook-setup.ts";

/**
 * Antigravity's shared configuration directory for this command: under the home directory's
 * real path, `.gemini/config` as it is: a link there is not followed (the plugin module refuses
 * to write through one, 4.13).
 */
export function geminiConfigDir(ctx: CommandContext): string {
  const home = ctx.env["HOME"] || homedir();
  let real = home;
  try {
    real = realpathSync(home);
  } catch {
    // Not there: as given.
  }
  return join(real, ".gemini", "config");
}

/**
 * Why batolin's plugin cannot be put there now (Antigravity never used here, a link on the way,
 * the directory holding something else, unreadable), as the plugin step would report it; null
 * when it can. Looked at before the host is turned on, so a host is never left on without its
 * plugin (4.13 `account add --host`): nothing is written.
 */
export function pluginBlocker(ctx: CommandContext): PluginResult | null {
  const config = geminiConfigDir(ctx);
  let plan: PluginPlan<PluginInstall>;
  try {
    const own = hookOwner(ctx);
    plan = planPluginInstall(config, VERSION, dataDirId(own.home), hookEntryPath(own.home));
  } catch (e) {
    return {
      dir: config,
      result: "failed",
      message: `this data directory's identifier: ${(e as Error).message}`,
    };
  }
  return plan.result === "added" || plan.result === "updated" || plan.result === "unchanged"
    ? null
    : { dir: plan.dir, result: plan.result, message: plan.message };
}

/** What the plugin step did, as account add and account rm report it. */
export interface PluginResult {
  dir: string;
  result: PluginInstall | PluginRemove | "declined";
  message: string;
}

/**
 * Puts batolin's plugin there (`install`) or takes it out; resolves what happened and the exit
 * code: an error when it failed or was skipped (as hook install treats a hook), ok otherwise.
 */
export async function pluginStep(
  ctx: CommandContext,
  recorder: SetupRecorder,
  mode: "install" | "remove",
  yes: boolean,
): Promise<{ out: PluginResult; exit: number }> {
  const own = hookOwner(ctx);
  const config = geminiConfigDir(ctx);
  let plan: PluginPlan<PluginInstall> | PluginPlan<PluginRemove>;
  try {
    if (mode === "install") {
      const note = entryNote(own.home);
      if (note !== null) ctx.stderr.write(`batolin: warning: ${note}\n`);
      plan = planPluginInstall(config, VERSION, dataDirId(own.home), hookEntryPath(own.home));
    } else {
      plan = planPluginRemove(config, existingDataDirId(own.home));
    }
  } catch (e) {
    const out: PluginResult = {
      dir: config,
      result: "failed",
      message: `this data directory's identifier: ${(e as Error).message}`,
    };
    return { out, exit: EXIT.error };
  }
  const out = (): PluginResult => ({ dir: plan.dir, result: plan.result, message: plan.message });
  if (plan.changes !== null) {
    if (!ctx.json) {
      ctx.stdout.write(
        `${plan.dir}: ${mode === "install" ? "write batolin's plugin" : "take batolin's plugin out"}\n`,
      );
      for (const c of plan.changes) {
        ctx.stdout.write(
          `  ${c.file}: ${c.text === null ? "remove" : c.original === null ? "create" : "change"}\n`,
        );
      }
    }
    if (!yes) {
      const interactive = (ctx.stdin as { isTTY?: boolean }).isTTY === true;
      if (!interactive) {
        throw new UsageError(
          `account ${mode === "install" ? "add" : "rm"} needs --yes when not run in a terminal`,
        );
      }
      const question =
        mode === "install" ? "Write batolin's plugin?" : "Take batolin's plugin out?";
      if (!(await yesNo(ctx, question, true))) {
        return {
          out: { dir: plan.dir, result: "declined", message: "nothing written: you said no" },
          exit: EXIT.ok,
        };
      }
    }
    const files = plan.changes.map((c) => c.file);
    await recorder.before(files);
    applyPlugin(plan, config);
    if (plan.result === "failed") await recorder.failed(files, plan.message);
    else recorder.changed(plan.dir);
  }
  const failed = plan.result === "failed" || plan.result === "skipped";
  return { out: out(), exit: failed ? EXIT.error : EXIT.ok };
}
