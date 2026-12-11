import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { main } from "../src/cli/main.ts";
import { DISABLED_FILE } from "../src/home.ts";
import type { RunEvent } from "../src/local/store/store.ts";
import { assertNotRoot, Sandbox, writeFileSync } from "./helpers.ts";
import { code, world } from "./world.ts";

assertNotRoot();

// local.stop with instances (4.14, 4.13 uninstall) and the disabled mark (4.13 uninstall): what
// nothing starts while it is there, what a person and a session are told, doctor, the hook.

const SESSION = { host: "claude-code", sessionId: "s1", pid: 4242 };

async function cli(argv: string[], env: NodeJS.ProcessEnv, stdinText = "") {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const c = await main(argv, { env, stdin: Readable.from([stdinText]), stdout, stderr });
  await new Promise((r) => setImmediate(r));
  return { code: c, stdout: out.join(""), stderr: err.join("") };
}

describe("local.stop with instances", () => {
  // Fails if it does not answer which instances batolin started it stops, stop the process once
  // they have stopped (without recording them), or, past its wait, record each one left
  // (degraded instance_not_stopped with line, seat and instance) and stop anyway.
  it("the instances asked to stop; the ones left recorded; the process stops", async (t) => {
    const w = await world(t);
    const events: RunEvent[] = [];
    w.store.onEvent((e) => events.push(e));
    const ids = w.store.identities;
    const a = ids.issueLaunchCredential("default", "dev", null);
    const dev = ids.bindStarted(a.launch, SESSION).instance;
    const b = ids.issueLaunchCredential("default", "qa", null);
    const qa = ids.bindStarted(b.launch, { ...SESSION, sessionId: "s2", pid: 4343 }).instance;
    const stopping = w.local.stopWithInstances(300);
    assert.deepEqual(stopping.map((s) => `${s.seat}:${s.instance}`).sort(), [
      `dev:${dev}`,
      `qa:${qa}`,
    ]);
    // dev stops in time; qa does not.
    const devSeq = ids.seat("default", "dev")?.instance?.seq as number;
    await new Promise((r) => setTimeout(r, 100));
    ids.endInstance(devSeq);
    await w.local.stopped;
    const left = events.filter((e) => e.type === "degraded" && e.reason === "instance_not_stopped");
    assert.deepEqual(
      left.map((e) => [e.line, e.seat, e.instance]),
      [["default", "qa", qa]],
    );
  });

  // Fails if instances that is not a boolean is taken.
  it("instances must be a boolean", async (t) => {
    const w = await world(t);
    const op = await w.open();
    assert.equal(code(await op.request("local.stop", { instances: "yes" })), "bad_request");
  });
});

describe("the disabled mark", () => {
  // Fails if, with the mark and no local process, a command starts one, does not end with 4, or
  // tells a session more than that batolin is disabled (a person, also how to enable it again).
  it("nothing started; exit 4; a person told batolin start, a session only the fact", (t) => {
    const sb = new Sandbox(t);
    writeFileSync(join(sb.home, DISABLED_FILE), "");
    const env = { BATOLIN_HOME: sb.home, PATH: process.env["PATH"] ?? "" };
    return (async () => {
      const person = await cli(["status"], env);
      assert.equal(person.code, EXIT.unreachable, person.stderr);
      assert.match(person.stderr, /batolin is disabled .*run batolin start to enable it again/);
      const session = await cli(["status"], { ...env, CLAUDE_CODE_SESSION_ID: "abc" });
      assert.equal(session.code, EXIT.unreachable);
      assert.equal(session.stderr, "batolin: unreachable: batolin is disabled\n");
      assert.equal(existsSync(join(sb.home, "batolin.sock")), false, "no local process started");
    })();
  });

  // Fails if doctor does not run with the mark (its first warning saying batolin is disabled),
  // or the hook prints anything or fails with it.
  it("doctor says so first; the hook keeps quiet", async (t) => {
    const w = await world(t);
    writeFileSync(join(w.sb.home, DISABLED_FILE), "");
    const env = { BATOLIN_HOME: w.sb.home, PATH: process.env["PATH"] ?? "" };
    const doctor = await cli(["doctor"], env);
    const warnings = doctor.stdout.split("\n").filter((l) => l.startsWith("warning:"));
    assert.match(warnings[0] ?? "", /batolin is disabled/, doctor.stdout);
    const hook = await cli(["hook", "claude-code", "SessionStart"], env, "{}");
    assert.deepEqual([hook.code, hook.stdout, hook.stderr], [0, "", ""]);
  });
});
