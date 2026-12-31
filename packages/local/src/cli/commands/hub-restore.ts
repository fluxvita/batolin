// `batolin hub restore <file>` (5.11, decision 0052): a LAN hub made again from its backup, on the
// computer it was on or another. What could hurt is asked before anything is changed: whether the
// old hub is still there, whether somebody else has the backup, and which devices were lost or
// revoked since. The old hub is looked for, but not found is not gone: a guardrail, so a person
// says it too.

import { readFileSync, statSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AdvisedError, RequestError } from "../../client.ts";
import { CLOUD_FILE, type CloudFile, writeCloudFile } from "../../cloud/cloud-file.ts";
import { newRegistrationDir, theRegistration } from "../../cloud/registrations.ts";
import { createConfirmKey, readConfirmKey } from "../../confirm-key.ts";
import { deviceKey } from "../../device-key.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { LAN_NAME } from "../../hub/lan/account-name.ts";
import { parseListen } from "../../hub/lan/addresses.ts";
import { type Backup, hubPutAside, openBackup } from "../../hub/lan/backup.ts";
import { BackupError, RestoreError } from "../../hub/lan/backup-says.ts";
import { fingerprintOf } from "../../hub/lan/certificate.ts";
import { type HubStatus, hubDir, hubStatus, spawnHub } from "../../hub/lan/control.ts";
import { isSetAside } from "../../hub/lan/hand-back.ts";
import { readHandedOver } from "../../hub/lan/handed-over.ts";
import { type Hub, type Listen, readHub } from "../../hub/lan/hub-data.ts";
import { keepsRemovedLinesOut, parseHubSchema } from "../../hub/lan/hub-schema.ts";
import { certificateCode } from "../../hub/lan/join-check-code.ts";
import { readKeptMoved } from "../../hub/lan/kept-moved.ts";
import { discover } from "../../hub/lan/mdns/service.ts";
import { madeFrom, movedAddressProblem } from "../../hub/lan/moved.ts";
import { observeHub } from "../../hub/lan/observe.ts";
import { type RemovedUser, removedWith, type UserRemoveParams } from "../../hub/lan/removal.ts";
import { installRestored, restoreHub } from "../../hub/lan/restore.ts";
import { listenErrorNow } from "../../local/hub-accept.ts";
import { quoted } from "../../names.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { readLine, yesNoIn } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { accountGoes } from "../confirm-page.ts";
import { endingIn, endingSaid } from "../invitations-end.ts";
import { short } from "../names.ts";
import { askPassphrase } from "../passphrase.ts";
import { localTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { removedText } from "../user-remove-page.ts";
import { inARow, type Language, ours } from "../words/catalogue.ts";
import { hubWords } from "../words/hub.ts";
import { saysWhy } from "../words/hub-backup.ts";
import { restoreSaysWhy, restoreWords } from "../words/hub-restore.ts";
import {
  chooseListen,
  connectHere,
  interactive,
  machineName,
  operatorHubDir,
  portGiven,
  removeConfirmKey,
  sameUserConfirmed,
} from "./hub.ts";
import { putAside, refuseUnfinished } from "./hub-remove.ts";

/** Replaced by tests: the person, the network, and the time. */
export const hubRestoreHooks = {
  interactive,
  yes: (ctx: CommandContext, question: string, language: Language) =>
    yesNoIn(language)(ctx, question),
  line: readLine,
  passphrase: askPassphrase,
  discover: () => discover(),
  observe: (origin: string) => observeHub(origin),
  addressCheck: movedAddressProblem as (address: unknown) => string | null,
  now: () => new Date(),
};

const refused = (message: string, advice: string[] = []) =>
  new AdvisedError("not_allowed", message, advice);

/** Said when the person does not go on: nothing was touched up to there. */
class Declined extends Error {}

export const hubRestore: Command = {
  name: "hub restore",
  chinese: true,
  summary: "make a LAN hub again from its backup, on this computer",
  usage:
    "batolin hub restore <file | hub put aside> [--listen <address>[:<port>]] [--removed-user <name>]... [--revoke <device>]... [--old-computer lost|kept] [--old-hub-gone | --old-hub-taken] [--stale] [--same-user] [--backup-passphrase-file <path>] [--passphrase-file <path>]",
  options: {
    listen: { type: "string" },
    "removed-user": { type: "string", multiple: true },
    revoke: { type: "string", multiple: true },
    "old-computer": { type: "string" },
    "old-hub-gone": { type: "boolean" },
    "old-hub-taken": { type: "boolean" },
    stale: { type: "boolean" },
    "same-user": { type: "boolean" },
    "backup-passphrase-file": { type: "string" },
    "passphrase-file": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    // What is asked and refused goes to the terminal by standard error, the result by the other.
    const language = await ctx.language("stderr");
    const say = restoreWords(language);
    const [given, more] = positionals;
    if (given === undefined) throw new UsageError(say("which_file"));
    if (more !== undefined) throw new UsageError(say("unexpected", { given: visible(more) }));
    const lost = values["old-computer"];
    if (lost !== undefined && lost !== "lost" && lost !== "kept") {
      throw new UsageError(say("lost_or_kept"));
    }
    if (values["old-hub-taken"] === true && values["old-hub-gone"] === true) {
      throw new UsageError(say("taken_not_gone"));
    }
    const dir = await operatorHubDir(ctx, "hub restore");
    const home = prepareHome(resolveHome(ctx.env)).path;
    try {
      const path = resolve(given);
      const aside = statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
      if (aside && path === resolve(dir)) {
        throw refused(say("own_hub"), [say("own_hub_start")]);
      }
      return await restore(ctx, { home, dir, path, putAside: aside, values, language });
    } catch (err) {
      if (err instanceof Declined) {
        ctx.stderr.write(`batolin: ${say("nothing_changed")}\n`);
        return EXIT.ok;
      }
      if (err instanceof BackupError) throw refused(saysWhy(err, language));
      if (err instanceof RestoreError) throw refused(restoreSaysWhy(err, language));
      throw err;
    }
  },
};

interface Asked {
  home: string;
  dir: string;
  path: string;
  /** `path` is a hub put aside on this computer (hub superseded), not a backup's file. */
  putAside: boolean;
  values: Record<string, unknown>;
  /** What is asked, and refused. */
  language: Language;
}

async function restore(ctx: CommandContext, a: Asked): Promise<number> {
  const { home, dir, values, language } = a;
  const outLanguage = await ctx.language("stdout");
  const [say, out] = [restoreWords(language), restoreWords(outLanguage)];
  const backup = await opened(ctx, a);
  const here = await hubStatus(dir);
  checkHere(home, dir, here, backup, language);
  const stale = values["stale"] === true;
  if (!stale && restoredHere(home, dir, here, backup)) {
    return await finish(ctx, home, dir, notDone(dir, backup, values, language), language);
  }
  const { place, cloud } = memberOf(home, backup, stale, language);
  const devices = devicesOf(backup);
  const key = deviceKey(place);
  const known = devices.find((d) => d.id === key.thumbprint);
  if (known?.revoked === true) {
    throw refused(say("was_revoked"), [say("reset_key")]);
  }
  if (known?.admins === false) {
    throw refused(say("collaborators"), [say("administrators")]);
  }
  ctx.stderr.write(
    `${summary(backup, devices, key.thumbprint, a.putAside, language).join("\n")}\n`,
  );
  const now = hubRestoreHooks.now();
  // A backup's file has none of them: known where the hub they are of is on this computer.
  const ofHub = a.putAside ? a.path : here === null ? null : dir;
  const ending = ofHub === null ? null : endingIn(ofHub, now.getTime());
  for (const line of endingSaid(ending, language)) ctx.stderr.write(`${line}\n`);
  if (now < backup.at) {
    await agreed(
      ctx,
      say("clock_behind", { time: toTheSecond(now) }),
      say("clock_go_on"),
      null,
      language,
    );
  }
  const old = await oldComputer(ctx, backup, devices, key.thumbprint, values, language);
  const taken = await lookForOld(ctx, backup, cloud, { values, old, language });
  // One in somebody else's hands cannot be stopped, whether it runs now or not: that was said.
  // Nor is one put aside: it does not run, being the one restored.
  if (!taken && !a.putAside) {
    await agreed(
      ctx,
      say("two_hubs"),
      say("is_it_gone"),
      values["old-hub-gone"] === true ? "" : say("gone_option"),
      language,
    );
  }
  // One put aside is as it was when it stopped: nothing was changed on it since.
  const asks = a.putAside ? { "removed-user": [], revoke: [], ...values } : values;
  const since = await removedSince(ctx, backup, devices, asks, language);
  const left = devices.filter((d) => !since.users.has(d.user));
  const revoke = await toRevoke(ctx, left, {
    ...{ me: key.thumbprint, old, values: asks, language },
  });
  if (!(await sameUserConfirmed(ctx, values, language))) return EXIT.ok;
  const where = await listenOn(ctx, backup, values["listen"] as string | undefined, language);

  // Its confirm key as it is now: one it had when the backup was made may have been reset since.
  const own = await confirmKeyHere(ctx, place, values, language);
  let made: ReturnType<typeof restoreHub>;
  const name = cloud?.device_name ?? machineName();
  try {
    made = restoreHub(home, backup, {
      ...where,
      ...{ revoke, rejoin: taken },
      ...{ removed: since.going, unknownRemoved: since.unknown },
      now,
      addressCheck: hubRestoreHooks.addressCheck,
      ...(cloud === null ? {} : { seen: statSync(join(place, CLOUD_FILE)).mtimeMs }),
      register: { device: key.thumbprint, name, confirmKey: own.publicKey },
    });
  } catch (err) {
    if (own.fresh) removeConfirmKey(place);
    throw err;
  }
  // From here on this again finishes it: what is in hub.restoring/ is made anew, and a hub of the
  // same network in hub/ is put aside.
  const aside = here === null ? null : await putAside(home, dir, here);
  installRestored(home);
  const { file, der } = made;
  writeCloudFile(place, {
    origin: `https://127.0.0.1:${file.port}`,
    device_id: key.thumbprint,
    device_name: name,
    mode: "lan",
    certificate: der.toString("base64url"),
    fingerprint: file.certificate.fingerprint,
    network_id: file.network_id,
    epoch: file.epoch,
  });
  await startIt(ctx, home, language);
  const code = certificateCode(file.certificate.fingerprint);
  const none = inNoLine(dir, key.thumbprint, outLanguage);
  const others = left.filter(
    (d) => !d.revoked && d.id !== key.thumbprint && !revoke.includes(d.id),
  );
  const address = where.listen.address as string;
  const result = {
    ...{ state: "restored", network_id: file.network_id, epoch: file.epoch, address },
    ...{ port: file.port, fingerprint: file.certificate.fingerprint, code, put_aside: aside },
    ...{ revoked: revoke, names_kept: since.unknown.map((n) => `lan:${n}`) },
    removed_users: since.going.map((g, i) => ({ account: `lan:${g.name}`, ...made.removed[i] })),
    ...{ devices: others.map(({ id, name }) => ({ id, name })), lines_to_add: none.lines },
    invitations_ended: ending,
  };
  ctx.emit(result, () =>
    [
      ...restoredLines(
        {
          ...{ address, port: file.port, epoch: file.epoch, code, aside, taken },
          ...{ from: a.putAside ? a.path : null, others: others.map((d) => d.name) },
          ...{ removed: since.going.map((g, i) => [g, made.removed[i] as RemovedUser]) },
          ...{ unknown: since.unknown, noLine: none.said },
          revoked: revoke.map((id) => devices.find((d) => d.id === id)?.name ?? id),
          toStop: taken && old?.lost === false ? old.name : null,
        },
        outLanguage,
      ),
      ...endingSaid(ending, outLanguage),
    ].join("\n"),
  );
  return EXIT.ok;
}

interface Restored {
  address: string;
  port: number;
  epoch: number;
  code: string;
  /** Where the hub that was here went. */
  aside: string | null;
  /** The hub put aside that this was made from; null when from a backup's file. */
  from: string | null;
  /** The devices revoked before the hub started, by name. */
  revoked: string[];
  removed: [UserRemoveParams, RemovedUser][];
  unknown: string[];
  noLine: string[];
  /** The devices that are to follow, by name. */
  others: string[];
  /** The old hub runs in somebody else's hands. */
  taken: boolean;
  /** The computer whose hub its person is still to stop. */
  toStop: string | null;
}

/** What is said once the hub is back. */
export function restoredLines(r: Restored, language: Language): string[] {
  const say = restoreWords(language);
  const { address, port, epoch, code } = r;
  const at = `${address.includes(":") ? `[${address}]` : address}:${port}`;
  const before = [
    ...r.revoked.map((name) => say("device_revoked", { name: quoted(name) })),
    ...r.removed.flatMap(([shown, gone]) => removedText({ ...shown }, gone, language)),
    ...r.unknown.map((name) => say("name_kept", { name })),
  ];
  return [
    say("back", { address, port: String(port), epoch: String(epoch) }),
    say("its_code", { code }),
    ...(r.aside === null ? [] : [say("put_aside", { path: visible(r.aside) })]),
    ...(r.from === null ? [] : [say("old_key", { path: visible(r.from) })]),
    ...(before.length === 0 ? [] : [say("done_before"), ...before.map((l) => `  ${l}`)]),
    ...r.noLine,
    ...(r.others.length === 0
      ? []
      : [
          say("yet_to_come", { names: inARow(r.others.map(quoted), language) }),
          ...(r.taken ? [say("connected_elsewhere")] : []),
          say("one_that_does_not", { address: at }),
        ]),
    ...(r.toStop === null
      ? []
      : [say("not_yet_done", { what: ours(stopTheirOwn({ name: r.toStop }, language)) })]),
    say("backup_again"),
  ];
}

/** The most lines named to a person who restored on a computer that takes part in none. */
const LINES_NAMED = 5;

/**
 * Of a computer new to the network: it is on none of the lines, and an empty list of them could
 * pass for a restore that brought none back. The administrator's own, which it can have.
 */
function inNoLine(
  dir: string,
  device: string,
  language: Language,
): { said: string[]; lines: string[] } {
  const db = new DatabaseSync(join(dir, "control.db"), {
    readOnly: true,
    timeout: BUSY_TIMEOUT_MS,
  });
  let lines: string[];
  try {
    if (db.prepare("SELECT 1 FROM device_lines WHERE device = ?").get(device) !== undefined) {
      return { said: [], lines: [] };
    }
    const own = db.prepare(
      "SELECT name FROM lines WHERE owner = (SELECT value FROM meta WHERE key = 'lan_admin') ORDER BY name",
    );
    lines = (own.all() as { name: string }[]).map((l) => l.name);
  } finally {
    db.close();
  }
  if (lines.length === 0) return { said: [], lines };
  const more = lines.length - LINES_NAMED;
  const names = inARow(lines.slice(0, LINES_NAMED).map(visible), language);
  const say = restoreWords(language);
  const said =
    more > 0 ? say("no_lines_more", { names, count: String(more) }) : say("no_lines", { names });
  return { said: [said], lines };
}

async function startIt(ctx: CommandContext, home: string, language: Language): Promise<void> {
  const started = await spawnHub(home, ctx.env);
  if (!started.ok) {
    throw new RequestError({
      code: "internal",
      message: restoreWords(language)("not_started", { why: started.reason }),
    });
  }
  await connectHere(ctx, hubWords(language));
}

/**
 * Whether the hub here, not running, was made from this very backup and this computer is registered
 * with it already: a restore cut short as it was about to start it. Made anew, it would be one more
 * hub of the network, with another certificate.
 */
function restoredHere(home: string, dir: string, here: HubStatus | null, backup: Backup): boolean {
  if (here === null) return false;
  const { cloud } = theRegistration(home);
  const { hub, der } = backup;
  const pinned = { certificate: der, network_id: hub.network_id, epoch: hub.epoch };
  const made = madeFrom(readKeptMoved(dir), pinned, hubRestoreHooks.addressCheck);
  return (
    made !== null &&
    made.fingerprint === here.fingerprint &&
    cloud.kind === "present" &&
    cloud.file.fingerprint === here.fingerprint
  );
}

/** What an option asks for that the hub restored here has not: said, with the way to do it. */
interface NotDone {
  what: string;
  option: string;
  /** The command that does it, once the hub runs; none for a name, or for where it listens. */
  instead?: string;
  /** --listen: where. */
  address?: string;
}

/**
 * Which of the options given are not done in the hub in `dir`, restored from `backup`. All that a
 * restore cut short was given are; but it may have been restored, and stopped, long ago, and this
 * be somebody who has thought of one device more.
 */
export function notDone(
  dir: string,
  backup: Backup,
  values: Record<string, unknown>,
  language: Language,
): NotDone[] {
  const say = restoreWords(language);
  const devices = devicesOf(backup);
  const { admin, others } = accountsOf(backup);
  const db = new DatabaseSync(join(dir, "control.db"), {
    readOnly: true,
    timeout: BUSY_TIMEOUT_MS,
  });
  const has = (sql: string, value: string) => db.prepare(sql).get(value) !== undefined;
  try {
    const revoked = (id: string, option: string): NotDone[] =>
      has("SELECT 1 FROM devices WHERE id = ? AND revoked_at IS NOT NULL", id)
        ? []
        : [
            {
              what: say("device_revoked", {
                name: quoted(devices.find((d) => d.id === id)?.name ?? id),
              }),
              ...{ option, instead: "batolin device revoke <device>" },
            },
          ];
    const removed = (name: string): NotDone[] => {
      const { option, instead } = {
        option: "--removed-user",
        instead: "batolin hub user remove <name>",
      };
      if (has("SELECT 1 FROM lan_accounts WHERE name = ?", name)) {
        return [{ what: say("account_removed", { name }), option, instead }];
      }
      const kept = has("SELECT 1 FROM lan_kept_names WHERE stable = ?", `lan:${name}`);
      // Its account went: whether its name can be given again is as `hub user remove` has it.
      if (kept || others.some((a) => a.name === name)) return [];
      // A name alone can be kept by a restore only.
      return [{ what: say("name_kept_from", { name }), option }];
    };
    const hub = readHub(dir);
    const at = values["listen"] as string | undefined;
    const listens = (given: string): NotDone[] => {
      const parsed = parseListen(given);
      if (parsed === null) throw new UsageError(hubWords(language)("not_an_address", { given }));
      const same =
        parsed.address === hub?.file.listen.address &&
        (!portGiven(given) || parsed.port === hub.file.port);
      return same
        ? []
        : [
            {
              what: say("listening_on", { address: visible(given) }),
              ...{ option: "--listen", address: visible(given) },
            },
          ];
    };
    return [
      ...((values["revoke"] as string[] | undefined) ?? []).flatMap((g) =>
        revoked(named(devices, g, language), "--revoke"),
      ),
      ...(values["old-computer"] === "lost" && devices.some((d) => d.id === backup.own)
        ? revoked(backup.own as string, "--old-computer")
        : []),
      ...((values["removed-user"] as string[] | undefined) ?? []).flatMap((g) =>
        removed(accountNamed(g, admin, language)),
      ),
      ...(at === undefined ? [] : listens(at)),
    ];
  } finally {
    db.close();
  }
}

/**
 * What restoredHere found is started, when nothing that was asked for is missing in it; else
 * refused with nothing changed, not left out without a word.
 */
async function finish(
  ctx: CommandContext,
  home: string,
  dir: string,
  missing: readonly NotDone[],
  language: Language,
): Promise<number> {
  const outLanguage = await ctx.language("stdout");
  const [say, out] = [restoreWords(language), restoreWords(outLanguage)];
  if (missing.length > 0) {
    const each = (of: (string | undefined)[]) =>
      inARow([...new Set(of)].filter((x) => x !== undefined) as string[], language);
    const what = ours(each(missing.map((m) => m.what)));
    const commands = each(missing.map((m) => m.instead));
    const listen = missing.find((m) => m.option === "--listen");
    throw refused(say(missing.length === 1 ? "one_not_done" : "more_not_done", { what }), [
      say("without", { options: each(missing.map((m) => m.option)) }),
      ...(commands === "" ? [] : [say("once_it_runs", { commands })]),
      ...(listen === undefined ? [] : [say("listen_there", { address: listen.address ?? "" })]),
      say("once_more"),
    ]);
  }
  ctx.stderr.write(`${say("started_as_is")}\n`);
  await startIt(ctx, home, language);
  const { file } = readHub(dir) as Hub;
  const code = certificateCode(file.certificate.fingerprint);
  const { address } = file.listen;
  const none = inNoLine(dir, deviceKey(theRegistration(home).dir).thumbprint, outLanguage);
  ctx.emit(
    {
      ...{ state: "started", network_id: file.network_id, epoch: file.epoch, address },
      ...{ port: file.port, fingerprint: file.certificate.fingerprint, code },
      lines_to_add: none.lines,
    },
    () =>
      [
        out("back", {
          address: String(address),
          port: String(file.port),
          epoch: String(file.epoch),
        }),
        out("its_code", { code }),
        ...none.said,
        out("others_follow"),
        out("backup_again"),
      ].join("\n"),
  );
  return EXIT.ok;
}

async function opened(ctx: CommandContext, a: Asked): Promise<Backup> {
  // Its owner reads it as it is: it has no passphrase.
  const { language } = a;
  const say = restoreWords(language);
  if (a.putAside) return hubPutAside(a.path, hubRestoreHooks.now());
  let text: string;
  try {
    text = readFileSync(a.path, "utf8");
  } catch (err) {
    throw new UsageError(say("unreadable", { path: visible(a.path), why: (err as Error).message }));
  }
  const passphrase = await hubRestoreHooks.passphrase(ctx, {
    language,
    prompt: say("passphrase"),
    file: a.values["backup-passphrase-file"] as string | undefined,
    option: "--backup-passphrase-file",
  });
  if (passphrase === null) throw new Declined();
  return openBackup(text, passphrase);
}

/** What is in this data directory already, which a restore does not go over. */
function checkHere(
  home: string,
  dir: string,
  s: HubStatus | null,
  backup: Backup,
  language: Language,
): void {
  const say = restoreWords(language);
  refuseUnfinished(dir, s, language);
  if (isSetAside(home)) {
    throw refused(say("taken_back"), [say("taken_back_see")]);
  }
  if (s === null) return;
  if (s.running || s.not_answering !== null) {
    throw refused(say("hub_runs"), [say("hub_runs_stop")]);
  }
  if (s.network_id !== backup.hub.network_id) {
    throw refused(say("other_network", { id: visible(s.network_id) }), [
      say("other_network_remove"),
    ]);
  }
  if (s.moved_away !== null) {
    const { device, device_name } = s.moved_away;
    const to = device_name === null ? visible(device) : quoted(device_name);
    throw refused(say("handed_over", { to }));
  }
}

/**
 * This computer's registration when it is in the backup's network, and the directory it is in; null
 * when it is in none, with where a new one goes.
 */
function memberOf(
  home: string,
  backup: Backup,
  stale: boolean,
  language: Language,
): { place: string; cloud: CloudFile | null } {
  const say = restoreWords(language);
  const { dir: place, cloud } = theRegistration(home);
  if (cloud.kind === "absent") return { place: newRegistrationDir(home), cloud: null };
  if (cloud.kind === "unusable") throw refused(say("cloud_unusable", { why: cloud.reason }));
  const { file } = cloud;
  if (file.network_id !== backup.hub.network_id) {
    throw refused(say("belongs_elsewhere", { origin: visible(file.origin) }), [
      say("belongs_where"),
    ]);
  }
  if ((file.epoch ?? 0) > backup.hub.epoch && !stale) {
    const [now, then] = [String(file.epoch), String(backup.hub.epoch)];
    const over = readHandedOver(hubDir(home));
    // Where the later one is is known (#1226): not that this is the only one left.
    if (over?.network_id === file.network_id) {
      const to = visible(over.to.device_name ?? over.to.address ?? "?");
      throw refused(say("handed_over", { to }), [say("later_backup")]);
    }
    throw refused(say("later_hub", { now, then }), [say("later_backup"), say("only_one_left")]);
  }
  return { place, cloud: file };
}

interface Registered {
  id: string;
  user: string;
  name: string;
  revoked: boolean;
  /** Whose it is: the account's name. */
  account: string | null;
  /** Whether it is one of the administrator's. */
  admins: boolean;
  last_seen: number | null;
  /** Its batolin stays out of the lines removed on it (keepsRemovedLinesOut). */
  keepsOut: boolean;
}

function devicesOf(backup: Backup): Registered[] {
  const db = new DatabaseSync(":memory:");
  try {
    db.deserialize(backup.control);
    const rows = db
      .prepare(
        `SELECT d.id, d.user, d.name, d.revoked_at, d.last_seen, s.hub_schema, a.name AS account,
           d.user = (SELECT value FROM meta WHERE key = 'lan_admin') AS admins
         FROM devices d LEFT JOIN lan_device_schemas s ON s.device = d.id
           LEFT JOIN lan_accounts a ON a.user_id = d.user
         ORDER BY d.name, d.id`,
      )
      .all() as unknown as (Omit<Registered, "revoked" | "admins" | "keepsOut"> & {
      hub_schema: string | null;
      revoked_at: string | null;
      admins: number;
    })[];
    return rows.map(({ revoked_at, admins, hub_schema: said, ...d }) => ({
      ...d,
      revoked: revoked_at !== null,
      admins: admins === 1,
      keepsOut: keepsRemovedLinesOut(said === null ? null : parseHubSchema(JSON.parse(said))),
    }));
  } finally {
    db.close();
  }
}

interface Account {
  user: string;
  name: string;
}

/** The accounts in the backup: the administrator's name, and the others. */
function accountsOf(backup: Backup): { admin: string; others: Account[] } {
  return within(backup, (db) => {
    const rows = db
      .prepare(
        `SELECT user_id AS user, name,
           user_id = (SELECT value FROM meta WHERE key = 'lan_admin') AS admin
         FROM lan_accounts ORDER BY name`,
      )
      .all() as { user: string; name: string; admin: number }[];
    return {
      admin: rows.find((a) => a.admin === 1)?.name ?? "?",
      others: rows.filter((a) => a.admin !== 1).map(({ user, name }) => ({ user, name })),
    };
  });
}

/** `f` on the state in the backup. */
function within<T>(backup: Backup, f: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(":memory:");
  try {
    db.deserialize(backup.control);
    return f(db);
  } finally {
    db.close();
  }
}

const seenOn = (d: Registered, language: Language) => {
  const say = restoreWords(language);
  return d.last_seen === null
    ? say("never_seen")
    : say("last_seen", { time: localTime(d.last_seen).slice(0, 10) });
};
/** A moment to the second: a clock behind by less than a minute is told from the backup's time. */
const toTheSecond = (d: Date) =>
  `${localTime(d.getTime())}:${String(d.getSeconds()).padStart(2, "0")}`;

/** What the person answers `question` with, word by word; none by Enter. */
async function answered(ctx: CommandContext, question: string): Promise<string[]> {
  const answer = await hubRestoreHooks.line(ctx, question);
  if (answer === null) throw new Declined();
  return answer.split(/[\s,]+/).filter((x) => x !== "");
}

/** Which of `count` things listed `n` is. */
function numbered(n: string, count: number, language: Language): number {
  const at = /^\d+$/.test(n) ? Number(n) - 1 : -1;
  if (at < 0 || at >= count)
    throw new UsageError(restoreWords(language)("not_one", { given: visible(n) }));
  return at;
}

/** The accounts removed since the backup: what goes with each, and names it knows nothing of. */
interface RemovedSince {
  /** Their user ids. */
  users: Set<string>;
  going: UserRemoveParams[];
  /** Made since the backup and removed again: a computer that is off may still know them (0053). */
  unknown: string[];
}

/** The account's name in `written`, that of one that can be removed. */
function accountNamed(written: string, admin: string, language: Language): string {
  const say = restoreWords(language);
  const name = written.replace(/^lan:/, "");
  if (!LAN_NAME.test(name)) {
    throw new UsageError(say("not_a_name", { given: visible(written) }));
  }
  if (name === admin) {
    throw new UsageError(say("is_admin", { name }));
  }
  return name;
}

/** The accounts the person removed since the backup: valid again in it, with their devices (0053). */
async function removedSince(
  ctx: CommandContext,
  backup: Backup,
  devices: Registered[],
  values: Record<string, unknown>,
  language: Language,
): Promise<RemovedSince> {
  const say = restoreWords(language);
  const { admin, others } = accountsOf(backup);
  const given = values["removed-user"] as string[] | undefined;
  const names = new Set<string>();
  const byName = (written: string) => names.add(accountNamed(written, admin, language));
  if (given !== undefined) for (const g of given) byName(g);
  else if (others.length > 0) {
    if (!hubRestoreHooks.interactive(ctx)) {
      const all = inARow(
        others.map((a) => `lan:${visible(a.name)}`),
        language,
      );
      ctx.stderr.write(`${say("not_asked", { names: all })}\n`);
      return { users: new Set(), going: [], unknown: [] };
    }
    const of = (a: Account) => {
      const own = devices.filter((d) => d.user === a.user && !d.revoked);
      if (own.length === 0) return say("no_device");
      return inARow(
        own.map((d) =>
          say("device_row", { device: quoted(d.name), seen: ours(seenOn(d, language)) }),
        ),
        language,
      );
    };
    ctx.stderr.write(
      [
        say("other_accounts"),
        ...others.map((a, i) => {
          const row = { name: visible(a.name), devices: ours(of(a)) };
          return `  ${i + 1}. ${say("account_row", row)}`;
        }),
        "",
      ].join("\n"),
    );
    const question = say("which_removed");
    for (const x of await answered(ctx, question)) {
      if (x.startsWith("lan:")) byName(x);
      else names.add((others[numbered(x, others.length, language)] as Account).name);
    }
  }
  const known = others.filter((a) => names.has(a.name));
  const unknown = [...names].filter((n) => !known.some((a) => a.name === n));
  const going = within(backup, (db) => known.map((a) => removedWith(db, a.name, () => false)));
  if (names.size > 0) {
    await agreed(
      ctx,
      [
        say("removed_again"),
        ...going.flatMap((g) => accountGoes(g, language)),
        ...unknown.map((name) => `  ${say("not_in_backup", { name })}`),
      ].join("\n"),
      say("is_that_right"),
      given === undefined ? null : "",
      language,
    );
  }
  return { users: new Set(known.map((a) => a.user)), going, unknown };
}

function summary(
  backup: Backup,
  devices: Registered[],
  me: string,
  aside: boolean,
  language: Language,
): string[] {
  const say = restoreWords(language);
  const db = new DatabaseSync(":memory:");
  let admin: string;
  let lines: number;
  try {
    db.deserialize(backup.control);
    const row = db
      .prepare(
        `SELECT (SELECT a.name FROM meta m JOIN lan_accounts a ON a.user_id = m.value
                 WHERE m.key = 'lan_admin') AS admin, (SELECT count(*) FROM lines) AS lines`,
      )
      .get() as { admin: string; lines: number };
    ({ admin, lines } = row);
  } finally {
    db.close();
  }
  const there = devices.filter((d) => !d.revoked);
  const old = there.filter((d) => d.id !== me && !d.keepsOut).map((d) => quoted(d.name));
  const { hub, at, batolin } = backup;
  const its = {
    ...{ id: visible(hub.network_id), name: visible(admin) },
    devices: ours(say("devices", { n: there.length })),
    lines: ours(say("lines", { n: lines })),
  };
  if (aside) {
    return [
      say("aside_is_of", { ...its, epoch: String(hub.epoch) }),
      say("aside_as_it_was"),
      say("aside_rejoin"),
    ];
  }
  return [
    say("is_of", { ...its, time: localTime(at.getTime()), version: visible(batolin) }),
    say("goes_back"),
    say("again_revoked"),
    say("again_account"),
    say("again_unknown"),
    say("again_invited"),
    say("again_line"),
    say("again_added"),
    say("again_name"),
    say("messages_lost"),
    ...(old.length === 0 ? [] : [say("too_old", { names: inARow(old, language) })]),
  ];
}

/**
 * `said`, then `question` answered yes; or Declined. Off a terminal: `option` "" when it was given
 * already, the option to give, or null when there is none and it is refused.
 */
async function agreed(
  ctx: CommandContext,
  said: string,
  question: string,
  option: string | null,
  language: Language,
): Promise<void> {
  const say = restoreWords(language);
  ctx.stderr.write(`${said}\n`);
  if (option === "") return;
  if (!hubRestoreHooks.interactive(ctx)) {
    throw new UsageError(
      option === null
        ? say("no_terminal_said", { said: ours(said) })
        : say("no_terminal_give", { option: ours(option) }),
    );
  }
  if (!(await hubRestoreHooks.yes(ctx, question, language))) throw new Declined();
}

/**
 * The hubs of this network that answer now: where the backup's was, where this computer had it,
 * and those that advertise. The backup's own certificate: the old hub lives, refused unless the
 * person says it is in somebody else's hands (its computer stolen and turned on, or a hub opened
 * with this backup); true then. One signed by its key: moved or restored since, or an impostor's;
 * only a person can say which.
 */
async function lookForOld(
  ctx: CommandContext,
  backup: Backup,
  cloud: CloudFile | null,
  o: { values: Record<string, unknown>; old: OldComputer | null; language: Language },
): Promise<boolean> {
  const { values, old, language } = o;
  const say = restoreWords(language);
  const { hub, der } = backup;
  const at = (address: string, port: number) =>
    `https://${address.includes(":") ? `[${address}]` : address}:${port}`;
  const found = await hubRestoreHooks.discover().catch(() => []);
  const origins = new Set([
    ...(hub.listen.address === null ? [] : [at(hub.listen.address, hub.port)]),
    ...(cloud === null ? [] : [cloud.origin]),
    ...found.filter((f) => f.networkId === hub.network_id).map((f) => at(f.address, f.port)),
  ]);
  const pinned = { certificate: der, network_id: hub.network_id, epoch: hub.epoch };
  const alive: string[] = [];
  const later: { origin: string; code: string; at: number }[] = [];
  await Promise.all(
    [...origins].map(async (origin) => {
      const seen = await hubRestoreHooks.observe(origin).catch(() => null);
      if (seen === null) return;
      try {
        if (seen.certificate.equals(der)) {
          alive.push(origin);
          return;
        }
        const moved = madeFrom(
          await seen.moved().catch(() => null),
          pinned,
          hubRestoreHooks.addressCheck,
        );
        const fingerprint = fingerprintOf(seen.certificate);
        // Shown by the very hub it hands over to; else it only copies another's.
        if (moved === null || moved.fingerprint !== fingerprint) return;
        later.push({ origin, code: certificateCode(fingerprint), at: moved.at });
      } finally {
        seen.close();
      }
    }),
  );
  // Said, it holds though the hub does not answer now: a stolen computer may be asleep.
  const said = values["old-hub-taken"] === true || old?.lost === true;
  const taken = said || alive.length > 0;
  if (taken) await outOfTheirHands(ctx, alive.sort(), said, old, language);
  if (later.length === 0) return taken;
  ctx.stderr.write(
    [
      say("another_runs"),
      ...later.map((l) =>
        say("another_row", {
          origin: visible(l.origin),
          code: l.code,
          time: localTime(l.at * 1000),
        }),
      ),
      say("another_whose"),
      "",
    ].join("\n"),
  );
  if (values["stale"] === true) return taken;
  if (!hubRestoreHooks.interactive(ctx)) {
    throw refused(say("another_refused"), [say("another_stale")]);
  }
  if (await hubRestoreHooks.yes(ctx, say("is_one_yours"), language)) {
    throw refused(say("has_its_hub"), [say("move_that_one")]);
  }
  await agreed(ctx, say("went_with_other"), say("yours_all_same"), null, language);
  return taken;
}

/**
 * The hub answers with the backup's own certificate, at `origins`: refused, unless the person says
 * that it is not theirs any more. Not by --stale, which says something else. `said` beforehand, it
 * may be at none. `old`: the computer it was on; its device is revoked when that is lost.
 */
async function outOfTheirHands(
  ctx: CommandContext,
  origins: string[],
  said: boolean,
  old: OldComputer | null,
  language: Language,
): Promise<void> {
  const say = restoreWords(language);
  const at = { origins: inARow(origins, language) };
  const no = refused(say("still_there", at), [say("move_it"), say("rekey_it"), say("if_taken")]);
  if (!said && !hubRestoreHooks.interactive(ctx)) throw no;
  ctx.stderr.write(
    [
      origins.length === 0 ? say("not_seen_now") : say("seen_now", at),
      say("stays_with_it"),
      say("bring_each"),
      ...(old?.lost === true ? [say("lost_revoked", { device: short(old.name, language) })] : []),
      ...(old?.lost === false ? [`- ${stopTheirOwn(old, language)}`] : []),
      say("if_still_yours"),
      "",
    ].join("\n"),
  );
  if (said) return;
  if (!(await hubRestoreHooks.yes(ctx, say("whose_hands"), language))) throw no;
}

/** The hub on a computer its person still has: they alone can stop it, whoever else has its key. */
const stopTheirOwn = (old: Pick<OldComputer, "name">, language: Language) =>
  restoreWords(language)("stop_own", { device: short(old.name, language) });

/** The computer the hub was on, when it is another than this one, its device in the backup. */
interface OldComputer {
  id: string;
  name: string;
  /** Lost or stolen: its device is revoked, and the hub on it is in somebody else's hands. */
  lost: boolean;
}

/**
 * What became of the computer the hub was on, asked before anything else about the old hub: its
 * answer says already in whose hands that is. Null when there is no other computer to ask about, or
 * its device is to be revoked by --revoke, with nothing said of the computer.
 */
async function oldComputer(
  ctx: CommandContext,
  backup: Backup,
  devices: Registered[],
  me: string,
  values: Record<string, unknown>,
  language: Language,
): Promise<OldComputer | null> {
  const say = restoreWords(language);
  const d = devices.find((x) => x.id === backup.own && !x.revoked && x.id !== me);
  const named = (values["revoke"] as string[] | undefined) ?? [];
  if (d === undefined) return null;
  const { id, name } = d;
  const said = values["old-computer"];
  if (said !== undefined) return { id, name, lost: said === "lost" };
  if (named.includes(id) || named.includes(name)) return null;
  if (!hubRestoreHooks.interactive(ctx)) {
    throw new UsageError(say("no_terminal_computer", { device: short(name, language) }));
  }
  const question = say("is_it_lost", { device: short(name, language) });
  return { id, name, lost: await hubRestoreHooks.yes(ctx, question, language) };
}

/** The devices revoked before the hub starts: the old computer's when it is lost, and others. */
async function toRevoke(
  ctx: CommandContext,
  devices: Registered[],
  o: { me: string; old: OldComputer | null; values: Record<string, unknown>; language: Language },
): Promise<string[]> {
  const { me, old, values, language } = o;
  const say = restoreWords(language);
  const there = devices.filter((d) => !d.revoked && d.id !== me);
  const chosen = new Set<string>();
  for (const given of (values["revoke"] as string[] | undefined) ?? []) {
    chosen.add(named(there, given, language));
  }
  const interactiveHere = hubRestoreHooks.interactive(ctx);
  if (old?.lost === true) chosen.add(old.id);
  const rest = there.filter((d) => !chosen.has(d.id) && d.id !== old?.id);
  if (values["revoke"] === undefined && interactiveHere && rest.length > 0) {
    ctx.stderr.write(
      [
        say("other_devices"),
        ...rest.map((d, i) => {
          const row = { device: quoted(d.name), seen: ours(seenOn(d, language)) };
          const whose =
            d.account === null ? ours(say("another_account")) : `lan:${visible(d.account)}`;
          const its = d.admins ? say("device_row", row) : say("device_row_of", { ...row, whose });
          return `  ${i + 1}. ${its}`;
        }),
        "",
      ].join("\n"),
    );
    const question = say("which_revoked");
    const at = (await answered(ctx, question)).map((n) => numbered(n, rest.length, language));
    for (const [i, d] of rest.entries()) if (at.includes(i)) chosen.add(d.id);
  }
  return [...chosen];
}

/** A device by its id, or by its name when only one has it. */
function named(devices: Registered[], given: string, language: Language): string {
  const say = restoreWords(language);
  const found = devices.filter((d) => d.id === given || d.name === given);
  const [one, two] = found;
  if (one === undefined) throw new UsageError(say("no_such_device", { given: visible(given) }));
  if (two !== undefined) {
    const ids = inARow(
      found.map((d) => d.id),
      language,
    );
    throw new UsageError(say("several_devices", { given: visible(given), ids }));
  }
  return one.id;
}

/** Where the new hub listens: --listen, the address it had if it is this computer's, or a choice. */
async function listenOn(
  ctx: CommandContext,
  backup: Backup,
  given: string | undefined,
  language: Language,
): Promise<{ listen: Listen; port: number }> {
  const say = restoreWords(language);
  const { listen: had, port } = backup.hub;
  const mine = Object.values(networkInterfaces()).some((list) =>
    list?.some((i) => i.address === had.address),
  );
  const { lost: _, ...before } = had;
  const where =
    given === undefined && mine
      ? { listen: before, port }
      : await (async () => {
          const chosen = await chooseListen(ctx, given, language);
          return given !== undefined && portGiven(given) ? chosen : { ...chosen, port };
        })();
  if (where.listen.address === null || where.port === 0) {
    throw new UsageError(say("needs_address"));
  }
  for (const address of ["127.0.0.1", where.listen.address]) {
    const why = await listenErrorNow(address, where.port);
    if (why === null) continue;
    const at = { address, port: String(where.port), why };
    throw refused(say("listen_busy", at), [say("another_listen")]);
  }
  return where;
}

/** This computer's confirm key's public half: the one it has, or one made now. */
async function confirmKeyHere(
  ctx: CommandContext,
  place: string,
  values: Record<string, unknown>,
  language: Language,
): Promise<{ publicKey: unknown; fresh: boolean }> {
  const has = readConfirmKey(place);
  if (has !== null) return { publicKey: has.public_jwk, fresh: false };
  const passphrase = await hubRestoreHooks.passphrase(ctx, {
    language,
    prompt: restoreWords(language)("new_passphrase"),
    fresh: true,
    file: values["passphrase-file"] as string | undefined,
  });
  if (passphrase === null) throw new Declined();
  return { publicKey: createConfirmKey(place, passphrase), fresh: true };
}
