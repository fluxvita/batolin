import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { released, withoutTag } from "./release.ts";
import { CONFIRMED, connected, hubUp, joined, localsUp, PASSPHRASE, teamShared } from "./steps.ts";

// A second person on a LAN hub (decision record 0053), asked for from a computer that is brought up
// to date while the hub's own is not: the hub knows nothing of it. Every part a process of its own.

const OLD = "v0.4.0";
/** The last that knows nothing of a second person: 0.5.0 has them. */
const EARLIER = "v0.4.2";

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
      ["joseph"],
    );
    all.done();
  });
});

const MINE = [{ when: PASSPHRASE, type: PASS }];
/** The last that does not know a leave without a passphrase: this one, whatever comes after. */
const UNKNOWING = "v0.6.0";
const LEAVE = { when: /Leave team\?[^◇]*$/, type: "y" };
const NEW_PASS = [
  { when: /New batolin passphrase for this computer: $/, type: PASS },
  { when: /New batolin passphrase for this computer, again: $/, type: PASS },
];

describe("a person off a line, one of the owner's computers with an earlier batolin", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if a notice that computer does not know (collaborator.left) is an error there, is shown,
  // or holds up the next one it does; or if it cannot confirm a removal whose page has a field
  // more than it knows (#983, #984).
  it(`its other computer on ${EARLIER}: goes on, and still confirms`, {
    timeout: 300_000,
    skip: withoutTag(EARLIER),
  }, async (t) => {
    const all = devices(t);
    const [box, desk, laptop] = ["box", "desk", "laptop"].map((n) => all.device(n)) as [
      Device,
      Device,
      Device,
    ];
    desk.runs(released(all.root, EARLIER));
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, desk, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, desk, port);
    await teamShared(all, box, desk);
    const { stdout } = await box.ok(["hub", "user", "add", "alice"], { answers: MINE });
    const code = /\n {2}([0-9A-Z-]{92})\n/.exec(stdout)?.[1] ?? "";
    await laptop.ok(
      ["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", "-", "--name", "laptop"],
      { answers: [{ when: /not shown\): $/, type: code }, ...NEW_PASS] },
    );
    await connected(all, laptop);
    const on = async () => {
      await box.ok(["invite", "create", "team", "--to", "alice"], { answers: MINE });
      await laptop.ok(["invite", "accept", "team"], { answers: MINE });
    };
    await on();
    await laptop.ok(["line", "leave", "team"], { answers: [LEAVE] });
    await all.wait("box is told", async () =>
      /lan:alice left your line/.test((await box.ok(["line", "ls"], { answers: [] })).stderr)
        ? true
        : null,
    );
    // A later notice it knows: there, so the one before did not hold it up.
    await box.ok(["line", "init", "later"]);
    await box.ok(["line", "share", "later"], { answers: CONFIRMED });
    await box.ok(["line", "remove", "later"], {
      answers: [{ when: /Remove (?:it|line [a-z0-9-]+)\?[^◇]*$/, type: "y" }, ...MINE],
    });
    let shown = "";
    await all.wait("desk has the next", async () => {
      shown += (await desk.ok(["line", "ls"])).stderr;
      return /the line “later” was removed/.test(shown) ? true : null;
    });
    assert.doesNotMatch(shown, /collaborator|alice left/);
    const log = readFileSync(join(desk.home, "local.log"), "utf8");
    assert.equal(log.match(/cloud: connected/g)?.length, 1, "connected all along");
    await connected(all, desk);

    await on();
    const left = await box.cli(["collaborator", "rm", "team", "alice"], {
      answers: [{ when: PASSPHRASE, type: "" }],
    });
    const id = /batolin confirm (?:-- )?([A-Za-z0-9_-]{22})/.exec(left.all)?.[1] ?? "none";
    const done = await desk.ok(["confirm", "--", id], { answers: MINE });
    assert.match(done.all, /owner: "lan:joseph"/, "what it does not know, as it came");
    await all.wait("alice is off it", async () =>
      (await laptop.json<{ lines: string[] }>(["device", "lines"])).lines.length === 0
        ? true
        : null,
    );
    all.done();
  });
});

describe("leaving a line, with an earlier batolin on the hub's computer", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if somebody cannot leave there: that hub takes a leave their passphrase confirms, and no
  // other (0063).
  it(`the hub on ${UNKNOWING}: asked, then confirmed with the passphrase`, {
    timeout: 240_000,
    skip: withoutTag(UNKNOWING),
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    box.runs(released(all.root, UNKNOWING));
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await box.ok(["line", "init", "team"]);
    await box.ok(["line", "share", "team"], { answers: CONFIRMED });
    const { stdout } = await box.ok(["hub", "user", "add", "alice"], { answers: MINE });
    const code = /\n {2}([0-9A-Z-]{92})\n/.exec(stdout)?.[1] ?? "";
    await laptop.ok(
      ["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", "-", "--name", "laptop"],
      { answers: [{ when: /not shown\): $/, type: code }, ...NEW_PASS] },
    );
    await connected(all, laptop);
    await box.ok(["invite", "create", "team", "--to", "alice"], { answers: MINE });
    await laptop.ok(["invite", "accept", "team"], { answers: MINE });
    const left = await laptop.ok(["line", "leave", "team"], { answers: [LEAVE, ...MINE] });
    assert.match(left.all, /you left the line team/);
    await all.wait("box is told", async () =>
      /lan:alice left your line/.test((await box.ok(["line", "ls"], { answers: [] })).stderr)
        ? true
        : null,
    );
    all.done();
  });
});
