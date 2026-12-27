// The Codex adapter against a real local process, running the fake codex on the seat's PATH
// (fake-codex.ts): a declared seat started, a message sent to it, a start Codex refuses.

import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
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
  options: Record<string, string> = {},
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
      options,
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
  return { f, sb, store, adapter, instance, local };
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
    assert.match(second?.stdin ?? "", /^\[batolin\] [12] messages?/);
    assert.match(second?.stdin ?? "", /Look at it\./);
    assert.ok(!second?.argv.some((a) => a.includes("Look at it.")), "never in argv");
    // The declared mode on every batch: by itself, or with the seat's own endpoint let through.
    const args = second?.argv.join(" ") ?? "";
    if (process.platform === "darwin") {
      const own = join(realpathSync(r.sb.home), "s");
      assert.match(args, /extends=":read-only"/);
      assert.ok(args.includes(`unix_sockets={"${own}/`), args);
      // Told what its sandbox reaches as it is told its seat (4.14).
      assert.match(second?.stdin ?? "", /reaches batolin and nothing else on the network/);
    } else {
      assert.match(args, / -s read-only /);
      assert.doesNotMatch(second?.stdin ?? "", /nothing else on the network/);
    }
    assert.equal(r.instance()?.ended, null);
  });

  // Fails if a seat that others on its line kept from answering still cannot once they have left, or
  // needs another conversation for it (#989).
  it("others on the line, and gone: the next batch is let through again", {
    skip: process.platform !== "darwin" && "Codex's sandbox is let through on macOS only (4.11)",
  }, async (t) => {
    const r = await rig(t, "repo");
    await until(() => r.instance() !== null);
    await r.adapter.scanOnce();
    const own = join(realpathSync(r.sb.home), "s");
    const last = () => r.f.calls().at(-1)?.argv.join(" ") ?? "";
    assert.ok(last().includes(`unix_sockets={"${own}/`), last());
    const op = await r.sb.raw();
    t.after(() => op.close());
    assert.equal((await op.helloReply())["ok"], true);
    const blocked = async () => {
      const got = (await op.request("status.get", { seat: "be" }))["result"] as object[];
      return (got[0] as { reply_blocked: string | null }).reply_blocked;
    };
    r.store.cloudLines.setJoined(["default"]);
    r.store.cloudLines.put({
      ...{ line: "default", version: 1, retention_days: 14, rulesProblem: null },
      ...{ rulesText: JSON.stringify({ version: 1 }), names: [], subscriptions: [] },
      ...{ view: "owner" as const, owner: "corp:alice" },
      collaborators: [{ user: "corp:bob", name: "Bob", prefix: "b-" }],
    });
    assert.equal(await blocked(), "collaborators");
    r.store.cloudLines.setJoined([]);
    assert.equal(await blocked(), null);
    // As it is idle: given to a session at work, a message goes without what is only to come along.
    await until(() => r.local.states?.view("default", "be")?.state === "idle", 30_000);
    const sent = await op.request("msg.publish", { subject: "seat.be", body: "After." });
    assert.equal(sent["ok"], true, JSON.stringify(sent));
    await until(() => r.f.calls().length === 2);
    assert.match(r.f.calls()[1]?.stdin ?? "", /nobody else takes part in line default any more/);
    assert.ok(last().includes(`unix_sockets={"${own}/`), last());
    assert.equal(r.f.calls()[1]?.session, r.f.calls()[0]?.session, "the same conversation");
  });

  // Fails if a seat that writes no mode runs in whatever the user's own Codex settings say, or its
  // status does not say why it cannot answer, where it cannot; or says so of one that can.
  it("no mode written: read-only; status says whether it can answer", async (t) => {
    const mac = process.platform === "darwin";
    const op = async (r: Awaited<ReturnType<typeof rig>>) => {
      const c = await r.sb.raw();
      t.after(() => c.close());
      await c.helloReply();
      const got = (await c.request("status.get", { seat: "be" }))["result"] as object[];
      return (got[0] as { reply_blocked: string | null }).reply_blocked;
    };
    const none = await rig(t, "repo", {}, null);
    await until(() => none.instance() !== null);
    assert.match(
      none.f.calls()[0]?.argv.join(" ") ?? "",
      mac ? /extends=":read-only"/ : / -s read-only /,
    );
    assert.equal(await op(none), mac ? null : "platform");
    const denied = await rig(t, "repo", {}, null, { batolin_socket: "deny" });
    await until(() => denied.instance() !== null);
    assert.match(denied.f.calls()[0]?.argv.join(" ") ?? "", / -s read-only /);
    assert.equal(await op(denied), mac ? "declared" : "platform");
    const free = await rig(t, "repo", {}, "danger-full-access");
    await until(() => free.instance() !== null);
    assert.equal(await op(free), null);
  });

  it("a directory that is no git repository: the launch fails, and is not waited out", async (t) => {
    const r = await rig(t, "plain");
    await until(() => r.store.identities.latestLaunch("default", "be")?.state === "failed");
    assert.equal(r.instance(), null);
  });
});
