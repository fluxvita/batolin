import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, type Devices, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, connected, hubUp, localsUp, PASSPHRASE } from "./steps.ts";

// An account removed from a LAN hub (5.11 "删除账号", decision 0053), every part a process of its own:
// box is joseph's, the administrator's, and the hub's computer; laptop is alice's, tablet maria's.

const NEW_PASS = [
  { when: /New batolin passphrase for this computer: $/, type: PASS },
  { when: /New batolin passphrase for this computer, again: $/, type: PASS },
];
const MINE = [{ when: PASSPHRASE, type: PASS }];
const users = async (box: Device) =>
  (await box.json<{ name: string }[]>(["hub", "user", "ls"])).map((u) => u.name);

/** `name`'s account, and `d` as its first computer. */
async function comesIn(all: Devices, box: Device, d: Device, at: string, name: string) {
  const { stdout } = await box.ok(["hub", "user", "add", name], { answers: MINE });
  const code = /\n {2}([0-9A-Z-]{92})\n/.exec(stdout)?.[1] ?? "";
  await d.ok(["device", "join", "--lan", at, "--pair", "-", "--name", d.name], {
    answers: [{ when: /not shown\): $/, type: code }, ...NEW_PASS],
  });
  await connected(all, d);
}

describe("an account removed from a LAN hub", { skip: NOT_AMONG_FEW }, () => {
  // Fails if the person is on the hub still, their line, or whoever took part in it is told nothing
  // of why; if anything goes on Enter alone; or their own computer loses what is on it.
  it("shown first, then gone; the others told; theirs keeps what it has", {
    timeout: 300_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop, tablet] = ["box", "laptop", "tablet"].map((n) => all.device(n)) as [
      Device,
      Device,
      Device,
    ];
    const port = await freePort("127.0.0.1");
    const at = `127.0.0.1:${port}`;
    await localsUp(all, [box, laptop, tablet]);
    await hubUp(all, box, port);
    await comesIn(all, box, laptop, at, "alice");
    await comesIn(all, box, tablet, at, "maria");
    await laptop.ok(["line", "init", "docs"]);
    await laptop.ok(["line", "share", "docs"], { answers: CONFIRMED });
    await laptop.ok(["invite", "create", "docs", "--to", "maria"], { answers: MINE });
    await laptop.ok(["seat", "register", "docs:notes"]);
    await all.wait("maria sees it", async () =>
      (await tablet.ok(["status"])).stdout.includes("invites you to the line docs") ? true : null,
    );
    await tablet.ok(["invite", "accept", "docs"], { answers: MINE });
    await all.wait("a seat of maria's there", async () =>
      (await tablet.cli(["seat", "register", "docs:maria-x"])).code === 0 ? true : null,
    );

    // All on one computer here: while hers is connected, it is the hub's as well as it can tell.
    const here = await box.cli(["hub", "user", "remove", "alice"], { answers: [] });
    assert.notEqual(here.code, 0);
    assert.match(here.stderr, /the hub runs on a computer of lan:alice: hand it over first/);
    await laptop.ok(["local", "stop"]);
    await all.wait("hers is not connected", async () => {
      const r = await box.cli(["hub", "user", "remove", "alice"], {
        answers: [{ when: PASSPHRASE, type: "" }],
      });
      return /FOR GOOD/.test(r.stderr) ? true : null;
    });
    assert.deepEqual(await users(box), ["alice", "joseph", "maria"], "nothing on Enter alone");

    const gone = await box.ok(["hub", "user", "remove", "alice"], { answers: MINE });
    assert.match(
      gone.stderr,
      /THE LINES OF lan:alice ARE REMOVED[^\n]*\n {4}"docs": seats of lan:maria/,
    );
    assert.match(
      gone.stdout,
      /^removed the account lan:alice: 1 device, 1 line of its own \(docs\), and on no line of others\. Told of it: the people whose seats went$/m,
    );
    assert.deepEqual(await users(box), ["joseph", "maria"]);
    const again = await box.cli(["hub", "user", "add", "alice"], { answers: [] });
    assert.match(again.stderr, /the name "alice" belonged to an account that owned a line/);
    const nobody = await box.cli(["hub", "user", "remove", "alice"], { answers: [] });
    assert.match(nobody.stderr, /there is no account lan:alice on this hub/);

    // Said once as a notice, and as long as the line is there still.
    let told = "";
    await all.wait("maria is told why", async () => {
      told += (await tablet.ok(["line", "ls"], { answers: [] })).stderr;
      const { stdout } = await tablet.ok(["status"]);
      return /the line docs is gone from the hub: its owner lan:alice was removed by the hub's administrator\. What is on this computer stays/.test(
        stdout,
      )
        ? true
        : null;
    });
    // It may have come between the two commands of a round: status, not at a terminal, leaves it.
    told += (await tablet.ok(["line", "ls"], { answers: [] })).stderr;
    assert.match(told, /is gone from the hub: its owner lan:alice was removed/);
    assert.equal(told.split("is gone from the hub").length, 2, "said once");
    assert.doesNotMatch(told, /by its owner/);
    // Her own computer: revoked, with its line and its seat as they were.
    await all.wait("hers finds itself revoked", async () =>
      /revoked/.test((await laptop.cli(["doctor"])).stdout) ? true : null,
    );
    const { stdout } = await laptop.ok(["status", "--line", "docs"]);
    assert.match(stdout, /^The hub no longer takes this computer: it was revoked, or its account/m);
    assert.match(stdout, /notes/);
    assert.doesNotMatch(stdout, /cleared on|no more, since/);
    all.done();
  });

  // Fails if the administrator cannot tell whose computer came in, or its person that somebody else
  // did; if whoever took the code stays on the hub; or if its person cannot come in under the name
  // they were to have, or finds the other's computer among theirs.
  it("the pairing code used by somebody else first: removed, and in under the same name", {
    timeout: 300_000,
  }, async (t) => {
    const all = devices(t);
    const [box, thief, laptop] = ["box", "thief", "laptop"].map((n) => all.device(n)) as [
      Device,
      Device,
      Device,
    ];
    const port = await freePort("127.0.0.1");
    const at = `127.0.0.1:${port}`;
    await localsUp(all, [box, thief, laptop]);
    await hubUp(all, box, port);
    const add = async () => {
      const { stdout } = await box.ok(["hub", "user", "add", "alice"], { answers: MINE });
      return /\n {2}([0-9A-Z-]{92})\n/.exec(stdout)?.[1] ?? "";
    };
    const join = (d: Device, code: string) =>
      d.cli(["device", "join", "--lan", at, "--pair", "-", "--name", d.name], {
        answers: [{ when: /not shown\): $/, type: code }, ...NEW_PASS],
      });
    const code = await add();
    const took = await join(thief, code);
    assert.equal(took.code, 0, took.stderr);
    const check = /its check code, ([0-9A-Z]{5}-[0-9A-Z]{5}),/.exec(took.stdout)?.[1] ?? "none";
    await connected(all, thief);
    await all.wait("the administrator is told which computer, by its check code", async () => {
      const { stderr } = await box.ok(["hub", "user", "ls"], { answers: [] });
      if (!stderr.includes("lan:alice joined with the pairing code")) return null;
      assert.ok(stderr.includes(`check code ${check}`), stderr);
      // What to do about it, as it is done below.
      assert.match(stderr, /at once \(batolin hub user remove alice\), .*hub user add alice,/);
      return true;
    });
    const late = await join(laptop, code);
    assert.notEqual(late.code, 0);
    assert.match(late.stderr, /SOMEBODY HAS JOINED WITH THIS PAIRING CODE ALREADY/);

    // What the administrator may try first: each says what helps.
    const anew = await box.cli(["hub", "user", "add", "alice"], { answers: [] });
    assert.match(
      anew.stderr,
      /in use already, on 1 device\. .*batolin hub user remove alice, then/,
    );
    const revoked = await box.cli(["device", "revoke", "thief"], { answers: [] });
    assert.match(revoked.stderr, /you have no such device\. .*batolin hub user remove <name>/);

    // All on one computer here: while it is connected, it is the hub's as well as it can tell.
    await thief.ok(["local", "stop"]);
    const gone = await all.wait("removed, once it is not connected", async () => {
      const r = await box.cli(["hub", "user", "remove", "alice"], { answers: MINE });
      return r.code === 0 ? r : null;
    });
    assert.ok(gone.stderr.includes(`check code ${check}`), gone.stderr);
    assert.match(gone.stderr, /the name "alice" can be given to a new account/);
    await all.wait("whoever took it finds the computer revoked", async () =>
      /revoked/.test((await thief.cli(["doctor"])).stdout) ? true : null,
    );

    const mine = await join(laptop, await add());
    assert.equal(mine.code, 0, mine.stderr);
    assert.match(mine.stdout, /This computer is lan:alice's.*It is the account's only device/s);
    await connected(all, laptop);
    const own = await laptop.json<{ name: string }[]>(["device", "list"]);
    assert.deepEqual(
      own.map((d) => d.name),
      ["laptop"],
    );
    all.done();
  });
});
