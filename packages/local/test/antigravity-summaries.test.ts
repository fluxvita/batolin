// Reading Antigravity's conversation index. The fixture copies the host's table definition
// (research/antigravity-probes §3) into a temporary directory; ids and titles are fictional.

import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readConversations, workspaceOf } from "../src/adapters/antigravity/summaries.ts";

const TABLE = `CREATE TABLE conversation_summaries (conversation_id text, title text NOT NULL DEFAULT "",
  preview text NOT NULL DEFAULT "", step_count integer NOT NULL DEFAULT 0,
  last_modified_time datetime NOT NULL, workspace_uris text NOT NULL,
  status text NOT NULL DEFAULT "", not_fully_idle numeric NOT NULL DEFAULT false,
  killed numeric NOT NULL DEFAULT false, app_data_dir text NOT NULL DEFAULT "",
  PRIMARY KEY (conversation_id))`;

const A = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const B = "7c6b5a49-3e2d-4f10-8a9b-c8d7e6f5a4b3";

function fixture(): { dir: string; path: string; host: DatabaseSync } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-agy-")));
  const path = join(dir, "conversation_summaries.db");
  const host = new DatabaseSync(path);
  host.exec("PRAGMA journal_mode = WAL");
  // The host checkpoints on its own schedule; none here, so rows stay in the WAL.
  host.exec("PRAGMA wal_autocheckpoint = 0");
  host.exec(TABLE);
  return { dir, path, host };
}

function insert(
  host: DatabaseSync,
  id: string,
  title: string,
  extra: Record<string, unknown> = {},
) {
  host
    .prepare(
      `INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time,
        workspace_uris, status, not_fully_idle, killed, app_data_dir)
        VALUES (?, ?, 'private words', '2026-12-14 21:53:00', '[]', ?, ?, ?, ?)`,
    )
    .run(
      id,
      title,
      (extra["status"] as string) ?? "CASCADE_RUN_STATUS_IDLE",
      (extra["not_fully_idle"] as number) ?? 0,
      (extra["killed"] as number) ?? 0,
      (extra["app_data_dir"] as string) ?? "antigravity-cli",
    );
}

test("readConversations: no index yet is null", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-agy-")));
  try {
    assert.equal(readConversations(join(dir, "conversation_summaries.db")), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readConversations: the used columns only, flags as booleans, ids not UUIDs skipped", () => {
  const { dir, path, host } = fixture();
  try {
    insert(host, A, "ops:reviewer");
    insert(host, B, "", {
      status: "CASCADE_RUN_STATUS_RUNNING",
      not_fully_idle: 1,
      killed: 1,
      app_data_dir: "antigravity",
    });
    insert(host, "", "no id");
    // An id that would be taken for an option once in the host's argv, and other non-UUIDs.
    insert(host, "--settings=/x", "default:fe");
    insert(host, "0f8e2c1a", "default:fe");
    insert(host, `${A} `, "default:fe");
    const got = readConversations(path);
    assert.deepEqual(got, [
      {
        id: A,
        title: "ops:reviewer",
        status: "CASCADE_RUN_STATUS_IDLE",
        notFullyIdle: false,
        killed: false,
        appDataDir: "antigravity-cli",
        lastModified: "2026-12-14 21:53:00",
        workspace: null,
      },
      {
        id: B,
        title: "",
        status: "CASCADE_RUN_STATUS_RUNNING",
        notFullyIdle: true,
        killed: true,
        appDataDir: "antigravity",
        lastModified: "2026-12-14 21:53:00",
        workspace: null,
      },
    ]);
    assert.ok(!JSON.stringify(got).includes("private words"));
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readConversations: sees rows still in the WAL, written while the host holds the file", () => {
  const { dir, path, host } = fixture();
  try {
    insert(host, A, "ops:reviewer");
    assert.equal(readConversations(path)?.length, 1);
    insert(host, B, "ops:writer");
    assert.deepEqual(
      readConversations(path)?.map((c) => c.title),
      ["ops:reviewer", "ops:writer"],
    );
    // Nothing but SQLite's own files next to the index.
    assert.deepEqual(readdirSync(dir).sort(), [
      "conversation_summaries.db",
      "conversation_summaries.db-shm",
      "conversation_summaries.db-wal",
    ]);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readConversations: a file that is not the index throws", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-agy-")));
  const path = join(dir, "conversation_summaries.db");
  const other = new DatabaseSync(path);
  other.exec("CREATE TABLE something_else (x)");
  other.close();
  try {
    assert.throws(() => readConversations(path));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Fails if reading changes the host's files: a connection that may write checkpoints the WAL into
// the main file when it is the last to close. A copy of the files, taken while the WAL still held
// rows and with no connection open, is read; the main file and the WAL must be byte for byte the
// same afterwards.
test("readConversations: the host's main file and WAL are left as they were", () => {
  const { dir, path, host } = fixture();
  const copyDir = realpathSync(mkdtempSync(join(tmpdir(), "bl-agy-")));
  try {
    insert(host, A, "ops:reviewer");
    insert(host, B, "ops:writer");
    const copy = join(copyDir, "conversation_summaries.db");
    copyFileSync(path, copy);
    copyFileSync(`${path}-wal`, `${copy}-wal`);
    const before = [readFileSync(copy), readFileSync(`${copy}-wal`)];
    assert.ok(before[1] !== undefined && before[1].length > 0, "the WAL holds the rows");
    assert.equal(readConversations(copy)?.length, 2);
    assert.deepEqual([readFileSync(copy), readFileSync(`${copy}-wal`)], before);
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(copyDir, { recursive: true, force: true });
  }
});

// Fails if a conversation's workspace is not the first local file: path of workspace_uris, or a
// URI that is not a local absolute path (another scheme, a relative one, a broken value) is taken.
test("workspaceOf: the first local file: path, or null", () => {
  assert.equal(workspaceOf(JSON.stringify(["file:///srv/app", "file:///srv/other"])), "/srv/app");
  assert.equal(
    workspaceOf(JSON.stringify(["https://example.com/x", "file:///srv/app"])),
    "/srv/app",
  );
  assert.equal(workspaceOf(JSON.stringify(["file:///srv/with%20space"])), "/srv/with space");
  for (const v of [
    "[]",
    "not json",
    JSON.stringify("file:///srv/app"),
    JSON.stringify(["file:relative"]),
    null,
    3,
  ]) {
    assert.equal(workspaceOf(v), null, String(v));
  }
});

// Fails if an index without workspace_uris (another version of the host) lists nothing instead of
// listing its conversations with no workspace.
test("readConversations: no workspace_uris column, no workspace, the rest listed", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-agy-")));
  try {
    const path = join(dir, "conversation_summaries.db");
    const host = new DatabaseSync(path);
    host.exec(TABLE.replace("workspace_uris text NOT NULL,", ""));
    host
      .prepare(
        `INSERT INTO conversation_summaries (conversation_id, title, last_modified_time, status,
          app_data_dir) VALUES (?, 'default:fe', '2026-12-14 21:53:00', 'CASCADE_RUN_STATUS_IDLE',
          'antigravity-cli')`,
      )
      .run(A);
    host.close();
    const rows = readConversations(path);
    assert.equal(rows?.length, 1);
    assert.equal(rows?.[0]?.workspace, null);
    assert.equal(rows?.[0]?.title, "default:fe");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
