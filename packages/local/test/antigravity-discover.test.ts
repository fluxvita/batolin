// Discovery for the Antigravity adapter: merging the two programs' conversation indexes and
// comparing them with the adapter's instances. Ids and titles are fictional.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import {
  APP_DIR,
  CLI_DIR,
  listConversations,
  reconcileConversations,
} from "../src/adapters/antigravity/discover.ts";
import type { Conversation } from "../src/adapters/antigravity/summaries.ts";

const GEMINI = "/home/someone/.gemini";
const A = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const B = "7c6b5a49-3e2d-4f10-8a9b-c8d7e6f5a4b3";
const C = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

function conv(id: string, title: string, extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title,
    status: "CASCADE_RUN_STATUS_IDLE",
    notFullyIdle: false,
    killed: false,
    appDataDir: CLI_DIR,
    lastModified: "2026-12-14 21:53:00",
    workspace: null,
    ...extra,
  };
}

function reader(byDir: Record<string, Conversation[] | null | Error>) {
  return (path: string) => {
    const dir = Object.keys(byDir).find(
      (d) => path === join(GEMINI, d, "conversation_summaries.db"),
    );
    assert.ok(dir, `unexpected path ${path}`);
    const v = byDir[dir];
    if (v instanceof Error) throw v;
    return v ?? null;
  };
}

test("listConversations: both indexes, merged by id, the owning program's row wins", () => {
  const staleCopy = conv(B, "old title", { appDataDir: APP_DIR });
  const own = conv(B, "ops:reviewer", { appDataDir: APP_DIR });
  // The CLI's index is read first, so its stale copy is seen first and must still lose.
  const got = listConversations(
    GEMINI,
    reader({
      [CLI_DIR]: [conv(A, "ops:writer"), staleCopy],
      [APP_DIR]: [own, conv(C, "", { appDataDir: APP_DIR })],
    }),
  );
  assert.ok(got.listed);
  assert.deepEqual(
    got.conversations.map((c) => [c.id, c.title]).sort(),
    [
      [A, "ops:writer"],
      [B, "ops:reviewer"],
      [C, ""],
    ].sort(),
  );
});

test("listConversations: an app conversation only the CLI's index has is still listed", () => {
  const got = listConversations(
    GEMINI,
    reader({ [CLI_DIR]: [conv(B, "ops:reviewer", { appDataDir: APP_DIR })], [APP_DIR]: [] }),
  );
  assert.deepEqual(got.listed && got.conversations.map((c) => c.id), [B]);
});

test("listConversations: a missing index is empty; an unreadable one is not listed", () => {
  const missing = listConversations(
    GEMINI,
    reader({ [CLI_DIR]: [conv(A, "x:y")], [APP_DIR]: null }),
  );
  assert.deepEqual(missing.listed && missing.conversations.map((c) => c.id), [A]);
  for (const broken of [CLI_DIR, APP_DIR]) {
    const got = listConversations(
      GEMINI,
      reader({
        [CLI_DIR]: [conv(A, "x:y")],
        [APP_DIR]: [],
        [broken]: new Error("database disk image is malformed"),
      }),
    );
    assert.equal(got.listed, false, broken);
    assert.match(
      !got.listed ? got.error : "",
      new RegExp(`^${broken}/conversation_summaries.db: `),
    );
  }
});

test("reconcileConversations: killed or gone ends an instance; idle between batches does not", () => {
  const writer = { line: "ops", seat: "writer", instance: "i1", session_id: A };
  const reviewer = { line: "ops", seat: "reviewer", instance: "i2", session_id: B };
  const tester = { line: "ops", seat: "tester", instance: "i3", session_id: C };
  const got = reconcileConversations(
    [writer, reviewer, tester],
    [
      conv(A, "ops:writer", { status: "CASCADE_RUN_STATUS_IDLE" }),
      conv(B, "ops:reviewer", { killed: true }),
    ],
  );
  assert.deepEqual(got.alive, [writer]);
  assert.deepEqual(got.exited, [reviewer, tester]);
  assert.deepEqual(got.candidates, []);
});

test("reconcileConversations: candidates by title, not owned, not killed, from both programs", () => {
  const got = reconcileConversations(
    [{ line: "ops", seat: "writer", instance: "i1", session_id: A }],
    [
      conv(A, "ops:writer"),
      conv(B, "ops:reviewer", { appDataDir: APP_DIR }),
      conv(C, "ops:tester", { killed: true }),
      conv("d0d0d0d0-1111-4222-8333-444455556666", "Fix the login page"),
      conv("e0e0e0e0-1111-4222-8333-444455556666", "ops:system"),
      conv("f0f0f0f0-1111-4222-8333-444455556666", "a:b:c"),
    ],
  );
  assert.deepEqual(got.candidates, [
    { line: "ops", seat: "reviewer", session_id: B, appDataDir: APP_DIR },
  ]);
});
