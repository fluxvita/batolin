import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { devices } from "./devices.ts";
import { localsUp, seat } from "./steps.ts";

// A seat whose host's program is not on this computer (#924): said where a person is, and gone by
// itself once batolin start has found it. Every part a process of its own; the program a stand-in.

const THREAD = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";

// Fails if a person is told that such a seat starts, or waits for a message, with one there, and
// not what is missing; if a session is told what is installed here; or if the message is lost, or
// comes twice, once the program is there, in a directory batolin's own PATH does not have.
it("codex not here: said by account add, seat add and status; the message comes after start", {
  timeout: 180_000,
}, async (t) => {
  const all = devices(t);
  const box = all.device("box");
  const account = join(box.userHome, ".codex");
  mkdirSync(account);
  box.configure({ adapters: { codex: {} } });
  await localsUp(all, [box]);
  await box.ok(["line", "init", "team"]);
  const said = /codex was not found on this computer: install it, then run batolin start in a term/;
  const added = await box.ok(["account", "add", account, "--host", "codex", "--yes"]);
  assert.match(added.stderr, said);
  assert.doesNotMatch(added.stderr, /messages for the seat/);
  const declared = await box.ok([
    ...["seat", "add", "team:reader", "--host", "codex", "--cwd", account, "--yes"],
  ]);
  assert.match(declared.stderr, said);
  assert.match(declared.stderr, /Until then messages for the seat wait\n/);

  const ops = await seat(box, "ops");
  await box.ok(["send", "reader", "-", "--line", "team"], { ...ops, input: "read it" });
  const launcher = async (o = {}) =>
    (await box.json<{ seat: string; launcher: unknown }[]>(["status", "team"], o)).find(
      (x) => x.seat === "reader",
    )?.launcher;
  await all.wait("no adapter, and why", async () => {
    const l = (await launcher()) as { command?: string } | null;
    return l?.command === "codex" ? true : null;
  });
  assert.deepEqual(await launcher(), { code: "no_adapter", kind: "codex", command: "codex" });
  assert.deepEqual(await launcher(ops), { code: "no_adapter", kind: "codex" }, "to a seat");
  const { stdout } = await box.ok(["status", "team"]);
  assert.match(stdout, /launcher: codex was not found on this computer, so its messages wait\./);

  // Installed where only the person's terminal has it.
  const bin = join(box.userHome, "tools");
  const got = join(box.userHome, "got");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "codex"),
    `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  console.log("codex-cli 0.179.0");
  process.exit(0);
}
appendFileSync(${JSON.stringify(got)}, readFileSync(0, "utf8"));
for (const e of [
  { type: "thread.started", thread_id: ${JSON.stringify(THREAD)} },
  { type: "turn.started" },
  { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
])
  console.log(JSON.stringify(e));
`,
  );
  chmodSync(join(bin, "codex"), 0o755);
  const PATH = `${bin}:${box.environment()["PATH"]}`;
  await box.ok(["start", "--yes"], { env: { PATH } });
  const times = () => (existsSync(got) ? readFileSync(got, "utf8").split("read it").length - 1 : 0);
  await all.wait("the message at the program", async () => (times() > 0 ? true : null));
  await all.wait("nothing waits, nothing to say", async () =>
    (await launcher()) === null &&
    (await box.json<unknown[]>(["queue", "reader", "--line", "team"])).length === 0
      ? true
      : null,
  );
  assert.equal(times(), 1, "once");
  all.done();
});
