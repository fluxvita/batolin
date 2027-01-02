import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_SEAT_CAPABILITIES, MAX_HELD, MAX_HELD_PER_LAUNCH } from "../src/local/callers.ts";
import { fileParts, openFileStores, type Registry } from "../src/local/process.ts";
import { ProcessSnapshots, type ProcessTable } from "../src/local/proctree.ts";
import { NoHolder } from "../src/local/store/identities.ts";
import { LAUNCH_MIGRATION, MIGRATIONS } from "../src/local/store/schema.ts";
import { Store } from "../src/local/store/store.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  removeTree,
  Sandbox,
  sleep,
  until,
} from "./helpers.ts";

assertNotRoot();

// Launches (4.8, 4.14): the launcher issues a credential, the adapter reports started or
// failed, and a hello carrying the credential is held until then.

const CRASH = fileURLToPath(new URL("./fixtures/migrate-crash.ts", import.meta.url));
const SESSION = { host: "claude-code", sessionId: "s1", pid: 4242 };

function scratch(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-l-")));
  t.after(() => removeTree(dir));
  return dir;
}

function fresh(t: TestContext): Store {
  const store = Store.open(join(scratch(t), "local.db"));
  t.after(() => store.close());
  return store;
}

describe("launch credentials (identities)", () => {
  // Fails if a fresh start gives no credential, its instance is not created on started, or
  // reporting started twice makes a second instance.
  it("a fresh start: credential, then one instance on started", (t) => {
    const ids = fresh(t).identities;
    const { credential, launch } = ids.issueLaunchCredential("default", "dev", null);
    assert.match(credential ?? "", /^bt1\./);
    assert.equal(ids.launch(launch)?.state, "pending");
    assert.equal(ids.seat("default", "dev")?.registeredBy, "declared");
    const { instance } = ids.bindStarted(launch, SESSION);
    assert.match(instance, /^1\.\d+$/);
    assert.deepEqual(ids.bindStarted(launch, SESSION), { instance }, "idempotent");
    const seat = ids.seat("default", "dev");
    assert.equal(seat?.instance?.instance, instance);
    assert.equal(seat?.instance?.sessionId, "s1");
    assert.equal(seat?.instance?.hostPid, 4242);
    assert.notEqual(ids.verifyCredential(credential as string), null);
  });

  // Fails if an instance is made for a name with no holder (not registered on the cloud, 4.14
  // as of !234), or anything is written then.
  it("no holder: no instance, nothing written", (t) => {
    const ids = fresh(t).identities;
    ids.holderOf = () => null;
    assert.throws(
      () =>
        ids.newInstance("ops", "dev", "operator", DEFAULT_SEAT_CAPABILITIES, {
          host: null,
          sessionId: null,
          hostPid: null,
          hostStart: null,
        }),
      NoHolder,
    );
    assert.equal(ids.seat("ops", "dev"), null);
  });

  // Fails if an instance's name does not carry the holder it was made with (4.14 from, as of
  // !227): a later holder (the name registered again on the cloud) is the next instance's, and
  // the started report given again names the same instance.
  it("an instance keeps the holder it was made with", (t) => {
    const ids = fresh(t).identities;
    let holder = 2;
    ids.holderOf = () => holder;
    const first = ids.issueLaunchCredential("ops", "dev", null);
    const { instance } = ids.bindStarted(first.launch, SESSION);
    assert.match(instance, /^2\.\d+$/);
    holder = 5;
    assert.deepEqual(ids.bindStarted(first.launch, SESSION), { instance }, "the same instance");
    assert.equal(ids.seat("ops", "dev")?.instance?.instance, instance);
    const second = ids.issueLaunchCredential("ops", "dev", null);
    assert.match(ids.bindStarted(second.launch, { ...SESSION, sessionId: "s2" }).instance, /^5\./);
  });

  // Fails if a fresh restart keeps the earlier credential valid.
  it("a restart issues a new credential and revokes the earlier one", (t) => {
    const ids = fresh(t).identities;
    const first = ids.issueLaunchCredential("default", "dev", null);
    ids.bindStarted(first.launch, SESSION);
    const second = ids.issueLaunchCredential("default", "dev", null);
    assert.equal(ids.verifyCredential(first.credential as string), null);
    assert.equal(second.revoked.length, 1);
    assert.notEqual(ids.verifyCredential(second.credential as string), null);
  });

  // Fails if a resume issues no new credential, revokes the session's before the resumed run is
  // bound, keeps it after, accepts another session, or can resume a session that is not the
  // seat's (4.2 item 1).
  it("a resume issues a new credential; the old one goes when the resumed run is bound", (t) => {
    const ids = fresh(t).identities;
    const first = ids.issueLaunchCredential("default", "dev", null);
    const run1 = ids.bindStarted(first.launch, SESSION);
    const resume = ids.issueLaunchCredential("default", "dev", { sessionId: "s1" });
    assert.notEqual(resume.credential, first.credential);
    assert.notEqual(ids.verifyCredential(resume.credential), null, "the new one is valid");
    assert.notEqual(ids.verifyCredential(first.credential), null, "the old one stays meanwhile");
    assert.throws(
      () => ids.bindStarted(resume.launch, { ...SESSION, sessionId: "copy" }),
      /resumed s1/,
    );
    assert.notEqual(ids.verifyCredential(first.credential), null, "a refused bind revokes nothing");
    const run2 = ids.bindStarted(resume.launch, { ...SESSION, pid: 5555 });
    assert.notEqual(run2.instance, run1.instance, "a resumed run is another instance");
    assert.equal(ids.verifyCredential(first.credential), null, "bound: the old one is revoked");
    assert.notEqual(ids.verifyCredential(resume.credential), null);
    assert.throws(
      () => ids.issueLaunchCredential("default", "dev", { sessionId: "other" }),
      /not the current session/,
    );
  });

  // Fails if `failed` keeps the credential issued for the launch, revokes the session's when a
  // resume failed, or a timeout revokes anything (the instance may still have come up).
  it("failures: failed revokes the launch's credential only; timeouts orphan", (t) => {
    const ids = fresh(t).identities;
    const a = ids.issueLaunchCredential("default", "a", null);
    ids.failLaunch(a.launch, "failed");
    assert.equal(ids.launch(a.launch)?.state, "failed");
    assert.equal(ids.verifyCredential(a.credential as string), null);
    assert.throws(() => ids.bindStarted(a.launch, SESSION), /failed/);

    const b = ids.issueLaunchCredential("default", "b", null);
    ids.bindStarted(b.launch, { ...SESSION, sessionId: "sb" });
    const resume = ids.issueLaunchCredential("default", "b", { sessionId: "sb" });
    ids.failLaunch(resume.launch, "failed");
    assert.notEqual(ids.verifyCredential(b.credential), null, "the session's credential stays");
    assert.equal(ids.verifyCredential(resume.credential), null, "the resume's is revoked");

    for (const reason of ["timeout", "adapter_gone"] as const) {
      const c = ids.issueLaunchCredential("default", `c-${reason.length}`, null);
      ids.failLaunch(c.launch, reason);
      assert.equal(ids.launch(c.launch)?.state, "orphaned");
      assert.notEqual(ids.verifyCredential(c.credential as string), null, `${reason}: not revoked`);
    }
  });

  // Fails if an orphaned launch cannot be found for the seat, or cannot be bound later (the
  // adapter claiming the instance that did come up).
  it("an orphaned launch is found by seat and bound later", (t) => {
    const ids = fresh(t).identities;
    const l = ids.issueLaunchCredential("default", "late", null);
    ids.failLaunch(l.launch, "timeout");
    assert.equal(ids.orphanedLaunch("default", "late"), l.launch);
    assert.equal(ids.orphanedLaunch("default", "other"), null);
    ids.bindStarted(l.launch, SESSION);
    assert.equal(ids.launch(l.launch)?.state, "started");
    assert.equal(ids.orphanedLaunch("default", "late"), null);
    ids.failLaunch(l.launch, "failed");
    assert.equal(ids.launch(l.launch)?.state, "started", "settling a settled launch does nothing");
  });

  // Fails if settled() does not follow the launch, or launches left pending by an earlier
  // process are not orphaned when the store opens again.
  it("settles waiters, and orphans pending launches across a restart", async (t) => {
    const path = join(scratch(t), "local.db");
    const store = Store.open(path);
    const l = store.identities.issueLaunchCredential("default", "w", null);
    const waiting = store.identities.settled(l.launch);
    store.identities.bindStarted(l.launch, SESSION);
    assert.equal(await waiting, "started");
    const left = store.identities.issueLaunchCredential("default", "w2", null);
    store.close();
    const again = Store.open(path);
    t.after(() => again.close());
    assert.equal(again.identities.launch(left.launch)?.state, "orphaned");
    assert.equal(await again.identities.settled(left.launch), "orphaned");
  });
});

describe("launches that can no longer start (identities)", () => {
  // Fails if a launch superseded by a later fresh start can still bind: its late
  // started would create an instance with a revoked credential.
  it("a later launch supersedes a pending one, whose late started binds nothing", (t) => {
    const ids = fresh(t).identities;
    const a = ids.issueLaunchCredential("default", "dev", null);
    const b = ids.issueLaunchCredential("default", "dev", null);
    assert.equal(ids.launch(a.launch)?.state, "superseded");
    assert.throws(() => ids.bindStarted(a.launch, SESSION), /superseded/);
    assert.equal(ids.seat("default", "dev")?.instance, null, "no instance from the stale launch");
    ids.bindStarted(b.launch, { ...SESSION, sessionId: "sb" });
    assert.equal(ids.seat("default", "dev")?.instance?.sessionId, "sb");
  });

  // Fails if a launch whose credential a registration or a rebind revoked can still bind or be
  // claimed.
  it("revoking a launch's credential supersedes it, pending or orphaned", (t) => {
    const ids = fresh(t).identities;
    const a = ids.issueLaunchCredential("default", "dev", null);
    ids.issueCredential("seat", "default", "dev"); // what seat.register or a rebind does
    assert.equal(ids.launch(a.launch)?.state, "superseded");
    assert.throws(() => ids.bindStarted(a.launch, SESSION), /superseded/);

    const o = ids.issueLaunchCredential("default", "orph", null);
    ids.failLaunch(o.launch, "timeout");
    ids.issueCredential("seat", "default", "orph");
    assert.equal(ids.orphanedLaunch("default", "orph"), null);
    assert.throws(() => ids.bindStarted(o.launch, SESSION), /superseded/);
  });

  // Fails if bindStarted accepts a launch that is not the seat's latest, or whose credential
  // was revoked, should one ever be left orphaned (the checks behind the state).
  it("bindStarted checks the credential and that the launch is the latest", (t) => {
    const store = fresh(t);
    const ids = store.identities;
    const a = ids.issueLaunchCredential("default", "dev", null);
    ids.failLaunch(a.launch, "timeout");
    const raw = (store as unknown as { db: DatabaseSync }).db;
    raw
      .prepare("UPDATE credentials SET revoked = 'x' WHERE id = ?")
      .run(ids.launch(a.launch)?.credentialId ?? "");
    assert.throws(() => ids.bindStarted(a.launch, SESSION), /revoked/);
    assert.equal(ids.orphanedLaunch("default", "dev"), null, "not claimable either");
    // Two resumes of one session: the later one supersedes the earlier, whose credential goes;
    // only the later one may start, even should the earlier be left orphaned.
    ids.bindStarted(ids.issueLaunchCredential("default", "two", null).launch, SESSION);
    const b = ids.issueLaunchCredential("default", "two", { sessionId: "s1" });
    ids.failLaunch(b.launch, "timeout");
    const c = ids.issueLaunchCredential("default", "two", { sessionId: "s1" });
    assert.equal(ids.verifyCredential(b.credential), null, "superseded: revoked");
    raw.prepare("UPDATE launches SET state = 'orphaned' WHERE id = ?").run(b.launch);
    raw
      .prepare("UPDATE credentials SET revoked = NULL WHERE id = ?")
      .run(ids.launch(b.launch)?.credentialId ?? "");
    assert.throws(() => ids.bindStarted(b.launch, SESSION), /not the latest/);
    assert.equal(ids.orphanedLaunch("default", "two"), null, "c is the latest, and pending");
    ids.bindStarted(c.launch, SESSION);
  });

  // Fails if an orphaned launch older than a later start is returned or can displace the live
  // instance, for a fresh start and for a resume.
  it("an orphaned launch never displaces a later start", (t) => {
    const ids = fresh(t).identities;
    const a = ids.issueLaunchCredential("default", "dev", null);
    ids.failLaunch(a.launch, "timeout");
    const b = ids.issueLaunchCredential("default", "dev", null);
    const live = ids.bindStarted(b.launch, { ...SESSION, sessionId: "sb" });
    assert.equal(ids.orphanedLaunch("default", "dev"), null);
    assert.throws(() => ids.bindStarted(a.launch, SESSION));
    assert.equal(ids.seat("default", "dev")?.instance?.instance, live.instance);

    const r = ids.issueLaunchCredential("default", "dev", { sessionId: "sb" });
    ids.failLaunch(r.launch, "timeout");
    assert.equal(ids.orphanedLaunch("default", "dev"), r.launch, "the latest, still valid");
    const c = ids.issueLaunchCredential("default", "dev", null);
    const later = ids.bindStarted(c.launch, { ...SESSION, sessionId: "sc" });
    assert.equal(ids.orphanedLaunch("default", "dev"), null);
    assert.throws(() => ids.bindStarted(r.launch, { ...SESSION, sessionId: "sb" }));
    assert.equal(ids.seat("default", "dev")?.instance?.instance, later.instance);
  });

  // Fails if a resume that failed or was orphaned decides the session's credential: it must
  // stay usable through its earlier started launch, while the resume's own goes
  // when it failed and stays claimable when it timed out.
  it("a resume that did not happen leaves the credential with its started launch", (t) => {
    const ids = fresh(t).identities;
    const a = ids.issueLaunchCredential("default", "dev", null);
    ids.bindStarted(a.launch, SESSION);
    const credentialId = ids.launch(a.launch)?.credentialId as string;
    for (const reason of ["failed", "timeout"] as const) {
      const r = ids.issueLaunchCredential("default", "dev", { sessionId: "s1" });
      assert.equal(ids.launchOfCredential(credentialId)?.id, a.launch, "pending: still a's");
      ids.failLaunch(r.launch, reason);
      assert.equal(ids.launchOfCredential(credentialId)?.id, a.launch, reason);
      assert.notEqual(ids.verifyCredential(a.credential), null, reason);
      assert.equal(ids.verifyCredential(r.credential) === null, reason === "failed", reason);
    }
  });

  // Fails if a launch superseded by a later one keeps its credential: it can never bind, so the
  // credential would stay valid for nothing (a fresh start superseded by a resume here).
  it("a superseded launch's credential is revoked, a fresh start's too", (t) => {
    const ids = fresh(t).identities;
    const a = ids.issueLaunchCredential("default", "dev", null);
    ids.bindStarted(a.launch, SESSION);
    const x = ids.issueLaunchCredential("default", "dev", null);
    ids.failLaunch(x.launch, "timeout");
    assert.notEqual(ids.verifyCredential(x.credential), null, "timed out: still claimable");
    const r = ids.issueLaunchCredential("default", "dev", { sessionId: "s1" });
    assert.equal(ids.launch(x.launch)?.state, "superseded");
    assert.equal(ids.verifyCredential(x.credential), null);
    assert.notEqual(ids.verifyCredential(r.credential), null);
  });

  // Fails if a repeated started with another session is accepted, or a refused launch
  // leaves part of its writes behind (they are one transaction).
  it("a repeated started must name the same session; a refused launch writes nothing", (t) => {
    const ids = fresh(t).identities;
    const a = ids.issueLaunchCredential("default", "dev", null);
    ids.bindStarted(a.launch, SESSION);
    assert.throws(() => ids.bindStarted(a.launch, { ...SESSION, sessionId: "other" }), /s1/);
    assert.throws(() => ids.issueLaunchCredential("default", "new", { sessionId: "x" }));
    assert.equal(ids.seat("default", "new"), null, "the seat insert rolled back");
  });
});

/** An in-process local process with its store, over the real socket. */
async function serve(t: TestContext, extra: Partial<Registry> = {}) {
  const sb = new Sandbox(t);
  const local = inProcessWithStore(t, sb, extra);
  await local.start(identity(sb.home));
  return {
    sb,
    ids: local.store?.identities as NonNullable<typeof local.store>["identities"],
    held: () => local.callers.heldHellos(),
  };
}

/** Sends hello without waiting for the reply. */
async function helloLater(
  sb: Sandbox,
  fields: Record<string, unknown>,
): Promise<{ conn: RawConn; reply: Promise<Record<string, unknown>> }> {
  const conn = await sb.raw();
  return { conn, reply: conn.helloReply(fields) };
}

const code = (r: Record<string, unknown>) =>
  (r["error"] as Record<string, unknown> | undefined)?.["code"];
const message = (r: Record<string, unknown>) =>
  String((r["error"] as Record<string, unknown> | undefined)?.["message"] ?? "");

describe("hellos held during a launch (4.14)", () => {
  // Fails if a hello with a pending launch's credential is answered before started, or not
  // identified as the new instance after.
  it("holds the hello until started, then answers it", async (t) => {
    const { sb, ids, held } = await serve(t);
    const l = ids.issueLaunchCredential("default", "dev", null);
    const hint = { session_hint: { host: "claude-code", session_id: "s1" } };
    const { conn, reply } = await helloLater(sb, { credential: l.credential, ...hint });
    t.after(() => conn.close());
    await until(() => held() === 1, 3000);
    assert.equal(conn.pendingFrames(), 0, "not answered while pending");
    const { instance } = ids.bindStarted(l.launch, SESSION);
    assert.deepEqual((await reply)["caller"], {
      kind: "seat",
      line: "default",
      name: "dev",
      instance,
    });
  });

  // Fails if a held hello is accepted after the launch failed or timed out.
  it("refuses the held hello when the launch fails or times out", async (t) => {
    const { sb, ids, held } = await serve(t);
    for (const reason of ["failed", "timeout"] as const) {
      const l = ids.issueLaunchCredential("default", `f${reason.length}`, null);
      const { conn, reply } = await helloLater(sb, { credential: l.credential });
      t.after(() => conn.close());
      await until(() => held() === 1);
      ids.failLaunch(l.launch, reason);
      assert.equal(code(await reply), "bad_credential", reason);
    }
  });

  // Fails if the hello timeout (for connections that send nothing) cuts off a held hello.
  it("a held hello outlives the hello timeout", async (t) => {
    const { sb, ids } = await serve(t, { helloTimeoutMs: 150 });
    const l = ids.issueLaunchCredential("default", "slow", null);
    const { conn, reply } = await helloLater(sb, { credential: l.credential });
    t.after(() => conn.close());
    await sleep(400);
    ids.bindStarted(l.launch, SESSION);
    assert.equal((await reply)["ok"], true);
  });

  // Fails if held hellos are not bounded per launch and in all.
  it("bounds the hellos held per launch and in all", async (t) => {
    const { sb, ids, held: heldNow } = await serve(t);
    const l = ids.issueLaunchCredential("default", "busy", null);
    const held: { conn: RawConn; reply: Promise<Record<string, unknown>> }[] = [];
    for (let n = 0; n < MAX_HELD_PER_LAUNCH; n++)
      held.push(await helloLater(sb, { credential: l.credential }));
    t.after(() => {
      for (const h of held) {
        h.reply.catch(() => {}); // still held when the test ends
        h.conn.close();
      }
    });
    const over = await helloLater(sb, { credential: l.credential });
    t.after(() => over.conn.close());
    assert.equal(code(await over.reply), "limit_reached");
    assert.match(message(await over.reply), /limit per launch/);
    await until(() => over.conn.closed, 3000);
    // Fill the rest of the process-wide budget across other launches.
    let room = MAX_HELD - MAX_HELD_PER_LAUNCH;
    let seat = 0;
    while (room > 0) {
      const other = ids.issueLaunchCredential("default", `s${seat++}`, null);
      for (let n = 0; n < Math.min(MAX_HELD_PER_LAUNCH, room); n++) {
        held.push(await helloLater(sb, { credential: other.credential }));
      }
      room -= MAX_HELD_PER_LAUNCH;
    }
    await until(() => heldNow() === MAX_HELD);
    const last = ids.issueLaunchCredential("default", "last", null);
    const beyond = await helloLater(sb, { credential: last.credential });
    t.after(() => beyond.conn.close());
    assert.equal(code(await beyond.reply), "limit_reached");
    assert.match(message(await beyond.reply), /limit for the local process/);
    // Settling frees the budget.
    ids.bindStarted(l.launch, SESSION);
    await until(() => heldNow() === MAX_HELD - MAX_HELD_PER_LAUNCH, 3000);
    await until(
      async () => (await Promise.race([held[0]?.reply, sleep(10).then(() => null)])) !== null,
      3000,
    );
    const after = await helloLater(sb, { credential: last.credential });
    t.after(() => after.conn.close());
    ids.bindStarted(last.launch, { ...SESSION, sessionId: "sl" });
    assert.equal((await after.reply)["ok"], true);
  });
});

describe("held hellos and the credential's lifecycle (4.14)", () => {
  // Fails if a held hello is answered ok after a later launch revoked its credential, or the
  // stale launch's late started still binds.
  it("a later launch refuses the hellos held for the earlier one", async (t) => {
    const { sb, ids, held } = await serve(t);
    const a = ids.issueLaunchCredential("default", "dev", null);
    const h = await helloLater(sb, { credential: a.credential });
    t.after(() => h.conn.close());
    await until(() => held() === 1, 3000);
    ids.issueLaunchCredential("default", "dev", null);
    assert.equal(code(await h.reply), "bad_credential");
    assert.throws(() => ids.bindStarted(a.launch, SESSION));
    assert.equal(held(), 0);
  });

  // Fails if revoking during the hold (a registration or a rebind) lets the hello through.
  it("revoking the credential during the hold refuses the hello", async (t) => {
    const { sb, ids, held } = await serve(t);
    const a = ids.issueLaunchCredential("default", "dev", null);
    const h = await helloLater(sb, { credential: a.credential });
    t.after(() => h.conn.close());
    await until(() => held() === 1, 3000);
    ids.issueCredential("seat", "default", "dev");
    assert.equal(code(await h.reply), "bad_credential");
  });

  // Fails if a hello held for an earlier resume is still answered once a later resume
  // supersedes it (that resume's credential goes), or a hello held for the later resume is not
  // answered when it starts, or the session's earlier credential still connects after that.
  it("a later resume: the earlier one's hellos are refused, its own answered", async (t) => {
    const { sb, ids, held } = await serve(t);
    const a = ids.issueLaunchCredential("default", "dev", null);
    ids.bindStarted(a.launch, SESSION);
    const r1 = ids.issueLaunchCredential("default", "dev", { sessionId: "s1" });
    const hint = { session_hint: { host: "claude-code", session_id: "s1" } };
    const h1 = await helloLater(sb, { credential: r1.credential, ...hint });
    t.after(() => h1.conn.close());
    await until(() => held() === 1, 3000);
    const r2 = ids.issueLaunchCredential("default", "dev", { sessionId: "s1" });
    assert.equal(ids.launch(r1.launch)?.state, "superseded");
    assert.equal(code(await h1.reply), "bad_credential");
    const h2 = await helloLater(sb, { credential: r2.credential, ...hint });
    t.after(() => h2.conn.close());
    await until(() => held() === 1, 3000);
    ids.bindStarted(r2.launch, SESSION);
    assert.equal((await h2.reply)["ok"], true);
    assert.equal(ids.verifyCredential(a.credential), null);
  });

  // Fails if a credential revoked after the hold but before the hello is answered (while the
  // process table is walked) is accepted: identify must check it after its last await.
  it("a credential revoked while the caller is located is refused", async (t) => {
    let open: () => void = () => {};
    const gate = new Promise<void>((r) => {
      open = r;
    });
    let walking: () => void = () => {};
    const walked = new Promise<void>((r) => {
      walking = r;
    });
    class Gated extends ProcessSnapshots {
      override async current(): Promise<ProcessTable | null> {
        walking();
        await gate;
        return super.current();
      }
    }
    const { sb, ids, held } = await serve(t, { snapshots: new Gated() });
    const a = ids.issueLaunchCredential("default", "dev", null);
    const h = await helloLater(sb, { credential: a.credential, pid: process.pid });
    t.after(() => h.conn.close());
    await until(() => held() === 1);
    ids.bindStarted(a.launch, SESSION);
    await walked;
    ids.issueCredential("seat", "default", "dev");
    open();
    assert.equal(code(await h.reply), "bad_credential");
  });

  // Fails if a held connection that closes keeps its slot until the launch
  // settles: the real instance's own hello would then get limit_reached.
  it("a held connection that closes releases its slot", async (t) => {
    const { sb, ids, held } = await serve(t);
    const l = ids.issueLaunchCredential("default", "dev", null);
    const gone: RawConn[] = [];
    for (let n = 0; n < MAX_HELD_PER_LAUNCH; n++) {
      const h = await helloLater(sb, { credential: l.credential });
      h.reply.catch(() => {}); // never answered: the connection goes first
      gone.push(h.conn);
    }
    await until(() => held() === MAX_HELD_PER_LAUNCH, 3000);
    for (const c of gone) c.close();
    await until(() => held() === 0, 3000);
    const real = await helloLater(sb, { credential: l.credential });
    t.after(() => real.conn.close());
    await until(() => held() === 1, 3000);
    ids.bindStarted(l.launch, SESSION);
    assert.equal((await real.reply)["ok"], true);
  });

  // Fails if the hold's limit is not read from config.json's launch_timeout_seconds (each
  // time: the file can change while the process runs), or has no default without the file.
  it("the hold's limit comes from config.json", (t) => {
    const dir = scratch(t);
    const store = Store.open(join(dir, "local.db"));
    t.after(() => store.close());
    const parts = fileParts(openFileStores(dir, store, () => {}));
    assert.equal(parts.launchTimeoutMs(), 60_000, "the initial value");
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({ version: 1, launcher: { launch_timeout_seconds: 7 } }),
      { mode: 0o600 },
    );
    assert.equal(parts.launchTimeoutMs(), 7_000);
  });

  // Fails if a launch nobody settles holds a hello forever, or the deadline
  // changes the launch's state (the launcher owns failLaunch).
  it("a hello is held at most the launch time limit", async (t) => {
    const { sb, ids, held } = await serve(t, { launchTimeoutMs: () => 200 });
    const l = ids.issueLaunchCredential("default", "dev", null);
    const h = await helloLater(sb, { credential: l.credential });
    t.after(() => h.conn.close());
    const started = Date.now();
    assert.equal(code(await h.reply), "bad_credential");
    assert.ok(Date.now() - started >= 150, "not before the limit");
    assert.equal(held(), 0);
    assert.equal(ids.launch(l.launch)?.state, "pending", "the launch is left as it is");
  });

  // Fails if a failed resume makes the session's still valid credential refused.
  it("after a failed resume, the session's credential still connects", async (t) => {
    const { sb, ids } = await serve(t);
    const a = ids.issueLaunchCredential("default", "dev", null);
    ids.bindStarted(a.launch, SESSION);
    const r = ids.issueLaunchCredential("default", "dev", { sessionId: "s1" });
    ids.failLaunch(r.launch, "failed");
    const hint = { session_hint: { host: "claude-code", session_id: "s1" } };
    const h = await helloLater(sb, { credential: a.credential, ...hint });
    t.after(() => h.conn.close());
    assert.equal((await h.reply)["ok"], true);
  });
});

describe("migration of the launches (schema)", () => {
  /** A store at the schema version before the launches migration, with a registered seat. */
  function before(t: TestContext): string {
    const path = join(scratch(t), "local.db");
    const db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL");
    for (const m of MIGRATIONS.slice(0, LAUNCH_MIGRATION)) db.exec(m);
    db.exec(`PRAGMA user_version = ${LAUNCH_MIGRATION}`);
    db.prepare(
      `INSERT INTO instances (line, seat, host, session_id, capabilities, created)
       VALUES ('default', 'kept', 'claude-code', 'sk', '{"push":[],"take":[],"confirms":false}', 'x')`,
    ).run();
    db.prepare(
      "INSERT INTO seats (line, name, registered_by, instance_seq, created) VALUES ('default', 'kept', 'operator', 1, 'x')",
    ).run();
    db.prepare(
      "INSERT INTO credentials (id, hash, kind, line, name, created) VALUES ('ck', x'00', 'seat', 'default', 'kept', 'x')",
    ).run();
    db.close();
    return path;
  }

  // Fails if upgrading loses seats, or the rebuilt table does not accept declared seats.
  it("upgrades an existing store, keeping its seats", (t) => {
    const path = before(t);
    const store = Store.open(path);
    t.after(() => store.close());
    assert.equal(store.settings()["user_version"], MIGRATIONS.length);
    assert.equal(store.identities.seat("default", "kept")?.registeredBy, "operator");
    assert.equal(
      store.identities.seat("default", "kept")?.instance?.sessionId,
      "sk",
      "the seat's current instance is kept",
    );
    assert.ok(store.identities.credentialValid("ck"), "its credential is kept");
    store.identities.issueLaunchCredential("default", "decl", null);
    assert.equal(store.identities.seat("default", "decl")?.registeredBy, "declared");
  });

  // Fails if a crash in the middle of the rebuild leaves a half-migrated store: the transaction
  // must roll back to the old version, the old table intact.
  it("a crash in the middle of the rebuild rolls back", (t) => {
    const path = before(t);
    const r = spawnSync(process.execPath, [CRASH, path, String(LAUNCH_MIGRATION + 1)], {
      timeout: 15000,
    });
    assert.equal(r.signal, "SIGKILL", `killed inside the migration (${r.stderr})`);
    const raw = new DatabaseSync(path);
    assert.equal(
      Object.values(raw.prepare("PRAGMA user_version").get() ?? {})[0],
      LAUNCH_MIGRATION,
    );
    const tables = (
      raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((x) => x.name);
    assert.ok(tables.includes("seats"));
    assert.ok(!tables.includes("seats_new") && !tables.includes("launches"), tables.join(","));
    assert.equal((raw.prepare("SELECT count(*) AS n FROM seats").get() as { n: number }).n, 1);
    raw.close();
    const store = Store.open(path);
    t.after(() => store.close());
    assert.equal(
      store.identities.seat("default", "kept")?.registeredBy,
      "operator",
      "migrates on the next open",
    );
  });
});
