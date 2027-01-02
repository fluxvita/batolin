import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { it, type TestContext } from "node:test";
import { lineRemoveHooks } from "../src/cli/commands/line-remove.ts";
import { main } from "../src/cli/main.ts";
import { code, ok, world } from "./world.ts";

// A line tried out once and left (#531): one seat whose session is long gone, four messages, one of
// them never delivered, a rules file; not the current line.
//
async function leftOver(t: TestContext) {
  const w = await world(t);
  const at = { line: "test-line" };
  const op = await w.open(at);
  const { credential } = ok(await op.request("seat.register", { name: "tester" }));
  const second = ok(await op.request("seat.register", { name: "sender" }));
  const sender = await w.open({ credential: second["credential"] });
  const ids: string[] = [];
  for (const body of ["one", "two", "three", "four"]) {
    const r = ok(await sender.request("msg.publish", { subject: "seat.tester", body }));
    ids.push(r["id"] as string);
  }
  for (const id of ids.slice(0, 3)) w.store.messaging.setStage(id, "tester", "confirmed");
  ok(await op.request("seat.unregister", { seat: "sender" }));
  const seat = w.store.identities.seat("test-line", "tester");
  if (seat?.instance != null) w.store.identities.endInstance(seat.instance.seq);
  assert.ok(credential);

  return { w, at };
}

// Fails if a person cannot clear it in one go, if anything of it stays where a new line of the name
// would find it, or if the name cannot be used again, by a session's name alone once it is made.
it("a line left over: cleared in one go, its name free again", async (t) => {
  const { w, at } = await leftOver(t);
  const person = await w.open();
  const lines = async () =>
    (ok(await person.request("line.list")) as unknown as { line: string }[]).map((l) => l.line);
  assert.ok((await lines()).includes("test-line"), "a person sees it");
  const shown = ok(await person.request("line.remove", { ...at, check: true }));
  assert.deepEqual(
    [(shown["seats"] as { seat: string }[]).map((s) => s.seat), shown["queued"], shown["current"]],
    [["tester"], 1, false],
  );
  const done = ok(await person.request("line.remove", at));
  assert.deepEqual([done["seats"], done["dropped"], done["current"]], [["tester"], 1, null]);
  assert.ok(existsSync(join(done["moved_to"] as string, "rules.json")), "its rules kept aside");
  assert.ok(!(await lines()).includes("test-line"));
  assert.deepEqual(w.store.lineHistory("test-line", 10), []);
  assert.deepEqual(readdirSync(join(w.sb.home, "lines")), ["default"]);

  ok(await person.request("line.init", at));
  const again = await w.open(at);
  ok(await again.request("seat.register", { name: "tester" }));
  const fresh = ok(await person.request("line.remove", { ...at, check: true }));
  assert.equal(fresh["queued"], 0, "nothing of the old one");
  assert.equal(code(await person.request("line.remove", { line: "nothing-there" })), "not_found");
});

// Fails if `btl line remove test-line`, answered y once in a terminal, does not clear it with exit
// code 0, having said what waits; or if a line made again under the name has anything of it.
it("the same from the command line: one question, one y", async (t) => {
  const { w } = await leftOver(t);
  const kept = { ...lineRemoveHooks };
  t.after(() => Object.assign(lineRemoveHooks, kept));
  const asked: string[] = [];
  lineRemoveHooks.interactive = () => true;
  lineRemoveHooks.yes = async (_ctx, question) => {
    asked.push(question);
    return true;
  };
  lineRemoveHooks.choose = async () => assert.fail("it is not the current line");
  const btl = async (...argv: string[]) => {
    const [stdout, stderr] = [new PassThrough(), new PassThrough()];
    const [out, err]: [string[], string[]] = [[], []];
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const exit = await main(argv, {
      ...{ env: { BATOLIN_HOME: w.sb.home }, stdin: Readable.from([]), stdout, stderr },
      inHostSession: async () => false,
    });
    return { exit, out: out.join(""), err: err.join("") };
  };
  const removed = await btl("line", "remove", "test-line");
  assert.equal(removed.exit, 0, removed.err);
  assert.equal(asked.length, 1);
  assert.match(removed.err, /1 seat: tester \(/);
  assert.match(
    removed.err,
    /1 message not delivered yet: it is lost, and whoever sent it is not told/,
  );
  assert.match(removed.out, /line test-line is removed from this computer: 1 seat, 1 message/);
  assert.doesNotMatch((await btl("line", "ls")).out, /test-line/);

  assert.equal((await btl("line", "init", "test-line")).exit, 0);
  const again = await btl("line", "remove", "test-line", "--yes");
  assert.equal(again.exit, 0, again.err);
  assert.match(again.err, /no message waits\n {2}no seats/);
});
