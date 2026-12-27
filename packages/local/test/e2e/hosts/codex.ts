// Codex, for hosts.test.ts (host.ts). Its program is the one npm puts there:
//
//   npm install --global --prefix <dir> @openai/codex@<version>
//   BL_TEST_CODEX=<dir>/bin/codex
//
// No login and no quota: the model is a provider of the test's own, played on loopback, in the
// settings of a CODEX_HOME of the device's. It is no Node.js program that the tests could hold:
// kept.ts.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import type { Device } from "../devices.ts";
import type { Played } from "../real-dsh.ts";
import { localsUp } from "../steps.ts";
import type { RealHost } from "./host.ts";
import { kept } from "./kept.ts";
import { KEY_HEADER, responsesModel } from "./responses-model.ts";
import { batolinIn, idle, plans, type Seat, seatsOf } from "./seats.ts";

const PROGRAM = process.env["BL_TEST_CODEX"] ?? "";
const FULL = "danger-full-access";

const home = (box: Device) => join(box.userHome, ".codex");

/**
 * The settings of the device's CODEX_HOME: one provider, the played model, with this key. The model
 * has a name Codex knows: it offers its own way to change files to those alone, and for this one as
 * a tool of its own.
 */
function settings(box: Device, url: string, key: string, provider = "played"): void {
  mkdirSync(home(box), { recursive: true });
  writeFileSync(
    join(home(box), "config.toml"),
    `model = "gpt-5.5"
model_provider = "${provider}"
cli_auth_credentials_store = "file"
check_for_update_on_startup = false
[analytics]
enabled = false
[model_providers.played]
name = "played"
base_url = "${url}"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
http_headers = { "${KEY_HEADER}" = "${key}" }
`,
    { mode: 0o600 },
  );
}

/** `codex` in `bin`: the real one, with the Node.js of these tests for a program that is a script. */
function program(bin: string): void {
  mkdirSync(bin, { recursive: true });
  if (!existsSync(join(bin, "node"))) symlinkSync(process.execPath, join(bin, "node"));
  const path = `PATH='${bin}:/usr/bin:/bin'`;
  writeFileSync(join(bin, "codex"), `#!/bin/sh\n${path} exec '${PROGRAM}' "$@"\n`, {
    mode: 0o700,
  });
}

/** A device with Codex's seats, and a person's seat `ops` (seats.ts). */
async function withSeats(
  t: TestContext,
  seats: Seat[],
  o: { key?: string; refused?: string; provider?: string } = {},
) {
  await kept();
  const its = plans(o.refused);
  const model = await responsesModel(t, its.answer);
  const s = await seatsOf(t, seats, model, its, {
    kind: "codex",
    prepare: async (box) => {
      program(join(box.userHome, "bin"));
      settings(box, model.url, o.key ?? "made-up", o.provider);
    },
    // Codex runs only in a repository.
    place: (dir) => void execFileSync("/usr/bin/git", ["init", "--quiet", dir]),
    adapter: (box) => ({ claim: "launched", env: { CODEX_HOME: home(box) } }),
    start: (seat) => ({ argv: [seat.argv0 ?? "codex"] }),
  });
  return { ...s, settings: (key: string) => settings(s.box, model.url, key) };
}

// Fails if the program could reach what it is not to, or is not one: nothing else would say so but
// that no seat starts.
async function contained(): Promise<void> {
  await kept();
  const env = { HOME: tmpdir(), TMPDIR: tmpdir(), CODEX_HOME: tmpdir() };
  const { stdout } = await promisify(execFile)(process.execPath, [PROGRAM, "--version"], {
    ...{ env: { ...env, PATH: "/usr/bin:/bin" }, cwd: tmpdir(), timeout: 60_000 },
  }).catch(() =>
    // Not a script of Node.js's: the program itself.
    promisify(execFile)(PROGRAM, ["--version"], {
      ...{ env: { ...env, PATH: "/usr/bin:/bin" }, cwd: tmpdir(), timeout: 60_000 },
    }),
  );
  assert.match(stdout, /\b\d+\.\d+\.\d+/);
}

const command = (text: string): Played => ({ tool: "command", input: { command: text } });
const withBatolin = (box: Device, text: string) => command(batolinIn(box, text));

/** It answers a message the way the message itself says to. */
const replies = (box: Device, text: string) => (messages: string) => {
  const how = [...messages.matchAll(/batolin reply [0-9A-Z]{4,}/g)].at(-1)?.[0];
  assert.ok(how !== undefined, "the message says how to reply");
  return withBatolin(box, `echo "${text}" | ${how}`);
};

// Fails if what a session's command sends is not the seat's; or if, with nothing in its environment
// that says whose it is, it is taken for the person, as the very same command run by them is.
async function recognized(t: TestContext): Promise<void> {
  const { all, box, say, heard, got } = await withSeats(t, [{ name: "helper", mode: FULL }]);
  const asPerson = ["send", "ops", "-", "--line", "team", "--as-person"];
  const without = `echo with-nothing | batolin ${asPerson.join(" ")} 2>&1`;
  await say("helper", "word-send", [
    withBatolin(box, "echo as-the-seat | batolin send ops - --line team 2>&1"),
    withBatolin(box, `unset BATOLIN_CREDENTIAL CODEX_THREAD_ID; ${without}`),
  ]);
  await heard("word-send");
  await say("helper", "word-after");
  assert.match(await heard("word-after"), /--as-person is for a person's own terminal, not a/);
  await box.ok(asPerson, { input: "from-the-person" });
  const sent = await got();
  const of = (text: string) => sent.filter((m) => m.includes(text));
  assert.deepEqual(of("as-the-seat"), ["seat helper: as-the-seat"]);
  assert.deepEqual(of("with-nothing"), []);
  assert.equal(of("from-the-person").length, 1);
  assert.doesNotMatch(of("from-the-person")[0] as string, /^seat /);
  all.done();
}

// Fails if a seat in the read-only mode, asked in the plain way to make a file by Codex's own way to
// change files, has changed its directory; if what it was asked did not come to Codex, or Codex
// said nothing to it; if it does not go on after that; or if the very same, asked of a seat that
// may, does not make the file.
//
// The other seat shows that what is asked for comes to Codex, and that Codex does it where it can:
// nothing of its mode that writes the working directory alone.
async function unchanged(t: TestContext): Promise<void> {
  const { all, say, heard, work } = await withSeats(t, [
    { name: "reads", mode: "read-only", cwd: "shared" },
    { name: "writes", mode: FULL, cwd: "shared" },
  ]);
  const dir = work("shared");
  const file = join(dir, "made.txt");
  const there = () => readdirSync(dir).filter((x) => x !== ".git");
  const patch = `*** Begin Patch\n*** Add File: ${file}\n+made\n*** End Patch\n`;
  await t.test("by its own way to change files", async () => {
    for (const name of ["reads", "writes"]) {
      assert.deepEqual(there(), [], "nothing made yet");
      const from = await say(name, "word-make", [{ tool: "apply_patch", input: { patch } }]);
      await heard("word-make", from);
      const told = await heard("word-then", await say(name, "word-then"));
      const count = (what: RegExp) => told.match(what)?.length ?? 0;
      assert.deepEqual(
        [
          count(/"type":"(?:custom_tool|function)_call"/g),
          count(/"type":"(?:custom_tool|function)_call_output"/g),
        ],
        [1, 1],
        `${name}: asked, and told what came of it`,
      );
      if (name === "reads") {
        // Its mode is what refused it, not a sandbox that did not start where these are run.
        const outputs = (JSON.parse(told) as { type?: string; output?: unknown }[]).filter((i) =>
          i.type?.endsWith("_call_output"),
        );
        const said = JSON.stringify(outputs.map((i) => i.output));
        assert.match(said, /patch rejected: writing is blocked by read-only sandbox/);
        continue;
      }
      assert.deepEqual(there(), ["made.txt"]);
      assert.equal(readFileSync(file, "utf8"), "made\n");
      rmSync(file);
    }
  });
  const elsewhere = "NOT RUN: its own sandbox does not start inside the one these are run in";
  await t.test("by a command", { skip: elsewhere }, () => {});
  // batolin does not start it here: such a sandbox writes the temporary directories too, and the
  // data directory of these tests is in one (4.8).
  const mode = "NOT RUN: a seat in workspace-write has batolin's data directory in its reach (4.8)";
  await t.test("in the mode that writes its directory", { skip: mode }, () => {});
  all.done();
}

// Fails if a seat with no login is said to be started, or its message to be handed over; if status
// does not say so, and with what to log in; or if the message, once there is a provider that needs
// none, does not come, or comes twice.
//
// The provider here is Codex's own, which is the real service: never to be run but where kept.ts
// finds nothing open, which is asked before each seat is started.
async function noLogin(t: TestContext): Promise<void> {
  const { all, box, say, heard, model, settings } = await withSeats(
    t,
    [{ name: "helper", mode: "read-only" }],
    { provider: "openai" },
  );
  await say("helper", "word-first");
  await all.wait("status says that it is not logged in, and what to do", async () =>
    /not_logged_in: .*codex login/.test((await box.cli(["status", "team"])).all) ? true : null,
  );
  const queued = await box.json<{ stage: string }[]>(["queue", "helper", "--line", "team"]);
  assert.deepEqual(
    queued.map((q) => q.stage),
    ["queued"],
  );
  assert.deepEqual(model.heard, []);
  settings("made-up");
  await box.ok(["seat", "clear", "helper", "--line", "team"]);
  assert.equal((await heard("word-first")).split("say word-first").length, 2, "once");
  await say("helper", "word-after");
  assert.equal((await heard("word-after")).split("say word-first").length, 2, "and not again");
  all.done();
}

// Fails if a seat whose key the model's service does not take does not say that it is its account;
// or if, once the key is one that works, what it is sent then does not come, or the first message,
// which it has had, comes to it once more.
async function keyRefused(t: TestContext): Promise<void> {
  const refused = "made-up-refused";
  const { all, say, heard, model, state, settings } = await withSeats(
    t,
    [{ name: "helper", mode: "read-only" }],
    { key: refused, refused },
  );
  await say("helper", "word-first");
  const told = await state("helper", "what is wrong", (s) => s.attention);
  assert.deepEqual([told.reason, told.error], ["account", "account"]);
  assert.deepEqual(model.heard, []);
  settings("made-up");
  await say("helper", "word-after");
  const after = await heard("word-after");
  assert.ok(after.split("say word-first").length <= 2, "not once more");
  await state("helper", "idle", idle);
  all.done();
}

// Fails if a message does not start the seat, or its answer does not come back; if the next goes to
// another session, or the one after batolin was started again does; or if one of three seats that
// start at once does not answer.
async function wholeWay(t: TestContext): Promise<void> {
  const names = ["one", "two", "three"];
  const { all, box, say, heard, answered } = await withSeats(
    t,
    names.map((name) => ({ name, mode: FULL })),
  );
  await Promise.all(names.map((n) => say(n, `word-first-${n}`, [replies(box, `first of ${n}`)])));
  for (const n of names) assert.equal(await answered(n, `first of ${n}`), 1);
  await say("one", "word-second", [replies(box, "second")]);
  assert.equal(await answered("one", "second"), 1);
  assert.match(await heard("word-second"), /word-first-one/, "the same session");
  await box.ok(["local", "stop"]);
  await localsUp(all, [box]);
  await say("one", "word-third", [replies(box, "third")]);
  assert.equal(await answered("one", "third"), 1);
  const third = await heard("word-third");
  assert.match(third, /word-first-one/, "the same session, batolin started again");
  assert.match(third, /word-second/);
  assert.doesNotMatch(third, /word-first-two/, "and nobody else's");
  all.done();
}

// Fails if a turn that ends in an error at the model's service is not told, or as another kind of
// it (4.16); if the seat does not take the next message; or if a directory or a program that is not
// there is not named.
async function errorsSaid(t: TestContext): Promise<void> {
  const nowhere = join("/", "nowhere-of-these-tests");
  const KINDS: [string, Played, string, string][] = [
    ["used-up", { status: 429, error: "usage_limit_reached", says: "Limit" }, "quota", "quota"],
    [
      ...(["too-many", { status: 429, error: "rate_limit_exceeded", says: "Too many" }] as const),
      ...(["host_error", "transient"] as const),
    ],
    [
      ...(["too-busy", { status: 503, error: "server_is_overloaded", says: "Busy" }] as const),
      ...(["host_error", "transient"] as const),
    ],
    [
      ...(["broken", { status: 500, error: "server_error", says: "Internal" }] as const),
      ...(["host_error", "transient"] as const),
    ],
    ["cut-off", { cut: true }, "host_error", "transient"],
  ];
  // A seat for each: one sender wakes a seat ten times an hour at most (4.10).
  const { all, box, say, heard, state } = await withSeats(t, [
    ...KINDS.map(([name]) => ({ name, mode: "read-only" })),
    { name: "no-dir", mode: "read-only", cwd: join(nowhere, "work") },
    { name: "no-program", mode: "read-only", argv0: join(nowhere, "bin", "codex") },
  ]);
  for (const [word, played, reason, error] of KINDS) {
    await t.test(word, async () => {
      await say(word, `word-first-${word}`);
      await heard(`word-first-${word}`);
      await state(word, "idle", idle);
      await say(word, `word-${word}`, played);
      const told = await state(word, "what went wrong", (s) => s.attention);
      assert.deepEqual([told.reason, told.error], [reason, error]);
      await say(word, `word-next-${word}`);
      await heard(`word-next-${word}`).catch(async (e: Error) => {
        const seen = await box.cli(["seat", "show", word, "--line", "team"]);
        const waits = await box.cli(["queue", word, "--line", "team"]);
        assert.fail(`${e.message}: ${seen.all}\n${waits.all}`);
      });
      await state(word, "idle again", idle);
    });
  }
  for (const [name, path] of [
    ["no-dir", join(nowhere, "work")],
    ["no-program", join(nowhere, "bin", "codex")],
  ] as const) {
    await t.test(name, async () => {
      await say(name, `word-${name}`);
      let said = "";
      await all
        .wait(`status or doctor names what ${name} lacks`, async () => {
          said = (await box.cli(["status", "team"])).all + (await box.cli(["doctor"])).all;
          return said.includes(path) ? true : null;
        })
        .catch((e: Error) => {
          const its = said.split("\n").filter((l) => l.includes(name));
          assert.fail(`${e.message}: ${its.join("\n")}`);
        });
    });
  }
  all.done();
}

export const codex: RealHost = {
  variable: "BL_TEST_CODEX",
  contained,
  passed: "0.180.0",
  answers: {
    ...{ recognized: { run: recognized }, unchanged: { run: unchanged } },
    "not signed in": {
      run: async (t) => {
        await t.test("no login", noLogin);
        await t.test("a key that is refused", keyRefused);
      },
    },
    ...{ "whole way": { run: wholeWay }, "errors said": { run: errorsSaid } },
  },
};
