import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, it, type TestContext } from "node:test";
import { Client } from "../../src/client.ts";
import { theRegistration } from "../../src/cloud/registrations.ts";
import { noConfirmKeyYet, noteNoConfirmKey } from "../../src/confirm-key-none.ts";
import { deviceKey } from "../../src/device-key.ts";
import { freePort } from "../hub/ports.ts";
import { devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, connected, hubUp, localsUp, PASSPHRASE } from "./steps.ts";

// A person who forgot their passphrase on every computer (5.11 "忘了口令", decision 0053), each part a
// process of its own (devices.ts): the administrator gives a reset code, the person uses it.

const OTHER = "another passphrase altogether";
const fresh = (type: string) => [
  { when: /New batolin passphrase for this computer: $/, type },
  { when: /New batolin passphrase for this computer, again: $/, type },
];
const asked = (type: string) => [
  { when: /The reset code \(what you paste is not shown\): $/, type },
];

/** box, the administrator's, and laptop, alice's own, joined by a pairing code. */
async function alice(t: TestContext) {
  const all = devices(t);
  const box = all.device("box");
  const laptop = all.device("laptop");
  const port = await freePort("127.0.0.1");
  await localsUp(all, [box, laptop]);
  await hubUp(all, box, port);
  const given = async (command: string) => {
    const r = await box.ok(["hub", "user", command, "alice"], {
      answers: [{ when: PASSPHRASE, type: PASS }],
    });
    return { said: r.stderr + r.stdout, code: /\n {2}([0-9A-Z-]{92})\n/.exec(r.stdout)?.[1] ?? "" };
  };
  const { code } = await given("add");
  await laptop.ok(
    ["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", code, "--name", "laptop"],
    { answers: fresh(PASS) },
  );
  await connected(all, laptop);
  const use = (c: string, answers = fresh(OTHER)) =>
    laptop.cli(["device", "confirm-key", "reset", "--code", "-"], {
      answers: [...asked(c), ...answers],
    });
  /** Shares a line, confirmed with `pass`: whether this computer's key confirms. */
  const shares = async (line: string, pass: string) => {
    await laptop.ok(["line", "init", line]);
    return laptop.cli(["line", "share", line], {
      answers: CONFIRMED.map((a) => (a.when === PASSPHRASE ? { ...a, type: pass } : a)),
    });
  };
  const old = () => readdirSync(laptop.home).filter((f) => f.startsWith("confirm-key.replaced-"));
  return { all, box, laptop, given, use, shares, old };
}

describe("every passphrase forgotten", { skip: NOT_AMONG_FEW }, () => {
  // Fails if a wrong code changes this computer's key, or five of them leave a code good; a new code
  // is no good; the new passphrase does not confirm; either person is not told; or one who had set none
  // on this computer is still told so afterwards.
  it("five wrong codes, then a new one", { timeout: 240_000 }, async (t) => {
    const a = await alice(t);
    const first = await a.given("reset");
    assert.match(first.said, /whoever uses the code can confirm everything in lan:alice's name/);
    assert.match(first.said, /batolin device confirm-key reset --code -\n/);
    // The secret is the first 26 characters or so; the rest, the hub's, stays.
    const wrong = `${first.code.startsWith("00000") ? "11111" : "00000"}${first.code.slice(5)}`;
    for (let i = 0; i < 5; i++) {
      const no = await a.use(wrong);
      assert.notEqual(no.code, 0);
      assert.match(no.stderr, i < 4 ? /not a reset code of your account; \d more/ : /the last try/);
      assert.deepEqual(a.old(), [], "the old key back in its place");
    }
    assert.match((await a.use(first.code)).stderr, /no longer valid/);
    await a.all.wait("the administrator is told", async () =>
      (await a.box.ok(["hub", "user", "ls"], { answers: [] })).stderr.includes(
        "five wrong ones were given",
      )
        ? true
        : null,
    );
    const second = await a.given("reset");
    // As a computer let in with an invitation, where none was set yet.
    const { dir } = theRegistration(a.laptop.home);
    const device = deviceKey(dir).thumbprint;
    noteNoConfirmKey(dir, device);
    assert.ok(noConfirmKeyYet(dir, device));
    const done = await a.use(second.code);
    assert.equal(done.code, 0, done.stderr);
    assert.equal(noConfirmKeyYet(dir, device), false);
    assert.ok(!done.stdout.includes(second.code), "not echoed");
    assert.equal(a.old().length, 1);
    assert.ok(done.stdout.includes(a.old()[0] as string), done.stdout);
    // The page's part of it (notice.list, notice.dismiss): read there, then in no terminal.
    const page = await Client.connect({
      home: a.box.home,
      client: { kind: "ui" },
      autospawn: false,
    });
    t.after(() => page.close());
    const listed = async () =>
      ((await page.request("notice.list")) as { notices: { id: string; action: string }[] })
        .notices;
    const used = await a.all.wait("the page has that the code was used", async () => {
      return (await listed()).find((x) => x.action === "reset_code.used") ?? null;
    });
    await page.request("notice.dismiss", { ids: [used.id] });
    assert.ok(!(await listed()).some((x) => x.id === used.id));
    const next = await a.box.ok(["hub", "user", "ls"], { answers: [] });
    assert.doesNotMatch(next.stderr, /reset code/);
    const shared = await a.shares("hers", OTHER);
    assert.equal(shared.code, 0, shared.stderr);
    // Another hub's code, as far as it says: not sent.
    const elsewhere = await a.use(second.code.replace(/.{8}$/, "00000-00"), []);
    assert.match(elsewhere.stderr, /nothing was sent/);
    a.all.done();
  });

  // Fails if a computer whose answer was lost makes a third key, or loses the first; asks for another
  // passphrase; or then cannot confirm.
  it("the answer lost on the way: the same key again", { timeout: 240_000 }, async (t) => {
    const a = await alice(t);
    const { code } = await a.given("reset");
    a.laptop.also(new URL("./loses-reset-answer.ts", import.meta.url).href);
    const lost = await a.use(code);
    assert.notEqual(lost.code, 0);
    assert.match(lost.stderr, /Run the same command again/);
    const kept = a.old();
    assert.equal(kept.length, 1);
    const again = await a.use(code, []);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stderr, /the key made then is handed over again/);
    assert.deepEqual(a.old(), kept, "put away once");
    assert.ok(again.stdout.includes(kept[0] as string));
    const shared = await a.shares("hers", OTHER);
    assert.equal(shared.code, 0, shared.stderr);
    a.all.done();
  });

  // Fails if a person whose answer was lost, and whose account the administrator then reset once
  // more, is refused with every code from then on; or loses the file of the first key.
  it("the answer lost, then reset again: the new code works", { timeout: 240_000 }, async (t) => {
    const a = await alice(t);
    const { code } = await a.given("reset");
    a.laptop.also(new URL("./loses-reset-answer.ts", import.meta.url).href);
    assert.notEqual((await a.use(code)).code, 0);
    const kept = a.old();
    const second = await a.given("reset");
    const third = "a third passphrase, for this one";
    const done = await a.use(second.code, fresh(third));
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stderr, /it is void since the account was reset again/);
    assert.deepEqual(a.old(), kept, "the first key's file alone");
    const shared = await a.shares("hers", third);
    assert.equal(shared.code, 0, shared.stderr);
    a.all.done();
  });
});
