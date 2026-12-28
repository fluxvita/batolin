// Who a session of an ACP agent is to batolin (4.2, 4.14, decision 0027): the commands it runs in
// its turns reach the endpoint of its seat's launch (0044), which is in the agent's environment.
// The driver, a real local process and the real command line; a fake agent (fake-acp.ts).

import assert from "node:assert/strict";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runBatch } from "../src/adapters/acp/batch.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { fakeAcp } from "./fake-acp.ts";
import { identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";
import { ok } from "./world.ts";

const MAIN = fileURLToPath(new URL("../src/cli/main.ts", import.meta.url));

async function rig(t: TestContext) {
  const sb = new Sandbox(t);
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const { identities } = local.store as Store;
  const push = { push: ["turn" as const], take: [], confirms: false };
  const none = { host: null, sessionId: null, hostPid: null, hostStart: null };
  for (const name of ["dev", "coder"]) {
    identities.newInstance("default", name, "operator", push, { ...none });
  }
  const { launch } = identities.issueLaunchCredential("default", "coder", null);
  const endpoint = local.seatEndpoints.start(launch);
  assert.ok("path" in endpoint, JSON.stringify(endpoint));
  const dev = await sb.raw();
  t.after(() => dev.close());
  const { credential } = identities.issueCredential("seat", "default", "dev");
  await dev.helloReply({ credential });
  const f = fakeAcp(t);
  const started = (sessionId: string) => {
    identities.bindStarted(launch, { host: "x", sessionId, pid: null });
  };
  const batch = (resume: string | null, onSession: (id: string) => void) =>
    runBatch({
      ...{ exe: f.exe, args: f.args, cwd: f.dir, resume, prompt: "a batch", version: "0.0.0" },
      env: sb.env({ BATOLIN_SOCKET: endpoint.path }) as Record<string, string>,
      ...{ onSession, timeoutMs: 40_000 },
    });
  return { dev, f, started, batch };
}

// Fails if what a session sends in a later batch, whose process has no credential of its own and
// is in no process list of a host's, is not its seat's: refused, or taken for the operator's.
test("`batolin reply` in the first batch and in the second: the seat, not the operator", async (t) => {
  const { dev, f, started, batch } = await rig(t);
  const ask = async (body: string) =>
    ok(await dev.request("msg.publish", { subject: "seat.coder", body }))["id"] as string;
  const reply = (id: string, text: string) =>
    f.set({ runs: { argv: [process.execPath, MAIN, "reply", id], input: text } });

  reply(await ask("one?"), "one");
  // Its launch is over once the session is known, before the turn.
  const first = await batch(null, started);
  assert.deepEqual([first.stop, first.error], ["end_turn", null]);
  reply(await ask("two?"), "two");
  const second = await batch(first.sessionId, () => {});
  assert.deepEqual([second.stop, second.sessionId], ["end_turn", first.sessionId]);
  for (const r of f.ran()) assert.equal(r.status, 0, r.stderr);

  const queued = ok(await dev.request("queue.list", { seat: "dev" })) as unknown as {
    message: { body: string; from: { kind: string; name: string }; reply_to: string | null };
  }[];
  assert.deepEqual(
    queued.map((q) => [q.message.from.kind, q.message.from.name, q.message.body.trim()]),
    [
      ["seat", "coder", "one"],
      ["seat", "coder", "two"],
    ],
  );
  assert.ok(queued.every((q) => q.message.reply_to !== null));
});
