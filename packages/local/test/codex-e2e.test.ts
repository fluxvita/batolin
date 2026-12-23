// The Codex adapter against a real local process, running the fake codex on the seat's PATH
// (fake-codex.ts): a declared seat started, a message sent to it, a start Codex refuses.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { connectAdapter } from "../src/adapters/claude-code/wire.ts";
import { CodexAdapter } from "../src/adapters/codex/adapter.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { fakeCodex, type Scenario } from "./fake-codex.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  until,
  writeFileSync,
} from "./helpers.ts";

assertNotRoot();

async function rig(
  t: TestContext,
  where: "repo" | "plain",
  scenario: Scenario = {},
  mode: string | null = "read-only",
) {
  const f = fakeCodex(t, scenario);
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
    mode: 0o600,
  });
  const be = {
    line: "default",
    name: "be",
    kind: "codex",
    run: "always",
    start: {
      argv: ["codex"],
      cwd: f[where],
      prompt: "You are the be seat.",
      ...(mode === null ? {} : { permission_mode: mode }),
      env: { PATH: `${f.bin}:/usr/bin:/bin`, CODEX_HOME: f.home },
    },
  };
  // Its account is a CODEX_HOME of the test's, named by the seat (4.11): ~/.codex is not taken in.
  const adapters = { codex: { scan: [{ CODEX_HOME: f.home }] } };
  writeFileSync(
    join(sb.home, "config.json"),
    JSON.stringify({ version: 1, adapters, seats: [be] }),
    { mode: 0o600 },
  );
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const adapter = new CodexAdapter({
    connect: (hello) => connectAdapter(hello, { home: sb.home }),
    version: "0.0.0",
    pid: process.pid,
    scanIntervalMs: 3_600_000,
    backoffMinMs: 10,
    backoffMaxMs: 50,
    log: () => {},
  });
  const running = adapter.run();
  t.after(async () => {
    adapter.stop();
    await running;
  });
  const instance = () => store.identities.seat("default", "be")?.instance ?? null;
  return { f, sb, store, adapter, instance };
}

describe("the Codex adapter against a local process", () => {
  it("a seat started, then a message to it: two batches of one session", async (t) => {
    const r = await rig(t, "repo");
    await until(() => r.instance() !== null);
    const first = r.f.calls()[0];
    assert.equal(first?.stdin, "You are the be seat.");
    assert.equal(first?.home, r.f.home);
    assert.equal(first?.seat, "be", "the seat's variables reach the process");
    assert.equal(r.instance()?.sessionId, first?.session);
    assert.equal(r.instance()?.hostPid, null);
    assert.deepEqual({ ...r.instance()?.hostEnv }, { CODEX_HOME: r.f.home });
    await r.adapter.scanOnce();

    const op = await r.sb.raw();
    t.after(() => op.close());
    assert.equal((await op.helloReply())["ok"], true);
    assert.equal((await op.request("seat.register", { name: "orch" }))["ok"], true);
    const { credential } = r.store.identities.issueCredential("seat", "default", "orch");
    const orch = await r.sb.raw();
    t.after(() => orch.close());
    assert.equal((await orch.helloReply({ credential }))["ok"], true);
    const sent = await orch.request("msg.publish", { subject: "seat.be", body: "Look at it." });
    assert.equal(sent["ok"], true, JSON.stringify(sent));
    await until(() => r.f.calls().length === 2);
    const second = r.f.calls()[1];
    assert.equal(second?.session, first?.session, "the same session goes on");
    assert.match(second?.stdin ?? "", /^\[batolin\] 1 message/);
    assert.match(second?.stdin ?? "", /Look at it\./);
    assert.ok(!second?.argv.some((a) => a.includes("Look at it.")), "never in argv");
    assert.ok(second?.argv.includes("read-only"), "the declared mode on every batch");
    assert.equal(r.instance()?.ended, null);
  });

  // Fails if a seat that writes no mode runs in whatever the user's own Codex settings say, or its
  // status does not say that it cannot answer; or says so of one without a sandbox.
  it("no mode written: read-only; status says it cannot answer", async (t) => {
    const op = async (r: Awaited<ReturnType<typeof rig>>) => {
      const c = await r.sb.raw();
      t.after(() => c.close());
      await c.helloReply();
      const got = (await c.request("status.get", { seat: "be" }))["result"] as object[];
      return got[0] as { reply_blocked: string | null };
    };
    const none = await rig(t, "repo", {}, null);
    await until(() => none.instance() !== null);
    const argv = none.f.calls()[0]?.argv ?? [];
    assert.equal(argv[argv.indexOf("-s") + 1], "read-only");
    assert.equal((await op(none)).reply_blocked, "sandbox");
    const free = await rig(t, "repo", {}, "danger-full-access");
    await until(() => free.instance() !== null);
    assert.equal((await op(free)).reply_blocked, null);
    // Not started yet: by what is declared.
    const failed = await rig(t, "plain", {}, null);
    await until(() => failed.store.identities.latestLaunch("default", "be")?.state === "failed");
    assert.equal((await op(failed)).reply_blocked, "sandbox");
  });

  it("a directory that is no git repository: the launch fails, and is not waited out", async (t) => {
    const r = await rig(t, "plain");
    await until(() => r.store.identities.latestLaunch("default", "be")?.state === "failed");
    assert.equal(r.instance(), null);
  });
});
