import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { connectAdapter } from "../src/adapters/claude-code/wire.ts";
import { DshAdapter } from "../src/adapters/dsh/adapter.ts";
import type { BatchOptions } from "../src/adapters/dsh/batch.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  TEST_HOME,
  until,
  writeFileSync,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

assertNotRoot();

// A seat of a host whose accounts a person takes in (4.8 "账号要先接入", dsh): started only in an
// account taken in; its instance ended once its account is not, its messages kept, the same
// session resumed once it is again. The real dsh adapter against a real local process; the
// batches are played, no dsh is run and nothing under ~/.dsh is read.

const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

async function rig(t: TestContext, dsh: unknown, env: Record<string, string> = {}) {
  const sb = new Sandbox(t);
  const dir = mkdtempSync(join(tmpdir(), "bl-acc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
    mode: 0o600,
  });
  let generation = 0;
  /** config.json with this `adapters.dsh` (none: undefined), adopted. */
  const configure = (value: unknown, seatEnv = env) => {
    const path = join(sb.home, "config.json");
    const start = {
      argv: ["dsh", "--profile", "batolin"],
      // A test's data directory is in a temporary one, which dsh's sandbox writes (4.8).
      permission_mode: "danger-full-access",
      cwd: dir,
      prompt: "begin",
      env: seatEnv,
      options: { provider: "p", model: "m" },
    };
    const seats = [{ line: "default", name: "review", kind: "dsh", run: "always", start }];
    const adapters = value === undefined ? {} : { dsh: value };
    writeFileSync(path, JSON.stringify({ version: 1, seats, adapters }), { mode: 0o600 });
    const at = new Date(Date.now() + 1000 * ++generation);
    utimesSync(path, at, at);
  };
  configure(dsh);
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const batches: BatchOptions[] = [];
  let hold: Promise<void> | null = null;
  const start = async () => {
    const adapter = new DshAdapter({
      connect: (hello) => connectAdapter(hello, { home: sb.home }),
      version: "0.0.0",
      pid: process.pid,
      log: () => {},
      env: { DSH_HOME: home, HOME: "/nonexistent" },
      scanIntervalMs: 20,
      runBatch: async (o) => {
        batches.push(o);
        const at = o.env["DSH_HOME"] || home;
        mkdirSync(join(at, "sessions", "-w-", o.sessionId), { recursive: true });
        o.onRead?.();
        o.onEvent?.("assistant/message", {});
        await hold;
        return {
          read: true,
          failure: null,
          turnEnd: "completed",
          turnError: null,
          timedOut: false,
          exit: 0,
          signal: null,
          error: null,
        };
      },
    });
    const running = adapter.run();
    let up = true;
    const stop = async () => {
      if (!up) return;
      up = false;
      adapter.stop();
      await running;
      await until(() => local.adapters?.online("dsh") !== true);
    };
    t.after(stop);
    await until(() => local.adapters?.hasList("dsh") === true);
    return stop;
  };
  const op = await sb.raw();
  t.after(() => op.close());
  await op.hello();
  /** Has the local process look at config.json now. */
  const adopt = async () => {
    ok(await op.request("rules.check"));
    await settle(50);
  };
  store.identities.newInstance(
    "default",
    "orch",
    "operator",
    { push: [], take: [], confirms: false },
    { host: null, sessionId: null, hostPid: null, hostStart: null },
  );
  const { credential } = store.identities.issueCredential("seat", "default", "orch");
  const orch = await sb.raw();
  t.after(() => orch.close());
  await orch.helloReply({ credential });
  const send = async (body: string) =>
    ok(await orch.request("msg.publish", { subject: "seat.review", body }))["id"] as string;
  const status = async (conn = op) =>
    (
      (await conn.request("status.get", { seat: "review" }))["result"] as Record<string, unknown>[]
    )[0] as { state: string; launcher: Record<string, unknown> | null };
  const live = () => {
    const i = store.identities.seat("default", "review")?.instance;
    return i !== null && i !== undefined && i.ended === null;
  };
  return {
    dir,
    home,
    batches,
    configure,
    adopt,
    start,
    status,
    orch,
    send,
    live,
    /** What a sender waiting for the seat to be done with `id` is told. */
    waited: async (id: string) => {
      const w = { seat: "review", until: ["idle"], after: id, timeout_ms: 8000 };
      return code(await orch.request("seat.wait", w));
    },
    stage: (id: string) => store.messaging.delivery(id, "review")?.stage,
    hold: (p: Promise<void> | null) => {
      hold = p;
    },
  };
}

// Fails if a seat starts in ~/.dsh nobody took in, is not shown failed with what is missing, a
// session is told account directories, or taking the account in is not enough to start it.
test("no account taken in: not started, and why; taken in: started without seat clear", async (t) => {
  const r = await rig(t, undefined);
  await r.start();
  await settle();
  assert.equal(r.batches.length, 0);
  const s = await r.status();
  assert.equal(s.state, "failed");
  const why = { code: "account_not_taken_in", kind: "dsh", variable: "DSH_HOME" };
  assert.deepEqual(s.launcher, { ...why, wanted: null, accounts: [] });
  assert.deepEqual((await r.status(r.orch)).launcher, why, "a session: no directories");
  r.configure({ env: {} });
  await r.adopt();
  await until(() => r.batches.length === 1 && r.live());
});

// Fails if the only account taken in is used for a seat that names none, or names another; or
// one that names it as config.json does is not started.
test("another account is never picked: none written is the host's own default", async (t) => {
  const r = await rig(t, { scan: [{ DSH_HOME: "/work" }] });
  await r.start();
  await settle();
  assert.equal(r.batches.length, 0);
  assert.deepEqual((await r.status()).launcher?.["accounts"], ["/work"]);
  const mine = join(r.dir, "mine");
  // adapters.dsh.env naming a directory does not make it the seats' default either.
  r.configure({ env: { DSH_HOME: mine } });
  await r.adopt();
  await settle();
  assert.equal(r.batches.length, 0);
  assert.equal((await r.status()).launcher?.["wanted"], null);
  r.configure({ env: { DSH_HOME: mine } }, { DSH_HOME: join(r.dir, "other") });
  await r.adopt();
  assert.equal((await r.status()).launcher?.["wanted"], join(r.dir, "other"));
  r.configure({ env: { DSH_HOME: mine } }, { DSH_HOME: mine });
  await r.adopt();
  await until(() => r.batches.length === 1);
  assert.equal(r.batches[0]?.env["DSH_HOME"], mine);
});

// Fails if, its account taken out, a batch that runs is cut short, the instance goes on after it,
// a message is given to it or lost, or the account taken in again starts another session.
test("its account taken out: the batch finishes, messages wait, the same session goes on", async (t) => {
  const r = await rig(t, { env: {} });
  let finish: () => void = () => {};
  r.hold(
    new Promise((res) => {
      finish = res;
    }),
  );
  await r.start();
  await until(() => r.batches.length === 1 && r.live());
  const session = r.batches[0]?.sessionId;
  r.configure(undefined);
  await r.adopt();
  await settle();
  assert.equal(r.live(), true, "its batch still runs");
  assert.equal(r.batches[0]?.signal?.aborted, false);
  const id = await r.send("while away");
  finish();
  r.hold(null);
  await until(() => !r.live());
  await settle();
  assert.equal(r.batches.length, 1);
  assert.equal(r.stage(id), "queued");
  assert.equal((await r.status()).launcher?.["code"], "account_not_taken_in");
  r.configure({ env: {} });
  await r.adopt();
  await until(() => r.batches.some((b) => b.prompt.includes("while away")), 8000);
  assert.deepEqual([...new Set(r.batches.map((b) => b.sessionId))], [session]);
  assert.equal(r.batches.filter((b) => b.prompt.includes("while away")).length, 1);
});

// Fails if an instance in an account not taken in lives on when no adapter is there to stop it
// (none runs for a host with no account), and its seat never says what is wrong.
test("the last account taken out with no adapter there: ended all the same", async (t) => {
  const r = await rig(t, { env: {} });
  const stop = await r.start();
  await until(() => r.live());
  await settle();
  // One message in a batch that runs (its turn began, so it is done with, 4.14), one waiting for
  // that batch: handed over, and never started.
  r.hold(new Promise(() => {}));
  const ids = [await r.send("running"), await r.send("waiting")];
  await until(() => ids.every((id) => r.stage(id) === "handed"));
  const told = r.waited(ids[1] as string);
  await stop();
  r.hold(null);
  r.configure(undefined);
  await r.adopt();
  await until(() => !r.live());
  assert.equal(r.stage(ids[1] as string), "unconfirmed");
  assert.equal(await told, "delivery_unconfirmed");
  await settle();
  const s = await r.status();
  assert.deepEqual([s.state, s.launcher?.["code"]], ["failed", "account_not_taken_in"]);
  // The account and the adapter back: the seat goes on, without those two.
  const before = r.batches.length;
  r.configure({ env: {} });
  await r.adopt();
  await r.start();
  await until(() => r.live());
  await settle();
  assert.doesNotMatch(
    r.batches
      .slice(before)
      .map((b) => b.prompt)
      .join("\n"),
    /running|waiting/,
  );
});

// Fails if a seat that names no account is not started although the host's own default directory
// is taken in, by its name or by a link to it (what doctor says to run would answer that it is
// there already); it, or a later batch of it, runs under another name than the entry's, and is
// not the account the adapter lists; or a plain default entry is not used as it is.
test("the default account taken in by its directory's name: started under that name", async (t) => {
  const own = join(TEST_HOME, ".dsh");
  mkdirSync(own, { recursive: true });
  const link = join(mkdtempSync(join(tmpdir(), "bl-link-")), "dsh");
  symlinkSync(own, link);
  t.after(() => rmSync(dirname(link), { recursive: true, force: true }));
  for (const [dsh, as] of [
    [{ scan: [{ DSH_HOME: "/work" }, { DSH_HOME: own }] }, own],
    [{ scan: [{ DSH_HOME: link }, { DSH_HOME: own }] }, link],
    [{ env: { DSH_HOME: own }, scan: [{ DSH_HOME: link }] }, own],
    [{ env: {}, scan: [{ DSH_HOME: own }] }, undefined],
  ] as const) {
    const r = await rig(t, dsh);
    await r.start();
    await until(() => r.batches.length === 1 && r.live());
    await r.send("next");
    await until(() => r.batches.some((b) => b.prompt.includes("next")));
    assert.deepEqual(
      r.batches.map((b) => b.env["DSH_HOME"]),
      r.batches.map(() => as),
    );
    assert.equal(r.live(), true);
  }
});

// Fails if an instance that runs in the default account ends because the entry now names its
// directory (the same account), or one of another account counts for it.
test("running in the default account, then taken in by name: it goes on", async (t) => {
  const own = join(TEST_HOME, ".dsh");
  mkdirSync(own, { recursive: true });
  const r = await rig(t, { env: {} });
  await r.start();
  await until(() => r.batches.length === 1 && r.live());
  r.configure({ scan: [{ DSH_HOME: own }] });
  await r.adopt();
  await settle();
  assert.equal(r.live(), true);
  r.configure({ scan: [{ DSH_HOME: "/work" }] });
  await r.adopt();
  await until(() => !r.live());
});
