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
import {
  devicesIn,
  type HubContents,
  hubContents,
  lastRun,
  memberships,
} from "../../local/hub-standing.ts";
import { acquirePidLock, releasePidLock } from "../../local/lock.ts";
import { quoted } from "../../names.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { readLine, yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { visible } from "../picker.ts";
import type { Language } from "../words/catalogue.ts";
import { hubWords } from "../words/hub.ts";
import { interactive, nextOf, operatorHubDir } from "./hub.ts";

/** Others registered, and the hub run within this long: they still use it (initial value). */
const IN_USE_MS = 7 * 24 * 3600_000;
/** How much of the network's id is typed for a hub still in use. */
const TYPED = 8;

/** Replaced by tests: what the person types, whether there is a person, and the time. */
export const hubRemoveHooks = { ask: readLine, yes: yesNo, interactive, now: Date.now };

export const hubRemove: Command = {
  name: "hub remove",
  summary: "put the LAN hub on this machine aside: it is no hub any more",
  usage: "batolin hub remove [--yes]",
  options: { yes: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError(`unexpected argument ${positionals[0]}`);
    const dir = await operatorHubDir(ctx, "hub remove");
    const home = join(dir, "..");
    const s = await hubStatus(dir);
    refuseUnfinished(dir, s, "en");
    if (s === null) {
      const before = readHandedOver(dir) === null ? "" : " (one was here, and was handed over)";
      ctx.emit({ state: "none" }, () => `no hub on this machine${before}`);
      return EXIT.ok;
    }
    const contents = hubContents(home);
    if (s.storage_unread || contents === null) {
      throw refused(
        "the hub's storage could not be read, so what would be removed is not known: nothing changed",
        ["Try again in a moment; batolin hub status says how it stands."],
      );
    }
    const yes = values["yes"] === true;
    if (s.moved_away !== null) return retire(ctx, dir, s, yes);
    if (s.running || s.not_answering !== null) {
      throw refused("the hub is running: nothing changed", [
        "batolin hub stop first, then batolin hub remove",
      ]);
    }
    if (!(await agreed(ctx, home, s, contents, yes))) return EXIT.ok;
    const to = await putAside(home, dir, s);
    ctx.emit({ state: "removed", network_id: s.network_id, path: to }, () =>
      [
        `the hub is put aside: ${to}`,
        "It holds the hub's private key and all its state. Delete it yourself once you are sure.",
        ...(joinedTo(home, s)
          ? [
              "This device is still registered to that hub: batolin device reset-key --force lets it join another, or set one up",
            ]
          : []),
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
): Promise<boolean> {
  // One that has stayed connected since long ago was last seen when it began: the hub's own last
  // run counts for it.
  const last = Math.max(contents.others_seen ?? 0, lastRun(hubDir(home)) ?? 0);
  const others = contents.others > 0 && hubRemoveHooks.now() - last < IN_USE_MS;
  // The network has a later hub, and this device is with it: nobody is left without one.
  const later = memberships(home).find(
    (m) => m.network_id === s.network_id && (m.epoch ?? 0) > s.epoch,
  );
  const used = later === undefined && (joinedTo(home, s) || others);
  const lines = [
    `the hub of network ${s.network_id} (administrator ${s.admin ?? "none"}), with ${devicesIn(contents)} registered in it, is removed from this machine`,
    ...(used
      ? [
          `It is in use: ${[...(joinedTo(home, s) ? ["this device belongs to it"] : []), ...(others ? ["it ran in the last 7 days, with other devices registered in it"] : [])].join(", and ")}. Every device in it is left without a hub, and what they share stops.`,
          "To keep the network, hand the hub over first: batolin hub handover <device>",
        ]
      : []),
    ...(later === undefined
      ? []
      : [
          `The network has another hub since, at ${visible(later.origin)}, and this device belongs to that one: it goes on without this one.`,
        ]),
  ];
  ctx.stderr.write(`${lines.join("\n")}\n`);
  if (!used && yes) return true;
  if (!hubRemoveHooks.interactive(ctx)) {
    if (used) {
      throw refused("a hub in use is removed only in a terminal, by typing its network's id", [
        "--yes does not stand for that: run batolin hub remove in your own terminal",
      ]);
    }
    throw new UsageError("not in a terminal: give --yes");
  }
  const ok = used
    ? (await hubRemoveHooks.ask(
        ctx,
        `Type the first ${TYPED} characters of its network's id to remove it: `,
      )) === s.network_id.slice(0, TYPED)
    : await hubRemoveHooks.yes(ctx, "Remove it?");
  if (!ok) ctx.stderr.write("batolin: nothing changed\n");
  return ok;
}

/** Runs `work` with the hub's lock held: none starts meanwhile, nor one that has just started. */
async function locked<T>(dir: string, work: () => T): Promise<T> {
  const path = join(dir, LOCK_FILE);
  if (!(await acquirePidLock({ path, answers: (pid) => holderAnswers(dir, pid) }))) {
    throw refused("the hub has started meanwhile: nothing changed", ["batolin hub stop first"]);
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
): Promise<string> {
  const at = new Date(hubRemoveHooks.now()).toISOString().replace(/[-:]|\.\d+/g, "");
  let to = join(home, `${HUB_DIR}.${as}-${at}`);
  for (let n = 2; existsSync(to); n++) to = join(home, `${HUB_DIR}.${as}-${at}-${n}`);
  await locked(dir, () => {
    // What was agreed to is what goes: not one taken over here since.
    refuseUnfinished(dir, s, "en");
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
): Promise<number> {
  const m = s.moved_away as NonNullable<HubStatus["moved_away"]>;
  const to = m.device_name === null ? visible(m.device) : quoted(m.device_name);
  ctx.stderr.write(
    `this hub was handed over to ${to}. It only tells devices that have not followed yet where the network went; once it is removed, those have to join again. Its private key and state are deleted.\n`,
  );
  if (!yes) {
    if (!hubRemoveHooks.interactive(ctx)) throw new UsageError("not in a terminal: give --yes");
    if (!(await hubRemoveHooks.yes(ctx, "Remove it?"))) {
      ctx.stderr.write("batolin: nothing changed\n");
      return EXIT.ok;
    }
  }
  const stopped = await stopHub(dir);
  if (stopped.state === "timeout" || stopped.state === "unsure") {
    throw new RequestError({
      code: "internal",
      message: `the hub (pid ${stopped.pid}) has not stopped: nothing removed. batolin hub stop, then this again`,
    });
  }
  await locked(dir, () => {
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
  ctx.emit(
    { state: "retired", network_id: s.network_id },
    () => `the hub handed over to ${to} is removed; batolin hub status says where it went`,
  );
  return EXIT.ok;
}
