import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, type Devices, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, connected, hubUp, localsUp, PASSPHRASE } from "./steps.ts";

// An account removed from a LAN hub (5.11 "删除账号", decision 0053), every part a process of its own:
// box is julian's, the administrator's, and the hub's computer; laptop is alice's, tablet maria's.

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
    assert.deepEqual(await users(box), ["alice", "julian", "maria"], "nothing on Enter alone");

    const gone = await box.ok(["hub", "user", "remove", "alice"], { answers: MINE });
    assert.match(
      gone.stderr,
      /THE LINES OF lan:alice ARE REMOVED[^\n]*\n {4}"docs": seats of lan:maria/,
    );
    assert.match(
      gone.stdout,
      /^removed the account lan:alice: 1 device, 1 line of its own \(docs\), and on no line of others\. The people whose seats went, are told$/m,
    );
    assert.deepEqual(await users(box), ["julian", "maria"]);
    const again = await box.cli(["hub", "user", "add", "alice"], { answers: [] });
    assert.match(again.stderr, /the name "alice" belonged to an account that owned a line/);
    const nobody = await box.cli(["hub", "user", "remove", "alice"], { answers: [] });
    assert.match(nobody.stderr, /there is no account lan:alice on this hub/);

    // Said once as a notice, and as long as the line is there still.
    let told = "";
    await all.wait("maria is told why", async () => {
      const { stdout, stderr } = await tablet.ok(["status"]);
      told += stderr;
      return /the line docs is gone from the hub: its owner lan:alice was removed by the hub's administrator\. What is on this computer stays/.test(
        stdout,
      )
        ? true
        : null;
    });
    assert.match(told, /is gone from the hub: its owner lan:alice was removed/);
    assert.doesNotMatch(told, /by its owner/);
    // Her own computer: revoked, with its line and its seat as they were.
    await all.wait("hers finds itself revoked", async () =>
      /revoked/.test((await laptop.cli(["doctor"])).stdout) ? true : null,
    );
    const { stdout } = await laptop.ok(["status", "--line", "docs"]);
    assert.match(stdout, /notes/);
    assert.doesNotMatch(stdout, /cleared on/);
    all.done();
  });
});
