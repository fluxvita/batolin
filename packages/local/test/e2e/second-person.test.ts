import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { connected, hubUp, localsUp, PASSPHRASE } from "./steps.ts";

// A second person on a LAN hub (5.11, decision 0053), each part a process of its own (devices.ts):
// the administrator adds an account and gives its pairing code, the person's computer joins with it.

const NEW_PASS = [
  { when: /New batolin passphrase for this computer: $/, type: PASS },
  { when: /New batolin passphrase for this computer, again: $/, type: PASS },
];

describe("a second person on a LAN hub", { skip: NOT_AMONG_FEW }, () => {
  // Fails if a code does not bring the person's computer in as theirs; the administrator is not told,
  // with the check code that computer shows; the code is taken twice, or by one who comes later
  // without being told that somebody has used it; or a hub that is not the code's is given it.
  it("added, joined with the pairing code, told of", { timeout: 240_000 }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const late = all.device("late");
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop, late]);
    await hubUp(all, box, port);
    const added = await box.ok(["hub", "user", "add", "alice"], {
      answers: [{ when: PASSPHRASE, type: PASS }],
    });
    const code = /\n {2}((?:[0-9A-Z]{5}-){15}[0-9A-Z]{2})\n/.exec(added.stdout)?.[1] ?? "";
    assert.notEqual(code, "", added.stdout);
    const at = ["device", "join", "--lan", `127.0.0.1:${port}`, "--pair"];

    // As it is told to: the code asked for, not on the command line.
    const joined = await laptop.ok([...at, "-", "--name", "laptop"], {
      answers: [
        { when: /The pairing code \(what you paste is not shown\): $/, type: code },
        ...NEW_PASS,
      ],
    });
    assert.ok(!joined.stdout.includes(code), "not echoed");
    assert.match(joined.stdout, /This computer is lan:alice's.*It is the account's only device/s);
    const shown = /its check code, ([0-9A-Z]{5}-[0-9A-Z]{5}),/.exec(joined.stdout)?.[1] ?? "none";
    await connected(all, laptop);
    const own = await laptop.json<{ name: string; check_code: string }[]>(["device", "list"]);
    assert.deepEqual(
      own.map((d) => [d.name, d.check_code]),
      [["laptop", shown]],
    );

    await all.wait("the administrator is told, with the same check code", async () => {
      const { stderr } = await box.ok(["hub", "user", "ls"]);
      return stderr.includes("lan:alice joined with the pairing code") && stderr.includes(shown)
        ? true
        : null;
    });
    const users = await box.json<{ name: string; devices: number }[]>(["hub", "user", "ls"]);
    assert.deepEqual(
      users.map((u) => [u.name, u.devices]),
      [
        ["alice", 1],
        ["julian", 1],
      ],
    );

    const again = await late.cli([...at, code, "--name", "late"], { answers: NEW_PASS });
    assert.notEqual(again.code, 0);
    assert.match(again.stderr, /SOMEBODY HAS JOINED WITH THIS PAIRING CODE ALREADY/);
    // The code's last characters are the fingerprint's: another hub's, as far as it says.
    const other = code.replace(/.{8}$/, "00000-00");
    const wrong = await late.cli([...at, other, "--name", "late"], {});
    assert.notEqual(wrong.code, 0);
    assert.match(wrong.stderr, /not the one this pairing code was made on: nothing was sent/);
    all.done();
  });
});
