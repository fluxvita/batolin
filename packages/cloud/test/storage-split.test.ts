// control.db's two migration chains (decision 0028): the core's, counted in user_version, and the
// public deployment's web chain after it, counted in meta's web_schema; a database of the single
// chain before the split converted once, copied first, nothing of it lost; who users are in the
// rules (user_ids) kept with their logins.

import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import {
  collaboratorsOf,
  stableIdOf,
  userOfStableId,
} from "@fluxvita/batolin/src/hub/control/collaborators.ts";
import { openDatabase, StoreError } from "@fluxvita/batolin/src/sqlite.ts";
import {
  backupHooks,
  CONTROL_MIGRATIONS,
  conversionHooks,
  convertLegacy,
  LEGACY_CONTROL_MIGRATIONS,
  openControl,
  WEB_CONTROL_MIGRATIONS,
} from "../src/storage.ts";
import { Accounts } from "../src/web/accounts.ts";

function dir(t: TestContext): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "bl-split-")));
  chmodSync(d, 0o700);
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

const version = (db: DatabaseSync) =>
  Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
const meta = (db: DatabaseSync, key: string) =>
  (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)
    ?.value;
const tables = (db: DatabaseSync) =>
  (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
      name: string;
    }[]
  )
    .map((r) => r.name)
    .filter((n) => n !== "sqlite_sequence");
/** Every row of every table, sorted: what a database holds. */
const contents = (db: DatabaseSync, only?: readonly string[]) =>
  Object.fromEntries(
    (only ?? tables(db)).map((n) => [
      n,
      (db.prepare(`SELECT * FROM ${n}`).all() as Record<string, unknown>[])
        .map((r) =>
          JSON.stringify(r, (_k, v) =>
            v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v,
          ),
        )
        .sort(),
    ]),
  );

const WEB_TABLES = [
  "login_flows",
  "passkey_resets",
  "passkeys",
  "provider_ids",
  "user_identities",
  "web_sessions",
  "webauthn_challenges",
];

/** A database of the single chain up to `steps`, with what each step's tables can hold. */
function legacy(path: string, steps: number): DatabaseSync {
  const db = openDatabase(path, { migrations: LEGACY_CONTROL_MIGRATIONS.slice(0, steps) });
  db.exec(`
    INSERT INTO users (id, created) VALUES ('alice', '2026-01-01T00:00:00Z'), ('bob', '2026-01-02T00:00:00Z');
    INSERT INTO devices (id, user, name, created) VALUES ('d1', 'alice', 'box', '2026-01-01T00:00:00Z');
    INSERT INTO lines (name, owner, version, created) VALUES ('team', 'alice', 1, '2026-01-01T00:00:00Z');
    INSERT INTO user_identities (user_id, issuer, subject, provider, display_name, email, email_verified, orgs, last_login)
      VALUES ('alice', 'https://idp.example.com', 'a-1', 'corp', 'Alice', 'a@example.com', 1, '[]', 1),
             ('bob', 'https://idp.example.com', 'b-2', 'corp', 'Bob', NULL, 0, '[]', 2);
    INSERT INTO web_sessions (id_hash, user_id, created, expires) VALUES ('s1', 'alice', 1, 2);
  `);
  if (steps >= 4) {
    db.exec(`
      INSERT INTO passkeys (credential_id, user_id, public_key, alg, sign_count, aaguid, backup_eligible, backup_state, transports, created)
        VALUES ('c1', 'alice', x'0102', -7, 0, 'aa', 0, 0, '[]', 1);
      INSERT INTO user_notices (user_id, event, at) VALUES ('alice', '{"event":"passkey.added"}', 1);
    `);
  }
  if (steps >= 13) {
    db.exec(
      "INSERT INTO collaborators (line, user_id, prefix, added) VALUES ('team', 'bob', 'bobs', 'x')",
    );
  }
  return db;
}

describe("two migration chains", () => {
  // Fails if a new database does not get both chains to their ends, the mark, and user_ids; or a
  // database opened with the core chain alone (a LAN hub's) gets any of the web's tables.
  it("a new database: the core chain, then the web chain", (t) => {
    const d = dir(t);
    const db = openControl(join(d, "control.db"));
    t.after(() => db.isOpen && db.close());
    assert.equal(version(db), CONTROL_MIGRATIONS.length);
    assert.equal(meta(db, "web_schema"), String(WEB_CONTROL_MIGRATIONS.length));
    assert.equal(meta(db, "chains"), "2");
    for (const n of [...WEB_TABLES, "user_ids", "user_notices", "collaborators"]) {
      assert.ok(tables(db).includes(n), n);
    }
    const core = openDatabase(join(d, "core.db"), { migrations: CONTROL_MIGRATIONS });
    t.after(() => core.close());
    assert.deepEqual(
      tables(core).filter((n) => WEB_TABLES.includes(n)),
      [],
      "no web table",
    );
    assert.ok(tables(core).includes("user_ids"));
  });

  // Fails if converting a database of the single chain loses or changes any row of any table,
  // leaves it at other versions, does not fill user_ids from its logins (collaborators named
  // as before), leaves no copy, or converts it again at the next open.
  for (const steps of [3, 5, LEGACY_CONTROL_MIGRATIONS.length]) {
    it(`a single-chain database at step ${steps}: converted, nothing lost`, (t) => {
      const d = dir(t);
      const path = join(d, "control.db");
      const old = legacy(path, steps);
      const before = contents(old);
      const collaborators = steps >= 13 ? collaboratorsBefore(old) : [];
      old.close();
      // What converting is: the single chain completed, nothing else changed. A copy taken that
      // way is the reference (its added columns and their values included).
      copyFileSync(path, join(d, "reference.db"));
      const ref = openDatabase(join(d, "reference.db"), { migrations: LEGACY_CONTROL_MIGRATIONS });
      const completed = contents(ref);
      ref.close();
      const db = openControl(path);
      t.after(() => db.isOpen && db.close());
      assert.equal(version(db), CONTROL_MIGRATIONS.length);
      assert.equal(meta(db, "web_schema"), String(WEB_CONTROL_MIGRATIONS.length));
      const after = contents(db, Object.keys(completed));
      after["meta"] = (after["meta"] ?? []).filter((r) => !/"key":"(chains|web_schema)"/.test(r));
      // RULES_VERSION gives each line a random rules_version: random in the reference too. A
      // column the core chain added after the split (DEVICE_LAST_SEEN, LINE_DESCRIPTIONS) is not in
      // the reference: its initial value (null) taken out.
      const unversioned = (c: Record<string, string[]>) => ({
        ...c,
        lines: (c["lines"] ?? []).map((r) =>
          r
            .replace(/"rules_version":"[^"]*"/, '"rules_version":"*"')
            .replace(',"title":null,"about":null,"described_by":null,"described_at":null', ""),
        ),
        devices: (c["devices"] ?? []).map((r) => r.replace(/,"last_seen":null/, "")),
      });
      assert.deepEqual(
        unversioned(after),
        unversioned(completed),
        "every row as the completed single chain has it",
      );
      assert.deepEqual(
        contents(db, ["user_ids"])["user_ids"]?.map((r) => JSON.parse(r)),
        [
          { user_id: "alice", stable: "corp:a-1", name: "Alice" },
          { user_id: "bob", stable: "corp:b-2", name: "Bob" },
        ],
      );
      if (steps >= 13) assert.deepEqual(collaboratorsOf(db, "team"), collaborators);
      const copies = readdirSync(d).filter((f) => f.startsWith("control.db.bak-"));
      assert.equal(copies.length, 1);
      assert.equal(statSync(join(d, copies[0] as string)).mode & 0o777, 0o600);
      const copy = openDatabase(join(d, copies[0] as string), {
        migrations: LEGACY_CONTROL_MIGRATIONS.slice(0, steps),
      });
      assert.deepEqual(contents(copy), before, "the copy is the database before");
      copy.close();
      db.close();
      const again = openControl(path);
      assert.equal(readdirSync(d).filter((f) => f.startsWith("control.db.bak-")).length, 1, "once");
      again.close();
    });
  }

  // Fails if a conversion that fails part way leaves the database changed (another version, the
  // mark, user_ids), or the next open cannot do it.
  it("a conversion failing part way: as it was; the next open converts", (t) => {
    const d = dir(t);
    const path = join(d, "control.db");
    // Part way into its single chain: completing it changes tables, which must not stay.
    const old = legacy(path, 5);
    const before = contents(old);
    old.close();
    conversionHooks.mid = () => {
      throw new Error("the disk is full");
    };
    try {
      assert.throws(
        () => openControl(path),
        (e: unknown) => e instanceof StoreError && /it is as it was/.test(e.message),
      );
    } finally {
      conversionHooks.mid = () => {};
    }
    const look = openDatabase(path, { migrations: LEGACY_CONTROL_MIGRATIONS.slice(0, 5) });
    assert.equal(version(look), 5);
    assert.equal(meta(look, "chains"), undefined);
    assert.deepEqual(contents(look), before);
    look.close();
    const db = openControl(path);
    assert.equal(version(db), CONTROL_MIGRATIONS.length);
    db.close();
    assert.ok(existsSync(path));
  });
});

/** The collaborators as the single chain named them (user_identities), before converting. */
function collaboratorsBefore(db: DatabaseSync) {
  return (
    db
      .prepare(
        `SELECT c.user_id, c.prefix, i.provider, i.subject, i.display_name FROM collaborators c
         JOIN user_identities i ON i.user_id = c.user_id WHERE c.line = 'team' ORDER BY c.added, c.rowid`,
      )
      .all() as {
      user_id: string;
      prefix: string;
      provider: string;
      subject: string;
      display_name: string | null;
    }[]
  ).map((r) => ({
    userId: r.user_id,
    user: `${r.provider}:${r.subject}`,
    name: r.display_name,
    prefix: r.prefix,
  }));
}

describe("user_ids with the logins", () => {
  const identity = (o: Partial<{ subject: string; displayName: string | null }> = {}) => ({
    issuer: "https://idp.example.com",
    subject: o.subject ?? "a-1",
    provider: "corp",
    displayName: o.displayName === undefined ? "Alice" : o.displayName,
    email: null,
    emailVerified: false,
    orgs: [],
  });

  // Fails if a login does not record who the user is in the rules, or a changed display name
  // changes one table and not the other.
  it("a login writes both, the same name; a new name changes both", (t) => {
    const db = openControl(join(dir(t), "control.db"));
    t.after(() => db.isOpen && db.close());
    const accounts = new Accounts(db);
    const user = accounts.login(identity());
    assert.equal(stableIdOf(db, user), "corp:a-1");
    assert.deepEqual(userOfStableId(db, "corp:a-1"), { userId: user, name: "Alice" });
    accounts.login(identity({ displayName: "Alice B." }));
    assert.equal(accounts.account(user)?.displayName, "Alice B.");
    assert.equal(userOfStableId(db, "corp:a-1")?.name, "Alice B.");
  });

  // Fails if a second user is written for an identifier another user has (two users for one
  // identifier in the rules), or the refused login leaves anything behind.
  it("an identifier already another user's: refused, nothing written", (t) => {
    const db = openControl(join(dir(t), "control.db"));
    t.after(() => db.isOpen && db.close());
    db.exec(`INSERT INTO users (id, created) VALUES ('old', 'x');
             INSERT INTO user_ids (user_id, stable, name) VALUES ('old', 'corp:a-1', 'Old')`);
    const users = () => (db.prepare("SELECT count(*) AS n FROM users").get() as { n: number }).n;
    const n = users();
    assert.throws(() => new Accounts(db).login(identity()), /already names another user/);
    assert.equal(users(), n, "no user made");
    assert.deepEqual(userOfStableId(db, "corp:a-1"), { userId: "old", name: "Old" });
  });
});

/** A database's schema, as compared: its objects (SQL with white space folded), each table's columns. */
function schema(db: DatabaseSync) {
  const objects = (
    db
      .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
      .all() as { type: string; name: string; tbl_name: string; sql: string | null }[]
  )
    .map((o) => `${o.type} ${o.name} ${o.tbl_name} ${(o.sql ?? "").replace(/\s+/g, " ").trim()}`)
    .sort();
  const columns = Object.fromEntries(
    tables(db).map((n) => [n, db.prepare(`PRAGMA table_info(${n})`).all()]),
  );
  return { objects, columns };
}

describe("converting: the schema, and what can go wrong", () => {
  // Fails if the conversion leaves a database at other counts than the chains had at the split:
  // the core chain's 11 steps (up to COLLABORATORS) and the web chain's 4 (up to PROVIDER_IDS).
  // Written down as numbers: they are taken from the chains' order, which a reordering changes.
  it("converted, it is at core 11 and web 4", (t) => {
    const path = join(dir(t), "control.db");
    const db = legacy(path, LEGACY_CONTROL_MIGRATIONS.length);
    t.after(() => db.isOpen && db.close());
    convertLegacy(db, path);
    assert.equal(version(db), 11);
    assert.equal(meta(db, "web_schema"), "4");
  });

  // Fails if a converted database's schema (tables, columns, indexes, their SQL) differs in
  // anything from a new database's, at any step of the single chain it is converted from.
  it("the same schema as a new database, from every step 3 to 14", (t) => {
    const d = dir(t);
    const fresh = openControl(join(d, "fresh.db"));
    const expected = schema(fresh);
    fresh.close();
    for (let steps = 3; steps <= LEGACY_CONTROL_MIGRATIONS.length; steps++) {
      const path = join(d, `legacy-${steps}.db`);
      legacy(path, steps).close();
      const db = openControl(path);
      assert.deepEqual(schema(db), expected, `from step ${steps}`);
      db.close();
    }
  });

  // Fails if two identities giving one identifier (a provider whose issuer changed before provider
  // ids were recorded) are converted (user_ids could not hold them: the cloud would not start, and
  // an earlier batolin could not open it either), or the refusal does not name them, or the
  // database is changed.
  it("two identities, one identifier: refused, as it was", (t) => {
    const d = dir(t);
    const path = join(d, "control.db");
    const old = legacy(path, LEGACY_CONTROL_MIGRATIONS.length);
    old.exec(`INSERT INTO users (id, created) VALUES ('alice2', 'x');
      INSERT INTO user_identities (user_id, issuer, subject, provider, display_name, email, email_verified, orgs, last_login)
        VALUES ('alice2', 'https://old-idp.example.com', 'a-1', 'corp', 'Alice', NULL, 0, '[]', 3)`);
    const before = contents(old);
    old.close();
    assert.throws(
      () => openControl(path),
      (e: unknown) =>
        e instanceof StoreError &&
        /corp:a-1: users/.test(e.message) &&
        /alice \(https:\/\/idp\.example\.com\)/.test(e.message) &&
        /alice2 \(https:\/\/old-idp\.example\.com\)/.test(e.message),
    );
    const look = openDatabase(path, { migrations: LEGACY_CONTROL_MIGRATIONS });
    assert.deepEqual(contents(look), before);
    look.close();
  });

  // Fails if a copy interrupted before it is whole leaves a file named as a copy (an empty or
  // partial database a person would take for the copy), or leaves its temporary file.
  it("a copy interrupted: no .bak- file, no temporary one; the next open converts", (t) => {
    const d = dir(t);
    const path = join(d, "control.db");
    legacy(path, 5).close();
    // What a process killed just before the rename leaves: only a temporary name (no catch runs
    // then), never a file named as a copy.
    let seen: string[] = [];
    backupHooks.beforeRename = () => {
      seen = readdirSync(d).filter((f) => f.includes(".bak-"));
      throw new Error("killed");
    };
    try {
      assert.throws(() => openControl(path), /killed/);
    } finally {
      backupHooks.beforeRename = () => {};
    }
    assert.equal(seen.length, 1);
    assert.match(seen[0] as string, /\.tmp$/, "under its temporary name until whole");
    assert.deepEqual(
      readdirSync(d).filter((f) => f.includes(".bak-")),
      [],
    );
    const db = openControl(path);
    assert.equal(version(db), CONTROL_MIGRATIONS.length);
    db.close();
    assert.equal(readdirSync(d).filter((f) => f.includes(".bak-")).length, 1);
  });

  // Fails if a second process opening the database while the first converts it (the cloud
  // starting while an operator runs reset-passkeys) fails, or both convert, or two copies stay.
  it("two openers at once: one converts, both open", (t) => {
    const d = dir(t);
    const path = join(d, "control.db");
    legacy(path, LEGACY_CONTROL_MIGRATIONS.length).close();
    let other: DatabaseSync | null = null;
    // While the first is making its copy (no lock held), the second opens and converts.
    backupHooks.beforeRename = () => {
      backupHooks.beforeRename = () => {};
      other = openControl(path);
    };
    let first: DatabaseSync;
    try {
      first = openControl(path);
    } finally {
      backupHooks.beforeRename = () => {};
    }
    t.after(() => {
      if (first.isOpen) first.close();
      if (other?.isOpen) other.close();
    });
    assert.ok(other !== null, "the second opened");
    assert.equal(version(first), CONTROL_MIGRATIONS.length);
    assert.equal(meta(first, "web_schema"), String(WEB_CONTROL_MIGRATIONS.length));
    assert.equal(readdirSync(d).filter((f) => f.includes(".bak-")).length, 1, "one copy kept");
  });
});
