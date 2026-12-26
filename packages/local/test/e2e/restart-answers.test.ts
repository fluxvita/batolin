import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { devices, ENTRY } from "./devices.ts";
import { dshWindow, fakeDsh } from "./fake-dsh.ts";
import { released, withoutTag } from "./release.ts";
import { localsUp, seat } from "./steps.ts";

// What a seat answers after batolin, or its host's adapter alone, was started again (#950): the
// commands of a dsh session are known by the credential in their environment and nothing else. The
// hosts are stand-ins.

async function withSeat(t: TestContext, kind: "dsh" | "codex", from: string | null = null) {
  const all = devices(t);
  const box = all.device("box");
  if (from !== null) box.runs(released(all.root, from));
  const [variable, dir] = { dsh: ["DSH_HOME", ".dsh"], codex: ["CODEX_HOME", ".codex"] }[kind];
  const account = join(box.userHome, dir as string);
  mkdirSync(account);
  const record = kind === "dsh" ? fakeDsh(box) : join(box.userHome, "codex.jsonl");
  const start =
    kind === "dsh"
      ? { argv: ["dsh"], options: { provider: "example", model: "example-model" } }
      : { argv: ["codex"], options: {} };
  box.configure({
    adapters: { [kind]: { claim: "launched", env: { [variable as string]: account } } },
    seats: [
      {
        ...{ line: "team", name: "helper", kind, run: "on_message" },
        start: { ...start, cwd: box.userHome, permission_mode: "read-only" },
      },
    ],
  });
  const ops = await seat0();
  async function seat0() {
    await localsUp(all, [box]);
    return seat(box, "ops");
  }
  const answers = async () =>
    (
      await box.json<{ message: { body: string; from: { name: string } } }[]>([
        ...["queue", "ops", "--line", "team"],
      ])
    ).map((e) => `${e.message.from.name}: ${e.message.body.trim()}`);
  return {
    ...{ all, box, record, answers },
    send: (text: string) =>
      box.ok(["send", "helper", "-", "--line", "team"], { ...ops, input: text }),
    answered: (text: string) =>
      all.wait(`helper's answer to "${text}"`, async () =>
        (await answers()).includes(`helper: done: ${text}`) ? true : null,
      ),
    did: (): Record<string, unknown>[] =>
      readFileSync(record, "utf8")
        .split("\n")
        .slice(0, -1)
        .map((l) => JSON.parse(l)),
    again: async () => {
      await box.ok(["local", "stop"]);
      await localsUp(all, [box]);
    },
    adapter: async () => {
      const { builtin_adapters: b } = await box.json<{
        builtin_adapters: { host: string; pid: number | null }[];
      }>(["local", "status"]);
      return b.find((a) => a.host === kind)?.pid ?? null;
    },
  };
}

/** Every file below a directory, as bytes in one string each. */
const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), "latin1"));

// Fails if a dsh seat, one that only reads as well, cannot answer after batolin was started again,
// or not after the second time; if that takes a new conversation; or if a credential it was given
// is in a file of batolin's, or in what a command shows.
it("dsh: a seat answers after batolin is started again, and again; its credentials nowhere", {
  timeout: 180_000,
}, async (t) => {
  const s = await withSeat(t, "dsh");
  for (const text of ["the first", "the second", "the third"]) {
    if (text !== "the first") await s.again();
    await s.send(text);
    await s.answered(text);
  }
  assert.equal((await s.answers()).length, 3, "each once");
  assert.equal(new Set(s.did().flatMap((x) => x["session"] ?? [])).size, 1, "one conversation");
  const had = [...new Set(s.did().flatMap((x) => (x["credential"] as string | undefined) || []))];
  assert.equal(had.length, 3, "one each time");
  const shown = [];
  for (const argv of [["status", "team"], ["local", "status"], ["log"], ["doctor"]]) {
    shown.push((await s.box.cli([...argv, "--json"])).all, (await s.box.cli(argv)).all);
  }
  const held = files(s.box.home);
  assert.ok(held.length > 3);
  for (const credential of had) {
    const secret = credential.split(".")[2] as string;
    assert.ok(secret.length > 20);
    assert.equal([...held, ...shown].filter((x) => x.includes(secret)).length, 0);
  }
  s.all.done();
});

// Fails if the batch the adapter before had begun cannot answer once another adapter is there, the
// session still its own, after a second time as well; if the next one is lost by finding it so, or
// cannot answer; or if what the first was known by is good for ever.
it("dsh: its adapter alone gone, twice, a batch running on: that answers, and the next", {
  timeout: 180_000,
}, async (t) => {
  const s = await withSeat(t, "dsh");
  await s.send("the first");
  await s.answered("the first");
  const file = join(s.box.userHome, "go-on");
  const slow = `until ${file} is there`;
  await s.send(slow);
  await s.all.wait("a batch that runs on", async () =>
    s.did().some((x) => String(x["prompt"] ?? "").includes(slow)) ? true : null,
  );
  for (const n of [1, 2]) {
    await s.all.step(`the adapter gone, ${n}`, async () => {
      const pid = (await s.adapter()) as number;
      process.kill(pid, "SIGKILL");
      await s.all.wait("another adapter", async () => {
        const now = await s.adapter();
        return now !== null && now !== pid ? true : null;
      });
      const begun = () => s.did().filter((x) => "argv" in x).length;
      const before = begun();
      await s.send(`next ${n}`);
      // Given to the session, which is taken: tried again later.
      await s.all.wait("a batch that finds the session taken", async () =>
        begun() > before ? true : null,
      );
    });
  }
  writeFileSync(file, "");
  await s.answered(slow);
  // What the adapter that is gone had been handed is not sent again (4.14): "next 1" may be lost.
  await s.answered("next 2");
  const [first] = s.did().flatMap((x) => (x["credential"] as string | undefined) || []);
  const send = ["send", "ops", "-", "--line", "team"];
  const env = { BATOLIN_CREDENTIAL: first as string };
  await s.all.wait("the first credential is good no more", async () =>
    (await s.box.cli(send, { env, input: "late" })).all.includes("bad_credential") ? true : null,
  );
  assert.deepEqual(
    (await s.answers()).filter((x) => !x.includes(": done: ")),
    [],
    "nor before",
  );
  s.all.done();
});

// Fails if a seat started under 0.4.0 cannot answer once this version runs.
it("dsh: a seat of 0.4.0 answers under this version, the first time", {
  ...{ skip: withoutTag("v0.4.0"), timeout: 180_000 },
}, async (t) => {
  const s = await withSeat(t, "dsh", "v0.4.0");
  await s.send("the first");
  await s.answered("the first");
  s.box.runs(null);
  await s.again();
  await s.send("the second");
  await s.answered("the second");
  assert.equal(new Set(s.did().flatMap((x) => x["session"] ?? [])).size, 1, "one conversation");
  s.all.done();
});

// Fails if a Codex seat needs what a dsh seat does: its commands have the session's name in
// CODEX_THREAD_ID, by which they are known, whatever else is not there.
it("codex: a seat answers after batolin is started again, by its session's name", {
  timeout: 180_000,
}, async (t) => {
  const s = await withSeat(t, "codex");
  const bin = join(s.box.userHome, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "codex"),
    `#!${process.execPath}
const { readFileSync, appendFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
if (process.argv[2] === "--version") {
  console.log("codex-cli 0.179.0");
  process.exit(0);
}
const text = readFileSync(0, "utf8");
const THREAD = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const emit = (e) => console.log(JSON.stringify(e));
emit({ type: "thread.started", thread_id: THREAD });
emit({ type: "turn.started" });
const { BATOLIN_CREDENTIAL, BATOLIN_SOCKET } = process.env;
const env = { ...${JSON.stringify(s.box.environment())}, CODEX_THREAD_ID: THREAD, BATOLIN_SOCKET };
if (BATOLIN_CREDENTIAL) env.BATOLIN_CREDENTIAL = BATOLIN_CREDENTIAL;
const id = /reply: batolin reply ([0-9A-Z]+)/.exec(text)?.[1];
const said = /<<< (\\S+)\\n([^]*?)\\n>>> \\1/.exec(text)?.[2];
if (id) {
  const argv = [${JSON.stringify(ENTRY)}, "reply", id];
  const r = spawnSync(process.execPath, argv, { env, input: "done: " + said.trim() });
  appendFileSync(${JSON.stringify(s.record)}, JSON.stringify({ code: r.status, err: String(r.stderr) }) + "\\n");
}
emit({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
`,
  );
  chmodSync(join(bin, "codex"), 0o755);
  await s.again();
  await s.send("the first");
  await s.answered("the first");
  await s.again();
  await s.send("the second");
  await s
    .answered("the second")
    .catch((e) =>
      assert.fail(`${e.message}: ${existsSync(s.record) ? readFileSync(s.record, "utf8") : ""}`),
    );
  s.all.done();
});

// Fails if a seat cannot answer any more once a dsh session a person has open, a seat by its title,
// is renamed: the adapter is told all of its instances anew then, batolin never started again.
it("dsh: another session renamed: the seat goes on answering", {
  timeout: 180_000,
}, async (t) => {
  const all = devices(t);
  const box = all.device("box");
  const record = fakeDsh(box);
  const home = join(box.userHome, ".dsh");
  mkdirSync(join(home, "profiles", "web"), { recursive: true });
  writeFileSync(join(home, "profiles", "web", "package.json"), "{}");
  const seats = [
    {
      ...{ line: "team", name: "helper", kind: "dsh", run: "on_message" },
      start: {
        ...{ argv: ["dsh"], cwd: box.userHome, permission_mode: "read-only" },
        options: { provider: "example", model: "example-model" },
      },
    },
  ];
  box.configure({ adapters: { dsh: {} } });
  await box.ok(["line", "init", "team"]);
  await box.ok(["account", "add", home, "--host", "dsh", "--profile", "web", "--yes"]);
  box.configure({ adapters: { dsh: { env: { DSH_HOME: home } } }, seats });
  const ops = await seat(box, "ops");
  const answered = async (text: string) => {
    await box.ok(["send", "helper", "-", "--line", "team"], { ...ops, input: text });
    await all.wait(`helper's answer to "${text}"`, async () => {
      const q = await box.json<{ message: { body: string } }[]>(["queue", "ops", "--line", "team"]);
      return q.some((e) => e.message.body.trim() === `done: ${text}`) ? true : null;
    });
  };
  await answered("the first");
  const w = await dshWindow(box, home, "web");
  const SESSION = "session-0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a71";
  const isSeat = (name: string) =>
    all.wait(`the session is ${name}`, async () => {
      const all = await box.json<{ seat: string; session_id: string | null }[]>(["status", "team"]);
      return all.some((x) => x.seat === name && x.session_id === SESSION) ? true : null;
    });
  await w.open(SESSION, "team:web");
  await isSeat("web");
  await answered("the second");
  await w.open(SESSION, "team:page");
  await isSeat("page");
  await answered("the third");
  const conversations = readFileSync(record, "utf8").match(/"session":"[^"]+","prompt"/g);
  assert.equal(new Set(conversations).size, 1, "in the conversation it has");
  await w.quit();
  all.done();
});
