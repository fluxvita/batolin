// A LAN hub's backup (5.11, decision 0052): one encrypted file with the network's identity (the
// certificate and its private key, `network_id`, the epoch) and the control plane's state, as its
// database. Not in it: the messages queued (relay.db), tokens, and what only waited (proposals,
// joins). Whoever has the file and its passphrase can pass for this hub.
//
// The file is a JSON object {version, kdf, nonce, ciphertext}: scrypt and AES-256-GCM as
// confirm-key.json's (4.15), `version` and `kdf` authenticated with it. What it is of, and when it
// was made, are inside. The database is copied, emptied of what does not belong and compacted in
// memory: nothing readable is written on the way.

import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  randomBytes,
  X509Certificate,
} from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import type { Language } from "../../cli/words/catalogue.ts";
import { backupWords } from "../../cli/words/hub-backup.ts";
import { seen } from "../../seen.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { VERSION } from "../../version.ts";
import { canonicalize } from "../proposals/jcs.ts";
import { readAcceptRecord } from "./accept-record.ts";
import { lanAdmin } from "./accounts.ts";
import { listenProblem } from "./addresses.ts";
import { certificateProblem, fingerprintOf } from "./certificate.ts";
import { type HubFile, readHub } from "./hub-data.ts";
import { type HubSchema, hubSchema, parseHubSchema } from "./hub-schema.ts";
import { isNetworkId } from "./network-id.ts";
import {
  deriveKey,
  isKdf,
  KDF_N,
  KDF_P,
  KDF_R,
  type Kdf,
  KdfError,
  PASSPHRASE_MAX,
  SALT_BYTES,
} from "./passphrase-kdf.ts";

/** A backup that cannot be made, or read: why, for a person. */
export class BackupError extends Error {
  /** Why, in the person's language; the message is the English. */
  readonly why: (language: Language) => string;
  constructor(why: (say: ReturnType<typeof backupWords>) => string) {
    super(why(backupWords("en")));
    this.why = (language) => why(backupWords(language));
  }
}

/** The tables of control.db a backup keeps; every other one is emptied in it. */
export const BACKED_UP: ReadonlySet<string> = new Set([
  ...["meta", "users", "user_ids", "lan_accounts", "devices", "confirm_keys"],
  ...["lines", "line_rules", "collaborators", "device_lines", "removed_lines", "versions_floor"],
  ...["names", "name_holders", "name_holds", "subscriptions"],
  ...["user_notices", "notice_counters", "device_notice_cursors", "notices_numbering"],
  // The invitations and what they open, who knows whose computers, and the names not given again
  // (0053).
  ...["invites", "lan_invite_opens", "lan_known_devices", "lan_kept_names"],
  // Each device's batolin, for the restore to say which are too old for it; it is dropped there.
  "lan_device_schemas",
]);

/**
 * The tables it leaves out: what is only for now (tokens, limits, joins, proposals, marks), and
 * what the restored hub learns again. Named, so that a new table is put in one list or the other.
 */
export const NOT_BACKED_UP: ReadonlySet<string> = new Set([
  ...["access_tokens", "dpop_jti", "rate_counts", "code_failures", "device_authorizations"],
  ...["join_keys", "proposals", "lan_joins"],
  // They carry the certificate there was: the restored hub gives new ones.
  ...["lan_pair_codes", "lan_reset_codes"],
  ...["lan_handovers", "lan_rejoins"],
]);

/** The least characters of a passphrase of one's own: more than a confirm key's, as the file travels. */
export const OWN_PASSPHRASE_MIN = 20;

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 26;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** A backup's passphrase as batolin makes one: 130 random bits, in groups to copy down. */
export function newBackupPassphrase(): string {
  const code = [...randomBytes(CODE_LENGTH)].map((b) => CROCKFORD[b & 31]).join("");
  return (code.match(/.{1,5}/g) as string[]).join("-");
}

/** Why a passphrase of one's own is not one for a backup, or null. */
export function ownPassphraseProblem(passphrase: string, language: Language): string | null {
  const say = backupWords(language);
  const n = [...passphrase.normalize("NFC")].length;
  if (n < OWN_PASSPHRASE_MIN) {
    return say("too_short", { count: String(OWN_PASSPHRASE_MIN) });
  }
  return n > PASSPHRASE_MAX ? say("too_long", { count: String(PASSPHRASE_MAX) }) : null;
}

const plain = (typed: string): string =>
  typed.replace(/[\s-]/g, "").toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");

/** How much of a passphrase made here is asked back: its last group alone is one character. */
export const ASKED_BACK = 6;

/** Whether `typed` is the end of `passphrase`, one made here, or the whole of it. */
export function writtenDown(typed: string, passphrase: string): boolean {
  const [t, p] = [plain(typed), plain(passphrase)];
  return t === p || t === p.slice(-ASKED_BACK);
}

/** One made by batolin is taken however it is typed: any case, its hyphens or not, O for 0. */
function asMeant(passphrase: string): string {
  const code = plain(passphrase);
  return code.length === CODE_LENGTH && [...code].every((c) => CROCKFORD.includes(c))
    ? code
    : passphrase;
}

/** What a backup holds, once open. */
export interface Backup {
  /** When it was made. */
  at: Date;
  /** The batolin that made it. */
  batolin: string;
  /** The hub machine's own device (its id), when it was one. */
  own: string | null;
  hub: HubFile;
  /** The certificate's DER, and its private key. */
  der: Buffer;
  keyPem: string;
  schema: HubSchema;
  /** control.db, as its file would be. */
  control: Buffer;
}

/** control.db without what does not belong in a backup; compacted, so that nothing of it is left. */
function controlOf(dir: string): Buffer {
  const from = new DatabaseSync(join(dir, "control.db"), {
    readOnly: true,
    timeout: BUSY_TIMEOUT_MS,
  });
  let image: Buffer;
  try {
    const moved = from
      .prepare("SELECT state FROM lan_handovers WHERE state IN ('moving', 'moved') LIMIT 1")
      .get() as { state: string } | undefined;
    if (moved?.state === "moving") {
      throw new BackupError((say) => say("handing_over"));
    }
    if (moved !== undefined) {
      throw new BackupError((say) => say("handed_over"));
    }
    image = Buffer.from(from.serialize());
  } finally {
    from.close();
  }
  // The file is in WAL mode, which a database in memory cannot be: its header says so in two bytes.
  image[18] = 1;
  image[19] = 1;
  const copy = new DatabaseSync(":memory:");
  try {
    copy.deserialize(image);
    copy.exec("PRAGMA foreign_keys = OFF");
    const tables = copy
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    for (const { name } of tables) {
      if (!BACKED_UP.has(name)) copy.exec(`DELETE FROM "${name.replaceAll('"', '""')}"`);
    }
    copy.exec("VACUUM");
    if (copy.prepare("PRAGMA foreign_key_check").get() !== undefined) {
      throw new BackupError((say) => say("not_whole"));
    }
    return Buffer.from(copy.serialize());
  } finally {
    copy.close();
  }
}

/** What a backup of the hub in `dir` holds. */
function contentOf(dir: string, own: string | null, now: Date): Record<string, unknown> {
  const hub = readHub(dir);
  if (hub === null) throw new BackupError((say) => say("no_hub_in", { path: dir }));
  const accepting = readAcceptRecord(dir);
  if (accepting !== null && accepting.stage !== "started") {
    throw new BackupError((say) => say("accept_first"));
  }
  return {
    at: now.toISOString(),
    batolin: VERSION,
    own,
    hub: hub.file,
    certificate: hub.der.toString("base64url"),
    key: hub.keyPem,
    schema: hubSchema(),
    control: controlOf(dir).toString("base64url"),
  };
}

/**
 * A hub put aside on this computer (`hub.superseded-<time>/`), as its backup made now would be:
 * its owner reads it as it is, so there is no passphrase. Throws BackupError.
 */
export function hubPutAside(dir: string, now: Date = new Date()): Backup {
  return checked(contentOf(dir, null, now));
}

/**
 * The backup of the hub in `dir`, as the file's text, under `passphrase`. The hub may be running:
 * its storage is read as it is at one moment. `own` is this machine's device id, or null: the
 * device's key is not the hub's to read (0028).
 */
export function makeBackup(
  dir: string,
  passphrase: string,
  own: string | null,
  now: Date = new Date(),
): string {
  if (readHub(dir) === null) throw new BackupError((say) => say("no_hub"));
  const content = contentOf(dir, own, now);
  const kdf: Kdf = {
    ...{ name: "scrypt", N: KDF_N, r: KDF_R, p: KDF_P },
    salt: randomBytes(SALT_BYTES).toString("base64url"),
  };
  const nonce = randomBytes(NONCE_BYTES);
  const key = keyOf(passphrase, kdf);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  key.fill(0);
  cipher.setAAD(aad(kdf));
  const plain = Buffer.from(JSON.stringify(content), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  plain.fill(0);
  return `${JSON.stringify({
    ...{ version: 1, kdf, nonce: nonce.toString("base64url") },
    ciphertext: ciphertext.toString("base64url"),
  })}\n`;
}

/** The key of a backup under `passphrase`; scrypt that could not run is said as a BackupError. */
function keyOf(passphrase: string, kdf: Kdf): Buffer {
  try {
    return deriveKey(asMeant(passphrase), kdf);
  } catch (e) {
    throw e instanceof KdfError ? new BackupError((say) => say("scrypt", { why: e.message })) : e;
  }
}

const aad = (kdf: Kdf) => Buffer.from(canonicalize({ version: 1, kdf }), "utf8");

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** `v` as bytes, when it is base64url in its one spelling; else null. */
function bytesOf(v: unknown): Buffer | null {
  if (typeof v !== "string") return null;
  const b = Buffer.from(v, "base64url");
  return b.toString("base64url") === v ? b : null;
}

/** The backup in `text`, opened with `passphrase` and checked. Throws BackupError. */
export function openBackup(text: string, passphrase: string): Backup {
  const parsed = parseJson(text);
  const f = parsed.ok && isObject(parsed.value) ? parsed.value : {};
  const nonce = bytesOf(f["nonce"]);
  const data = bytesOf(f["ciphertext"]);
  const kdf = f["kdf"];
  if (typeof f["version"] === "number" && f["version"] > 1) {
    throw new BackupError((say) => say("newer"));
  }
  if (
    f["version"] !== 1 ||
    !isKdf(kdf) ||
    nonce?.length !== NONCE_BYTES ||
    data === null ||
    data.length <= TAG_BYTES
  ) {
    throw new BackupError((say) => say("no_backup"));
  }
  const key = keyOf(passphrase, kdf);
  let plain: Buffer;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(aad(kdf));
    decipher.setAuthTag(data.subarray(-TAG_BYTES));
    plain = Buffer.concat([decipher.update(data.subarray(0, -TAG_BYTES)), decipher.final()]);
  } catch {
    throw new BackupError((say) => say("not_opened"));
  } finally {
    key.fill(0);
  }
  try {
    return checked(JSON.parse(plain.toString("utf8")));
  } finally {
    plain.fill(0);
  }
}

/** What makes what was inside of no use, by its text. */
type Unusable =
  | "holds_no_hub"
  | "no_time"
  | "no_device"
  | "no_network"
  | "bad_epoch"
  | "no_listen"
  | "no_certificate"
  | "other_certificate"
  | "other_key"
  | "no_state"
  | "bad_state";

/** What was inside, checked: whoever knows a passphrase can write a file that opens with it. */
function checked(c: unknown): Backup {
  const bad = (key: Unusable) => new BackupError((say) => say(key));
  if (!isObject(c) || !isObject(c["hub"])) throw bad("holds_no_hub");
  const hub = c["hub"] as unknown as HubFile;
  const at = new Date(typeof c["at"] === "string" ? c["at"] : Number.NaN);
  const der = bytesOf(c["certificate"]);
  const control = bytesOf(c["control"]);
  const schema = parseHubSchema(c["schema"]);
  if (Number.isNaN(at.getTime()) || typeof c["batolin"] !== "string" || schema === null) {
    throw bad("no_time");
  }
  const own = c["own"];
  if (own !== null && (typeof own !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(own))) {
    throw bad("no_device");
  }
  if (!isNetworkId(hub.network_id)) throw bad("no_network");
  // One more than this is the restored hub's.
  if (!Number.isSafeInteger(hub.epoch) || hub.epoch < 1 || !Number.isSafeInteger(hub.epoch + 1)) {
    throw bad("bad_epoch");
  }
  const listen: unknown = hub.listen;
  const address = isObject(listen) ? listen["address"] : undefined;
  if (address !== null && (typeof address !== "string" || listenProblem(address) !== null)) {
    throw bad("no_listen");
  }
  if (der === null) throw bad("no_certificate");
  const problem = certificateProblem(der);
  if (problem !== null) throw new BackupError((say) => say("bad_certificate", { why: problem }));
  if (fingerprintOf(der) !== hub.certificate?.fingerprint) {
    throw bad("other_certificate");
  }
  const keyPem = c["key"];
  if (typeof keyPem !== "string" || !isKeyOf(keyPem, der)) {
    throw bad("other_key");
  }
  const mine = hubSchema();
  if ((["core", "lan", "relay"] as const).some((k) => schema[k] > mine[k])) {
    const version = seen(c["batolin"]);
    throw new BackupError((say) => say("newer_by", { version }));
  }
  if (control === null) throw bad("no_state");
  const db = new DatabaseSync(":memory:");
  try {
    db.deserialize(control);
    const sound = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    if (sound.integrity_check !== "ok" || lanAdmin(db) === null) throw new Error("not whole");
  } catch {
    throw bad("bad_state");
  } finally {
    db.close();
  }
  return { at, batolin: c["batolin"], own, hub, der, keyPem, schema, control };
}

function isKeyOf(pem: string, der: Buffer): boolean {
  try {
    return new X509Certificate(der).checkPrivateKey(createPrivateKey(pem));
  } catch {
    return false;
  }
}
