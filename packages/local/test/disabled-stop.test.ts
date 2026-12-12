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

async function cli(argv: string[], env: NodeJS.ProcessEnv, stdinText = "") {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  // An operator's runs, whatever session runs the tests (its process tree, 4.2).
  const io = {
    env,
    stdin: Readable.from([stdinText]),
    stdout,
    stderr,
    inHostSession: async () => false,
  };
  const c = await main(argv, io);
  await new Promise((r) => setImmediate(r));
  return { code: c, stdout: out.join(""), stderr: err.join("") };
}

describe("local.stop with instances", () => {
  // Fails if it does not have the launcher stop everything (Launcher.stopAll), answer the started
  // instances, record at once the one whose adapter is offline, wait for the others (not
  // recording one that stops in time, recording one left: degraded instance_not_stopped with
  // line, seat and instance when it has one), answer a second call the same without recording
  // twice, or stop the process.
  it("through the launcher; offline said at once; the ones left recorded; once", async (t) => {
    const w = await world(t);
    const events: RunEvent[] = [];
    w.store.onEvent((e) => events.push(e));
    // L2 (its adapter offline) runs on: it must not be waited for, nor recorded twice.
    const running = new Set(["L1", "L2", "L3"]);
    let stopAll = 0;
    const unmarked: string[] = [];
    const fake = {
      stopAll: () => {
        stopAll++;
        return [
          { launch: "L1", line: "default", seat: "dev", instance: "1.1", online: true },
          { launch: "L2", line: "default", seat: "qa", instance: "1.2", online: false },
          { launch: "L3", line: "default", seat: "new", instance: null, online: true },
        ];
      },
      running: (ids: readonly string[]) =>
        [
          { launch: "L1", line: "default", seat: "dev", instance: "1.1" },
          { launch: "L2", line: "default", seat: "qa", instance: "1.2" },
          { launch: "L3", line: "default", seat: "new", instance: null },
        ].filter((r) => running.has(r.launch) && ids.includes(r.launch)),
      stop: () => {},
      unmarkUnstopped: (ids: readonly string[]) => unmarked.push(...ids),
    };
    (w.local as unknown as { launcher: unknown }).launcher = fake;
    const left = () =>
      events.filter((e) => e.type === "degraded" && e.reason === "instance_not_stopped");
    const stopping = w.local.stopWithInstances(400);
    assert.deepEqual(stopping, [
      { line: "default", seat: "dev", instance: "1.1" },
      { line: "default", seat: "qa", instance: "1.2" },
    ]);
    assert.deepEqual(
      left().map((e) => [e.seat, e.instance]),
      [["qa", "1.2"]],
      "offline: at once",
    );
    assert.deepEqual(w.local.stopWithInstances(400), stopping, "asked again: the same");
    await new Promise((r) => setTimeout(r, 100));
    running.delete("L1");
    await w.local.stopped;
    assert.equal(stopAll, 1);
    assert.deepEqual(unmarked, ["L3"], "the one left unmarked");
    assert.deepEqual(
      left().map((e) => [e.seat, e.instance]),
      [
        ["qa", "1.2"],
        ["new", undefined],
      ],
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

  // Fails if doctor, with the mark and no local process running, does not start it and run
  // (4.13 uninstall: doctor still runs), saying first that batolin is disabled.
  it("doctor starts the local process with the mark", async (t) => {
    const sb = new Sandbox(t);
    writeFileSync(join(sb.home, DISABLED_FILE), "");
    const env = { BATOLIN_HOME: sb.home, PATH: process.env["PATH"] ?? "" };
    const doctor = await cli(["doctor"], env);
    assert.notEqual(doctor.code, EXIT.unreachable, doctor.stderr);
    assert.match(doctor.stdout, /\nlocal process: pid \d+/, "it ran against a local process");
    assert.match(doctor.stdout, /batolin is disabled/);
  });
});
