import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { host } from "./host.ts";

// The commands the guide and the skill have a session run (4.13 `batolin guide`), and doctor, run by
// sessions as they do: each a process of its own, so that whose they are is told by process. The line
// is not `default`: what falls back to that one is another line's to these.

describe("what a session runs, every part a process of its own", { skip: NOT_AMONG_FEW }, () => {
  // Fails if a command that a seat or an unclaimed session is told to run ends in an error on a line
  // that is not `default` (doctor asked `default` for its own checks, #564); or if doctor there does
  // not get to the end of them.
  it("on a line that is not default: a seat's, and those of a session that is none", {
    timeout: 180_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    await box.ok(["line", "init", "team"]);
    const h = await host(t, box);
    const ops = await h.open("s-ops", "running the tests");
    await ops.ok(["join", "team:ops"]);
    const dev = await h.open("s-dev", "fixing the login");
    await dev.ok(["join", "team:dev"]);
    const none = await h.open("s-none", "notes");
    const id = (await ops.ok(["send", "dev", "-"], "a task")).split("\n")[0] as string;
    const wrong: string[] = [];
    const runs = async (who: string, s: typeof dev, argv: string[], input?: string) => {
      const r = await s.cli(argv, input);
      if (r.code !== 0) wrong.push(`${who}: batolin ${argv.join(" ")}: exit ${r.code}: ${r.all}`);
      return r.all;
    };
    await all.step("a seat's", async () => {
      for (const argv of [
        ...[["status"], ["status", "team"], ["status", "--json"], ["seat", "show", "ops"]],
        ...[["queue", "ops"], ["log"], ["msg", "get", id]],
        ...[
          ["line", "ls"],
          ["rules", "check"],
          ["rules", "show"],
          ["rules", "show", "team"],
        ],
        ...[["local", "status"], ["guide"], ["guide", "rules"], ["seat", "show", "dev"]],
      ]) {
        await runs("a seat", dev, argv);
      }
      const waited = await dev.cli(["wait", "ops", "--until", "idle", "--timeout", "1"]);
      if (waited.code !== 0 && !/timeout/.test(waited.all)) wrong.push(waited.all);
      await runs("a seat", dev, ["reply", id], "done");
      await runs("a seat", dev, ["send", "ops", "-"], "and more");
      for (const argv of [["doctor"], ["doctor", "--line", "team"], ["doctor", "--json"]]) {
        const said = await runs("a seat", dev, argv);
        const whole = argv.includes("--json")
          ? /"checks":/
          : /\d+ errors?, \d+ warnings?, \d+ info/;
        if (!whole.test(said)) wrong.push(`batolin ${argv.join(" ")} did not get to its end`);
        // Its own line alone: nothing it asked for refused it.
        if (/could not be looked at/.test(said)) wrong.push(said);
      }
    });
    await all.step("a session's that is no seat", async () => {
      for (const argv of [["status", "team"], ["line", "ls"], ["guide"], ["doctor"]]) {
        await runs("no seat", none, argv);
      }
    });
    assert.deepEqual(wrong, []);
    all.done();
  });
});
