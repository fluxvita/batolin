import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  BACKED_UP,
  type Backup,
  makeBackup,
  NOT_BACKED_UP,
  newBackupPassphrase,
  openBackup,
  ownPassphraseProblem,
} from "../../src/hub/lan/backup.ts";
import { BackupError } from "../../src/hub/lan/backup-says.ts";
import { deriveKey, type Kdf } from "../../src/hub/lan/passphrase-kdf.ts";
import { canonicalize } from "../../src/hub/proposals/jcs.ts";
import { NETWORK, rig } from "./lan-rig.ts";

const PASS = "correct horse battery staple";

/** Runs `f` on the hub's control.db in `dir`, beside the hub that runs. */
function onControl<T>(dir: string, f: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(dir, "control.db"), { timeout: 5000 });
  try {
    return f(db);
  } finally {
    db.close();
  }
}

/** The backup with what is inside it changed, sealed again by the same key and nonce. */
function resealed(text: string, change: (c: Record<string, unknown>) => unknown): string {
  const f = JSON.parse(text) as { kdf: Kdf; nonce: string; ciphertext: string };
  const [key, nonce] = [deriveKey(PASS, f.kdf), Buffer.from(f.nonce, "base64url")];
  const aad = Buffer.from(canonicalize({ version: 1, kdf: f.kdf }), "utf8");
  const data = Buffer.from(f.ciphertext, "base64url");
  const open = createDecipheriv("aes-256-gcm", key, nonce).setAAD(aad);
  open.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([open.update(data.subarray(0, -16)), open.final()]);
  const seal = createCipheriv("aes-256-gcm", key, nonce).setAAD(aad);
  const again = JSON.stringify(change(JSON.parse(plain.toString("utf8"))));
  const parts = [seal.update(again, "utf8"), seal.final(), seal.getAuthTag()];
  return JSON.stringify({ ...f, ciphertext: Buffer.concat(parts).toString("base64url") });
}

/** The rows of `table` in a backup's state. */
function rowsOf(b: Backup, table: string): Record<string, unknown>[] {
  const db = new DatabaseSync(":memory:");
  try {
    db.deserialize(b.control);
    return db
      .prepare(`SELECT * FROM ${table}`)
      .all()
      .map((r) => ({ ...r }));
  } finally {
    db.close();
  }
}

describe("a hub's backup", () => {
  it("holds the network's identity and state of a hub that runs; nothing readable outside", async (t) => {
    const { dir } = await rig(t);
    const before = readdirSync(dir).sort();
    const text = makeBackup(dir, PASS, null, new Date("2026-01-02T03:04:05Z"));
    assert.deepEqual(readdirSync(dir).sort(), before, "no file made on the way");
    // What is outside: these, and nothing else a person or a hub could be known by.
    const file = JSON.parse(text) as { kdf: object; ciphertext: string };
    assert.deepEqual(Object.keys(file).sort(), ["ciphertext", "kdf", "nonce", "version"]);
    assert.deepEqual(Object.keys(file.kdf).sort(), ["N", "name", "p", "r", "salt"]);
    // What is sealed, looked for in the bytes: in their base64 a short word comes up by chance. The
    // state is base64 in there itself, so it is known by how its file begins, not by a name in it.
    const words = [NETWORK, "PRIVATE KEY", Buffer.from("SQLite format 3").toString("base64url")];
    const bytes = Buffer.from(file.ciphertext, "base64url");
    for (const word of words) assert.ok(!bytes.includes(word), `readable outside: ${word}`);
    resealed(text, (c) => {
      const inside = JSON.stringify(c);
      for (const word of words) assert.ok(inside.includes(word), `looked for in vain: ${word}`);
      return c;
    });
    const b = openBackup(text, PASS);
    assert.equal(b.at.toISOString(), "2026-01-02T03:04:05.000Z");
    assert.equal(b.hub.network_id, NETWORK);
    assert.equal(b.hub.epoch, 1);
    assert.match(b.keyPem, /PRIVATE KEY/);
    assert.deepEqual(
      rowsOf(b, "lan_accounts")
        .map((r) => r["name"])
        .sort(),
      ["joseph", "maria"],
    );
    for (const table of ["devices", "confirm_keys"]) {
      const there = onControl(dir, (db) => db.prepare(`SELECT * FROM ${table}`).all());
      assert.equal(rowsOf(b, table).length, 3);
      assert.deepEqual(
        rowsOf(b, table),
        there.map((r) => ({ ...r })),
      );
    }
  });

  it("leaves out what is only for now, and nothing of it is left in the bytes", async (t) => {
    const { dir } = await rig(t);
    const secret = "only-for-now-".repeat(20);
    onControl(dir, (db) => {
      db.prepare("INSERT INTO rate_counts VALUES (?, 'k', 0, 1)").run(secret);
    });
    const b = openBackup(makeBackup(dir, PASS, null), PASS);
    assert.equal(rowsOf(b, "rate_counts").length, 0);
    assert.ok(!b.control.includes("only-for-now-"));
  });

  // Fails if a code comes back with a restore, carrying the certificate there was; or if what is left
  // of one can be read in the backup.
  for (const table of ["lan_pair_codes", "lan_reset_codes"]) {
    it(`leaves out the codes given to people: ${table}`, async (t) => {
      const { dir } = await rig(t);
      const hash = "hash-of-a-code-".repeat(20);
      onControl(dir, (db) => {
        db.prepare(
          `INSERT INTO ${table} (key_hash, user_id, created, expires, fingerprint)
           SELECT ?, id, 0, ?, 'f' FROM users LIMIT 1`,
        ).run(hash, Date.now() + 600_000);
        assert.equal(db.prepare(`SELECT 1 FROM ${table}`).all().length, 1, "one is open here");
      });
      const b = openBackup(makeBackup(dir, PASS, null), PASS);
      assert.equal(rowsOf(b, table).length, 0);
      assert.ok(!b.control.includes("hash-of-a-code-"));
    });
  }

  it("puts every table of control.db in one list or the other", async (t) => {
    const { dir } = await rig(t);
    const there = onControl(dir, (db) =>
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all()
        .map((r) => (r as { name: string }).name),
    );
    assert.deepEqual([...BACKED_UP, ...NOT_BACKED_UP].sort(), there.sort());
  });

  it("opens only with its passphrase, unchanged, and says which it is not", async (t) => {
    const { dir } = await rig(t);
    const text = makeBackup(dir, PASS, null);
    const refused = (what: string, pass: string, why: RegExp) =>
      assert.throws(
        () => openBackup(what, pass),
        (e: Error) => e instanceof BackupError && why.test(e.message),
      );
    refused(text, `${PASS}.`, /passphrase, or the file was changed/);
    const f = JSON.parse(text) as { version: number; kdf: { N: number }; ciphertext: string };
    const flipped = `${f.ciphertext[0] === "A" ? "B" : "A"}${f.ciphertext.slice(1)}`;
    refused(JSON.stringify({ ...f, ciphertext: flipped }), PASS, /or the file was changed/);
    refused(JSON.stringify({ ...f, version: 2 }), PASS, /newer batolin/);
    // Refused before scrypt runs: a file cannot ask for any amount of memory.
    refused(JSON.stringify({ ...f, kdf: { ...f.kdf, N: 2 ** 40 } }), PASS, /not a backup/);
    for (const other of ["", "{}", "[]", "null", "not json"]) refused(other, PASS, /not a backup/);
  });

  // Fails if a backup that does not say where the hub listened fails later, as a fault inside.
  it("refuses one that holds no address, or not one", async (t) => {
    const { dir } = await rig(t);
    const hubFile = join(dir, "hub.json");
    const was = JSON.parse(readFileSync(hubFile, "utf8")) as Record<string, unknown>;
    const text = makeBackup(dir, PASS, null);
    for (const listen of [undefined, null, {}, { address: 7 }, { address: "nowhere" }]) {
      const changed = resealed(text, (c) => ({ ...c, hub: { ...was, listen } }));
      assert.throws(
        () => openBackup(changed, PASS),
        (e: Error) => e instanceof BackupError && /where the hub listened/.test(e.message),
        JSON.stringify(listen),
      );
    }
    openBackup(
      resealed(text, (c) => c),
      PASS,
    );
  });

  it("takes the passphrase batolin made however it is typed", async (t) => {
    const { dir } = await rig(t);
    const made = newBackupPassphrase();
    assert.match(made, /^([0-9A-HJKMNP-TV-Z]{5}-){5}[0-9A-HJKMNP-TV-Z]$/);
    assert.notEqual(made, newBackupPassphrase());
    const text = makeBackup(dir, made, null);
    const typed = made.toLowerCase().replaceAll("-", " ").replaceAll("0", "o").replaceAll("1", "l");
    assert.equal(openBackup(text, typed).hub.network_id, NETWORK);
  });

  it("asks more of a passphrase of one's own than a confirm key does", () => {
    assert.match(ownPassphraseProblem("x".repeat(19))?.message ?? "", /at least 20/);
    assert.equal(ownPassphraseProblem("x".repeat(20)), null);
    assert.match(ownPassphraseProblem("x".repeat(100_000))?.message ?? "", /at most/);
  });

  it("is not made of a hub that is being handed over, or was", async (t) => {
    const { dir } = await rig(t);
    const columns = onControl(dir, (db) =>
      db.prepare("PRAGMA table_info(lan_handovers)").all(),
    ) as {
      name: string;
      type: string;
    }[];
    const put = (state: string) =>
      onControl(dir, (db) => {
        db.exec("PRAGMA foreign_keys = OFF; DELETE FROM lan_handovers");
        db.prepare(
          `INSERT INTO lan_handovers (${columns.map((c) => c.name).join(",")})
           VALUES (${columns.map(() => "?").join(",")})`,
        ).run(...columns.map((c) => (c.name === "state" ? state : c.type === "INTEGER" ? 1 : "x")));
      });
    put("moving");
    assert.throws(() => makeBackup(dir, PASS, null), /being handed over/);
    put("moved");
    assert.throws(() => makeBackup(dir, PASS, null), /computer that has it now/);
  });

  it("is not made where there is no hub", async (t) => {
    const { dir } = await rig(t);
    assert.throws(() => makeBackup(join(dir, "none"), PASS, null), /no hub on this computer/);
  });
});
