import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { accountHandlers } from "../src/local/accounts.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { localParts } from "../src/local/process.ts";
import { defaultPrompt } from "../src/local/seat-defaults.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

// batolin seat add (4.13 "声明一个席位", decision 0041): a declared seat written into config.json
// from options, the way account add writes it; sessions kept from what decides what a seat's
// process may do unasked.

async function serve(t: TestContext) {
  const sb = new Sandbox(t, { config: true });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  return sb;
}

async function cli(argv: string[], env: NodeJS.ProcessEnv, stdin = "") {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(
    argv,
    { env, stdin: Readable.from([stdin]), stdout, stderr, inHostSession: async () => false },
    COMMANDS,
  );
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

const seatsOf = (home: string) =>
  (JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { seats?: unknown[] }).seats;

describe("batolin seat add", () => {
  // Fails if a seat added with only its host is not written with the defaults (on_message, this
  // directory, the host's argv, the prompt naming it), adopted at once; or one declared already is
  // written over without --replace, or not with it.
  it("the defaults written; declared twice only with --replace", async (t) => {
    const sb = await serve(t);
    const cwd = join(sb.home, "work");
    mkdirSync(cwd);
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: "/usr/bin:/bin" };
    const r = await cli(
      ["seat", "add", "team:dev", "--host", "claude-code", "--cwd", cwd, "--yes"],
      env,
    );
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stdout, /declared team:dev: it starts when a message arrives for it/);
    assert.deepEqual(seatsOf(sb.home), [
      {
        line: "team",
        name: "dev",
        kind: "claude-code",
        run: "on_message",
        start: {
          argv: ["claude", "--allowedTools", "Bash(batolin:*)"],
          cwd,
          prompt: defaultPrompt("dev"),
        },
      },
    ]);
    const again = await cli(
      ["seat", "add", "team:dev", "--host", "antigravity", "--cwd", cwd, "--yes"],
      env,
    );
    assert.notEqual(again.code, EXIT.ok);
    assert.match(again.stderr, /declared already: --replace/);
    const replaced = await cli(
      [
        "seat",
        "add",
        "team:dev",
        "--host",
        "antigravity",
        "--cwd",
        cwd,
        "--run",
        "manual",
        "--replace",
        "--yes",
      ],
      env,
    );
    assert.equal(replaced.code, EXIT.ok, replaced.stderr);
    const [only] = seatsOf(sb.home) as Record<string, unknown>[];
    assert.equal(only?.["kind"], "antigravity");
    assert.deepEqual((only?.["start"] as { argv: string[] } | undefined)?.argv, ["agy"]);
    assert.equal((seatsOf(sb.home) ?? []).length, 1);
  });

  // Fails if a dsh seat is written without its provider and model (off a terminal: a usage
  // error, nothing written), or without its profile in argv; or its profile, not there, is not
  // made with dsh's own command (--yes), or one there is made again.
  it("dsh: provider and model required; its profile made once", async (t) => {
    const sb = await serve(t);
    const bin = join(sb.home, "bin");
    mkdirSync(bin);
    const calls = join(sb.home, "dsh-calls");
    writeFileSync(
      join(bin, "dsh"),
      `#!${process.execPath}
const { appendFileSync, mkdirSync } = require("node:fs");
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, a.join(" ") + "\\n");
if (a[0] === "--profile" && a[2] === "--from-default-profile") {
  mkdirSync(process.env.DSH_HOME + "/profiles/" + a[1], { recursive: true });
}
`,
      { mode: 0o755 },
    );
    const dshHome = join(sb.home, ".dsh");
    mkdirSync(join(dshHome, "profiles"), { recursive: true });
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: `${bin}:/usr/bin:/bin` };
    const add = (more: string[]) =>
      cli(["seat", "add", "team:coder", "--host", "dsh", "--cwd", sb.home, "--yes", ...more], env);
    const none = await add([]);
    assert.equal(none.code, EXIT.usage);
    assert.match(none.stderr, /needs --provider/);
    assert.equal(seatsOf(sb.home), undefined, "nothing written");
    const made = await add(["--provider", "deepseek", "--model", "deepseek-chat"]);
    assert.equal(made.code, EXIT.ok, made.stdout + made.stderr);
    const [seat] = seatsOf(sb.home) as { start: Record<string, unknown> }[];
    assert.deepEqual(seat?.start["argv"], ["dsh", "--profile", "batolin"]);
    assert.deepEqual(seat?.start["options"], { provider: "deepseek", model: "deepseek-chat" });
    assert.ok(existsSync(join(dshHome, "profiles", "batolin")));
    assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), [
      "--profile batolin --from-default-profile sdk",
    ]);
    const again = await add(["--provider", "deepseek", "--model", "deepseek-chat", "--replace"]);
    assert.equal(again.code, EXIT.ok, again.stdout + again.stderr);
    assert.doesNotMatch(again.stdout, /was not made/);
    assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 1, "not made again");
  });

  // Fails if seat add writes without being asked off a terminal (--yes needed), or a seat that
  // config.json's checks refuse.
  it("off a terminal without --yes, or a seat config.json refuses: nothing written", async (t) => {
    const sb = await serve(t);
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: "/usr/bin:/bin" };
    const asked = await cli(["seat", "add", "dev", "--host", "claude-code", "--cwd", sb.home], env);
    assert.equal(asked.code, EXIT.usage);
    const bad = await cli(["seat", "add", "Not A Name", "--host", "claude-code", "--yes"], env);
    assert.notEqual(bad.code, EXIT.ok);
    assert.equal(seatsOf(sb.home), undefined);
  });
});

describe("seat.add from a session (4.13)", () => {
  /** seat.add as `kind` of caller, with `skip` as the host's skipping modes. */
  async function asCaller(t: TestContext, kind: string, seat: Record<string, unknown>) {
    const sb = new Sandbox(t, { config: true });
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
    let parts: ReturnType<typeof localParts> | null = null;
    const local = inProcessWithStore(t, sb, (store) => {
      parts = localParts(sb.paths, store, () => {});
      return parts;
    });
    await local.start(identity(sb.home));
    const p = parts as unknown as ReturnType<typeof localParts>;
    const handlers = new Map(
      accountHandlers({
        home: sb.home,
        config: p.config,
        adoption: (p.rules as NonNullable<typeof p.rules>).adoption,
        accountEnv: () => undefined,
        skipModes: () => ["bypassPermissions"],
      }),
    );
    const add = handlers.get("seat.add") as (ctx: RequestContext) => unknown;
    try {
      add({ caller: { kind }, request: { frame: { seat } } } as unknown as RequestContext);
      return { code: null, seats: seatsOf(sb.home) };
    } catch (e) {
      return { code: (e as { code?: string }).code, seats: seatsOf(sb.home) };
    }
  }
  const seat = (start: Record<string, unknown>) => ({
    line: "team",
    name: "dev",
    kind: "claude-code",
    run: "on_message",
    start: { argv: ["claude", "--allowedTools", "Bash(batolin:*)"], cwd: "/tmp/w", ...start },
  });

  // Fails if a session may write a seat whose permission mode skips the asking, or whose command
  // is its own; or may not write one with the defaults; or an operator may not write either.
  it("a skipping mode, or an argv of its own: not_allowed; the defaults: written", async (t) => {
    const own = await asCaller(t, "unclaimed", seat({ argv: ["sh", "-c", "anything"] }));
    assert.deepEqual(own, { code: "not_allowed", seats: undefined });
    const skip = await asCaller(t, "unclaimed", seat({ permission_mode: "bypassPermissions" }));
    assert.deepEqual(skip, { code: "not_allowed", seats: undefined });
    const plain = await asCaller(t, "unclaimed", seat({}));
    assert.equal(plain.code, null);
    assert.equal(plain.seats?.length, 1);
    const operator = await asCaller(
      t,
      "operator",
      seat({ argv: ["sh", "-c", "x"], permission_mode: "bypassPermissions" }),
    );
    assert.equal(operator.code, null);
  });
});
