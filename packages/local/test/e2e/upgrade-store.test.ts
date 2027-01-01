// The migrations not yet applied run in one transaction (sqlite.ts runSteps, #607): the same
// store as one by one, for a new one and for those of the releases, and nothing in between.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { LAN_CHAIN } from "../../src/hub/lan/accounts.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { CONTROL_MIGRATIONS, RELAY_MIGRATIONS } from "../../src/hub/storage.ts";
import { MIGRATIONS } from "../../src/local/store/schema.ts";
import { Store } from "../../src/local/store/store.ts";
import { migrate } from "../../src/sqlite.ts";
import { ulid } from "../../src/ulid.ts";
import { removeTree } from "../helpers.ts";
import { LATEST, released, withoutTag } from "./release.ts";

const RELEASES = [
  "v0.2.0",
  "v0.2.1",
  "v0.2.2",
  "v0.2.3",
  "v0.2.4",
  "v0.3.0",
  "v0.4.0",
  "v0.4.1",
  "v0.4.2",
  "v0.5.0",
  "v0.5.1",
  "v0.6.0",
  "v0.6.1",
  "v0.7.0",
  "v0.7.1",
  "v0.7.2",
  "v0.7.3",
];
const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}.ts`, import.meta.url));

function directory(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-up-")));
  t.after(() => removeTree(dir));
  return dir;
}

function raw<T>(path: string, look: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return look(db);
  } finally {
    db.close();
  }
}

const versionOf = (db: DatabaseSync) =>
  (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

/** What a database is: its version, everything in its schema, every row of every table. */
function contents(path: string) {
  return raw(path, (db) => {
    const schema = db
      .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
      .all() as { type: string; name: string; sql: string | null }[];
    const rows: Record<string, string[]> = {};
    for (const { type, name } of schema) {
      if (type !== "table") continue;
      // Its one row has a salt of its own in every store (start-values.ts).
      const all = name === "start_values" ? [] : db.prepare(`SELECT * FROM "${name}"`).all();
      rows[name] = all.map((r) => JSON.stringify(r)).sort();
    }
    return { version: versionOf(db), schema: schema.map((s) => ({ ...s })), rows };
  });
}

/** Migrates as every release up to 0.2.3 did: each step and its count committed by itself. */
function oneByOne(path: string, steps: readonly string[]): void {
  raw(path, (db) => {
    db.exec("PRAGMA foreign_keys = ON");
    for (let v = versionOf(db); v < steps.length; v++) {
      db.exec(`BEGIN IMMEDIATE; ${steps[v]}; PRAGMA user_version = ${v + 1}; COMMIT`);
    }
  });
}

const DEVICE = "A".repeat(43);

/**
 * A store made and used by the release `tag`: two seats, their credentials, messages, events; and
 * two of the hub's notices, of which the first was said.
 */
async function storeOf(tag: string, dir: string): Promise<string> {
  const old = (await import(`${released(dir, tag)}local/store/store.ts`)) as {
    Store: typeof Store;
  };
  const path = join(dir, "local.db");
  const store = old.Store.open(path);
  for (const seat of ["orch", "dev"]) {
    store.identities.issueCredential("seat", "ops", seat);
    store.identities.newInstance(
      "ops",
      seat,
      "operator",
      { inject: ["next"], take: ["turn"], confirms: true } as never,
      { host: "claude-code", sessionId: `s-${seat}`, hostPid: null, hostStart: null },
    );
  }
  for (const body of ["first", "second", "third"]) {
    store.accept(
      {
        ...{ id: ulid(), line: "ops", ts: new Date().toISOString(), subject: "seat.dev" },
        ...{ from: { kind: "seat", name: "orch", instance: "1.1" }, origin: "session" },
        ...{ deliver: "turn", reply_to: null, refs: [], sig: null, body },
      } as Parameters<Store["accept"]>[0],
      [
        {
          seat: "dev",
          sender: "seat:orch",
          bytes: body.length,
          ceiling: "turn",
        },
      ],
    );
  }
  store.close();
  raw(path, (db) => {
    const now = Date.now();
    const add = db.prepare(
      `INSERT INTO cloud_notices (device_id, seq, event, at, received_at, shown_at)
       VALUES (?, ?, 'passkey.added', 1, ?, ?)`,
    );
    add.run(DEVICE, 1, now, now);
    add.run(DEVICE, 2, now, null);
  });
  return path;
}

/** Opens the store at `path` in a process killed inside the migration to `version`. */
async function killedAt(path: string, version: number): Promise<void> {
  const child = spawn(process.execPath, [fixture("migrate-crash"), path, String(version)], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const signal = await new Promise((r) => child.on("exit", (_code, s) => r(s)));
  assert.equal(signal, "SIGKILL", `killed at ${version}`);
}

/** Every step of a store at version `from`. */
const stepsFrom = (from: number) =>
  Array.from({ length: MIGRATIONS.length - from }, (_, i) => from + i + 1);

/** Kills it at each of `versions`, each on a copy: it is as it was, and opens after. */
async function killedAtEach(path: string, dir: string, versions: number[]): Promise<void> {
  const before = contents(path);
  await Promise.all(
    [0, 1, 2, 3].map(async () => {
      for (let v = versions.shift(); v !== undefined; v = versions.shift()) {
        const copy = join(dir, `killed-${v}.db`);
        copyFileSync(path, copy);
        await killedAt(copy, v);
        assert.deepEqual(contents(copy), before, `killed at ${v}`);
        Store.open(copy).close();
        assert.equal(raw(copy, versionOf), MIGRATIONS.length);
      }
    }),
  );
}

describe("migrations in one transaction", () => {
  // Fails if a new store, or a new hub's, is not what the steps make one by one: a table, an
  // index, a trigger or a count that differs.
  it("a new store and a new hub's are what the steps make one by one", (t) => {
    const dir = directory(t);
    const each = join(dir, "each");
    const once = join(dir, "once");
    for (const d of [each, once]) mkdirSync(d, { mode: 0o700 });
    Store.open(join(once, "local.db")).close();
    oneByOne(join(each, "local.db"), MIGRATIONS);
    // And the one thing said of a new store: that a session's name makes no seat there (4.2).
    const [made, steps] = [once, each].map((d) => contents(join(d, "local.db")));
    assert.deepEqual(made?.rows["local_settings"], ['{"key":"names","value":"{\\"off\\":true}"}']);
    assert.deepEqual({ ...made, rows: { ...made?.rows, local_settings: [] } }, steps);

    const hub = openLanStores(once);
    hub.control.close();
    hub.relay.close();
    oneByOne(join(each, "relay.db"), RELAY_MIGRATIONS);
    oneByOne(join(each, "control.db"), CONTROL_MIGRATIONS);
    raw(join(each, "control.db"), (db) => {
      db.exec("PRAGMA foreign_keys = ON");
      for (const [i, step] of LAN_CHAIN.steps.entries()) {
        db.exec(`BEGIN IMMEDIATE; ${step}; COMMIT`);
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(
          LAN_CHAIN.key,
          String(i + 1),
        );
      }
    });
    for (const file of ["relay.db", "control.db"]) {
      const [a, b] = [contents(join(once, file)), contents(join(each, file))];
      // When it was made is the one thing that differs.
      for (const c of [a, b]) {
        const meta = c.rows["meta"] ?? [];
        assert.equal(meta.filter((r) => r.includes('"created"')).length, 1);
        c.rows["meta"] = meta.filter((r) => !r.includes('"created"'));
      }
      assert.deepEqual(a, b, file);
    }
  });

  // Fails if each step is committed, and so waits for the disk, by itself again.
  it("a new store is one commit", (t) => {
    const path = join(directory(t), "local.db");
    const real = DatabaseSync.prototype.exec;
    let commits = 0;
    t.after(() => {
      DatabaseSync.prototype.exec = real;
    });
    DatabaseSync.prototype.exec = function (sql) {
      if (sql === "COMMIT") commits++;
      real.call(this, sql);
    };
    Store.open(path).close();
    assert.equal(commits, 1);
  });

  // Fails if a step holds what does nothing, or fails, in a transaction: all run in one.
  it("no step holds a PRAGMA, a VACUUM or a transaction of its own", () => {
    const chains = {
      local: MIGRATIONS,
      core: CONTROL_MIGRATIONS,
      lan: LAN_CHAIN.steps,
      relay: RELAY_MIGRATIONS,
    };
    const found = (sql: string) =>
      sql
        .replace(/--.*$/gm, "")
        .replace(/'[^']*'/g, "''")
        // A trigger's body is between BEGIN and END: no transaction.
        .replace(/\bCREATE\s+(TEMP\s+)?TRIGGER\b[\s\S]*?\bEND\b/gi, "")
        .match(
          /\b(PRAGMA|VACUUM|BEGIN|COMMIT|END\s+TRANSACTION|ROLLBACK|SAVEPOINT|ATTACH)\b/i,
        )?.[0];
    assert.equal(found("DROP TABLE a; -- PRAGMA\n vacuum;"), "vacuum", "it finds one");
    for (const [name, steps] of Object.entries(chains)) {
      for (const [i, sql] of steps.entries())
        assert.equal(found(sql), undefined, `${name} ${i + 1}`);
    }
  });

  // Fails if the disk filling up in the middle, for which SQLite ends the transaction itself, is
  // reported as a failed ROLLBACK, or leaves some of the steps done.
  it("the disk full in the middle: said, and the store as it was", (t) => {
    const path = join(directory(t), "local.db");
    raw(path, (db) => {
      db.exec("PRAGMA journal_mode = WAL");
      const steps = [
        "CREATE TABLE a (x TEXT)",
        "CREATE TABLE b (x TEXT); INSERT INTO b VALUES (hex(randomblob(100000)))",
      ];
      db.exec("PRAGMA max_page_count = 5");
      assert.throws(
        () => migrate(db, path, steps),
        (err: Error) => /^migrating .* to version 2 failed: .*full/.test(err.message),
      );
      assert.equal(db.isTransaction, false);
    });
    assert.deepEqual(contents(path), { version: 0, schema: [], rows: {} });
  });

  // Fails if a process killed in the middle leaves a new store with some of the steps.
  it("killed at any step of a new store: nothing of it, and made at the next start", {
    timeout: 120_000,
  }, async (t) => {
    const dir = directory(t);
    const path = join(dir, "empty.db");
    raw(path, (db) => db.exec("PRAGMA journal_mode = WAL"));
    await killedAtEach(path, dir, stepsFrom(0));
  });

  // Fails if a second process opening the store while the first migrates it runs the steps
  // again (it read the version before it waited for the lock), or is refused.
  it("two processes at once: the steps run once", async (t) => {
    const path = join(directory(t), "local.db");
    const child = spawn(process.execPath, [fixture("migrate-slow"), path, "700"], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let said = "";
    const exited = new Promise((r) => child.on("exit", r));
    await new Promise<void>((resolve) => {
      child.stdout.on("data", (d: Buffer) => {
        said += d;
        resolve();
      });
      child.on("exit", () => resolve());
    });
    assert.equal(said, "in\n", "it is in the middle of the migrations");
    Store.open(path).close();
    assert.equal(await exited, 0);
    assert.equal(said, "in\ndone\n");
    assert.equal(raw(path, versionOf), MIGRATIONS.length);
  });

  for (const tag of RELEASES) {
    // Fails if the store of a release comes out of the upgrade other than by the steps one by
    // one, or a process killed in the middle of it leaves anything but the release's store; or if a
    // notice that was said is said again, or one that was not never is.
    it(`the store of ${tag}: the same as one by one, and whole when killed in the middle`, {
      skip: withoutTag(tag),
      timeout: 120_000,
    }, async (t) => {
      const dir = directory(t);
      const path = await storeOf(tag, dir);
      const before = contents(path);
      const steps = stepsFrom(before.version);
      // The last release may have every step there is, and so may one before it whose store is the
      // same: nothing to be killed in, all else the same. Any other has steps to go through.
      const last = (await import(`${released(directory(t), LATEST)}local/store/schema.ts`)) as {
        MIGRATIONS: readonly string[];
      };
      if (before.version < last.MIGRATIONS.length) assert.ok(steps.length > 0);
      assert.equal(before.rows["messages"]?.length, 3);
      assert.equal(before.rows["deliveries"]?.length, 3);
      // The oldest at each step, which are the later ones' too; those at their first and last.
      // One, from the release before: at once, it would be two processes at one copy.
      const ends = steps.length === 0 ? [] : [...new Set([steps[0] as number, MIGRATIONS.length])];
      await killedAtEach(path, dir, tag === RELEASES[0] ? steps : ends);

      const each = join(dir, "each.db");
      copyFileSync(path, each);
      oneByOne(each, MIGRATIONS);
      Store.open(path).close();
      const after = contents(path);
      assert.deepEqual(after, contents(each));
      for (const table of ["messages", "deliveries", "seats", "instances", "credentials"]) {
        assert.equal(after.rows[table]?.length, before.rows[table]?.length, table);
      }
      const now = Store.open(path);
      const { cloudNotices } = now;
      assert.deepEqual(
        cloudNotices.all(DEVICE).map((n) => [n.seq, n.shown_at !== null]),
        [
          [2, false],
          [1, true],
        ],
      );
      assert.deepEqual(
        cloudNotices.unshown(DEVICE).map((n) => n.seq),
        [2],
      );
      now.close();
    });
  }
});
