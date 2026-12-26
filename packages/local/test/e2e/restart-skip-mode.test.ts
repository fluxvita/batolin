import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { type Device, devices } from "./devices.ts";
import { fakeDsh } from "./fake-dsh.ts";
import { released, withoutTag } from "./release.ts";
import { localsUp, seat } from "./steps.ts";

// A seat in a mode that skips confirmation, of the hosts that take each batch in a process of its
// own (4.11), and batolin stopped and started between its messages. The hosts are stand-ins;
// OpenCode's is in ../opencode-e2e.test.ts, and so is this of it.

/** What a host's program was given, a batch each: the session it was in, null in a new one. */
type Given = () => { session: string | null; text: string }[];

function onPath(d: Device, name: string, script: string): void {
  const bin = join(d.userHome, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, name), script);
  chmodSync(join(bin, name), 0o755);
}

const lines = (file: string): Record<string, unknown>[] =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .slice(0, -1)
        .map((l) => JSON.parse(l))
    : [];

const THREAD = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const HOSTS: Record<
  string,
  {
    argv: string[];
    options: object;
    account: [variable: string, directory: string];
    put: (d: Device) => Given;
  }
> = {
  dsh: {
    argv: ["dsh", "--profile", "batolin"],
    options: { provider: "example", model: "example-model" },
    account: ["DSH_HOME", ".dsh"],
    put: (d) => {
      const record = fakeDsh(d);
      return () => {
        const did = lines(record);
        const sessions = did.flatMap((x) => ("session" in x ? [String(x["session"])] : []));
        return did
          .filter((x) => "prompt" in x)
          .map((x, i) => ({ session: sessions[i] ?? null, text: JSON.stringify(x["prompt"]) }));
      };
    },
  },
  codex: {
    ...{ argv: ["codex"], options: {}, account: ["CODEX_HOME", ".codex"] },
    put: (d) => {
      const record = join(d.userHome, "codex.jsonl");
      onPath(
        d,
        "codex",
        `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("codex-cli 0.179.0");
  process.exit(0);
}
const session = argv.includes("resume") ? ${JSON.stringify(THREAD)} : null;
const text = readFileSync(0, "utf8");
appendFileSync(${JSON.stringify(record)}, JSON.stringify({ session, text }) + "\\n");
for (const e of [
  { type: "thread.started", thread_id: ${JSON.stringify(THREAD)} },
  { type: "turn.started" },
  { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "done" } },
  { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
])
  console.log(JSON.stringify(e));
`,
      );
      return () => lines(record) as ReturnType<Given>;
    },
  },
};

async function withSeat(t: TestContext, kind: string, from: string | null) {
  const host = HOSTS[kind] as (typeof HOSTS)[string];
  const all = devices(t);
  const box = all.device("box");
  if (from !== null) box.runs(released(all.root, from));
  const given = host.put(box);
  // Its account taken in, as batolin account add leaves it: only then is the adapter started.
  const account = join(box.userHome, host.account[1]);
  mkdirSync(account);
  const takenIn = { claim: "launched", env: { [host.account[0]]: account } };
  const work = join(box.userHome, "work");
  mkdirSync(work);
  box.configure({
    adapters: { [kind]: takenIn },
    seats: [
      {
        ...{ line: "team", name: "helper", kind, run: "on_message" },
        start: {
          argv: host.argv,
          cwd: work,
          permission_mode: "danger-full-access",
          options: host.options,
        },
      },
    ],
  });
  await localsUp(all, [box]);
  const ops = await seat(box, "ops");
  const queue = () => box.json<{ stage: string }[]>(["queue", "helper", "--line", "team"]);
  return {
    ...{ all, box, given, queue },
    send: (text: string) =>
      box.ok(["send", "helper", "-", "--line", "team"], { ...ops, input: text }),
    /** Once the batch with it is there, and over. */
    came: async (text: string) => {
      await all.wait(`"${text}" at ${kind}`, async () =>
        given().some((b) => b.text.includes(text)) ? true : null,
      );
      await all.wait("idle, nothing queued", async () => {
        const s = (await box.json<{ seat: string; state: string }[]>(["status", "team"])).find(
          (x) => x.seat === "helper",
        );
        return s?.state === "idle" && (await queue()).length === 0 ? true : null;
      });
    },
    again: async () => {
      await box.ok(["local", "stop"]);
      await localsUp(all, [box]);
    },
    /** How many batches each of these was in. */
    times: (...texts: string[]) =>
      texts.map((x) => given().filter((b) => b.text.includes(x)).length),
  };
}

for (const kind of Object.keys(HOSTS)) {
  // Fails if what comes after batolin was started again is not put into the seat, or goes to
  // another conversation than the one before; twice, as the second start finds what the first left.
  it(`${kind}: a seat that skips confirmation gets its messages after batolin is started again`, {
    timeout: 120_000,
  }, async (t) => {
    const s = await withSeat(t, kind, null);
    await s.send("the first");
    await s.came("the first");
    for (const text of ["the second", "the third"]) {
      await s.again();
      await s.send(text);
      await s.came(text);
    }
    assert.deepEqual(s.times("the first", "the second", "the third"), [1, 1, 1]);
    // A new one is told of none: that is the first batch alone.
    const [first, ...later] = s.given().map((b) => b.session);
    assert.deepEqual(new Set(later).size, 1, "one conversation");
    assert.ok(later[0] !== null && (first === null || first === later[0]));
    s.all.done();
  });
}

// Fails if a message that a seat of 0.4.0 did not get, judged to skip confirmation there, does not
// come under this version; if it comes twice; or if the seat's conversation is another one.
it("a seat 0.4.0 no longer put anything into: what waited comes, once", {
  ...{ skip: withoutTag("v0.4.0"), timeout: 120_000 },
}, async (t) => {
  const s = await withSeat(t, "dsh", "v0.4.0");
  await s.send("the first");
  await s.came("the first");
  await s.again();
  await s.send("the second");
  await s.all.wait("held by 0.4.0", async () =>
    (await s.queue()).some((e) => e.stage === "hold") ? true : null,
  );
  s.box.runs(null);
  await s.again();
  await s.came("the second");
  await s.send("the third");
  await s.came("the third");
  assert.deepEqual(s.times("the first", "the second", "the third"), [1, 1, 1]);
  assert.equal(new Set(s.given().map((b) => b.session)).size, 1, "one conversation");
  s.all.done();
});
