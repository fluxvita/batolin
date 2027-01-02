// `batolin hub remove` (5.11): the LAN hub in this data directory not wanted any more. Its files
// are put aside under another name, never deleted: its certificate's private key and all its state
// are in them. Only one handed over to another computer is deleted, as when its hub.moved ends.

import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AdvisedError, RequestError } from "../../client.ts";
import { readAcceptRecord } from "../../hub/lan/accept-record.ts";
import { HUB_DIR, type HubStatus, hubDir, hubStatus, stopHub } from "../../hub/lan/control.ts";
import { handedOverRecord, readHandedOver } from "../../hub/lan/handed-over.ts";
import { leaveRecord } from "../../hub/lan/start.ts";
import { holderAnswers, LOCK_FILE } from "../../hub/process.ts";
import { type HubContents, hubContents, lastRun, memberships } from "../../local/hub-standing.ts";
import { acquirePidLock, releasePidLock } from "../../local/lock.ts";
import { quoted } from "../../names.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { readLine, yesNoIn } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { visible } from "../picker.ts";
import { type Language, ours } from "../words/catalogue.ts";
import { hubWords } from "../words/hub.ts";
import { hubRemoveWords } from "../words/hub-remove.ts";
import { interactive, nextOf, operatorHubDir } from "./hub.ts";

/** Others registered, and the hub run within this long: they still use it (initial value). */
const IN_USE_MS = 7 * 24 * 3600_000;
/** How much of the network's id is typed for a hub still in use. */
const TYPED = 8;

/** Replaced by tests: what the person types, whether there is a person, and the time. */
export const hubRemoveHooks = {
  ask: readLine,
  yes: (ctx: CommandContext, question: string, language: Language) =>
    yesNoIn(language)(ctx, question),
  interactive,
  now: Date.now,
};

export const hubRemove: Command = {
  name: "hub remove",
  summary: "put the LAN hub on this machine aside: it is no hub any more",
  usage: "batolin hub remove [--yes]",
  options: { yes: { type: "boolean" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const language = await ctx.language("stderr");
    const [say, out] = [hubRemoveWords(language), hubRemoveWords(await ctx.language("stdout"))];
    if (positionals.length > 0) {
      throw new UsageError(say("unexpected", { given: visible(positionals[0] as string) }));
    }
    const dir = await operatorHubDir(ctx, "hub remove");
    const home = join(dir, "..");
    const s = await hubStatus(dir);
    refuseUnfinished(dir, s, language);
    if (s === null) {
      const before = readHandedOver(dir) !== null;
      ctx.emit({ state: "none" }, () => out(before ? "none_now" : "none"));
      return EXIT.ok;
    }
    const contents = hubContents(home);
    if (s.storage_unread || contents === null) {
      throw refused(say("unread"), [say("unread_then")]);
    }
    const yes = values["yes"] === true;
    if (s.moved_away !== null) return retire(ctx, dir, s, yes, language);
    if (s.running || s.not_answering !== null) {
      throw refused(say("running"), [say("running_then")]);
    }
    if (!(await agreed(ctx, home, s, contents, yes, language))) return EXIT.ok;
    const to = await putAside(home, dir, s, "removed", language);
    ctx.emit({ state: "removed", network_id: s.network_id, path: to }, () =>
      [
        out("aside", { path: to }),
        out("aside_holds"),
        ...(joinedTo(home, s) ? [out("still_registered")] : []),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

const refused = (message: string, advice: string[]) =>
  new AdvisedError("not_allowed", message, advice);

/** A hand-over to or from here that is under way: nothing is removed under it. */
export function refuseUnfinished(dir: string, s: HubStatus | null, language: Language): void {
  const say = hubWords(language);
  const accept = readAcceptRecord(dir);
  if (accept !== null && accept.stage !== "started") {
    const [id, stage] = [visible(accept.proposal_id), visible(accept.stage)];
    throw refused(say("taken_over_here", { id, stage }), [
      nextOf(accept.stage, say) ?? say("accept_goes_on"),
    ]);
  }
  if (s?.moved_away?.state === "moving") {
    const { device, device_name } = s.moved_away;
    const to = device_name === null ? visible(device) : quoted(device_name);
    throw refused(say("handing_over_to", { to }), [say("handing_over_ends", { to })]);
  }
}

/** Whether this device goes by the hub `s`: not by a later one of its network. */
const joinedTo = (home: string, s: HubStatus) =>
  memberships(home).some((m) => m.network_id === s.network_id && (m.epoch ?? 0) <= s.epoch);

/** Says what goes, and has the person agree; false when they do not. */
async function agreed(
  ctx: CommandContext,
  home: string,
  s: HubStatus,
  contents: HubContents,
  yes: boolean,
  language: Language,
): Promise<boolean> {
  const say = hubRemoveWords(language);
  // One that has stayed connected since long ago was last seen when it began: the hub's own last
  // run counts for it.
  const last = Math.max(contents.others_seen ?? 0, lastRun(hubDir(home)) ?? 0);
  const others = contents.others > 0 && hubRemoveHooks.now() - last < IN_USE_MS;
  // The network has a later hub, and this device is with it: nobody is left without one.
  const later = memberships(home).find(
    (m) => m.network_id === s.network_id && (m.epoch ?? 0) > s.epoch,
  );
  const used = later === undefined && (joinedTo(home, s) || others);
  const mine = joinedTo(home, s);
  const lines = [
    say("no_hub_more", {
      ...{ id: s.network_id, admin: s.admin ?? ours(say("no_admin")), n: contents.devices },
    }),
    ...(used
      ? [say(mine && others ? "used_both" : mine ? "used_mine" : "used_ran"), say("hand_over")]
      : []),
    ...(later === undefined ? [] : [say("later", { origin: visible(later.origin) })]),
    say("not_deleted"),
  ];
  ctx.stderr.write(`${lines.join("\n")}\n`);
  if (!used && yes) return true;
  if (!hubRemoveHooks.interactive(ctx)) {
    if (used) throw refused(say("in_terminal"), [say("in_terminal_then")]);
    throw new UsageError(say("needs_yes"));
  }
  const ok = used
    ? (await hubRemoveHooks.ask(ctx, say("type_id", { n: TYPED }))) === s.network_id.slice(0, TYPED)
    : await hubRemoveHooks.yes(ctx, say("put_aside"), language);
  if (!ok) ctx.stderr.write(`${say("nothing_changed")}\n`);
  return ok;
}

/** Runs `work` with the hub's lock held: none starts meanwhile, nor one that has just started. */
async function locked<T>(dir: string, language: Language, work: () => T): Promise<T> {
  const path = join(dir, LOCK_FILE);
  if (!(await acquirePidLock({ path, answers: (pid) => holderAnswers(dir, pid) }))) {
    const say = hubRemoveWords(language);
    throw refused(say("started"), [say("started_then")]);
  }
  try {
    return work();
  } finally {
    // Renamed away with the directory: then it is not there.
    releasePidLock(path);
  }
}

/** hub/ renamed to hub.removed-<time>/ (or `as`), as it is; its new path. */
export async function putAside(
  home: string,
  dir: string,
  s: HubStatus,
  as: "removed" | "superseded" = "removed",
  language: Language = "en",
): Promise<string> {
  const at = new Date(hubRemoveHooks.now()).toISOString().replace(/[-:]|\.\d+/g, "");
  let to = join(home, `${HUB_DIR}.${as}-${at}`);
  for (let n = 2; existsSync(to); n++) to = join(home, `${HUB_DIR}.${as}-${at}-${n}`);
  await locked(dir, language, () => {
    // What was agreed to is what goes: not one taken over here since.
    refuseUnfinished(dir, s, language);
    renameSync(dir, to);
  });
  releasePidLock(join(to, LOCK_FILE));
  return to;
}

/** One handed over: ended as at its hub.moved's exp (step 4), key and state deleted. */
async function retire(
  ctx: CommandContext,
  dir: string,
  s: HubStatus,
  yes: boolean,
  language: Language,
): Promise<number> {
  const say = hubRemoveWords(language);
  const out = hubRemoveWords(await ctx.language("stdout"));
  const m = s.moved_away as NonNullable<HubStatus["moved_away"]>;
  const to = m.device_name === null ? visible(m.device) : quoted(m.device_name);
  ctx.stderr.write(`${say("deleted_for_good", { to })}\n`);
  if (!yes) {
    if (!hubRemoveHooks.interactive(ctx)) throw new UsageError(say("needs_yes"));
    if (!(await hubRemoveHooks.yes(ctx, say("delete"), language))) {
      ctx.stderr.write(`${say("nothing_changed")}\n`);
      return EXIT.ok;
    }
  }
  const stopped = await stopHub(dir);
  if (stopped.state === "timeout" || stopped.state === "unsure") {
    throw new RequestError({
      code: "internal",
      message: say("not_stopped", { pid: String(stopped.pid) }),
    });
  }
  await locked(dir, language, () => {
    const db = new DatabaseSync(join(dir, "control.db"), {
      readOnly: true,
      timeout: BUSY_TIMEOUT_MS,
    });
    let record: ReturnType<typeof handedOverRecord>;
    try {
      record = handedOverRecord(db, s.network_id);
    } finally {
      db.close();
    }
    leaveRecord(dir, record, (l) => ctx.stderr.write(`batolin: ${l}\n`));
  });
  ctx.emit({ state: "retired", network_id: s.network_id }, () => out("retired", { to }));
  return EXIT.ok;
}
