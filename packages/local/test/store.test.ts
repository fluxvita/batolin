import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CLOUD_LINES_PARTIES_INDEX,
  DELIVERY_QUEUED_AT_INDEX,
  EVENTS_FILE_AND_OPTIONAL_LINE_INDEX,
  INSTANCE_HOLDER_INDEX,
  MIGRATIONS,
  TURN_STARTED_BACKFILL_INDEX,
} from "../src/local/store/schema.ts";
import {
  DEDUP_RETENTION_MS,
  EVENT_RETENTION_MS,
  Store,
  type StoredMessage,
  StoreError,
  storeFaults,
} from "../src/local/store/store.ts";
import { ulid } from "../src/ulid.ts";
import { alive, assertNotRoot, LOCAL_MAIN, removeTree, Sandbox } from "./helpers.ts";

assertNotRoot();

const FAULT = fileURLToPath(new URL("./fixtures/store-fault.ts", import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
function scratch(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-s-")));
  t.after(() => removeTree(dir));
  return dir;
}

/** A store at a fresh path with a settable clock. */
function fresh(t: TestContext, start = Date.parse("2026-12-02T00:00:00.000Z")) {
  const path = join(scratch(t), "local.db");
  let now = start;
  const store = Store.open(path, { now: () => now });
  t.after(() => store.close());
  const advance = (ms: number): void => {
    now += ms;
  };
  return { path, store, advance, now: () => now };
}

function message(over: Partial<StoredMessage> = {}): StoredMessage {
  return {
    id: ulid(),
    line: "default",
    ts: "2026-12-02T00:00:00.000Z",
    subject: "seat.dev",
    from: { kind: "seat", name: "orch", instance: "1.7" },
    origin: "session",
    deliver: "now",
    reply_to: null,
    refs: [],
    sig: null,
    body: "hello",
    ...over,
  };
}

function refused(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (err: unknown) => err instanceof StoreError && pattern.test(err.message));
}

describe("store: opening", () => {
  // Fails if the durability settings are not in effect on the connection, or the schema is
  // not at the latest version.
  it("creates the store with WAL, synchronous FULL and (macOS) fullfsync", (t) => {
    const { path, store } = fresh(t);
    const macos = process.platform === "darwin";
    assert.deepEqual(store.settings(), {
      journal_mode: "wal",
      synchronous: 2,
      foreign_keys: 1,
      fullfsync: macos ? 1 : 0,
      checkpoint_fullfsync: macos ? 1 : 0,
      user_version: MIGRATIONS.length,
    });
    assert.ok(readdirSync(join(path, "..")).includes("local.db"));
  });

  // Fails if reopening re-runs migrations (losing data) or opening a newer store is allowed.
  it("keeps data across reopening and refuses a store from a newer version", (t) => {
    const { path, store } = fresh(t);
    const m = message();
    store.accept(m);
    store.close();
    const again = Store.open(path);
    assert.deepEqual(again.getMessage(m.id), m);
    again.close();
    const raw = new DatabaseSync(path);
    raw.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    raw.close();
    refused(() => Store.open(path), /schema version \d+, newer than this batolin knows/);
  });

  // Fails if the migration that adds `file` and makes `line` optional on run log events loses
  // the events already recorded, or still requires a line (4.14).
  it("migrates the run log: old events kept, file added, line optional", (t) => {
    const path = join(scratch(t), "local.db");
    const raw = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, EVENTS_FILE_AND_OPTIONAL_LINE_INDEX)) raw.exec(m);
    raw.exec(`PRAGMA user_version = ${EVENTS_FILE_AND_OPTIONAL_LINE_INDEX}`);
    raw
      .prepare("INSERT INTO events (ts, type, line, seat, reason) VALUES (?, ?, ?, ?, ?)")
      .run("2026-12-01T00:00:00.000Z", "state", "default", "dev", "idle");
    raw.close();
    chmodSync(path, 0o600);
    const store = Store.open(path);
    t.after(() => store.close());
    store.appendEvent({
      ts: "2026-12-02T00:00:00.000Z",
      type: "files",
      reason: "adopted",
      file: "config.json",
    });
    assert.deepEqual(store.events(), [
      {
        ts: "2026-12-01T00:00:00.000Z",
        type: "state",
        line: "default",
        seat: "dev",
        reason: "idle",
      },
      { ts: "2026-12-02T00:00:00.000Z", type: "files", reason: "adopted", file: "config.json" },
    ]);
  });

  // Fails if a cloud line cached before whose it is was kept (CLOUD_LINES_PARTIES) loses its
  // snapshot, or does not read as no view, no owner and no collaborators (the old path), or the
  // cache's owner gets a user.
  it("migrates the cloud lines: no view, owner or collaborators", (t) => {
    const path = join(scratch(t), "local.db");
    const raw = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, CLOUD_LINES_PARTIES_INDEX)) raw.exec(m);
    raw.exec(`PRAGMA user_version = ${CLOUD_LINES_PARTIES_INDEX}`);
    raw.exec(
      `INSERT INTO cloud_cache_owner (id, origin, device_id) VALUES (1, 'https://a.example', 'd1');
       INSERT INTO cloud_lines (line, version, retention_days, names, subscriptions, pulled_at)
       VALUES ('ops', '3', 14, '[{"kind":"seat","name":"w","device":"d1","holder":1}]', '[]', 5);`,
    );
    raw.close();
    const store = Store.open(path);
    t.after(() => store.close());
    const ops = store.cloudLines.get("ops");
    assert.deepEqual([ops?.version, ops?.names.length, ops?.pulledAt], [3, 1, 5]);
    assert.deepEqual([ops?.view, ops?.owner, ops?.collaborators], [null, null, []]);
    assert.equal(store.cloudLines.selfUser(), null);
  });

  // Fails if an instance made before its holder was kept (INSTANCE_HOLDER) is not named with
  // holder 1, as it was then.
  it("migrates the holder: earlier instances are 1.n", (t) => {
    const path = join(scratch(t), "local.db");
    const raw = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, INSTANCE_HOLDER_INDEX)) raw.exec(m);
    raw.exec(`PRAGMA user_version = ${INSTANCE_HOLDER_INDEX}`);
    const seq = Number(
      raw
        .prepare(
          `INSERT INTO instances (line, seat, capabilities, created)
           VALUES ('ops', 'dev', '{"push":[],"take":[],"confirms":false}', '2026-12-01T00:00:00.000Z')`,
        )
        .run().lastInsertRowid,
    );
    raw.close();
    const store = Store.open(path);
    t.after(() => store.close());
    store.identities.holderOf = () => 7;
    assert.equal(store.identities.instance(seq)?.instance, `1.${seq}`);
    assert.equal(store.identities.instance(seq)?.holder, 1);
  });

  // Fails if a delivery finished before the turn start was recorded is left without one (its
  // first turn start after the upgrade would then be taken for its own, or a read one waited
  // for forever), or one not finished gets one.
  it("migrates the turn starts: finished deliveries from their hand-over or read", (t) => {
    const path = join(scratch(t), "local.db");
    const raw = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, TURN_STARTED_BACKFILL_INDEX)) raw.exec(m);
    raw.exec(`PRAGMA user_version = ${TURN_STARTED_BACKFILL_INDEX}`);
    const put = raw.prepare(
      `INSERT INTO deliveries (message_id, line, seat, sender, bytes, ceiling, stage, updated,
         handed_at, turn_seen) VALUES (?, 'default', 'dev', 'seat:orch', 1, 'turn', ?, ?, ?, ?)`,
    );
    const at = "2026-12-01T00:00:00.000Z";
    put.run("confirmed", "confirmed", at, at, 0);
    put.run("seen", "handed", at, at, 1);
    put.run("waiting", "handed", at, at, 0);
    put.run("read", "confirmed", "2026-12-01T00:00:05.000Z", null, 0);
    put.run("kept", "confirmed", at, at, 0);
    raw
      .prepare("UPDATE deliveries SET turn_started_at = ? WHERE message_id = 'kept'")
      .run("2026-12-01T00:00:09.000Z");
    raw.close();
    chmodSync(path, 0o600);
    const store = Store.open(path);
    t.after(() => store.close());
    const turnStart = (id: string) => store.messaging.delivery(id, "dev")?.turnStartedAt;
    assert.equal(turnStart("confirmed"), at);
    assert.equal(turnStart("seen"), at);
    assert.equal(turnStart("waiting"), null, "not finished: its turn start is still to come");
    assert.equal(turnStart("read"), "2026-12-01T00:00:05.000Z", "read without a hand-over");
    assert.equal(turnStart("kept"), "2026-12-01T00:00:09.000Z", "one recorded is kept");
  });

  // Fails if what is queued as batolin is upgraded has no time to wait from, and waits anew.
  it("migrates when a delivery was queued: from its last change", (t) => {
    const path = join(scratch(t), "local.db");
    const raw = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, DELIVERY_QUEUED_AT_INDEX)) raw.exec(m);
    raw.exec(`PRAGMA user_version = ${DELIVERY_QUEUED_AT_INDEX}`);
    const at = "2026-12-01T00:00:00.000Z";
    raw
      .prepare(
        `INSERT INTO deliveries (message_id, line, seat, sender, bytes, ceiling, stage, updated)
         VALUES ('m', 'default', 'dev', 'seat:orch', 1, 'now', 'queued', ?)`,
      )
      .run(at);
    raw.close();
    chmodSync(path, 0o600);
    const store = Store.open(path);
    t.after(() => store.close());
    assert.equal(store.messaging.delivery("m", "dev")?.queuedAt, at);
  });

  // Fails if a symbolic link, FIFO, hard link or someone else's file at the store's paths is
  // opened instead of refused (node:sqlite cannot open with O_NOFOLLOW, so this is checked).
  it("refuses store files that are not plain files of ours", (t) => {
    for (const [label, plant, reason] of [
      ["a symbolic link", (p: string) => symlinkSync(`${p}.elsewhere`, p), /is not a regular file/],
      ["a FIFO", (p: string) => execFileSync("mkfifo", [p]), /is not a regular file/],
      [
        "a hard link",
        (p: string) => {
          writeFileSync(`${p}.other`, "");
          linkSync(`${p}.other`, p);
        },
        /has 2 hard links/,
      ],
      [
        "a WAL that is a symbolic link",
        (p: string) => symlinkSync(`${p}.x`, `${p}-wal`),
        /-wal is not a regular file/,
      ],
      [
        "a SHM that is a FIFO",
        (p: string) => execFileSync("mkfifo", [`${p}-shm`]),
        /-shm is not a regular file/,
      ],
    ] as const) {
      const path = join(scratch(t), "local.db");
      plant(path);
      refused(() => Store.open(path), reason);
      assert.ok(true, label);
    }
  });

  // Fails if a store file owned by another user is opened (simulated with another euid).
  it("refuses a store file owned by another user", (t) => {
    const { path, store } = fresh(t);
    store.close();
    const real = process.geteuid as () => number;
    process.geteuid = () => real() + 1;
    try {
      refused(() => Store.open(path), /is owned by uid/);
    } finally {
      process.geteuid = real;
    }
  });

  // Fails if the file SQLite opened is not compared with the one checked (a swap between the
  // check and the open would go unnoticed).
  it("refuses when the file opened is not the one checked", (t) => {
    const path = join(scratch(t), "local.db");
    storeFaults.afterCheck = () => {
      renameSync(path, `${path}.checked`);
      writeFileSync(path, "");
    };
    t.after(() => {
      storeFaults.afterCheck = null;
    });
    refused(() => Store.open(path), /the store opened is not .* as checked/);
  });
});

describe("store: files SQLite opens itself", () => {
  // Fails if a -shm (or -wal) planted after the check is kept in use: SQLite opens those
  // files itself, so they are checked again once the store is open.
  for (const side of ["-shm", "-wal"]) {
    it(`refuses a ${side} planted as a hard link after the check`, (t) => {
      const path = join(scratch(t), "local.db");
      const victim = `${path}.victim`;
      storeFaults.afterCheck = () => {
        writeFileSync(victim, "");
        linkSync(victim, `${path}${side}`);
      };
      t.after(() => {
        storeFaults.afterCheck = null;
      });
      refused(() => Store.open(path), new RegExp(`${side} has 2 hard links`));
    });
  }
});

describe("store: accepting messages (4.6)", () => {
  // Fails if a message does not round-trip, or its accepted event is missing.
  it("stores a message and its accepted event", (t) => {
    const { store } = fresh(t);
    const m = message({
      reply_to: ulid(),
      refs: ["01ARZ3NDEKTSV4RRFFQ69G5FAV", "https://example.com/x"],
      redelivered: true,
    });
    assert.deepEqual(store.accept(m), { id: m.id, duplicate: false });
    assert.deepEqual(store.getMessage(m.id), m);
    const s = message({
      from: { kind: "source", name: "github" },
      origin: "external",
      author: "a",
      dedup_key: "k",
    });
    store.accept(s);
    assert.deepEqual(store.getMessage(s.id), s);
    const sys = message({ from: { kind: "system" }, origin: "system" });
    store.accept(sys);
    assert.deepEqual(store.getMessage(sys.id), sys);
    assert.deepEqual(store.events()[0], {
      ts: m.ts,
      type: "accepted",
      line: "default",
      subject: "seat.dev",
      message_id: m.id,
      from: m.from,
    });
  });

  // Fails if the same id is stored twice.
  it("deduplicates by id", (t) => {
    const { store } = fresh(t);
    const m = message();
    store.accept(m);
    assert.deepEqual(store.accept({ ...m, body: "again" }), { id: m.id, duplicate: true });
    assert.deepEqual(store.counts(), { messages: 1, dedup: 0, ids: 1, events: 1 });
    assert.equal(store.getMessage(m.id)?.body, "hello");
  });

  // Fails if dedup by id depends on the message still being stored: once messages are pruned
  // (200 per subject), a replayed id within 14 days would be accepted again.
  it("deduplicates by id for 14 days even after the message is gone", (t) => {
    const { path, store, advance, now } = fresh(t);
    // Stamped 13.5 days behind the store's clock: the window must count from arrival.
    const m = message({ ts: new Date(now() - 13.5 * DAY).toISOString() });
    store.accept(m);
    const raw = new DatabaseSync(path);
    raw.exec("DELETE FROM messages");
    raw.close();
    assert.deepEqual(store.accept(m), { id: m.id, duplicate: true }, "message gone, id remembered");
    advance(DAY);
    assert.deepEqual(store.accept(m), { id: m.id, duplicate: true }, "a day after arrival");
    advance(DEDUP_RETENTION_MS + 1);
    assert.deepEqual(store.accept(m), { id: m.id, duplicate: false }, "past the window");
    advance(DEDUP_RETENTION_MS + 1);
    assert.deepEqual(store.accept(m), { id: m.id, duplicate: true }, "still stored: never twice");
  });

  // Fails if the dedup windows count from the message's own ts instead of its arrival: a
  // sender whose clock is 13.5 days behind would get a window of half a day. (The message ts
  // differs from the store's clock on purpose, or the two readings could not be told apart.)
  it("counts dedup windows from arrival, not from the message's ts", (t) => {
    const { store, advance, now } = fresh(t);
    const behind = new Date(now() - 13.5 * DAY).toISOString();
    const from = { kind: "source" as const, name: "github" };
    const first = message({ from, origin: "external", dedup_key: "evt", ts: behind });
    store.accept(first);
    advance(DAY);
    assert.deepEqual(
      store.accept(message({ from, origin: "external", dedup_key: "evt", ts: behind })),
      { id: first.id, duplicate: true },
      "one day after arrival: still within the window",
    );
    assert.deepEqual(store.accept({ ...first, body: "again" }), { id: first.id, duplicate: true });
  });

  // Fails if dedup_key is scoped wrongly (one source swallowing another's events, or across
  // subjects) or outlives its 14 days.
  it("deduplicates a source's events by (line, source, subject, dedup_key) for 14 days", (t) => {
    const { store, advance } = fresh(t);
    const from = { kind: "source" as const, name: "github" };
    const first = message({ from, origin: "external", dedup_key: "evt-1" });
    store.accept(first);
    assert.deepEqual(store.accept(message({ from, origin: "external", dedup_key: "evt-1" })), {
      id: first.id,
      duplicate: true,
    });
    for (const other of [
      message({ from: { kind: "source", name: "gitlab" }, origin: "external", dedup_key: "evt-1" }),
      message({ from, origin: "external", dedup_key: "evt-1", subject: "issue.1" }),
      message({ from, origin: "external", dedup_key: "evt-1", line: "ops" }),
      message({ from, origin: "external", dedup_key: "evt-2" }),
    ]) {
      assert.equal(
        store.accept(other).duplicate,
        false,
        JSON.stringify(other.from) + other.subject + other.line,
      );
    }
    advance(DEDUP_RETENTION_MS - 1);
    assert.equal(
      store.accept(message({ from, origin: "external", dedup_key: "evt-1" })).duplicate,
      true,
    );
    advance(2);
    const late = message({ from, origin: "external", dedup_key: "evt-1" });
    assert.deepEqual(store.accept(late), { id: late.id, duplicate: false });
  });

  // Fails if history is not newest first, ignores the limit, or pages wrongly with before.
  it("returns a subject's history newest first, in pages", (t) => {
    const { store } = fresh(t);
    const ids: string[] = [];
    for (let n = 0; n < 5; n++) {
      const m = message({ ts: `2026-12-02T00:00:0${n}.000Z` });
      ids.push(m.id);
      store.accept(m);
    }
    store.accept(message({ subject: "seat.other" }));
    const page = store.history("default", "seat.dev", 2).map((m) => m.id);
    assert.deepEqual(page, [ids[4], ids[3]]);
    const next = store.history("default", "seat.dev", 10, page[1]).map((m) => m.id);
    assert.deepEqual(next, [ids[2], ids[1], ids[0]]);
    const elsewhere = message({ subject: "seat.other", ts: "2026-12-02T00:00:09.000Z" });
    store.accept(elsewhere);
    assert.deepEqual(
      store.history("default", "seat.dev", 10, elsewhere.id),
      [],
      "before from another subject",
    );
    assert.deepEqual(store.history("ops", "seat.dev", 10, ids[4]), [], "before from another line");
    assert.deepEqual(store.history("default", "seat.dev", 10, ulid()), [], "unknown before");
  });

  // Fails if pruning removes records within their retention, misses older ones, or touches
  // messages (removed with their delivery stages, later).
  it("prunes dedup records and run log events past retention, not messages", (t) => {
    const { store, advance, now } = fresh(t);
    const from = { kind: "source" as const, name: "github" };
    const at = (ms: number) => new Date(ms).toISOString();
    store.accept(message({ from, origin: "external", dedup_key: "old", ts: at(now()) }));
    store.appendEvent({ ts: at(now()), type: "state", line: "default", seat: "dev" });
    advance(Math.min(DEDUP_RETENTION_MS, EVENT_RETENTION_MS));
    store.accept(message({ from, origin: "external", dedup_key: "new", ts: at(now()) }));
    advance(
      Math.max(DEDUP_RETENTION_MS, EVENT_RETENTION_MS) -
        Math.min(DEDUP_RETENTION_MS, EVENT_RETENTION_MS) +
        1,
    );
    assert.deepEqual(store.prune(), { dedup: 1, ids: 1, events: 2, wakes: 0 });
    assert.deepEqual(store.counts(), { messages: 2, dedup: 1, ids: 1, events: 1 });
  });
});

describe("store: persisted on accept, under crashes (4.6)", () => {
  // Fails if a crash inside accept's transaction leaves part of a message, or a crash right
  // after commit loses it: the message and its event are there entirely or not at all.
  for (const [point, expectLast] of [
    ["mid", false],
    ["after", true],
  ] as const) {
    it(`a crash ${point === "mid" ? "before COMMIT" : "after COMMIT"} (50 runs)`, (t) => {
      for (let run = 0; run < 50; run++) {
        const path = join(scratch(t), "local.db");
        const count = 1 + (run % 5);
        const r = spawnSync(process.execPath, [FAULT, path, point, String(count)], {
          timeout: 15000,
        });
        assert.equal(r.signal, "SIGKILL", `run ${run}: killed at the fault point (${r.stderr})`);
        const store = Store.open(path);
        const kept = expectLast ? count : count - 1;
        assert.deepEqual(
          store.counts(),
          { messages: kept, dedup: 0, ids: kept, events: kept },
          `run ${run}: ${count} accepted, the last one ${expectLast ? "kept" : "absent"}`,
        );
        const check = new DatabaseSync(path);
        assert.equal(Object.values(check.prepare("PRAGMA integrity_check").get() ?? {})[0], "ok");
        check.close();
        store.close();
      }
    });
  }
});

describe("store: in the local process", () => {
  // Fails if the local process does not open its store, or starts on a store it must refuse.
  it("opens the store on start and refuses a bad one", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    assert.ok(readdirSync(sb.home).includes("local.db"));
    const raw = new DatabaseSync(sb.paths.store, { readOnly: true });
    assert.equal(Object.values(raw.prepare("PRAGMA journal_mode").get() ?? {})[0], "wal");
    raw.close();

    const bad = new Sandbox(t);
    symlinkSync(join(bad.home, "elsewhere.db"), bad.paths.store);
    const run = spawn(process.execPath, [LOCAL_MAIN], {
      env: bad.env(),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    run.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    const code = await new Promise<number | null>((r) => run.on("exit", r));
    assert.equal(code, 1);
    assert.match(stderr, /refusing to start: .*local\.db is not a regular file/);
    assert.equal(bad.localPidOrNull(), null, "the lock was released");
    assert.ok(alive(sb.localPid()));
  });
});
