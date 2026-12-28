// `batolin line ls` and `batolin seat rebind` (4.2, 4.13; 4.14 line.list, seat.rebind): through
// main in-process, against a local process run in-process, over the real socket. The rebind by
// process id uses an injected process table, not the machine's processes: the CLI runs in this
// test process, so the table lists this process too (an operator: no host session above it).

import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { main } from "../src/cli/main.ts";
import { AdapterDeclarations } from "../src/local/adapter-declarations.ts";
import { DEFAULT_POLICY } from "../src/local/policy.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { assertNotRoot, testDeclaration } from "./helpers.ts";
import { GH, world } from "./world.ts";

assertNotRoot();

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr });
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

const NO_HOST = { host: null, sessionId: null, hostPid: null, hostStart: null };
const CAPS = { push: [], take: [], confirms: false };

describe("batolin line ls", () => {
  // Fails if a line is missing for an operator, a count or the rules state is not shown, a seat
  // sees another line than its own, or --json differs from line.list's result.
  it("lists the lines an operator may see, a seat only its own", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    await w.seat("bot");
    w.store.identities.issueCredential("source", "default", "gh");
    w.store.identities.newInstance("other", "x", "operator", CAPS, NO_HOST);
    const env = { BATOLIN_HOME: w.sb.home } as NodeJS.ProcessEnv;
    const r = await cli(["line", "ls"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stdout, /^LINE +SEATS +SOURCES +MSG\/H +LIMITED\/H +BLOCKED +FAILED +RULES\n/);
    assert.match(r.stdout, /\ndefault +1 +1 +0 +0 +0 +0 +ok\n/);
    assert.match(r.stdout, /\nother +1 +0 +0 +0 +0 +0 +ok\n/);
    const json = JSON.parse((await cli(["line", "ls", "--json"], env)).stdout);
    assert.deepEqual(
      json.map((l: { line: string }) => l.line),
      ["default", "other"],
    );
    const credential = w.store.identities.issueCredential("seat", "default", "bot").credential;
    const asSeat = await cli(["line", "ls", "--json"], { ...env, BATOLIN_CREDENTIAL: credential });
    assert.deepEqual(
      JSON.parse(asSeat.stdout).map((l: { line: string }) => l.line),
      ["default"],
    );
    assert.equal((await cli(["line", "ls", "extra"], env)).code, EXIT.usage);
  });

  // Fails if a rules file broken while running is not shown as stale with the time of the
  // version in use (4.15).
  it("shows stale rules with the time of the version in use", async (t) => {
    const w = await world(t, { version: 1 });
    await w.seat("bot");
    w.writeRules({ version: 1, nope: 1 });
    const r = await cli(["line", "ls"], { BATOLIN_HOME: w.sb.home });
    assert.match(r.stdout, /\ndefault +1 +0 +0 +0 +0 +0 +stale since \S+\n/);
  });
});

/** This process (no host session above it: the CLI is an operator) and a host session process. */
const SESSION_PID = 4243;
function table(): ProcessSnapshots {
  const uid = process.geteuid?.() ?? 0;
  const text = [
    `${process.pid} 1 ${uid} Wed Dec  2 11:03:10 2026 node node`,
    `${SESSION_PID} 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/bin/claude --bg`,
  ].join("\n");
  return new ProcessSnapshots({ read: async () => text });
}

async function rebindWorld(t: TestContext) {
  const declarations = new AdapterDeclarations();
  declarations.record(
    testDeclaration("claude-code", {
      host_process: { exe: ["claude"], exclude_args: ["daemon run"], resident_args: [] },
    }),
  );
  const w = await world(
    t,
    { version: 1, sources: GH },
    {
      declarations,
      snapshots: table(),
      policy: { ...DEFAULT_POLICY, sourceListed: (_l, n) => n === "gh" },
    },
  );
  await w.seat("bot");
  return { w, env: { BATOLIN_HOME: w.sb.home } as NodeJS.ProcessEnv };
}

describe("batolin seat rebind", () => {
  // Fails if a name no seat has makes one without being told to (a name mistyped would be one more
  // seat), the way to make it is not said, or --create does not.
  it("a seat never registered: --create, or nothing is made", async (t) => {
    const { w, env } = await rebindWorld(t);
    const no = await cli(["seat", "rebind", "bto", String(SESSION_PID)], env);
    assert.notEqual(no.code, EXIT.ok);
    assert.match(no.stderr, /no seat bto on line default: --create makes it/);
    assert.equal(w.store.identities.seat("default", "bto"), null);
    const yes = await cli(["seat", "rebind", "bto", String(SESSION_PID), "--create"], env);
    assert.equal(yes.code, EXIT.ok, yes.stderr);
    assert.ok(w.store.identities.seat("default", "bto")?.instance);
  });

  // Fails if a person in a terminal is not asked whether to make it, or anything but yes does.
  it("a seat never registered, in a terminal: asked once", async (t) => {
    const { w, env } = await rebindWorld(t);
    for (const [typed, made] of [
      ["", false],
      ["n", false],
      ["y", true],
    ] as const) {
      const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
      const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
      let shown = "";
      let asked = false;
      output.on("data", (d: Buffer) => {
        shown += d.toString();
        if (/Make it\?[^◇■]*$/.test(shown) && !asked) {
          asked = true;
          setImmediate(() => input.write(`${typed}\r`));
        }
      });
      const argv = ["seat", "rebind", "bto", String(SESSION_PID)];
      const io = { env, stdin: input, stdout: output, stderr: new PassThrough() };
      const code = await main(argv, io);
      assert.match(shown, /There is no seat bto\. Make it\?/);
      assert.equal(code === EXIT.ok, made, typed);
      assert.equal(w.store.identities.seat("default", "bto") !== null, made, typed);
    }
  });

  // Fails if a number is not sent as a process id, or the rebind's result is not shown.
  it("rebinds a seat to a host session by its process id", async (t) => {
    const { w, env } = await rebindWorld(t);
    const r = await cli(["seat", "rebind", "bot", String(SESSION_PID)], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.equal(r.stdout, `rebound bot to process ${SESSION_PID}\n`);
    assert.equal(w.store.identities.seat("default", "bot")?.instance?.hostPid, SESSION_PID);
    const json = await cli(["seat", "rebind", "bot", String(SESSION_PID), "--json"], env);
    assert.deepEqual([json.code, JSON.parse(json.stdout)], [EXIT.ok, {}]);
  });

  // Fails if anything else than a number is not sent as a session id, or an error the local
  // process returns is not exit 1 with its code: no listed session (not_found until the adapters
  // list sessions), not a host session process (bad_request), an unknown seat (not_found).
  it("shows the local process's refusals with exit 1", async (t) => {
    const { env } = await rebindWorld(t);
    const bySession = await cli(
      ["seat", "rebind", "bot", "37e39487-0594-427d-901d-fde89620dd6d"],
      env,
    );
    assert.equal(bySession.code, EXIT.error);
    assert.match(bySession.stderr, /^batolin: not_found: no host session 37e39487-\S+ is listed/);
    const notHost = await cli(["seat", "rebind", "bot", String(process.pid)], env);
    assert.equal(notHost.code, EXIT.error);
    assert.match(
      notHost.stderr,
      /^batolin: bad_request: process \d+ is not a host session process/,
    );
    const unknown = await cli(["seat", "rebind", "nobody", String(SESSION_PID)], env);
    assert.equal(unknown.code, EXIT.error);
    assert.match(unknown.stderr, /^batolin: not_found: /);
  });

  // Fails if a seat (a session) may rebind (4.13: operators only), or a usage mistake is not exit
  // 2.
  it("a seat is refused; usage mistakes are exit 2", async (t) => {
    const { w, env } = await rebindWorld(t);
    const credential = w.store.identities.issueCredential("seat", "default", "bot").credential;
    const r = await cli(["seat", "rebind", "bot", String(SESSION_PID)], {
      ...env,
      BATOLIN_CREDENTIAL: credential,
    });
    assert.equal(r.code, EXIT.error);
    assert.match(r.stderr, /^batolin: not_allowed: /);
    assert.equal((await cli(["seat", "rebind", "bot"], env)).code, EXIT.usage);
    assert.equal((await cli(["seat", "rebind"], env)).code, EXIT.usage);
  });
});
