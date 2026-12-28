import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { FOLLOWED_FIELDS, LocalFollow, MERGE_MS } from "../src/local/local-follow.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  testDeclaration,
  writeFileSync,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

assertNotRoot();

// local.follow (4.14, decision record 0034): local.status whole first, then only the followed
// top-level fields that changed, sent where they change, merged within MERGE_MS; operators only.

/** A local process as the local process wires it (adapters too); connections to it. */
async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "proj"), { recursive: true, mode: 0o700 });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
    mode: 0o600,
  });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Record<string, unknown> = {}) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  return { store, open };
}

/** The operator's local.follow: its events by name (null when one does not come). */
async function follow(op: RawConn) {
  const reply = await op.request("local.follow");
  const stream = reply["id"];
  const next = (ms = 3000) =>
    op
      .next((f) => f["stream"] === stream && f["event"] === "status", ms)
      .then((f) => f["status"] as Record<string, unknown>)
      .catch(() => null);
  return { reply, next };
}

describe("local.follow (4.14)", () => {
  // Fails if the first event is not local.status whole, a change (the current line, an adapter
  // coming online) does not come as an event with only the fields that changed, or a stream is
  // opened for a caller that is not an operator.
  it("whole first; then only what changed; operators only", async (t) => {
    const w = await serve(t);
    const op = await w.open();
    const f = await follow(op);
    assert.equal(f.reply["ok"], true, JSON.stringify(f.reply));
    const first = await f.next();
    assert.ok(first !== null);
    for (const k of [...FOLLOWED_FIELDS.filter((k) => k !== "paused_accounts"), "pid", "version"]) {
      assert.ok(k in (first as object), `the first has ${k}`);
    }
    ok(await op.request("line.use", { line: "proj" }));
    const changed = await f.next();
    assert.deepEqual(changed, { current_line: "proj" }, "only what changed");
    // An adapter coming online: adapters (and nothing that did not change).
    const adapter = await w.open({
      client: { kind: "adapter", version: "9.9" },
      adapter: testDeclaration("claude-code", {}),
    });
    ok(await adapter.request("adapter.attach"));
    const online = await f.next();
    assert.ok(online !== null && "adapters" in online, JSON.stringify(online));
    assert.ok(!("current_line" in (online as object)), "the current line did not change again");
    const { credential } = w.store.identities.issueCredential("seat", "default", "dev");
    const seat = await w.open({ credential });
    assert.equal(code(await seat.request("local.follow")), "not_allowed");
  });

  // Fails if a line that is about to be cleared here (5.0) is not pushed when it is kept: the page
  // would go on warning of it.
  it("a line about to be cleared: in the first, and pushed once it is kept", async (t) => {
    const w = await serve(t);
    const now = Date.now();
    const line = {
      line: "proj",
      by: "box",
      at: Math.floor(now / 1000),
      learned_at: now,
      clears_at: now + 6e8,
    };
    w.store.lineRemovals.ending(line);
    const op = await w.open();
    const f = await follow(op);
    const first = (await f.next()) as { ending_lines?: { line: string; by: string }[] } | null;
    assert.deepEqual(
      first?.ending_lines?.map((e) => [e.line, e.by]),
      [["proj", "box"]],
    );
    ok(await op.request("line.keep", { line: "proj" }));
    assert.deepEqual(await f.next(), { ending_lines: [] });
  });

  // Fails if a line cleared here goes on being pushed as one about to be cleared.
  it("a line about to be cleared: cleared, and pushed as no more", async (t) => {
    const w = await serve(t);
    const op = await w.open();
    ok(await op.request("line.use", { line: "default" }));
    const now = Date.now();
    const at = Math.floor(now / 1000);
    w.store.lineRemovals.ending({
      line: "proj",
      by: "box",
      at,
      learned_at: now,
      clears_at: now + 6e8,
    });
    const f = await follow(op);
    const first = (await f.next()) as { ending_lines?: unknown[] } | null;
    assert.equal(first?.ending_lines?.length, 1);
    ok(await op.request("line.remove", { line: "proj" }));
    let last: unknown[] | undefined;
    while (last === undefined || last.length > 0) {
      const next = (await f.next()) as { ending_lines?: unknown[] } | null;
      assert.ok(next !== null, "never pushed");
      if (next.ending_lines !== undefined) last = next.ending_lines;
    }
    assert.deepEqual(last, []);
  });

  // Fails if several touches within MERGE_MS give more than one look, or a touch that changed
  // nothing gives an event.
  it("merged within MERGE_MS; nothing changed: nothing sent", async () => {
    let looks = 0;
    let line = "a";
    const timers: (() => void)[] = [];
    const f = new LocalFollow({
      status: async () => {
        looks++;
        return { current_line: line, pid: 1 };
      },
      timers: {
        setTimeout: (fn) => {
          timers.push(fn);
          return timers.length;
        },
        clearTimeout: () => {},
      },
    });
    const events: Record<string, unknown>[] = [];
    let closer: () => void = () => {};
    const stream = {
      closed: false,
      emit: (_e: string, fields: Record<string, unknown>) => events.push(fields),
      onClose: (h: () => void) => {
        closer = h;
      },
      end: () => {},
    };
    const open = f.streams()[0]?.[1].open;
    open?.({ caller: { kind: "operator", line: "default" } } as never, stream as never);
    await new Promise((r) => setImmediate(r));
    assert.equal(events.length, 1, "the whole status");
    const before = looks;
    f.touch();
    f.touch();
    f.touch();
    assert.equal(timers.length, 1, "one look for three touches");
    timers.shift()?.();
    await new Promise((r) => setImmediate(r));
    assert.equal(looks, before + 1);
    assert.equal(events.length, 1, "nothing changed: nothing sent");
    line = "b";
    f.touch();
    timers.shift()?.();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(events.at(-1), { status: { current_line: "b" } });
    closer();
    f.touch();
    assert.equal(timers.length, 0, "no follower: no look");
    assert.equal(MERGE_MS, 250);
  });
});
