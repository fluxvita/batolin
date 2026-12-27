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
import { type Backup, BackupError, hubPutAside, openBackup } from "../../hub/lan/backup.ts";
import { fingerprintOf } from "../../hub/lan/certificate.ts";
import { type HubStatus, hubStatus, spawnHub } from "../../hub/lan/control.ts";
import { isSetAside } from "../../hub/lan/hand-back.ts";
import { type Hub, type Listen, readHub } from "../../hub/lan/hub-data.ts";
import { keepsRemovedLinesOut, parseHubSchema } from "../../hub/lan/hub-schema.ts";
import { certificateCode } from "../../hub/lan/join-check-code.ts";
import { readKeptMoved } from "../../hub/lan/kept-moved.ts";
import { discover } from "../../hub/lan/mdns/service.ts";
import { madeFrom, movedAddressProblem } from "../../hub/lan/moved.ts";
import { observeHub } from "../../hub/lan/observe.ts";
import { type RemovedUser, removedWith, type UserRemoveParams } from "../../hub/lan/removal.ts";
import { installRestored, RestoreError, restoreHub } from "../../hub/lan/restore.ts";
import { listenProblemNow } from "../../local/hub-accept.ts";
import { quoted } from "../../names.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { readLine, yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { accountGoes } from "../confirm-page.ts";
import { short } from "../names.ts";
import { askPassphrase } from "../passphrase.ts";
import { visible } from "../picker.ts";
import { removedText } from "../user-remove-page.ts";
import { hubWords } from "../words/hub.ts";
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
  yes: yesNo,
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
    const [given, ...more] = positionals;
    if (given === undefined) throw new UsageError("which file? batolin hub restore <file>");
    if (more.length > 0) throw new UsageError(`unexpected argument ${more[0]}`);
    const lost = values["old-computer"];
    if (lost !== undefined && lost !== "lost" && lost !== "kept") {
      throw new UsageError("--old-computer is lost or kept");
    }
    if (values["old-hub-taken"] === true && values["old-hub-gone"] === true) {
      throw new UsageError(
        "--old-hub-taken is for a hub in somebody else's hands, which may come back: not with --old-hub-gone",
      );
    }
    const dir = await operatorHubDir(ctx, "hub restore");
    const home = prepareHome(resolveHome(ctx.env)).path;
    try {
      const path = resolve(given);
      const aside = statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
      if (aside && path === resolve(dir)) {
        throw refused("that is the hub of this computer itself", ["batolin hub start starts it"]);
      }
      return await restore(ctx, { home, dir, path, putAside: aside, values });
    } catch (err) {
      if (err instanceof Declined) {
        ctx.stderr.write("batolin: nothing changed\n");
        return EXIT.ok;
      }
      if (err instanceof BackupError || err instanceof RestoreError) throw refused(err.message);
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
}

async function restore(ctx: CommandContext, a: Asked): Promise<number> {
  const { home, dir, values } = a;
  const backup = await opened(ctx, a);
  const here = await hubStatus(dir);
  checkHere(home, dir, here, backup);
  const stale = values["stale"] === true;
  if (!stale && restoredHere(home, dir, here, backup)) {
    return await finish(ctx, home, dir, notDone(dir, backup, values));
  }
  const { place, cloud } = memberOf(home, backup, stale);
  const devices = devicesOf(backup);
  const key = deviceKey(place);
  const known = devices.find((d) => d.id === key.thumbprint);
  if (known?.revoked === true) {
    throw refused("this computer's device was revoked in the backup, for good", [
      "batolin device reset-key first; then this again: it is registered anew",
    ]);
  }
  if (known?.admins === false) {
    throw refused("this computer's device is a collaborator's: the hub is the administrator's", [
      "Restore on one of the administrator's computers, or on one that is not in this network yet",
    ]);
  }
  ctx.stderr.write(`${summary(backup, devices, key.thumbprint, a.putAside).join("\n")}\n`);
  const now = hubRestoreHooks.now();
  if (now < backup.at) {
    await agreed(
      ctx,
      `This computer's clock (${now.toISOString()}) is behind the time the backup was made: certificates and tokens go by it. Set it right first, unless you know better.`,
      "Go on with this clock?",
      null,
    );
  }
  const old = await oldComputer(ctx, backup, devices, key.thumbprint, values);
  const taken = await lookForOld(ctx, backup, cloud, { values, old });
  // One in somebody else's hands cannot be stopped, whether it runs now or not: that was said.
  // Nor is one put aside: it does not run, being the one restored.
  if (!taken && !a.putAside) {
    await agreed(
      ctx,
      "Two hubs of one network at once lose messages: the old one must not run any more, and not come back. If somebody else has its computer or its key, answer no, and run this again with --old-hub-taken.",
      "Is the old hub stopped for good, or gone?",
      values["old-hub-gone"] === true
        ? ""
        : "--old-hub-gone, or --old-hub-taken when somebody else has it",
    );
  }
  // One put aside is as it was when it stopped: nothing was changed on it since.
  const asks = a.putAside ? { "removed-user": [], revoke: [], ...values } : values;
  const since = await removedSince(ctx, backup, devices, asks);
  const left = devices.filter((d) => !since.users.has(d.user));
  const revoke = await toRevoke(ctx, left, { me: key.thumbprint, old, values: asks });
  if (!(await sameUserConfirmed(ctx, values, "en"))) return EXIT.ok;
  const where = await listenOn(ctx, backup, values["listen"] as string | undefined);

  // Its confirm key as it is now: one it had when the backup was made may have been reset since.
  const own = await confirmKeyHere(ctx, place, values);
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
  await startIt(ctx, home);
  const code = certificateCode(file.certificate.fingerprint);
  const none = inNoLine(dir, key.thumbprint);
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
  };
  ctx.emit(result, () =>
    [
      `the hub is back, on this computer: ${address} port ${file.port}, epoch ${file.epoch}`,
      `its certificate's code: ${code} (batolin hub status shows it again)`,
      ...(aside === null ? [] : [`the hub that was here is put aside: ${aside}`]),
      ...(a.putAside
        ? [`${a.path} still holds the old private key: delete it once you are sure`]
        : []),
      ...since.going.flatMap((g, i) => removedText({ ...g }, made.removed[i] as RemovedUser, "en")),
      ...since.unknown.map((n) => `The name lan:${n} is not given again`),
      ...none.said,
      ...(others.length === 0
        ? []
        : [
            `Yet to come: ${others.map((d) => quoted(d.name)).join(", ")}. They follow by themselves within 30 days, once they are on and find it on the network, after looking for the old hub for 10 minutes; at once with batolin device connect on them, where you compare the code above.`,
            ...(taken
              ? [
                  "One connected to the other hub does not, and what it sends is read there. They are marked to join again, for 24 hours: until then the first of the two commands is not needed.",
                ]
              : []),
            `One that does not: batolin device rejoin <device> here, then batolin device join --lan ${address.includes(":") ? `[${address}]` : address}:${file.port} --rejoin, on it.`,
          ]),
      ...(taken && old?.lost === false ? [`Not yet done here: ${stopTheirOwn(old)}`] : []),
      "Backups made before are of no use any more. Make a new one now: batolin hub backup <file>",
    ].join("\n"),
  );
  return EXIT.ok;
}

/** The most lines named to a person who restored on a computer that takes part in none. */
const LINES_NAMED = 5;

/**
 * Of a computer new to the network: it is on none of the lines, and an empty list of them could
 * pass for a restore that brought none back. The administrator's own, which it can have.
 */
function inNoLine(dir: string, device: string): { said: string[]; lines: string[] } {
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
  const names = lines.slice(0, LINES_NAMED).map(visible).join(", ");
  return {
    said: [
      `This computer takes part in none of the lines yet. To have it take part: batolin device lines add <line>. Yours: ${names}${more > 0 ? `, and ${more} more` : ""}`,
    ],
    lines,
  };
}

async function startIt(ctx: CommandContext, home: string): Promise<void> {
  const started = await spawnHub(home, ctx.env);
  if (!started.ok) {
    throw new RequestError({
      code: "internal",
      message: `the hub is restored, and did not start: ${started.reason}. batolin hub start starts it`,
    });
  }
  await connectHere(ctx, hubWords("en"));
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
  instead: string;
}

/**
 * Which of the options given are not done in the hub in `dir`, restored from `backup`. All that a
 * restore cut short was given are; but it may have been restored, and stopped, long ago, and this
 * be somebody who has thought of one device more.
 */
export function notDone(dir: string, backup: Backup, values: Record<string, unknown>): NotDone[] {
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
              what: `device ${quoted(devices.find((d) => d.id === id)?.name ?? id)} revoked`,
              ...{ option, instead: "batolin device revoke <device>" },
            },
          ];
    const removed = (name: string): NotDone[] => {
      const { option, instead } = {
        option: "--removed-user",
        instead: "batolin hub user remove <name>",
      };
      if (has("SELECT 1 FROM lan_accounts WHERE name = ?", name)) {
        return [{ what: `account lan:${name} removed`, option, instead }];
      }
      const kept = has("SELECT 1 FROM lan_kept_names WHERE stable = ?", `lan:${name}`);
      // Its account went: whether its name can be given again is as `hub user remove` has it.
      if (kept || others.some((a) => a.name === name)) return [];
      // A name alone can be kept by a restore only.
      return [{ what: `the name lan:${name} kept from others`, option, instead: "" }];
    };
    const hub = readHub(dir);
    const at = values["listen"] as string | undefined;
    const listens = (given: string): NotDone[] => {
      const parsed = parseListen(given);
      if (parsed === null) throw new UsageError(hubWords("en")("not_an_address", { given }));
      const same =
        parsed.address === hub?.file.listen.address &&
        (!portGiven(given) || parsed.port === hub.file.port);
      return same
        ? []
        : [
            {
              what: `listening on ${visible(given)}`,
              ...{ option: "--listen", instead: `batolin hub start --listen ${visible(given)}` },
            },
          ];
    };
    return [
      ...((values["revoke"] as string[] | undefined) ?? []).flatMap((g) =>
        revoked(named(devices, g), "--revoke"),
      ),
      ...(values["old-computer"] === "lost" && devices.some((d) => d.id === backup.own)
        ? revoked(backup.own as string, "--old-computer")
        : []),
      ...((values["removed-user"] as string[] | undefined) ?? []).flatMap((g) =>
        removed(accountNamed(g, admin)),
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
): Promise<number> {
  if (missing.length > 0) {
    const each = (of: string[]) => [...new Set(of)].filter((x) => x !== "").join(", ");
    const what = each(missing.map((m) => m.what));
    const instead = each(
      missing.map((m) => m.instead).filter((x) => !x.startsWith("batolin hub start")),
    );
    const listen = missing.find((m) => m.option === "--listen");
    throw new AdvisedError(
      "not_allowed",
      `The hub was restored from this backup on this computer already, and ${what} ${missing.length === 1 ? "is" : "are"} not done in it: nothing was changed`,
      [
        `To start it as it is, run this again without ${each(missing.map((m) => m.option))}`,
        ...(instead === "" ? [] : [`Once it runs: ${instead}`]),
        ...(listen === undefined ? [] : [`To have it listen there: ${listen.instead}`]),
        "To make it from the backup once more, losing what was changed since: --stale",
      ],
    );
  }
  ctx.stderr.write(
    "The hub was restored from this backup on this computer already, and does not run: it is started, as it is, with what was changed since. To make it from the backup once more: --stale\n",
  );
  await startIt(ctx, home);
  const { file } = readHub(dir) as Hub;
  const code = certificateCode(file.certificate.fingerprint);
  const { address } = file.listen;
  const none = inNoLine(dir, deviceKey(theRegistration(home).dir).thumbprint);
  ctx.emit(
    {
      ...{ state: "started", network_id: file.network_id, epoch: file.epoch, address },
      ...{ port: file.port, fingerprint: file.certificate.fingerprint, code },
      lines_to_add: none.lines,
    },
    () =>
      [
        `the hub is back, on this computer: ${address} port ${file.port}, epoch ${file.epoch}`,
        `its certificate's code: ${code} (batolin hub status shows it again)`,
        ...none.said,
        "Your other devices follow by themselves within 30 days of the restore, once they are on and find it on the network. One that does not: batolin device rejoin <device> here, then batolin device join --lan <address> --rejoin on it",
        "Backups made before are of no use any more. Make a new one now: batolin hub backup <file>",
      ].join("\n"),
  );
  return EXIT.ok;
}

async function opened(ctx: CommandContext, a: Asked): Promise<Backup> {
  // Its owner reads it as it is: it has no passphrase.
  if (a.putAside) return hubPutAside(a.path, hubRestoreHooks.now());
  let text: string;
  try {
    text = readFileSync(a.path, "utf8");
  } catch (err) {
    throw new UsageError(`${visible(a.path)} cannot be read: ${(err as Error).message}`);
  }
  const passphrase = await hubRestoreHooks.passphrase(ctx, {
    language: "en",
    prompt: "The backup's passphrase",
    file: a.values["backup-passphrase-file"] as string | undefined,
    option: "--backup-passphrase-file",
  });
  if (passphrase === null) throw new Declined();
  return openBackup(text, passphrase);
}

/** What is in this data directory already, which a restore does not go over. */
function checkHere(home: string, dir: string, s: HubStatus | null, backup: Backup): void {
  refuseUnfinished(dir, s);
  if (isSetAside(home)) {
    throw refused("a hub handed over from here is still being taken back", [
      "batolin hub status says where it stands",
    ]);
  }
  if (s === null) return;
  if (s.running || s.not_answering !== null) {
    throw refused("a hub is running on this computer: nothing changed", [
      "batolin hub stop first. To move a hub that runs, hand it over: batolin hub handover <device>; nothing is lost then",
    ]);
  }
  if (s.network_id !== backup.hub.network_id) {
    throw refused(`this computer has the hub of another network (${s.network_id})`, [
      "If it is not wanted any more: batolin hub remove, then this again",
    ]);
  }
  if (s.moved_away !== null) {
    const { device, device_name } = s.moved_away;
    const to = device_name === null ? visible(device) : quoted(device_name);
    throw refused(`this network's hub was handed over to ${to}: it is there, not lost`);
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
): { place: string; cloud: CloudFile | null } {
  const { dir: place, cloud } = theRegistration(home);
  if (cloud.kind === "absent") return { place: newRegistrationDir(home), cloud: null };
  if (cloud.kind === "unusable") throw refused(`cloud.json cannot be used: ${cloud.reason}`);
  const { file } = cloud;
  if (file.network_id !== backup.hub.network_id) {
    throw refused(`this device belongs to another hub, at ${file.origin}`, [
      "Restore on a computer of the backup's network, or on one that is in none",
    ]);
  }
  if ((file.epoch ?? 0) > backup.hub.epoch && !stale) {
    throw refused(
      `the network has had another hub since this backup was made (epoch ${file.epoch}; the backup's is ${backup.hub.epoch})`,
      [
        "Use a backup made since, if there is one",
        "If this is the only one left: --stale. Accounts, lines and rules come back, and every device that went with the later hub joins again: batolin device rejoin <device> here, then batolin device join --lan <address> --rejoin on it",
      ],
    );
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

const seenOn = (d: Registered) =>
  `last seen ${d.last_seen === null ? "never" : new Date(d.last_seen).toISOString().slice(0, 10)}`;

/** What the person answers `question` with, word by word; none by Enter. */
async function answered(ctx: CommandContext, question: string): Promise<string[]> {
  const answer = await hubRestoreHooks.line(ctx, question);
  if (answer === null) throw new Declined();
  return answer.split(/[\s,]+/).filter((x) => x !== "");
}

/** Which of `count` things listed `n` is. */
function numbered(n: string, count: number): number {
  const at = /^\d+$/.test(n) ? Number(n) - 1 : -1;
  if (at < 0 || at >= count) throw new UsageError(`${visible(n)} is none of them: nothing changed`);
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
function accountNamed(written: string, admin: string): string {
  const name = written.replace(/^lan:/, "");
  if (!LAN_NAME.test(name)) {
    throw new UsageError(`${visible(written)} is not an account's name: nothing changed`);
  }
  if (name === admin) {
    throw new UsageError(`lan:${name} is the administrator, who is not removed: nothing changed`);
  }
  return name;
}

/** The accounts the person removed since the backup: valid again in it, with their devices (0053). */
async function removedSince(
  ctx: CommandContext,
  backup: Backup,
  devices: Registered[],
  values: Record<string, unknown>,
): Promise<RemovedSince> {
  const { admin, others } = accountsOf(backup);
  const given = values["removed-user"] as string[] | undefined;
  const names = new Set<string>();
  const byName = (written: string) => names.add(accountNamed(written, admin));
  if (given !== undefined) for (const g of given) byName(g);
  else if (others.length > 0) {
    if (!hubRestoreHooks.interactive(ctx)) {
      ctx.stderr.write(
        `Not asked which accounts were removed since the backup: ${others.map((a) => `lan:${visible(a.name)}`).join(", ")} valid again. For one that was: --removed-user <name>\n`,
      );
      return { users: new Set(), going: [], unknown: [] };
    }
    const of = (a: Account) => {
      const own = devices.filter((d) => d.user === a.user && !d.revoked);
      if (own.length === 0) return "no device";
      return own.map((d) => `${quoted(d.name)} (${seenOn(d)})`).join(", ");
    };
    ctx.stderr.write(
      [
        "The other accounts in the backup, with their devices:",
        ...others.map((a, i) => `  ${i + 1}. lan:${visible(a.name)}: ${of(a)}`),
        "",
      ].join("\n"),
    );
    const question =
      "Those you removed since, by number, and by lan:<name> any made and removed since (Enter for none): ";
    for (const x of await answered(ctx, question)) {
      if (x.startsWith("lan:")) byName(x);
      else names.add((others[numbered(x, others.length)] as Account).name);
    }
  }
  const known = others.filter((a) => names.has(a.name));
  const unknown = [...names].filter((n) => !known.some((a) => a.name === n));
  const going = within(backup, (db) => known.map((a) => removedWith(db, a.name, () => false)));
  if (names.size > 0) {
    await agreed(
      ctx,
      [
        "Removed again, before the hub starts:",
        ...going.flatMap((g) => accountGoes(g, "en")),
        ...unknown.map((n) => `  lan:${n} is not in the backup: its name is not given again`),
      ].join("\n"),
      "Is that right?",
      given === undefined ? null : "",
    );
  }
  return { users: new Set(known.map((a) => a.user)), going, unknown };
}

function summary(backup: Backup, devices: Registered[], me: string, aside: boolean): string[] {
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
  const n = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;
  if (aside) {
    return [
      `The hub put aside is of network ${backup.hub.network_id}, epoch ${backup.hub.epoch}: administrator ${visible(admin)}, ${n(there.length, "device")}, ${n(lines, "line")}.`,
      "It comes back as it was when it stopped, with a new certificate. What was changed on the other hub since is not in it, and the messages it had not delivered are lost.",
      "A device that went with the other hub joins again: batolin device rejoin <device> here, then batolin device join --lan <address> --rejoin on it.",
    ];
  }
  return [
    `The backup is of network ${backup.hub.network_id}, made at ${backup.at.toISOString()} by batolin ${visible(backup.batolin)}: administrator ${visible(admin)}, ${n(there.length, "device")}, ${n(lines, "line")}.`,
    "The network goes back to then. What was changed since is not in it, and is to be done again:",
    "- a device revoked, a collaborator removed, rules made stricter: as before that change, until it is made again",
    "- an account removed: valid again, and its devices with it: say so when asked (or with --removed-user), and it is removed again before the hub starts",
    "- an account made and removed since: the backup knows nothing of it; name it with --removed-user <name>, so that its name is not given to anybody else",
    "- an invitation taken back: open again, until it expires or is taken back again",
    "- a line removed: there again, until its owner removes it again",
    "- a line, an account or a device added: not there; the line stays on its computers and can be shared again",
    "- a name given up and taken again: its session is let go once, and what it had waiting to be sent is refused",
    "Messages that were waiting in the old hub are lost, and their senders are not told.",
    ...(old.length === 0
      ? []
      : [
          `With an older batolin than a restore needs when the backup was made, or not known which: ${old.join(", ")}. A line removed since the backup comes back on them: upgrade them first, if they are not yet, or remove the line again afterwards.`,
        ]),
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
): Promise<void> {
  ctx.stderr.write(`${said}\n`);
  if (option === "") return;
  if (!hubRestoreHooks.interactive(ctx)) {
    throw new UsageError(
      option === null ? `not in a terminal: ${said}` : `not in a terminal: give ${option}`,
    );
  }
  if (!(await hubRestoreHooks.yes(ctx, question))) throw new Declined();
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
  o: { values: Record<string, unknown>; old: OldComputer | null },
): Promise<boolean> {
  const { values, old } = o;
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
  if (taken) await outOfTheirHands(ctx, alive.sort(), said, old);
  if (later.length === 0) return taken;
  ctx.stderr.write(
    [
      "Another hub of this network is running, made with the key in this backup:",
      ...later.map(
        (l) =>
          `- ${l.origin}, certificate ${l.code}, since ${new Date(l.at * 1000).toISOString()} by its own word`,
      ),
      "If you moved the hub or restored it yourself, batolin hub status there shows the same code: use that one. If not, somebody has this backup and passes for your hub.",
      "",
    ].join("\n"),
  );
  if (values["stale"] === true) return taken;
  if (!hubRestoreHooks.interactive(ctx)) {
    throw refused("another hub of this network is running: nothing changed", [
      "If it is not yours: --stale restores beside it, and the devices that went with it join again",
    ]);
  }
  if (await hubRestoreHooks.yes(ctx, "Is one of them yours (the same code shown there)?")) {
    throw refused("the network has its hub already: nothing changed", [
      "Its devices follow it. To move it here: batolin hub handover <this device>, there",
    ]);
  }
  await agreed(
    ctx,
    "Devices that went with the other one have to join again: batolin device rejoin <device> here, then batolin device join --lan <address> --rejoin on it. The others follow yours.",
    "Restore yours all the same?",
    null,
  );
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
): Promise<void> {
  const there = `the hub is still there, at ${origins.join(" and ")}`;
  const no = refused(`${there}: nothing is to be restored`, [
    "To move it to this computer: batolin hub handover <this device>, there. Nothing is lost then",
    "If it is yours, and somebody may have a backup of it: batolin hub rekey, on a device of the administrator",
    "If it is in somebody else's hands: --old-hub-taken",
  ]);
  if (!said && !hubRestoreHooks.interactive(ctx)) throw no;
  ctx.stderr.write(
    [
      origins.length === 0
        ? "The old hub was not found now. It may come back, and while it runs:"
        : `${there[0]?.toUpperCase()}${there.slice(1)}. While it runs:`,
      "- a device connected to it stays with it, and does not come to yours by itself. What it sends meanwhile can be read there",
      "- on each of them, once yours runs: batolin device join --lan <address of yours> --rejoin, approved here. They are marked for it for 24 hours, and listed at the end",
      ...(old?.lost === true
        ? [
            `- the device of the computer it was on (${short(old.name, "en")}) is revoked, before yours starts`,
          ]
        : []),
      ...(old?.lost === false ? [`- ${stopTheirOwn(old)}`] : []),
      "If it is still yours, do not restore: hand it over (batolin hub handover), or renew its certificate (batolin hub rekey).",
      "",
    ].join("\n"),
  );
  if (said) return;
  const question =
    "Is it, or its key, in somebody else's hands (stolen, or opened from this backup)?";
  if (!(await hubRestoreHooks.yes(ctx, question))) throw no;
}

/** The hub on a computer its person still has: they alone can stop it, whoever else has its key. */
const stopTheirOwn = (old: OldComputer) =>
  `the hub on ${short(old.name, "en")} itself is yours to stop, or it runs again once that computer is on: batolin hub stop, on it. Then have it join yours, as any other`;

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
): Promise<OldComputer | null> {
  const d = devices.find((x) => x.id === backup.own && !x.revoked && x.id !== me);
  const named = (values["revoke"] as string[] | undefined) ?? [];
  if (d === undefined) return null;
  const { id, name } = d;
  const said = values["old-computer"];
  if (said !== undefined) return { id, name, lost: said === "lost" };
  if (named.includes(id) || named.includes(name)) return null;
  if (!hubRestoreHooks.interactive(ctx)) {
    throw new UsageError(
      `not in a terminal: say what became of the computer the hub was on (${short(name, "en")}), with --old-computer lost or --old-computer kept`,
    );
  }
  const question = `The hub was on ${short(name, "en")}. Is that computer lost or stolen? Its device is revoked then`;
  return { id, name, lost: await hubRestoreHooks.yes(ctx, question) };
}

/** The devices revoked before the hub starts: the old computer's when it is lost, and others. */
async function toRevoke(
  ctx: CommandContext,
  devices: Registered[],
  o: { me: string; old: OldComputer | null; values: Record<string, unknown> },
): Promise<string[]> {
  const { me, old, values } = o;
  const there = devices.filter((d) => !d.revoked && d.id !== me);
  const chosen = new Set<string>();
  for (const given of (values["revoke"] as string[] | undefined) ?? []) {
    chosen.add(named(there, given));
  }
  const interactiveHere = hubRestoreHooks.interactive(ctx);
  if (old?.lost === true) chosen.add(old.id);
  const rest = there.filter((d) => !chosen.has(d.id) && d.id !== old?.id);
  if (values["revoke"] === undefined && interactiveHere && rest.length > 0) {
    ctx.stderr.write(
      [
        "The other devices in the backup; those of other accounts say whose:",
        ...rest.map(
          (d, i) =>
            `  ${i + 1}. ${quoted(d.name)}${d.admins ? "" : `, of ${d.account === null ? "another account" : `lan:${visible(d.account)}`}`} (${seenOn(d)})`,
        ),
        "",
      ].join("\n"),
    );
    const question = "Those revoked since, or lost, by number (Enter for none): ";
    const at = (await answered(ctx, question)).map((n) => numbered(n, rest.length));
    for (const [i, d] of rest.entries()) if (at.includes(i)) chosen.add(d.id);
  }
  return [...chosen];
}

/** A device by its id, or by its name when only one has it. */
function named(devices: Registered[], given: string): string {
  const found = devices.filter((d) => d.id === given || d.name === given);
  const [one, two] = found;
  if (one === undefined) throw new UsageError(`--revoke ${given}: the backup has no such device`);
  if (two !== undefined) {
    throw new UsageError(
      `--revoke ${given}: several have that name: give one's id (${found.map((d) => d.id).join(", ")})`,
    );
  }
  return one.id;
}

/** Where the new hub listens: --listen, the address it had if it is this computer's, or a choice. */
async function listenOn(
  ctx: CommandContext,
  backup: Backup,
  given: string | undefined,
): Promise<{ listen: Listen; port: number }> {
  const { listen: had, port } = backup.hub;
  const mine = Object.values(networkInterfaces()).some((list) =>
    list?.some((i) => i.address === had.address),
  );
  const { lost: _, ...before } = had;
  const where =
    given === undefined && mine
      ? { listen: before, port }
      : await (async () => {
          const chosen = await chooseListen(ctx, given, "en");
          return given !== undefined && portGiven(given) ? chosen : { ...chosen, port };
        })();
  if (where.listen.address === null || where.port === 0) {
    throw new UsageError("the hub needs an address other devices reach, and a port: --listen");
  }
  for (const address of ["127.0.0.1", where.listen.address]) {
    const busy = await listenProblemNow(address, where.port);
    if (busy !== null) throw refused(`${busy}: nothing changed`, ["Another with --listen"]);
  }
  return where;
}

/** This computer's confirm key's public half: the one it has, or one made now. */
async function confirmKeyHere(
  ctx: CommandContext,
  place: string,
  values: Record<string, unknown>,
): Promise<{ publicKey: unknown; fresh: boolean }> {
  const has = readConfirmKey(place);
  if (has !== null) return { publicKey: has.public_jwk, fresh: false };
  const passphrase = await hubRestoreHooks.passphrase(ctx, {
    language: "en",
    prompt: "New batolin passphrase for this computer",
    fresh: true,
    file: values["passphrase-file"] as string | undefined,
  });
  if (passphrase === null) throw new Declined();
  return { publicKey: createConfirmKey(place, passphrase), fresh: true };
}
