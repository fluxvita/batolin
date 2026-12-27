import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { released, withoutTag } from "./release.ts";
import { connected, hubUp, joined, localsUp, teamShared } from "./steps.ts";

// A second person on a LAN hub (decision record 0053), asked for from a computer that is brought up
// to date while the hub's own is not: the hub knows nothing of it. Every part a process of its own.

const OLD = "v0.4.0";

describe("a second person, with an earlier batolin on the hub's computer", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if one of these is taken in part, or asks for the passphrase for nothing; or is refused
  // without saying which computer to bring up to date; or if one is not there once that is done.
  it(`the hub on ${OLD}: nothing done, which computer to upgrade said`, {
    timeout: 240_000,
    skip: withoutTag(OLD),
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    box.runs(released(all.root, OLD));
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await teamShared(all, box, laptop);
    for (const command of [
      ["hub", "user", "add", "bob", "--line", "team"],
      ["hub", "user", "add", "bob"],
      ["hub", "user", "ls"],
      ["hub", "user", "reset", "bob"],
      ["hub", "user", "remove", "bob"],
      ["invite", "create", "team", "--to", "bob"],
      ["invite", "ls"],
    ]) {
      const r = await laptop.cli(command, { answers: [] });
      assert.notEqual(r.code, 0, command.join(" "));
      assert.match(r.stderr, /the batolin on the hub's computer .*: upgrade it there/, r.all);
    }
    await all.step("this version's start on box", async () => {
      box.runs(null);
      box.also("./next-version.ts");
      const r = await box.cli(["start", "--yes"]);
      assert.equal(r.code, 0, r.all);
      for (const d of [box, laptop]) await connected(all, d);
    });
    const users = await laptop.json<{ name: string }[]>(["hub", "user", "ls"]);
    assert.deepEqual(
      users.map((u) => u.name),
      ["julian"],
    );
    all.done();
  });
});
