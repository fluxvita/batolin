// The OpenCode adapter against a real local process, running a fake opencode on the seat's PATH: its
// version, its `debug` commands and `acp` (fake-acp.ts), which answers by the tool it is given. No
// real host is ever run.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { connectAdapter } from "../src/adapters/claude-code/wire.ts";
import { OpenCodeAdapter } from "../src/adapters/opencode/adapter.ts";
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
const args = process.argv.slice(2);
const ours = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}");
if (args[0] === "--version") console.log("2.6.7");
else if (args.includes("config")) console.log(JSON.stringify([{ info: ours }]));
else if (args.includes("agents"))
  console.log(JSON.stringify([{ id: "build", permissions: ours.agents.build.permissions }]));
else if (args[0] === "acp") {
  process.argv.splice(2, process.argv.length, ${JSON.stringify(dir)}, "acp");
  import(${JSON.stringify(script)});
} else process.exit(2);
`,
    { mode: 0o755 },
  );
  return bin;
}

async function rig(t: TestContext, scenario: Scenario) {
  const agent = fakeAcp(t, scenario);
  const bin = program(t, agent);
  const sb = new Sandbox(t);
  const cwd = join(realpathSync(sb.home), "work");
  mkdirSync(cwd);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const own = { mode: 0o600 };
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), own);
  const env = { PATH: `${bin}:/usr/bin:/bin` };
  const start = { argv: ["opencode"], cwd, prompt: "You are the be seat.", env };
  const seats = [{ line: "default", name: "be", kind: "opencode", run: "on_message", start }];
  const adapters = { opencode: { enabled: true, builtin: false } };
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, adapters, seats }), own);
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const logs: string[] = [];
  const adapter = new OpenCodeAdapter({
    connect: (hello) => connectAdapter(hello, { home: sb.home }),
    ...{ version: "0.0.0", pid: process.pid, scanIntervalMs: 3_600_000 },
    ...{ backoffMinMs: 10, backoffMaxMs: 50, log: (line: string) => logs.push(line) },
  });
  const running = adapter.run();
  t.after(async () => {
    adapter.stop();
    await running;
  });
  return { agent, sb, store: local.store as Store, logs };
}

describe("the OpenCode adapter against a local process", () => {
  // Fails if the adapter cannot connect with what it declares, a message does not start the seat, or
  // reach it, or its answer by batolin's tool, over the seat's own endpoint, does not come back; or
  // the next message begins another session.
  it("a message starts the seat, it answers by the tool, and goes on in its session", async (t) => {
    // Its server takes longer than a turn waits for one.
    const r = await rig(t, { replies: "Looks right.", toolAfter: 500 });
    const op = await r.sb.raw();
    t.after(() => op.close());
    assert.equal((await op.helloReply())["ok"], true);
    assert.equal((await op.request("seat.register", { name: "orch" }))["ok"], true);
    const { credential } = r.store.identities.issueCredential("seat", "default", "orch");
    const orch = await r.sb.raw();
    t.after(() => orch.close());
    assert.equal((await orch.helloReply({ credential }))["ok"], true);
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
});
