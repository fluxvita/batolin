import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { connect } from "../helpers.ts";
import { freePort } from "../hub/ports.ts";
import { type Device, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { LATEST, released, withoutTag } from "./release.ts";
import { CONFIRMED, connected, hubUp, localsUp, PASSPHRASE, seat } from "./steps.ts";

// The hours without work (0061) on a computer that is put back to the release before, which has
// none, and brought up to this version again. Every part a process of its own (devices.ts).

const MINE = [{ when: PASSPHRASE, type: PASS }];

interface Kept {
  spans: object[];
  own_seats: boolean;
  sources: boolean;
}

interface Entry {
  stage: string;
  message: { body: string; subject: string; from: { kind: string } };
}

// Fails if the earlier release does not work with what is kept of the hours; if what waited for them,
// another person's message or a notice of their seat, is lost, given twice, or not to be had there;
// or if the hours are gone once this version is back.
it(`set here, back to ${LATEST} with messages waiting, and here again`, {
  skip: NOT_AMONG_FEW || withoutTag(LATEST),
  timeout: 240_000,
}, async (t) => {
  const all = devices(t);
  const [box, laptop] = [all.device("box"), all.device("laptop")];
  const old = released(all.root, LATEST);
  const port = await freePort("127.0.0.1");
  await localsUp(all, [box, laptop]);
  await hubUp(all, box, port);
  await box.ok(["line", "init", "team"]);
  await box.ok(["line", "share", "team"], { answers: CONFIRMED });
  const added = await box.ok(["hub", "user", "add", "alice", "--line", "team"], { answers: MINE });
  const code = /\n {2}([0-9A-Z-]{92})\n/.exec(added.stdout)?.[1] ?? "";
  await laptop.ok(["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", "-"], {
    answers: [
      { when: /not shown\): $/, type: code },
      { when: /New batolin passphrase for this computer: $/, type: PASS },
      { when: /New batolin passphrase for this computer, again: $/, type: PASS },
      { when: /Accept [^◇]*$/, type: "y" },
    ],
  });
  await connected(all, laptop);
  const dev = await seat(box, "dev");
  const desk = await seat(laptop, "alice-desk");
  await box.ok(["rules", "pull", "team"]);
  const draft = join(box.home, "lines", "team", "rules.json");
  const rules = JSON.parse(readFileSync(draft, "utf8")) as Record<string, unknown>;
  const hers = { user: "lan:alice", match: [{ prefix: "alice-" }] };
  const open = [
    { from: hers, to: { match: ["dev"] }, deliver: "turn" },
    { from: { match: ["dev"] }, to: hers, deliver: "turn" },
  ];
  writeFileSync(draft, JSON.stringify({ ...rules, version: 3, open }));
  await box.ok(["rules", "push", "team"], { answers: MINE });

  const send = (body: string) =>
    all.wait(`${body} taken`, async () =>
      (await box.cli(["send", "alice-desk", "-", "--line", "team"], { ...dev, input: body }))
        .code === 0
        ? true
        : null,
    );
  const queue = async () =>
    (await laptop.json<Entry[]>(["queue", "alice-desk", "--line", "team"])).map((e) => [
      e.stage,
      e.message.from.kind === "system" ? e.message.subject : e.message.body,
    ]);
  const waits = (what: string) =>
    all.wait(`${what} waits on laptop`, async () =>
      (await queue()).some(([, is]) => is === what) ? queue() : null,
    );
  /** What a turn of alice-desk is given. */
  const turn = async () => {
    const c = await connect(laptop.home, {
      client: { kind: "test", version: "0.0.0-test" },
      credential: desk.env.BATOLIN_CREDENTIAL,
    });
    try {
      const r = (await c.request("inbox.take", { at: "turn_start" })) as {
        batches: { text: string }[];
      };
      return r.batches.map((b) => b.text).join("\n");
    } finally {
      c.close();
    }
  };
  const version = async (d: Device) =>
    (await d.json<{ version: string }>(["local", "status"])).version;
  const now = async (src: string | null) => {
    await laptop.ok(["local", "stop"]);
    laptop.runs(src);
    await laptop.ok(["line", "ls"]);
    await connected(all, laptop);
  };
  const STATE = "$sys.seat.dev";

  const set = await all.step("hours set, and what comes waits", async () => {
    await laptop.ok(["sub", "add", STATE, "--line", "team"], desk);
    // The whole day: whenever this runs.
    await laptop.ok(["hours", "closed", "00:00-12:00", "--own-seats", "--no-sources"]);
    await laptop.ok(["hours", "closed", "12:00-00:00", "--add"]);
    await send("before");
    await waits("before");
    assert.deepEqual(new Set((await waits(STATE)).map(([stage]) => stage)), new Set(["closed"]));
    assert.equal(await turn(), "", "none of it in these hours");
    return laptop.json<Kept>(["hours"]);
  });
  assert.equal(set.spans.length, 2);
  const waited = await queue();

  await all.step(`${LATEST} on laptop: it works, and has all of it once`, async () => {
    await now(old);
    assert.equal(await version(laptop), LATEST.slice(1));
    // This version may say the same number still: the release has no such command.
    assert.notEqual((await laptop.cli(["hours"])).code, 0);
    assert.deepEqual(
      (await queue()).map(([, is]) => is),
      waited.map(([, is]) => is),
    );
    const given = await turn();
    assert.equal(given.split("before").length, 2, given);
    assert.ok(given.includes(STATE), given);
    assert.doesNotMatch(await turn(), /before/);
    await laptop.ok(["rules", "check"]);
  });

  await all.step("this version again: the hours are there", async () => {
    await now(null);
    const again = await laptop.json<Kept>(["hours"]);
    assert.deepEqual(again.spans, set.spans);
    assert.deepEqual([again.own_seats, again.sources], [true, false]);
    await send("after");
    // Notices of dev's seat come too, whenever its state changes.
    assert.deepEqual(new Set((await waits("after")).map(([stage]) => stage)), new Set(["closed"]));
    assert.equal(await turn(), "");
    await laptop.ok(["hours", "clear"]);
    const given = await turn();
    assert.equal(given.split("after").length, 2, given);
    assert.doesNotMatch(given, /before/);
  });
  all.done();
});
