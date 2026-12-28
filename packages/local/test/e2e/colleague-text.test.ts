import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, connected, hubUp, localsUp, ownCheckCode, PASSPHRASE, seat } from "./steps.ts";

// The text a colleague's agent is given (#1116), its commands taken out of it and run in its order:
// box is joseph's, the hub's computer; laptop is alice's, her agent a session there.

/** As a command that a Claude Code session runs. */
const SESSION = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "11111111-1111-4111-8111-111111111111" };
const MINE = [{ when: PASSPHRASE, type: PASS }];

describe("the text for a colleague's agent, followed", { skip: NOT_AMONG_FEW }, () => {
  // Fails if a command in the text is not one, or the agent's cannot be run by a session; if what
  // it waits for is there too early, or not once its person has accepted; if it can run the one
  // that is its person's; or the seat it waits for shows before the computer was checked.
  it("one command for the person, the rest the agent's", { timeout: 200_000 }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await box.ok(["line", "init", "team"]);
    await box.ok(["line", "share", "team"], { answers: CONFIRMED });
    await seat(box, "dev");
    const made = await box.ok(["hub", "user", "add", "alice", "--line", "team", "--open", "dev"], {
      answers: MINE,
    });
    const code = /\n {2}([0-9A-Z-]{92})\n/.exec(made.stdout)?.[1] ?? "";
    const text = made.stdout.slice(made.stdout.indexOf("Please install batolin"));
    assert.ok(code !== "" && !text.includes(code), made.stdout);

    /** The command of the text that begins so, as words: it has to be there. */
    const command = (begins: string) => {
      const found = new RegExp(`batolin (${begins}[^\\n,;:.]*(?::[a-z-]+)?)`).exec(text)?.[1];
      assert.ok(found !== undefined, `${begins}: ${text}`);
      return found.trim().split(" ");
    };
    const waitsFor = ["line", "show", "team"];
    assert.ok(text.includes(`batolin ${waitsFor.join(" ")} every 30 seconds`), text);
    const there = async () => (await laptop.cli(waitsFor, { env: SESSION })).code === 0;
    assert.equal(await there(), false, "not joined");

    // The hub here listens on this computer alone, so its address is left for joseph to fill in.
    const join = command("device join");
    assert.deepEqual(join.slice(-2), ["--pair", "-"]);
    const at = ["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", "-", "--name", "laptop"];
    const refused = await laptop.cli(at, { env: SESSION, input: code });
    assert.match(refused.stderr, /not_allowed.*for operators/);
    const joined = await laptop.ok(at, {
      answers: [
        { when: /not shown\): $/, type: code },
        { when: /New batolin passphrase for this computer: $/, type: PASS },
        { when: /New batolin passphrase for this computer, again: $/, type: PASS },
        { when: /Accept this invitation\?[\s\S]*$/, type: "" },
      ],
    });
    // Not accepted: the code is said all the same, last, and nobody is sent back to wait.
    const check = ownCheckCode(joined.stdout);
    assert.match(joined.stdout, /Its check code: [^\n]+\nRead it to joseph now[^\n]*\n$/);
    await connected(all, laptop);
    assert.equal(await there(), false, "joined, not accepted");
    const status = await laptop.ok(command("local status").slice(0, 2), { env: SESSION });
    assert.match(status.stdout, /^hub: connected/m);

    const accepted = await laptop.ok(["invite", "accept", "team"], { answers: MINE });
    // The check first, then the session (#1114).
    assert.match(accepted.stdout, /First tell joseph this computer's check code.*alice-desk$/m);
    assert.ok(accepted.stdout.includes(check), accepted.stdout);
    await all.wait("the agent sees that it takes part", async () =>
      (await there()) ? true : null,
    );
    const [, desk = ""] = command("join team");
    assert.equal(desk, "team:alice-desk");
    const sees = async () => (await laptop.ok(["status", "team"], { env: SESSION })).stdout;
    assert.doesNotMatch(await sees(), /^dev /m, "before joseph has checked");
    // It is the owner who is waited for: not told that a session of hers is.
    const owners = await all.wait("the owner is asked for the check", async () => {
      const { stdout } = await box.ok(["status", "team"]);
      return stdout.includes(check) ? stdout : null;
    });
    assert.doesNotMatch(owners, /with no seat yet/);
    const opened = await box.ok(["invite", "open", "team", "--to", "alice"], { answers: MINE });
    assert.ok(opened.stderr.includes(check), opened.stderr);
    assert.match(opened.stdout, /They have no seat there yet\..*line team as alice-desk/);
    await all.wait("the owner's status waits for her session, not for the check", async () => {
      const { stdout } = await box.ok(["status", "team"]);
      const yet = /lan:alice takes part, with no seat yet/.test(stdout);
      return yet && !stdout.includes(check) ? true : null;
    });
    await all.wait("the seat it writes to", async () =>
      /^dev /m.test(await sees()) ? true : null,
    );
    await laptop.ok(["seat", "register", desk]);
    all.done();
  });
});
