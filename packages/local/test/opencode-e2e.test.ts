// The OpenCode adapter against a real local process, running a fake opencode on the seat's PATH: its
// version, its server and `acp` (fake-acp.ts), which answers by the tool it is given. No
// real host is ever run.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { connectAdapter } from "../src/adapters/claude-code/wire.ts";
import { OpenCodeAdapter } from "../src/adapters/opencode/adapter.ts";
import { toolReady } from "../src/adapters/opencode/tool-ready.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { fakeAcp, type Scenario } from "./fake-acp.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  until,
  writeFileSync,
} from "./helpers.ts";

assertNotRoot();

/** An `opencode` in a directory of its own: what is asked before a batch, and then the fake agent. */
function program(t: TestContext, agent: ReturnType<typeof fakeAcp>): string {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), "bl-opencode-bin-")));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const [script, dir] = agent.args;
  writeFileSync(
    join(bin, "opencode"),
    `#!${process.execPath}
import { createServer } from "node:http";
const args = process.argv.slice(2);
const ours = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}");
if (args[0] === "--version") console.log("2.6.7");
else if (args[0] === "serve") {
  const has = {
    "/api/plugin": [{ id: "opencode.provider.opencode" }],
    "/api/config": [{ info: ours }],
    "/api/agent": [{ id: "build", permissions: ours.agents.build.permissions }],
    "/api/integration": [{ id: "opencode", connections: [] }],
  };
  const server = createServer((q, r) =>
    r.end(JSON.stringify({ data: has[new URL(q.url, "http://x").pathname] })),
  ).listen(0, "127.0.0.1", () =>
    console.log(JSON.stringify({ url: "http://127.0.0.1:" + server.address().port })),
  );
  process.stdin.resume().on("end", () => process.exit(0));
}
else if (args[0] === "acp") {
  process.argv.splice(2, process.argv.length, ${JSON.stringify(dir)}, "acp");
  import(${JSON.stringify(script)});
} else process.exit(2);
`,
    { mode: 0o755 },
  );
  return bin;
}

async function rig(
  t: TestContext,
  scenario: Scenario,
  toolMs?: number,
  more: Record<string, string> = {},
  mode?: string,
) {
  // The first to be undone, though made last: a batch that still runs writes into the fake's place.
  let stop = async () => {};
  t.after(() => stop());
  const agent = fakeAcp(t, scenario);
  const bin = program(t, agent);
  const sb = new Sandbox(t);
  const cwd = join(realpathSync(sb.home), "work");
  mkdirSync(cwd);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const own = { mode: 0o600 };
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), own);
  /** The seat as config.json declares it, with these variables besides. */
  const declare = (env: Record<string, string>) => {
    const start = {
      ...{ argv: ["opencode"], cwd, prompt: "You are the be seat." },
      ...(mode === undefined ? {} : { permission_mode: mode }),
    };
    const its = { ...start, env: { PATH: `${bin}:/usr/bin:/bin`, ...env } };
    const seats = [
      { line: "default", name: "be", kind: "opencode", run: "on_message", start: its },
    ];
    const adapters = { opencode: { enabled: true, builtin: false } };
    const doc = JSON.stringify({ version: 1, adapters, seats });
    writeFileSync(join(sb.home, "config.json"), doc, own);
  };
  declare(more);
  const begin = async () => {
    const made = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await made.start(identity(sb.home));
    return made;
  };
  const local = await begin();
  const logs: string[] = [];
  const adapter = new OpenCodeAdapter({
    connect: (hello) => connectAdapter(hello, { home: sb.home }),
    ...{ version: "0.0.0", pid: process.pid, scanIntervalMs: 3_600_000 },
    ...(toolMs === undefined ? {} : { toolReady: () => toolReady(toolMs) }),
    ...{ backoffMinMs: 10, backoffMaxMs: 50, log: (line: string) => logs.push(line) },
  });
  const running = adapter.run();
  stop = async () => {
    adapter.stop();
    await running;
  };
  return { agent, sb, store: local.store as Store, logs, local, begin, declare };
}

/** The person's own connection, and the seat `orch`, which sends and is answered. */
async function asOrch(t: TestContext, r: Awaited<ReturnType<typeof rig>>) {
  const op = await r.sb.raw();
  t.after(() => op.close());
  assert.equal((await op.helloReply())["ok"], true);
  assert.equal((await op.request("seat.register", { name: "orch" }))["ok"], true);
  const { credential } = r.store.identities.issueCredential("seat", "default", "orch");
  const orch = await r.sb.raw();
  t.after(() => orch.close());
  assert.equal((await orch.helloReply({ credential }))["ok"], true);
  return { op, orch };
}

describe("the OpenCode adapter against a local process", () => {
  // Fails if the adapter cannot connect with what it declares, a message does not start the seat, or
  // reach it, or its answer by batolin's tool, over the seat's own endpoint, does not come back; or
  // the next message begins another session.
  it("a message starts the seat, it answers by the tool, and goes on in its session", async (t) => {
    // Its tool is there only a while after the session is.
    const r = await rig(t, { replies: "Looks right.", toolAfter: 500 });
    const { orch } = await asOrch(t, r);
    const answers = () =>
      r.store.events().filter((e) => e.type === "accepted" && e.subject === "seat.orch");
    for (const [n, body] of ["Look at it.", "And once more."].entries()) {
      const sent = await orch.request("msg.publish", { subject: "seat.be", body });
      assert.equal(sent["ok"], true, JSON.stringify(sent));
      await until(() => answers().length === n + 1, 60_000).catch(() =>
        assert.fail(`no answer: ${JSON.stringify(r.agent.told())}\n${r.logs.join("\n")}`),
      );
    }
    assert.ok(answers().every((e) => e.from?.kind === "seat" && e.from.name === "be"));
    const turns = r.agent.turns();
    assert.equal(turns[0]?.text, "You are the be seat.");
    assert.match(turns.map((x) => x.text).join("\n"), /Look at it\..*And once more\./s);
    assert.equal(new Set(turns.map((x) => x.session)).size, 1, "the same session goes on");
    assert.ok(turns.length > 1 && turns.every((x) => x.tool), "each turn begins with the tool");
    assert.equal(r.store.identities.seat("default", "be")?.instance?.ended, null);
  });

  // Fails if a message goes to a session whose tool did not start, or came late, which could not
  // answer it; if that is not told; or if the message is lost by it, or comes twice.
  for (const [what, fails] of [
    ["does not start", { toolFails: true }],
    ["comes after OpenCode's limit", { toolAfter: 6_000 }],
  ] as const)
    it(`a tool that ${what}: nothing is sent, it is told, and the message comes later`, async (t) => {
      const replies = "Looks right.";
      const r = await rig(t, { replies, ...fails }, 3_000);
      const { op, orch } = await asOrch(t, r);
      const sent = await orch.request("msg.publish", { subject: "seat.be", body: "Look at it." });
      assert.equal(sent["ok"], true, JSON.stringify(sent));
      const launcher = async () => {
        const { result } = await op.request("status.get", { seat: "be" });
        const [be] = result as Record<string, unknown>[];
        return JSON.stringify(be?.["launcher"] ?? null);
      };
      let told = "";
      await until(async () => {
        told = await launcher();
        return told.includes("did not have batolin's tool");
      }, 30_000).catch(() => assert.fail(`not told: ${told}\n${r.logs.join("\n")}`));
      assert.deepEqual(r.agent.turns(), [], "no turn without the tool");
      r.agent.set({ replies });
      const answers = () =>
        r.store.events().filter((e) => e.type === "accepted" && e.subject === "seat.orch");
      await until(() => answers().length === 1, 60_000).catch(() =>
        assert.fail(`no answer: ${JSON.stringify(r.agent.told())}\n${r.logs.join("\n")}`),
      );
      const turns = r.agent.turns();
      assert.ok(turns.every((x) => x.tool));
      assert.equal(turns.filter((x) => x.text.includes("Look at it.")).length, 1);
    });

  // Fails if a seat whose start.env did not change begins anew after a restart of the local process,
  // or one whose value did goes on with the old conversation; or if a message that comes then is
  // lost, or its batch is run without the value; in the mode that skips confirmation too (#943).
  for (const [what, key, sessions, mode] of [
    ["the same value", "one", 1],
    ["another value", "two", 2],
    ["a seat in full, the same value", "one", 1, "full"],
  ] as const)
    it(`after a restart, ${what} in start.env: ${sessions === 1 ? "goes on" : "begins anew"}`, async (t) => {
      const r = await rig(t, { replies: "Done." }, undefined, { MARK: "one" }, mode);
      const first = await asOrch(t, r);
      const send = async (from: typeof first.orch, body: string) => {
        const sent = await from.request("msg.publish", { subject: "seat.be", body });
        assert.equal(sent["ok"], true, JSON.stringify(sent));
      };
      const has = (body: string) => r.agent.turns().filter((x) => x.text.includes(body));
      await send(first.orch, "Before.");
      await until(() => r.agent.told().length === 1, 60_000);
      r.local.stop();
      r.declare({ MARK: key });
      const again = await r.begin();
      const orch = await asOrch(t, { ...r, store: again.store as Store }).catch((e) =>
        assert.fail(e),
      );
      await send(orch.orch, "After.");
      await until(() => r.agent.told().length === 2, 60_000).catch(() =>
        assert.fail(`${JSON.stringify(r.agent.turns())}\n${r.logs.join("\n")}`),
      );
      assert.equal(has("After.").length, 1);
      assert.equal(new Set(r.agent.turns().map((x) => x.session)).size, sessions);
      assert.equal(r.agent.starts().at(-1)?.mark, key);
    });

  // Fails if a seat that others on its line kept from answering still cannot once they have left, or
  // needs another conversation for it (#989).
  it("others on the line, and gone: the next batch has its tool again", async (t) => {
    const r = await rig(t, { replies: "Done." });
    const { orch } = await asOrch(t, r);
    const ask = async (body: string) =>
      assert.equal((await orch.request("msg.publish", { subject: "seat.be", body }))["ok"], true);
    await ask("Before.");
    await until(() => r.agent.told().length === 1, 60_000);
    const instance = r.store.identities.seat("default", "be")?.instance?.instance as string;
    const blocked = () => r.local.launcher?.replyBlocked("default", "be", instance);
    r.store.cloudLines.setJoined(["default"]);
    r.store.cloudLines.put({
      ...{ line: "default", version: 1, retention_days: 14, rulesProblem: null },
      ...{ rulesText: JSON.stringify({ version: 1 }), names: [], subscriptions: [] },
      ...{ view: "owner" as const, owner: "corp:alice" },
      collaborators: [{ user: "corp:bob", name: "Bob", prefix: "b-" }],
    });
    assert.equal(blocked(), "collaborators");
    r.store.cloudLines.setJoined([]);
    assert.equal(blocked(), null);
    // As it is idle: given to a session at work, a message goes without what is only to come along.
    await until(() => r.local.states?.view("default", "be")?.state === "idle", 30_000);
    await ask("After.");
    await until(() => r.agent.told().length === 2, 60_000).catch(() =>
      assert.fail(`${JSON.stringify(r.agent.turns())}\n${r.logs.join("\n")}`),
    );
    const after = r.agent.turns().filter((x) => x.text.includes("After."));
    assert.equal(after.length, 1);
    assert.match(after[0]?.text ?? "", /nobody else takes part in line default any more/);
    assert.equal(new Set(r.agent.turns().map((x) => x.session)).size, 1, "the same conversation");
  });

  // Fails if what comes for a seat whose environment is not known at the moment is given to its
  // adapter, which cannot run it, and is told to have failed.
  it("after a restart with a config.json that is not valid: a message waits for it", async (t) => {
    const r = await rig(t, { replies: "Done." }, undefined, { MARK: "one" });
    const first = await asOrch(t, r);
    const send = async (from: typeof first.orch, body: string) => {
      const sent = await from.request("msg.publish", { subject: "seat.be", body });
      assert.equal(sent["ok"], true, JSON.stringify(sent));
      return (sent["result"] as { id: string }).id;
    };
    await send(first.orch, "Before.");
    await until(() => r.agent.told().length === 1, 60_000);
    r.local.stop();
    writeFileSync(join(r.sb.home, "config.json"), "{", { mode: 0o600 });
    const again = await r.begin();
    const store = again.store as Store;
    const { orch } = await asOrch(t, { ...r, store });
    await until(() => again.adapters?.online("opencode") === true, 30_000);
    const id = await send(orch, "After.");
    await new Promise((done) => setTimeout(done, 1_000));
    const queued = store.messaging.queueOf("default", "be", ["queued"]).map((d) => d.messageId);
    assert.ok(queued.includes(id), r.logs.join("\n"));
    assert.equal(r.agent.turns().filter((x) => x.text.includes("After.")).length, 0);
    r.declare({ MARK: "one" });
    await until(() => r.agent.told().length === 2, 90_000);
    assert.equal(r.agent.turns().filter((x) => x.text.includes("After.")).length, 1);
    assert.equal(new Set(r.agent.turns().map((x) => x.session)).size, 1, "the same conversation");
  });
});
