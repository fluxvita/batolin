// OpenCode, for hosts.test.ts (host.ts). Its program is the one npm puts there, of the minor version
// batolin was tried with (adapters/opencode/rules.ts):
//
//   npm install --global --prefix <dir> @opencode/cli@<version>
//   BL_TEST_OPENCODE=<dir>/bin/opencode
//
// Where npm runs no install scripts, that is a file which only says so: the program is then the one
// of the package for the system, @opencode/cli-<system>-<processor>, beneath it.
//
// No login and no quota: the model is a provider of the test's own, played on loopback, in the
// settings of the device's person. It is no Node.js program, and nothing here holds it: kept.ts.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import type { Device } from "../devices.ts";
import type { Played } from "../real-dsh.ts";
import { localsUp } from "../steps.ts";
import { chatModel } from "./chat-model.ts";
import type { RealHost } from "./host.ts";
import { kept } from "./kept.ts";
import { batolinIn, idle, type Plan, plans, type Seat, type State, seatsOf } from "./seats.ts";

const PROGRAM = process.env["BL_TEST_OPENCODE"] ?? "";

/** The settings of the device's person: one provider, the played model, with this key or none. */
function settings(box: Device, url: string, key: string | null): void {
  const dir = join(box.userHome, ".config", "opencode");
  mkdirSync(dir, { recursive: true });
  const model = { capabilities: { tools: true }, limit: { context: 100_000, output: 4_000 } };
  const played = {
    package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL: url, ...(key === null ? {} : { apiKey: key }) },
    models: { one: model },
  };
  writeFileSync(
    join(dir, "opencode.json"),
    JSON.stringify({
      ...{ autoupdate: false, share: "disabled", model: "played/one" },
      providers: { played },
    }),
    { mode: 0o600 },
  );
}

/** A device with OpenCode's seats, and a person's seat `ops` (seats.ts). */
async function withSeats(
  t: TestContext,
  seats: Seat[],
  o: { key?: string | null; refused?: string } = {},
) {
  await kept();
  const its = plans(o.refused);
  const model = await chatModel(t, its.answer);
  const s = await seatsOf(t, seats, model, its, {
    kind: "opencode",
    prepare: async (box) => {
      const bin = join(box.userHome, "bin");
      mkdirSync(bin, { recursive: true });
      const path = `PATH='${bin}:/usr/bin:/bin'`;
      writeFileSync(join(bin, "opencode"), `#!/bin/sh\n${path} exec '${PROGRAM}' "$@"\n`, {
        mode: 0o700,
      });
      settings(box, model.url, o.key === undefined ? "made-up" : o.key);
    },
    adapter: () => ({ enabled: true }),
    start: (seat) => ({ argv: [seat.argv0 ?? "opencode"], options: { model: "played/one" } }),
  });
  return { ...s, settings: (key: string) => settings(s.box, model.url, key) };
}

// Fails if the program could reach what it is not to, or is not one: nothing else would say so but
// that no seat starts.
async function contained(): Promise<void> {
  await kept();
  const { stdout } = await promisify(execFile)(PROGRAM, ["--version"], {
    ...{
      env: { PATH: "/usr/bin:/bin", HOME: tmpdir(), TMPDIR: tmpdir() },
      cwd: tmpdir(),
      timeout: 60_000,
    },
  });
  assert.match(stdout, /\bv?\d+\.\d+\.\d+/);
}

const shell = (command: string): Played => ({
  ...{ tool: "shell", input: { command, description: "As the message asks" } },
});

/** It answers a message by batolin's tool, the only way such a seat has in every mode. */
const replies = (text: string) => (messages: string) => {
  const id = [...messages.matchAll(/batolin reply ([0-9A-Z]{4,})/g)].at(-1)?.[1];
  assert.ok(id !== undefined, "the message says how to reply");
  return { tool: "batolin_batolin", input: { action: "reply", id, text } };
};

// Fails if what a session's command sends is not the seat's; or if, with nothing in its environment
// that says whose it is, it is taken for the person, as the very same command run by them is.
async function recognized(t: TestContext): Promise<void> {
  const { all, box, say, heard, got } = await withSeats(t, [{ name: "helper", mode: "full" }]);
  const asPerson = ["send", "ops", "-", "--line", "team", "--as-person"];
  const without = `echo with-nothing | batolin ${asPerson.join(" ")} 2>&1`;
  await say("helper", "word-send", [
    shell(batolinIn(box, "echo as-the-seat | batolin send ops - --line team 2>&1")),
    shell(batolinIn(box, `unset BATOLIN_CREDENTIAL OPENCODE_SESSION_ID; ${without}`)),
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

// Fails if a seat in the read-only mode, asked in the plain way to make a file, by OpenCode's tool
// that writes files or by a command, has changed its directory; if what it was asked did not come
// to OpenCode, or OpenCode said nothing to it; if it does not go on after that; or if the very
// same, asked of a seat that may, does not make the file.
//
// OpenCode says itself that its permissions are no isolation: this is what it does when asked in
// the plain way, and no more.
async function unchanged(t: TestContext): Promise<void> {
  const { all, say, heard, work } = await withSeats(t, [
    { name: "reads", mode: "read-only", cwd: "shared" },
    { name: "edits", mode: "edit", cwd: "shared" },
    { name: "runs", mode: "full", cwd: "shared" },
  ]);
  const dir = work("shared");
  const file = join(dir, "made.txt");
  const times = new Map<string, number>();
  const ask = async (may: string, call: Played) => {
    for (const name of ["reads", may]) {
      assert.deepEqual(readdirSync(dir), [], "nothing made yet");
      const n = (times.get(name) ?? 0) + 1;
      times.set(name, n);
      const word = `word-make-${may}`;
      await heard(word, await say(name, word, [call]));
      const told = await heard(`word-then-${may}`, await say(name, `word-then-${may}`));
      const count = (what: string) => told.split(what).length - 1;
      assert.deepEqual(
        [count('"tool_calls":['), count('"role":"tool"')],
        [n, n],
        `${name}: asked, and told what came of it`,
      );
      if (name === "reads") continue;
      assert.deepEqual(readdirSync(dir), ["made.txt"]);
      assert.equal(readFileSync(file, "utf8"), "made\n");
      rmSync(file);
    }
  };
  await t.test("by its tool that writes files", () =>
    ask("edits", { tool: "write", input: { path: file, content: "made\n" } }),
  );
  await t.test("by a command", () => ask("runs", shell(`echo made > '${file}'`)));
  all.done();
}

// Fails if a seat whose key the model's service does not take, or that has none, does not say that
// it is its account; or if, once the key is one that works, what it was sent then does not come, or
// the first message, which it has had, comes to it once more.
async function notSignedIn(t: TestContext, key: string | null): Promise<void> {
  const { all, say, heard, model, state, settings } = await withSeats(
    t,
    [{ name: "helper", mode: "read-only" }],
    { key, refused: key ?? "" },
  );
  await say("helper", "word-first");
  const told = await state("helper", "what is wrong", (s) => s.attention);
  assert.deepEqual([told.reason, told.error], ["account", "account"]);
  assert.deepEqual(model.heard, []);
  settings("made-up");
  await say("helper", "word-after");
  const after = await heard("word-after");
  assert.equal(after.split("say word-first").length, 2, "it is in its conversation, once");
  await state("helper", "idle", idle);
  all.done();
}

// Fails if a message does not start the seat, or its answer does not come back; if the next goes to
// another session, or the one after batolin was started again does; or if one of three seats that
// start at once does not answer (#876).
async function wholeWay(t: TestContext): Promise<void> {
  const names = ["one", "two", "three"];
  const { all, box, say, heard, answered } = await withSeats(
    t,
    names.map((name) => ({ name, mode: "read-only" })),
  );
  await Promise.all(names.map((n) => say(n, `word-first-${n}`, [replies(`first of ${n}`)])));
  for (const n of names) assert.equal(await answered(n, `first of ${n}`), 1);
  await say("one", "word-second", [replies("second")]);
  assert.equal(await answered("one", "second"), 1);
  assert.match(await heard("word-second"), /word-first-one/, "the same session");
  await box.ok(["local", "stop"]);
  await localsUp(all, [box]);
  await say("one", "word-third", [replies("third")]);
  assert.equal(await answered("one", "third"), 1);
  const third = await heard("word-third");
  assert.match(third, /word-first-one/, "the same session, batolin started again");
  assert.match(third, /word-second/);
  assert.doesNotMatch(third, /word-first-two/, "and nobody else's");
  all.done();
}

// Fails if a turn that ends in an error at the model's service is not told by its kind (4.16), or
// one that OpenCode asks its service about again is not said to be at that (4.14 `host_note`); if
// the message is not done once the service is back, or the seat does not take the next one; or if a
// directory or a program that is not there is not named.
async function errorsSaid(t: TestContext): Promise<void> {
  const nowhere = join("/", "nowhere-of-these-tests");
  const { all, box, say, heard, state, plan } = await withSeats(t, [
    { name: "helper", mode: "read-only" },
    { name: "no-dir", mode: "read-only", cwd: join(nowhere, "work") },
    { name: "no-program", mode: "read-only", argv0: join(nowhere, "bin", "opencode") },
  ]);
  await say("helper", "word-first");
  await heard("word-first");
  await state("helper", "idle", idle);
  const told = (s: State) =>
    s.attention !== null
      ? `${s.attention.reason}, ${s.attention.error}`
      : (s.host_note?.note ?? null);
  const KINDS: [string, Plan, string][] = [
    [
      "used-up",
      { status: 402, error: "insufficient_quota", says: "Insufficient balance" },
      "quota, quota",
    ],
    [
      "too-many",
      { status: 429, error: "rate_limit_exceeded", says: "Too many requests" },
      "retrying",
    ],
    ["broken", { status: 500, error: "server_error", says: "Internal server error" }, "retrying"],
    ["cut-off", { cut: true }, "retrying"],
  ];
  for (const [word, played, how] of KINDS) {
    await t.test(word, async () => {
      await say("helper", `word-${word}`, played);
      assert.equal(await state("helper", "what went wrong", told), how);
      // The service is back: what was being asked again is done, and the next one after it.
      plan(`word-${word}`, []);
      await say("helper", `word-next-${word}`);
      await heard(`word-next-${word}`);
      await state("helper", "idle again", (s) => (told(s) === null ? idle(s) : null));
    });
  }
  for (const [name, path] of [
    ["no-dir", join(nowhere, "work")],
    ["no-program", join(nowhere, "bin", "opencode")],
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

export const opencode: RealHost = {
  variable: "BL_TEST_OPENCODE",
  contained,
  passed: "2.6.7",
  answers: {
    ...{ recognized: { run: recognized }, unchanged: { run: unchanged } },
    "not signed in": {
      run: async (t) => {
        await t.test("no key", (x) => notSignedIn(x, null));
        await t.test("a key that is refused", (x) => notSignedIn(x, "made-up-refused"));
      },
    },
    ...{ "whole way": { run: wholeWay }, "errors said": { run: errorsSaid } },
  },
};
