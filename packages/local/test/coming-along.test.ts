import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { cameAlong, cameAlongText, comingAlong, willComeAlong } from "../src/cli/coming-along.ts";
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
