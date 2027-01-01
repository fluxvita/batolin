// `batolin local go-back [--yes]` and `--undo` (4.13, decision 0066): back to the hub there was
// before an upgrade changed its storage, for the version before to go on with. What is gone, and
// what stays closed, is said and asked first; then the hub and the local process are stopped, the
// hub put aside, and the commands to run next are named: this version cannot restore it for the one
// before. Where no storage changed its form there is nothing to do but to install that version.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { AFTER_UPGRADE, aboutCopies, COPY_KEPT_MS } from "../../before-upgrade.ts";
import { RequestError } from "../../client.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { stopHubProcess } from "../../hub/lan/control.ts";
import {
  commandsAfter,
  goingBack,
  NoWayBack,
  OLDER_DATA,
  type Plan,
  prepareGoBack,
  putBack,
  undoGoBack,
} from "../../hub/lan/go-back.ts";
import { type HandedOver, handingOver } from "../../hub/lan/handed-over.ts";
import { readHub } from "../../hub/lan/hub-data.ts";
import { stopLocalProcess } from "../../local/stop.ts";
import { compareVersions } from "../../semver.ts";
import { RELEASE_BEFORE } from "../../version.ts";
import { yesNoIn } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { inTerminal } from "../confirming.ts";
import { startAgain } from "../hub-renew.ts";
import { short } from "../names.ts";
import { localTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { note } from "../window-lines.ts";
import { inARow, type Language, ours } from "../words/catalogue.ts";
import { goingBackWords } from "../words/going-back.ts";
import { operatorHubDir } from "./hub.ts";

const DAY_MS = 24 * 3600_000;

/** Whether the hub was started with --allow-idle-sleep; no when its files cannot be read. */
function idleSleepAllowed(dir: string): boolean {
  try {
    return readHub(dir)?.file.allow_idle_sleep === true;
  } catch {
    return false;
  }
}

/** Replaced by tests. */
export const goBackHooks = { stopHubProcess, stopLocalProcess, before: RELEASE_BEFORE };

/** What a person is told before they are asked; what does not apply is not said. */
export function goesBack(plan: Plan, language: Language): string[] {
  const say = goingBackWords(language);
  const { since, about } = plan;
  const names = (l: readonly string[]) => ours(inARow(l.map(visible), language));
  const devices = (l: readonly string[]) =>
    ours(
      inARow(
        l.map((d) => short(d, language)),
        language,
      ),
    );
  const off = since.collaborators.map((c) => `${c.account} (${c.line})`);
  const still = [
    ...(since.revoke.length === 0
      ? []
      : [say("revoked", { devices: devices(since.revoke.map((d) => d.name)) })]),
    ...(since.removedUsers.length === 0
      ? []
      : [say("accounts_gone", { people: names(since.removedUsers) })]),
    ...(off.length === 0 ? [] : [say("off_line", { people: names(off) })]),
    ...(since.lines.length === 0 ? [] : [say("lines_gone", { lines: names(since.lines) })]),
    ...(since.closed.length === 0 ? [] : [say("closed", { lines: names(since.closed) })]),
  ];
  const { accounts, devices: came } = since.since;
  return [
    say("goes", { from: about.from ?? OLDER_DATA, time: localTime(about.at) }),
    say("hub_messages"),
    ...(accounts.length === 0 ? [] : [say("again", { people: names(accounts) })]),
    ...(came.length === 0 ? [] : [say("computers", { devices: devices(came) })]),
    ...(still.length === 0 ? [] : [say("still"), ...still.map((l) => `  ${l}`)]),
    ...(since.rules.length === 0 ? [] : [say("limits", { lines: names(since.rules) })]),
    ...(since.keys.length === 0 ? [] : [say("reset", { people: names(since.keys) })]),
  ];
}

export const localGoBack: Command = {
  name: "local go-back",
  chinese: true,
  summary: "go back to the data from before an upgrade, to install the version before again",
  usage: "batolin local go-back [--yes]\n" + "       batolin local go-back --undo",
  options: { yes: { type: "boolean" }, undo: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    // What is asked and refused goes to the terminal by standard error, the result by the other.
    const [language, outLanguage] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const [say, out] = [goingBackWords(language), goingBackWords(outLanguage)];
    if (positionals.length > 0) throw new UsageError(say("no_arguments"));
    const [yes, undo] = [values["yes"] === true, values["undo"] === true];
    if (yes && undo) throw new UsageError(say("one_or_other"));
    const dir = await operatorHubDir(ctx, "batolin local go-back");
    const home = prepareHome(resolveHome(ctx.env)).path;
    if (undo) {
      const nothing = new RequestError({ code: "not_found", message: say("nothing_to_undo") });
      // Looked at first: a hub that runs is not stopped for nothing.
      if (goingBack(home) === null) throw nothing;
      // One that was started all the same would have the files in use.
      await stopAll(home, dir, language);
      if (!undoGoBack(home)) throw nothing;
      ctx.emit({ state: "undone" }, () => out("undone"));
      return EXIT.ok;
    }
    const going = goingBack(home);
    if (going !== null) {
      const from = going.from ?? OLDER_DATA;
      ctx.emit({ state: "under_way", from, commands: going.commands }, () =>
        [out("under_way", { from }), ...going.commands.map((c) => `  ${c}`)].join("\n"),
      );
      return EXIT.ok;
    }
    const over = handed(dir);
    if (over === "moving") {
      throw new RequestError({ code: "not_allowed", message: say("handing_over") });
    }
    if (over !== null) {
      const { device_name: name, address } = over.to;
      const until = new Date(over.exp * 1000);
      const from = goBackHooks.before;
      const points = existsSync(join(dir, "hub.json")) && until.getTime() > Date.now();
      // One that reads this hub's data goes on pointing the way.
      const cannot = points && (compareVersions(from, OLDER_DATA) ?? 0) <= 0;
      ctx.emit({ state: "handed_over", to: over.to, from }, () =>
        [
          out("handed_over", { to: visible(name ?? address ?? "?"), from }),
          ...(cannot
            ? [out("points_no_more", { from, date: localTime(until.toISOString()) })]
            : []),
        ].join("\n"),
      );
      return EXIT.ok;
    }
    let plan: Plan;
    try {
      plan = prepareGoBack(home);
    } catch (err) {
      if (!(err instanceof NoWayBack)) throw err;
      if (err.why === "unreadable") {
        throw new RequestError({ code: "internal", message: say("unreadable") });
      }
      if (err.why === "too_old") {
        const from = visible(aboutCopies(home).hub?.from ?? OLDER_DATA);
        throw new RequestError({ code: "not_found", message: say("too_old", { from }) });
      }
      // With no hub here nothing has changed its form (0.7.0), and a hub's data only since OLDER_DATA:
      // the version before reads it.
      const from = goBackHooks.before;
      const hub = existsSync(join(dir, "hub.json"));
      if (!hub || (compareVersions(from, OLDER_DATA) ?? 0) > 0) {
        const start = ours(startAgain({ allow_idle_sleep: hub && idleSleepAllowed(dir) }));
        ctx.emit({ state: "not_needed", from }, () =>
          [
            out("not_needed", { from }),
            ...(!hub ? [] : [out("hub_too", { from, start, older: OLDER_DATA })]),
          ].join("\n"),
        );
        return EXIT.ok;
      }
      const days = String(COPY_KEPT_MS / DAY_MS);
      throw new RequestError({ code: "not_found", message: say("no_copy", { days }) });
    }
    for (const line of goesBack(plan, language)) await note(ctx, line);
    if (!(await agreed(ctx, plan, yes, language))) {
      await note(ctx, `batolin: ${say("nothing_changed")}`);
      return EXIT.ok;
    }
    await stopAll(home, dir, language);
    // As it is now that nothing changes it any more: somebody may have been put out since.
    try {
      plan = prepareGoBack(home);
    } catch (err) {
      if (!(err instanceof NoWayBack)) throw err;
      const why = say(err.why === "unreadable" ? "why_unreadable" : "why_gone");
      throw new RequestError({ code: "internal", message: say("stopped", { why }) });
    }
    const commands = commandsAfter(plan);
    const at = new Date();
    putBack(home, commands, at);
    const from = plan.about.from ?? OLDER_DATA;
    const until = new Date(at.getTime() + COPY_KEPT_MS).toISOString();
    const aside = join(home, AFTER_UPGRADE);
    ctx.emit({ state: "going_back", from, commands, until, aside }, () =>
      [
        out("done"),
        ...commands.map((c) => `  ${c}`),
        out("change_mind", { date: localTime(until) }),
        out("aside", { dir: visible(aside), from }),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

/** As handingOver; one that cannot be read is told of by what comes after. */
function handed(dir: string): "moving" | HandedOver | null {
  try {
    return handingOver(dir);
  } catch {
    return null;
  }
}

/** Asked twice where every other computer has to join again: --yes is not an answer to that. */
async function agreed(
  ctx: CommandContext,
  plan: Plan,
  yes: boolean,
  language: Language,
): Promise<boolean> {
  const say = goingBackWords(language);
  const terminal = inTerminal(ctx);
  const ask = yesNoIn(language);
  if (plan.stale) {
    if (!terminal) throw new UsageError(say("stale_terminal"));
    if (!(await ask(ctx, say("stale", { n: plan.devices })))) return false;
  }
  if (yes) return true;
  if (!terminal) throw new UsageError(say("not_terminal"));
  return ask(ctx, say("question"));
}

async function stopAll(home: string, dir: string, language: Language): Promise<void> {
  const say = goingBackWords(language);
  const refused = (message: string) => new RequestError({ code: "internal", message });
  if (existsSync(dir)) {
    // Its enabled mark stays: undone, batolin start starts it again as before.
    const hub = await goBackHooks.stopHubProcess(dir);
    if (hub.state === "timeout" || hub.state === "unsure") {
      throw refused(say("hub_stays", { pid: String(hub.pid) }));
    }
  }
  const local = await goBackHooks.stopLocalProcess(home);
  if (!local.stopped && local.reason === "timeout") {
    throw refused(say("local_stays", { pid: String(local.pid) }));
  }
}
