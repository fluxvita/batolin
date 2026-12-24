// An Antigravity conversation that joins a seat (4.11, 4.14 session.join `push`): its adapter reports
// only those titled <line>:<seat>, so any other is a seat that nothing wakes, and is told so.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { declaration as agy } from "../src/adapters/antigravity/declaration.ts";
import { main } from "../src/cli/main.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { identity, inProcessWithStore, Sandbox } from "./helpers.ts";
import { ok } from "./world.ts";

const ID = "26075eb0-94a3-4a35-a047-88b4b6918d12";
const EUID = process.geteuid?.() ?? 0;
const row = (pid: number, ppid: number, comm: string, args: string) =>
  `${pid} ${ppid} ${EUID} Wed Dec 23 10:00:00 2026 ${comm} ${args}`;

// Fails if a conversation its adapter does not have is not told that messages do not wake it, or is
// told to join again once closed (it is that seat still, until another joins it); or one titled as
// a seat, which its adapter wakes, is told so.
test("joined under an ordinary title: not woken, and told so", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "team"), { recursive: true, mode: 0o700 });
  const config = { version: 1, adapters: { antigravity: { enabled: true } } };
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  let clock = 0;
  let parent = 1;
  const table = () =>
    [
      row(200, 1, "agy", "/Users/alice/.local/bin/agy"),
      row(process.pid, parent, "node", "node batolin"),
    ].join("\n");
  const snapshots = new ProcessSnapshots({
    now: () => {
      clock += 5000;
      return clock;
    },
    read: async () => table(),
  });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots,
  }));
  await local.start(identity(sb.home));
  const adapter = await sb.raw();
  t.after(() => adapter.close());
  const hello = { client: { kind: "adapter", version: "1" }, adapter: agy() };
  assert.equal((await adapter.helloReply(hello))["ok"], true);
  ok(await adapter.request("adapter.attach"));
  const list = async (...sessions: object[]) =>
    ok(await adapter.request("adapter.sessions", { listed: [{}], sessions }));
  await list();
  parent = 200;
  const run = async (...argv: string[]) => {
    const out = new PassThrough();
    const text: string[] = [];
    out.on("data", (d: Buffer) => text.push(d.toString()));
    const env = { BATOLIN_HOME: sb.home, ANTIGRAVITY_CONVERSATION_ID: ID };
    const io = { env, stdin: Readable.from([]), stdout: out, stderr: out };
    assert.equal(await main(argv, io), 0, text.join(""));
    return text.join("");
  };
  const plain = await run("join", "team:dev");
  assert.match(plain, /messages do not wake this conversation: .*another session that joins/);
  assert.match(
    plain,
    /title it <line>:<name> in Antigravity's app .*if it is a conversation of agy, not of the app/,
  );
  assert.doesNotMatch(plain, /has to join again/);
  assert.deepEqual(JSON.parse(await run("join", "team:dev", "--json")).push, []);
  assert.match(await run("leave"), /left team:dev/);
  const row1 = { session_id: ID, pid: null, name: "team:qa", status: "IDLE", state: null };
  await list({ ...row1, host_env: {} });
  const titled = await run("join", "team:qa");
  assert.match(titled, /now seat qa on line team/);
  assert.doesNotMatch(titled, /do not wake/);
});
