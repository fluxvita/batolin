import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, connected, hubUp, localsUp, ownCheckCode, PASSPHRASE } from "./steps.ts";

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
    const shown = ownCheckCode(joined.stdout);
    await connected(all, laptop);
    const own = await laptop.json<{ name: string; check_code: string }[]>(["device", "list"]);
    assert.deepEqual(
      own.map((d) => [d.name, d.check_code]),
      [["laptop", shown]],
    );

    await all.wait("the administrator is told, with the same check code", async () => {
      const { stderr } = await box.ok(["hub", "user", "ls"], { answers: [] });
      return stderr.includes("lan:alice joined with the pairing code") && stderr.includes(shown)
        ? true
        : null;
    });
    const users = await box.json<{ name: string; devices: number }[]>(["hub", "user", "ls"]);
    assert.deepEqual(
      users.map((u) => [u.name, u.devices]),
      [
        ["alice", 1],
        ["joseph", 1],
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

  // Fails if whoever was given a code cannot come in from start alone (#1079): the hub's address, then
  // what its owner can read, then the code; if the code is on the screen; if with no invitation it
  // is not said what is waited for; or if start --several, run again, asks for the code or a line.
  it("led there by start, with the pairing code", { timeout: 240_000 }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    const added = await box.ok(["hub", "user", "add", "alice"], {
      answers: [{ when: PASSPHRASE, type: PASS }],
    });
    const code = /\n {2}((?:[0-9A-Z]{5}-){15}[0-9A-Z]{2})\n/.exec(added.stdout)?.[1] ?? "";
    assert.notEqual(code, "", added.stdout);
    const env = { NO_COLOR: "1", BATOLIN_LANG: "en" };
    const DOWN = "\x1b[B";
    const led = await laptop.ok(["start", "--several"], {
      ...{ ms: 120_000, env },
      answers: [
        {
          when: /Several computers used together\?\n[^◇]*join theirs\)[^◇]*$/,
          type: DOWN.repeat(3),
        },
        { when: /The hub's address\n[^◇]*$/, type: `127.0.0.1:${port}` },
        { when: /The pairing code \(what you paste is not shown\): $/, type: code },
        ...NEW_PASS,
      ],
    });
    const said = led.all.replace(/\s*\n[│ ]*/g, " ");
    assert.match(
      said,
      /another one is refused, before the code is sent.*Whoever runs this hub can/,
    );
    assert.equal(said.split("Whoever runs this hub can").length, 2, "once");
    assert.match(
      said,
      /This computer is lan:alice's.*Nothing to take part in yet\. When you are inv/,
    );
    assert.doesNotMatch(said, /your default line/);
    assert.ok(!led.all.includes(code), "never on the screen");
    await connected(all, laptop);

    const again = await laptop.ok(["start", "--several"], { ...{ ms: 120_000, env }, answers: [] });
    const then = again.all.replace(/\s*\n[│ ]*/g, " ");
    assert.match(
      then,
      /No line added.*batolin invite accept <line>.*batolin device lines add <line>/,
    );
    all.done();
  });

  // Fails if whoever accepted an invitation there is sent, at the end, to the line of their own
  // computer, where nobody of the other's is (#1114); or is told what is next twice, two ways.
  it("led there by start, and invited: what is next is on that line", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await box.ok(["line", "init", "team"]);
    await box.ok(["line", "share", "team"], { answers: CONFIRMED });
    const added = await box.ok(["hub", "user", "add", "alice", "--line", "team"], {
      answers: [{ when: PASSPHRASE, type: PASS }],
    });
    const code = /\n {2}([0-9A-Z-]{92})\n/.exec(added.stdout)?.[1] ?? "";
    assert.notEqual(code, "", added.stdout);
    const led = await laptop.ok(["start", "--several"], {
      ...{ ms: 120_000, env: { NO_COLOR: "1", BATOLIN_LANG: "en" } },
      answers: [
        {
          when: /Several computers used together\?\n[^◇]*join theirs\)[^◇]*$/,
          type: "\x1b[B".repeat(3),
        },
        { when: /The hub's address\n[^◇]*$/, type: `127.0.0.1:${port}` },
        { when: /The pairing code \(what you paste is not shown\): $/, type: code },
        ...NEW_PASS,
        { when: /Accept this invitation\?[^◇]*$/, type: "y" },
      ],
    });
    const said = led.all.replace(/\s*\n[│└ ]*/g, " ");
    assert.match(
      said,
      /Once joseph has checked this computer, open a new session of Claude Code and tell it: join batolin's line team as alice-<name>/,
    );
    assert.doesNotMatch(said, /line default as|If an agent gave you this command/);
    assert.match(said, /Read it to joseph now/);
    all.done();
  });

  // Fails if a computer whose answer was lost on the way (the hub has recorded it, it does not know)
  // cannot come in: with the same code, or with a new one; or then cannot confirm what is its
  // person's to confirm, the hub having another confirm key of it.
  for (const by of ["the same code", "a new code"] as const) {
    it(`the answer lost on the way: in with ${by}`, { timeout: 240_000 }, async (t) => {
      const all = devices(t);
      const box = all.device("box");
      const laptop = all.device("laptop");
      const port = await freePort("127.0.0.1");
      await localsUp(all, [box, laptop]);
      await hubUp(all, box, port);
      const add = async () => {
        const r = await box.ok(["hub", "user", "add", "alice"], {
          answers: [{ when: PASSPHRASE, type: PASS }],
        });
        return { said: r.stderr, code: /\n {2}([0-9A-Z-]{92})\n/.exec(r.stdout)?.[1] ?? "" };
      };
      const { code } = await add();
      laptop.also(new URL("./loses-answer.ts", import.meta.url).href);
      const join = (c: string) =>
        laptop.cli(
          ["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", "-", "--name", "laptop"],
          {
            answers: [{ when: /not shown\): $/, type: c }, ...NEW_PASS],
          },
        );
      const lost = await join(code);
      assert.notEqual(lost.code, 0);
      assert.match(lost.stderr, /run the same command again/);
      const users = await box.json<{ name: string; devices: number }[]>(["hub", "user", "ls"]);
      assert.equal(users.find((u) => u.name === "alice")?.devices, 1, "recorded all the same");
      let good = code;
      if (by === "a new code") {
        const again = await add();
        assert.match(
          again.said,
          /never connected: it is let go.*\n {2}device name:\n {2}│ "laptop"\n {2}its check code: /,
        );
        good = again.code;
      }
      const joined = await join(good);
      assert.equal(joined.code, 0, joined.stderr);
      await connected(all, laptop);
      await laptop.ok(["line", "init", "hers"]);
      await laptop.ok(["line", "share", "hers"], { answers: CONFIRMED });
      all.done();
    });
  }
});
