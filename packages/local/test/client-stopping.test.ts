import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { unlinkSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { encodeFrame } from "@fluxvita/batolin-protocol/frame.ts";
import { Client, LocalUnavailable, RequestError } from "../src/client.ts";
import { STOPPING } from "../src/stopping.ts";
import { alive, assertNotRoot, Sandbox, until, writeFileSync } from "./helpers.ts";

assertNotRoot();

// A command that reaches a local process on its way out (4.13 local.stop): it waits for it to
// exit and connects once more, only while hello has no answer. The one on its way out is a
// stand-in here: a socket answering as told, its lock held by a process that lives on a while.

/** Stands in for a stopping local process: gone `ms` after its first connection. */
async function leaving(t: TestContext, ms: number, answer: (s: Socket) => void) {
  const sb = new Sandbox(t);
  const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
  t.after(() => holder.kill("SIGKILL"));
  const pid = holder.pid as number;
  writeFileSync(sb.paths.pid, `${pid}\n`, { mode: 0o600 });
  let connections = 0;
  let going: NodeJS.Timeout | undefined;
  const server = createServer((s) => {
    s.on("error", () => {});
    connections++;
    answer(s);
    going ??= setTimeout(() => {
      // As stop() does: the store closed, the socket removed, then the process exits.
      unlinkSync(sb.paths.socket);
      server.close();
      holder.kill("SIGKILL");
    }, ms);
  });
  t.after(() => {
    clearTimeout(going);
    server.close();
  });
  await new Promise<void>((r) => server.listen(sb.paths.socket, r));
  const connect = (stoppingWaitMs?: number, autospawn = true) =>
    Client.connect({
      client: { kind: "cli" },
      home: sb.home,
      autospawn,
      ...(stoppingWaitMs === undefined ? {} : { stoppingWaitMs }),
    });
  return { sb, pid, connect, connections: () => connections };
}

const says = (s: Socket) => void s.end(encodeFrame({ id: null, ok: false, error: STOPPING }));
const drops = (s: Socket) => void s.destroy();

describe("connecting to a local process on its way out", () => {
  // Fails if a command that meets one stopping (it says so, or goes without a word) fails, or
  // starts another before that one has exited (both would have the store open); or if one not to
  // be started is, instead of being said not to run.
  it("waited for, then started anew", async (t) => {
    for (const answer of [says, drops]) {
      const l = await leaving(t, 400, answer);
      const client = await l.connect(10_000).catch((e: unknown) => e);
      assert.ok(client instanceof Client, String(client));
      t.after(() => client.close());
      assert.equal(alive(l.pid), false, "the old one has exited");
      const { pid } = (await client.request("local.status")) as { pid: number };
      assert.equal(pid, l.sb.localPid());
      assert.equal(l.connections(), 1, "not asked again meanwhile");
      const quiet = await leaving(t, 400, answer);
      await assert.rejects(quiet.connect(10_000, false), /is not running/);
    }
  });

  // Fails if one that does not exit in time is waited for without end or hides what it said, or
  // if any is waited for when not asked to (a hook, an adapter with its own retries).
  it("not in time, or not to be waited for: as it was answered", async (t) => {
    const l = await leaving(t, 60_000, says);
    const refused = (e: unknown) => e instanceof RequestError && /is stopping/.test(e.message);
    await assert.rejects(l.connect(200), refused);
    const began = Date.now();
    await assert.rejects(l.connect(), refused);
    assert.ok(Date.now() - began < 10_000, "by default not waited for");
    const d = await leaving(t, 60_000, drops);
    const lost = (e: unknown) => e instanceof LocalUnavailable && /lost/.test(e.message);
    await assert.rejects(d.connect(200), lost);
    assert.equal(alive(d.pid), true);
  });

  // Fails if a request already sent is sent again when the connection goes before its answer: it
  // may have been carried out.
  it("a request sent is not sent again", async (t) => {
    const asked: string[] = [];
    const l = await leaving(t, 300, (s) => {
      s.on("data", (d: Buffer) => {
        const text = d.toString();
        if (!text.includes('"op":"hello"')) {
          asked.push(text);
          s.destroy();
          return;
        }
        const limits = { frame: 1_000_000, body: 1000, batch: 10 };
        const caller = { kind: "operator", line: "default" };
        s.write(encodeFrame({ id: null, ok: true, v: 1, limits, caller }));
      });
    });
    const client = await l.connect(10_000);
    await assert.rejects(client.request("line.list"), LocalUnavailable);
    await until(() => !alive(l.pid));
    assert.equal(asked.length, 1);
    assert.equal(l.connections(), 1);
  });
});
