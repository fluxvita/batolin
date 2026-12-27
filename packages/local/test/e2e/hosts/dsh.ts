// dsh, for hosts.test.ts (host.ts). Its program is one named with pnpm beside it, which puts
// plugins in; without that no seat starts, which looks as if nobody were signed in:
//
//   npm install --global --prefix <dir> @deepseek-ai/dsh@<version> pnpm@10
//   BL_TEST_DSH=<dir>/bin/dsh
//
// No login and no quota: real-dsh.ts.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { type Device, devices, ENTRY } from "../devices.ts";
import { modelEnv, type Played, playedModel, realDsh, refused, dsh as run } from "../real-dsh.ts";
import { localsUp, seat } from "../steps.ts";
import { homeNotWritable, type RealHost } from "./host.ts";

const KEY = { DEEPSEEK_API_KEY: "made-up" };

// Fails if dsh, or what it runs, could reach another computer: its person's account, or a registry.
export async function contained(t: TestContext): Promise<void> {
  const all = devices(t);
  const box = all.device("box");
  const model = await playedModel(t);
  const reach = async (url: string) => {
    const script = `fetch(${JSON.stringify(url)}).then((r) => console.log(r.status), (e) => console.log(e.cause?.message))`;
    return (await run(box, ["--run-node", "-e", script])).stdout.trim();
  };
  assert.equal(await reach(`${model.url}/v1/messages`), "200");
  // An address for documentation (RFC 5737), and a name that no one has: nobody's, if it failed.
  assert.match(await reach("https://192.0.2.7/"), /only this computer in these tests/);
  assert.match(await reach("https://dsh.example.test/"), /only this computer in these tests/);
  assert.deepEqual([...new Set(refused(box))].sort(), ["192.0.2.7", "dsh.example.test"]);
  all.done();
}

// Fails if a seat that has no way to a model is said to be started, or its message to be handed
// over; if status or doctor does not say why; or if the message, once there is a key, does not come, or
// comes twice.
async function notSignedIn(t: TestContext): Promise<void> {
  const all = devices(t);
  const model = await playedModel(t);
  const heardOf = (word: string) => model.heard.filter((m) => m.includes(word));
  const box = all.device("box");
  realDsh(box);
  const work = join(box.userHome, "work");
  mkdirSync(work);
  await run(box, ["--profile", "batolin", "--from-default-profile", "sdk"]);
  const configure = (key: Record<string, string>) => {
    const declared = (name: string, provider: string) => ({
      ...{ line: "team", name, kind: "dsh", run: "on_message" },
      start: {
        ...{ argv: ["dsh", "--profile", "batolin"], cwd: work, permission_mode: "read-only" },
        ...{
          options: { provider, model: "deepseek-flash" },
          env: { ...modelEnv(model.url), ...key },
        },
      },
    });
    box.configure({
      adapters: { dsh: { claim: "launched", env: { DSH_HOME: join(box.userHome, ".dsh") } } },
      seats: [declared("no-key", "deepseek-official"), declared("no-sign-in", "deepseek-account")],
    });
  };
  configure({});
  await localsUp(all, [box]);
  const ops = await seat(box, "ops");
  for (const [name, why] of [
    ["no-key", /not_logged_in: dsh has no API key for this seat's provider/],
    ["no-sign-in", /not_logged_in: dsh is not signed in to DeepSeek/],
  ] as const) {
    await box.ok(["send", name, "-", "--line", "team"], { ...ops, input: `say word-${name}` });
    for (const command of [["status", "team"], ["doctor"]]) {
      await all.wait(`${command[0]} says why ${name} does not start`, async () =>
        // Not a refusal's code alone: doctor ends otherwise when it has a warning.
        why.test((await box.cli(command)).all) ? true : null,
      );
    }
    const queued = await box.json<{ stage: string }[]>(["queue", name, "--line", "team"]);
    assert.deepEqual(
      queued.map((q) => q.stage),
      ["queued"],
      name,
    );
  }
  assert.deepEqual(model.heard, [], "no model was asked");
  configure(KEY);
  const heard = await all.wait("the message that waited, once there is a key", async () => {
    return heardOf("word-no-key")[0] ?? null;
  });
  assert.equal(heard.split("say word-no-key").length, 2, "once");
  await all.wait("nothing more is queued", async () =>
    (await box.json<unknown[]>(["queue", "no-key", "--line", "team"])).length === 0 ? true : null,
  );
  // Another one after it: by then a second time would have come.
  await box.ok(["send", "no-key", "-", "--line", "team"], { ...ops, input: "say word-after" });
  const later = await all.wait("one sent after it", async () => heardOf("word-after")[0] ?? null);
  assert.equal(later.split("say word-no-key").length, 2, "and not again");
  all.done();
}

/** What the model does about a message, in turn, "Done." after that; one alone, each time. */
type Plan = (Played | ((messages: string) => Played))[] | Played;

interface Seat {
  name: string;
  mode: string;
  /** What is not as in the others: a key, a directory (one of `work`, or a path), a program. */
  key?: string;
  cwd?: string;
  argv0?: string;
}

/** A device with dsh's seats, each in a directory of its own, and a person's seat `ops`. */
async function withSeats(t: TestContext, seats: Seat[], refusedKey?: string) {
  // The model asks for what these tests have written down alone; and this first all the same.
  if (seats.some((s) => s.mode === "danger-full-access")) homeNotWritable();
  const all = devices(t);
  const plans = new Map<string, Plan>();
  const model = await playedModel(t, {}, (messages, key) => {
    if (key === refusedKey) {
      return { status: 401, error: "authentication_error", says: "invalid x-api-key" };
    }
    // The last message it was given: those before it are in the conversation too.
    const at = (word: string) => messages.lastIndexOf(word);
    const last = [...plans.keys()].sort((a, b) => at(b) - at(a))[0];
    if (last === undefined || at(last) < 0) return null;
    const plan = plans.get(last) as Plan;
    const next = Array.isArray(plan) ? plan.shift() : plan;
    return (typeof next === "function" ? next(messages) : next) ?? null;
  });
  const box = all.device("box");
  realDsh(box);
  await run(box, ["--profile", "batolin", "--from-default-profile", "sdk"]);
  const work = (name: string) => join(box.userHome, "work", name);
  const cwd = (s: Seat) => (s.cwd?.startsWith("/") ? s.cwd : work(s.cwd ?? s.name));
  for (const s of seats) if (!s.cwd?.startsWith("/")) mkdirSync(cwd(s), { recursive: true });
  const configure = (keys: Record<string, string> = {}) =>
    box.configure({
      adapters: { dsh: { claim: "launched", env: { DSH_HOME: join(box.userHome, ".dsh") } } },
      seats: seats.map((s) => ({
        ...{ line: "team", name: s.name, kind: "dsh", run: "on_message" },
        start: {
          argv: [s.argv0 ?? "dsh", "--profile", "batolin"],
          ...{ cwd: cwd(s), permission_mode: s.mode },
          options: { provider: "deepseek-official", model: "deepseek-flash" },
          env: {
            ...modelEnv(model.url),
            DEEPSEEK_API_KEY: keys[s.name] ?? s.key ?? KEY.DEEPSEEK_API_KEY,
          },
        },
      })),
    });
  configure();
  batolinOnPath(box);
  // By the way dsh is run: these tests' batolin, not the person's own.
  const { stdout: found } = await run(box, ["--which", "batolin", "dsh"]);
  const bin = join(box.userHome, "bin");
  assert.deepEqual(found.trim().split("\n"), [join(bin, "batolin"), join(bin, "dsh")]);
  await localsUp(all, [box]);
  const ops = await seat(box, "ops");
  /** What `ops` was sent: by whom, and what. */
  const got = async () =>
    (
      await box.json<{ message: { body: string; from: { kind: string; name?: string } } }[]>([
        ...["queue", "ops", "--line", "team"],
      ])
    ).map(({ message: m }) => `${m.from.kind} ${m.from.name ?? ""}: ${m.body.trim()}`);
  return {
    ...{ all, box, model, work, configure, got },
    /** `word` said to the seat, and what the model then does; how much it had heard before. */
    say: async (name: string, word: string, plan: Plan = []) => {
      const before = model.heard.length;
      plans.set(word, plan);
      await box.ok(["send", name, "-", "--line", "team"], { ...ops, input: `say ${word}` });
      return before;
    },
    /** The first request with it. One sent before that may go in with what was sent before it. */
    heard: (word: string, from = 0) =>
      all.wait(`${word} at the model`, async () => {
        return model.heard.slice(from).find((m) => m.includes(word)) ?? null;
      }),
    /** The seat as `batolin status` gives it, once `is` has what it waits for. */
    state: <T>(name: string, what: string, is: (s: State) => T | null) =>
      all.wait(`${name}: ${what}`, async () => {
        const s = (await box.json<State[]>(["status", "team"])).find((x) => x.seat === name);
        return s === undefined ? null : is(s);
      }),
  };
}
interface State {
  seat: string;
  state: string;
  attention: { reason: string; error: string | null } | null;
}
const idle = (s: State) => (s.state === "idle" && s.attention === null ? true : null);

/** `batolin` where a session's commands find it: the tests' entry, with what that needs. */
function batolinOnPath(box: Device): void {
  const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  const env = Object.entries(box.environment()).map(([k, v]) => `export ${k}=${quoted(v)}\n`);
  const command = [process.execPath, ENTRY].map(quoted).join(" ");
  const file = join(box.userHome, "bin", "batolin");
  writeFileSync(file, `#!/bin/sh\n${env.join("")}exec ${command} "$@"\n`, { mode: 0o700 });
}

const bash = (command: string): Played => ({ tool: "bash", input: { command } });
/** Where that is the `batolin` it finds, and else not at all. */
const withBatolin = (box: Device, command: string): Played => {
  const its = join(box.userHome, "bin", "batolin");
  return bash(`[ "$(command -v batolin)" = '${its}' ] || exit 98; ${command}`);
};

/** It answers a message the way the message itself says to. */
const replies = (box: Device, text: string) => (messages: string) => {
  const how = [...messages.matchAll(/batolin reply [0-9A-Z]{4,}/g)].at(-1)?.[0];
  assert.ok(how !== undefined, "the message says how to reply");
  return withBatolin(box, `echo "${text}" | ${how}`);
};

// Fails if what a session's command sends is not the seat's; or if, without the seat's credential,
// it is taken for the person, as the very same command run by the person is. With --as-person: with
// no terminal and without that, the person is not taken at their word either.
async function recognized(t: TestContext): Promise<void> {
  const { all, box, say, heard, got } = await withSeats(t, [
    { name: "helper", mode: "danger-full-access" },
  ]);
  const asPerson = ["send", "ops", "-", "--line", "team", "--as-person"];
  const without = `echo with-no-credential | batolin ${asPerson.join(" ")}`;
  await say("helper", "word-send", [
    withBatolin(box, "echo as-the-seat | batolin send ops - --line team"),
    withBatolin(box, `unset BATOLIN_CREDENTIAL; ${without} 2>&1`),
  ]);
  await heard("word-send");
  await say("helper", "word-after");
  // Refused for what it is, not for another reason.
  assert.match(await heard("word-after"), /--as-person is for a person's own terminal, not a/);
  await box.ok(asPerson, { input: "from-the-person" });
  const sent = await got();
  const of = (text: string) => sent.filter((m) => m.includes(text));
  assert.deepEqual(of("as-the-seat"), ["seat helper: as-the-seat"]);
  assert.deepEqual(of("with-no-credential"), []);
  assert.equal(of("from-the-person").length, 1);
  assert.doesNotMatch(of("from-the-person")[0] as string, /^seat /);
  all.done();
}

/** Whether a sandbox of macOS can be begun here: not in another one. */
const sandboxes = () =>
  process.platform === "darwin" &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"])
    .status === 0;

// Fails if a seat in the read-only mode, asked in the plain way to make a file, has changed its
// directory; if what it was asked did not come to dsh, or dsh said nothing to it; if it does not go
// on after that; or if the very same, asked of a seat that may, does not make the file.
//
// The other seat shows that what the model asks for comes to dsh, and that dsh does it where it can:
// nothing of its mode that writes the working directory alone.
async function unchanged(t: TestContext): Promise<void> {
  const { all, say, heard, work } = await withSeats(t, [
    { name: "reads", mode: "read-only", cwd: "shared" },
    { name: "writes", mode: "danger-full-access", cwd: "shared" },
  ]);
  const dir = work("shared");
  let asked = 0;
  const ask = async (call: Played) => {
    asked += 1;
    for (const name of ["reads", "writes"]) {
      assert.deepEqual(readdirSync(dir), [], "nothing made yet");
      await heard(`word-make-${asked}`, await say(name, `word-make-${asked}`, [call]));
      const told = await heard(`word-after-${asked}`, await say(name, `word-after-${asked}`));
      const [calls, results] = ["tool_use", "tool_result"].map(
        (type) => told.split(`"type":"${type}"`).length - 1,
      );
      assert.deepEqual(
        [calls, results],
        [asked, asked],
        `${name}: asked, and told what came of it`,
      );
      if (name === "reads") continue;
      assert.deepEqual(readdirSync(dir), ["made.txt"]);
      assert.equal(readFileSync(join(dir, "made.txt"), "utf8"), "made\n");
      rmSync(join(dir, "made.txt"));
    }
  };
  const file = join(dir, "made.txt");
  await t.test("by its tool that writes files", () =>
    ask({ tool: "write", input: { file_path: file, content: "made\n" } }),
  );
  const skip = !sandboxes() && "NOT RUN: to be looked at in other surroundings";
  await t.test("by a command", { skip }, () => ask(bash(`echo made > '${file}'`)));
  // batolin does not start it here: such a sandbox writes the temporary directories too, and the
  // data directory of these tests is in one (4.8).
  const mode = "NOT RUN: a seat in workspace-write has batolin's data directory in its reach (4.8)";
  await t.test("in the mode that writes its directory", { skip: mode }, () => {});
  all.done();
}

// Fails if a key that is refused is not said to be; if the message is lost by it; or if, once there
// is one that works, it does not come, or comes twice.
async function keyRefused(t: TestContext): Promise<void> {
  const refusedKey = "made-up-refused";
  const { all, box, say, heard, model, configure } = await withSeats(
    t,
    [{ name: "helper", mode: "read-only", key: refusedKey }],
    refusedKey,
  );
  await say("helper", "word-first");
  for (const command of [["status", "team"], ["doctor"]]) {
    await all.wait(`${command[0]} says why it does not start`, async () =>
      /dsh's API key was refused/.test((await box.cli(command)).all) ? true : null,
    );
  }
  // What was asked with the refused key is not among what the model heard, then or later.
  assert.deepEqual(model.heard, []);
  configure({ helper: "made-up" });
  const now = await heard("word-first");
  assert.equal(now.split("say word-first").length, 2, "once");
  await say("helper", "word-after");
  assert.equal((await heard("word-after")).split("say word-first").length, 2, "and not again");
  all.done();
}

// Fails if a message does not start the seat, or its answer does not come back; if the next goes to
// another session, or the one after batolin was started again does; or if one of three seats that
// start at once does not answer.
async function wholeWay(t: TestContext): Promise<void> {
  const names = ["one", "two", "three"];
  const { all, box, say, heard, got } = await withSeats(
    t,
    names.map((name) => ({ name, mode: "danger-full-access" })),
  );
  const answered = (name: string, text: string) =>
    all.wait(`${name}'s answer`, async () => {
      const its = (await got()).filter((m) => m === `seat ${name}: ${text}`);
      return its.length > 0 ? its.length : null;
    });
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
  const { all, box, say, heard, state } = await withSeats(t, [
    { name: "helper", mode: "read-only" },
    { name: "no-dir", mode: "read-only", cwd: join(nowhere, "work") },
    { name: "no-program", mode: "read-only", argv0: join(nowhere, "bin", "dsh") },
  ]);
  await say("helper", "word-first");
  await heard("word-first");
  await state("helper", "idle", idle);
  const KINDS: [string, Played, string, string][] = [
    [
      "used-up",
      { status: 402, error: "billing_error", says: "Insufficient balance" },
      ...(["quota", "quota"] as const),
    ],
    [
      "too-many",
      { status: 429, error: "rate_limit_error", says: "Too many requests" },
      ...(["host_error", "transient"] as const),
    ],
    [
      "broken",
      { status: 500, error: "api_error", says: "Internal server error" },
      ...(["host_error", "transient"] as const),
    ],
    ["cut-off", { cut: true }, "host_error", "transient"],
  ];
  for (const [word, played, reason, error] of KINDS) {
    await all.step(word, async () => {
      await say("helper", `word-${word}`, played);
      const told = await state("helper", "what went wrong", (s) => s.attention);
      assert.deepEqual([told.reason, told.error], [reason, error], word);
      await say("helper", `word-next-${word}`);
      await heard(`word-next-${word}`);
      await state("helper", "idle again", idle);
    });
  }
  for (const [name, path] of [
    ["no-dir", join(nowhere, "work")],
    ["no-program", join(nowhere, "bin", "dsh")],
  ] as const) {
    await say(name, `word-${name}`);
    await all.wait(`status or doctor names what ${name} lacks`, async () => {
      const said = (await box.cli(["status", "team"])).all + (await box.cli(["doctor"])).all;
      return said.includes(path) ? true : null;
    });
  }
  all.done();
}

export const dsh: RealHost = {
  variable: "BL_TEST_DSH",
  contained,
  passed: "0.3.0-rc.5",
  answers: {
    ...{ recognized: { run: recognized }, unchanged: { run: unchanged } },
    "not signed in": {
      run: async (t) => {
        await t.test("no key, or not signed in", notSignedIn);
        await t.test("a key that is refused", keyRefused);
      },
    },
    ...{ "whole way": { run: wholeWay }, "errors said": { run: errorsSaid } },
  },
};
