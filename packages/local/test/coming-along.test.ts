import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import {
  cameAlong,
  cameAlongText,
  comingAlong,
  type Whose,
  willComeAlong,
} from "../src/cli/coming-along.ts";
import type { CommandContext } from "../src/cli/command.ts";
import type { Client } from "../src/client.ts";

// What line share and device lines add say of the seats and sources that come along (5.0). With a
// real hub: hub/share-live-seats.test.ts.

const DEVICE = "K".repeat(43);

/** A command's context whose local process answers `answer`. */
function context(answer: (op: string) => unknown): CommandContext {
  const client = { request: async (op: string) => answer(op) } as unknown as Client;
  return {
    language: async () => "en",
    signal: new AbortController().signal,
    connect: async () => client,
  } as unknown as CommandContext;
}

const ROWS = [
  { seat: "dev", state: "idle", instance: "1.4", undelivered: 0, unconfirmed: 0 },
  { seat: "old", state: "offline", instance: null, undelivered: 0, unconfirmed: 0 },
  { seat: "waiting", state: "offline", instance: null, undelivered: 2, unconfirmed: 0 },
  { seat: "ci", state: "connected" },
  { seat: "cron", state: "disconnected" },
];

describe("the seats and sources that come along", () => {
  // Fails if a seat long unused is listed, one with messages waiting is not, a source is taken
  // for a seat, or a source the rules bind to this device is said to be refused.
  it("what will come along: those in use; the sources the rules do not let in", async () => {
    const along = await comingAlong(
      context(() => ROWS),
      "team",
    );
    const text = JSON.stringify({
      version: 2,
      sources: { ci: { publish: ["t.ci.>"] }, cron: { publish: ["t.cron.>"] } },
      devices: [{ device: DEVICE, match: ["ci"] }],
    });
    const { rules } = validateRules(text, "team", "rules.json");
    assert.ok(rules !== null);
    const [seats, sources, not, ...rest] = willComeAlong(
      along,
      "team",
      "the hub",
      "en",
      rules,
      DEVICE,
    );
    assert.equal(seats, "its seats here go on the hub too: dev, waiting");
    // Fails if one that cannot be registered is said to go along too.
    assert.equal(sources, "its sources here go on the hub too: ci");
    assert.match(not ?? "", /^not registered by the rules of team .*: cron \(/);
    assert.deepEqual(rest, []);
    assert.equal(
      willComeAlong(along, "team", "the hub", "en").length,
      2,
      "rules not known: not said",
    );
  });

  // Fails if on another person's line all seats are said to go along, or one refused for its name is
  // left with a code alone; or if either is said on one's own line, where the reason is another.
  it("on another person's line: only names with the prefix given there", async () => {
    const along = await comingAlong(
      context(() => ROWS.slice(0, 3)),
      "team",
    );
    const said = (whose?: Whose) =>
      willComeAlong(along, "team", "the hub", "en", null, null, whose);
    assert.deepEqual(said({ prefix: "d" }), [
      "its seats here go on the hub too: dev",
      "these seats do not go along, as their names do not begin with d: waiting (2 messages wait). Once this computer takes part they are no seats here either: their sessions go on without one, and messages that wait for them are DROPPED. To keep those, have them dealt with first (batolin queue team:<seat>)",
    ]);
    assert.deepEqual(said(), ["its seats here go on the hub too: dev, waiting"]);
    // A hub that does not say the prefix: not silent, and none said to go along.
    const unsaid = said({ prefix: null });
    assert.equal(unsaid[0], "its seats here: dev, waiting (2 messages wait)");
    assert.match(unsaid[1] ?? "", /the prefix this line gave you do not go along.* DROPPED/);
    // Nor when it is not known whose the line is, or what is here: never said to go along.
    for (const [a, whose] of [
      [along, "unknown"],
      [null, "unknown"],
      [null, { prefix: null }],
      [null, { prefix: "d" }],
    ] as const) {
      const text = willComeAlong(a, "team", "the hub", "en", null, null, whose).join("\n");
      assert.match(text, /are DROPPED/, JSON.stringify([a !== null, whose]));
      assert.doesNotMatch(text, /go on the hub too/);
    }
    assert.deepEqual(willComeAlong(null, "team", "the hub", "en"), []);
    const refused = (kind: "seat" | "source", reason: string, prefix: string | null) =>
      cameAlongText(
        { registered: [], not_registered: [{ kind, name: "dev", reason }] },
        ...(["the hub", "en", prefix === null ? null : { line: "team", prefix }] as const),
      ).join("\n");
    assert.match(
      refused("seat", "not_allowed", "bob-"),
      /^no seats of team any more, .* begin with bob-: dev\. .* batolin join team:bob-<name>$/,
    );
    assert.match(refused("seat", "name_taken", "bob-"), /seat dev: name_taken$/);
    assert.match(refused("source", "not_allowed", "bob-"), /source dev: not_allowed$/);
    // Its name is as it should be: another reason, not made up.
    assert.match(refused("seat", "not_allowed", "d"), /seat dev: not_allowed$/);
    assert.match(refused("seat", "not_allowed", null), /seat dev: not_allowed$/);
  });

  // Fails if a name with no answer is waited for without end, or counted as registered.
  it("no answer in time: said, the command ends", async () => {
    let slept = 0;
    const waiting = { line: "team", kind: "seat", name: "dev", last_error: null, next_at: null };
    const ctx = context((op) => {
      if (op === "status.get") return ROWS.slice(0, 1);
      if (op === "local.status") return { cloud: { registering: [waiting] } };
      return { events: [] };
    });
    const along = await comingAlong(ctx, "team");
    const sleep = async (ms: number) => {
      slept += ms;
      assert.ok(slept <= 60_000, "waited for without end");
    };
    const came = await cameAlong(ctx, along, "team", { sleep });
    assert.equal(slept, 30_000);
    assert.deepEqual(came, {
      registered: [],
      not_registered: [{ kind: "seat", name: "dev", reason: "no_answer" }],
    });
    assert.match(
      cameAlongText(came, "the hub", "en").join("\n"),
      /seat dev: no answer yet \(batolin/,
    );
  });

  // Fails if not being able to list them keeps the line from being joined.
  it("cannot be read: nothing said, the command goes on", async () => {
    const ctx = context(() => {
      throw new Error("no such line");
    });
    const along = await comingAlong(ctx, "team").catch(() => "thrown");
    assert.equal(along, null);
    assert.deepEqual(willComeAlong(null, "team", "the hub", "en"), []);
    const came = await cameAlong(ctx, null, "team", {});
    assert.deepEqual(came, { registered: [], not_registered: [] });
  });
});
