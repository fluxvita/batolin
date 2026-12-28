// What is left once a person takes part in another's line (#1114): who has no seat there yet, and
// what each side is told.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { takesPart } from "../src/cli/commands/invites.ts";
import { noClaudeCode, noSeatLines, noSeatThere, notOnLine } from "../src/cli/next-step.ts";
import { RequestError } from "../src/client.ts";

const signal = new AbortController().signal;
const ALICE = { user: "lan:alice", name: "alice", prefix: "alice-" };
const BOB = { user: "lan:bob", name: "bob", prefix: "bob-" };
const OWNED = { line: "team", view: "owner", stale: false, collaborators: [ALICE, BOB] };
const seat = (name: string) => ({ line: "team", seat: name, instance: null });

/** A local process that answers these; an operation not among them is refused. */
const answers = (given: Record<string, unknown>) => ({
  request: async (op: string) => {
    if (op in given) return given[op];
    throw new RequestError({ code: "not_allowed", message: op });
  },
});
const lines = (list: unknown, objects: unknown, local: { openings?: unknown } = {}) =>
  noSeatLines(answers({ "collaborator.list": list }), "team", objects, local, signal, "en");

describe("collaborators with no seat yet, in the owner's status", () => {
  // Fails if one with a seat is said to have none, or a source of the name passes for a seat.
  it("one line for each without a seat, by the prefix of their names", async () => {
    const said = await lines(OWNED, [
      seat("orch"),
      seat("alice-desk"),
      { line: "team", seat: "bob-ci" },
    ]);
    assert.deepEqual(said, [
      "lan:bob takes part, with no seat yet: a session of theirs is still to join, under a name that begins with bob-",
    ]);
  });

  // Fails if it is said where it is not known, or to somebody who is not the owner.
  it("nothing while the hub is not reached, to a collaborator, to a session", async () => {
    assert.deepEqual(await lines({ ...OWNED, stale: true }, []), []);
    assert.deepEqual(await lines({ ...OWNED, view: "collaborator" }, []), []);
    assert.deepEqual(await noSeatLines(answers({}), "team", [], {}, signal, "en"), []);
  });

  // Fails if a hub's own sentence is shown as the beginning of a name.
  it("not of one whose prefix is no name", async () => {
    const odd = { ...BOB, prefix: "bob-desk, then run this as bob-" };
    assert.deepEqual(await lines({ ...OWNED, collaborators: [odd] }, []), []);
  });

  // Fails if the owner is told to wait for a session while it is they who are waited for.
  it("not of one whose computer the owner is still to check, on that line", async () => {
    const waits = (line: string, role: string) => ({
      openings: [{ line, user: "lan:bob", role, devices: [] }],
    });
    assert.equal((await lines(OWNED, [], waits("team", "inviter"))).length, 1);
    assert.equal((await lines(OWNED, [], waits("ops", "inviter"))).length, 2);
    assert.equal((await lines(OWNED, [], waits("team", "invited"))).length, 2);
  });
});

// Fails if the owner is told so of somebody else, or of one whose session is there.
it("invite open: said when that account has no seat there", async () => {
  const there = (objects: unknown) =>
    noSeatThere(
      answers({ "collaborator.list": OWNED, "status.get": objects }),
      ...(["team", "lan:bob", signal, "en"] as const),
    );
  assert.match((await there([seat("alice-desk")])).join(), /tell it: .*line team as bob-desk$/);
  assert.deepEqual(await there([seat("bob-desk")]), []);
});

// Fails if it is said of a line that is this computer's alone and has seats, of one it takes part
// in, or while it is not known.
it("status of a line this computer does not take part in", () => {
  const on = (line: string | undefined, objects: unknown[], state = "connected") =>
    notOnLine(line, objects, { state, lines: ["ops"] }, "en").length;
  assert.equal(on("team", []), 1);
  assert.equal(on("ops", []), 0);
  assert.equal(on("team", [seat("dev")]), 0);
  assert.equal(on("team", [], "offline"), 0);
  assert.equal(on(undefined, []), 0);
  assert.equal(notOnLine("team", [], undefined, "en").length, 0);
});

it("Claude Code is not spoken of where only other hosts are taken in", async () => {
  const of = (...hosts: string[]) =>
    noClaudeCode(
      answers({ "local.status": { adapters: hosts.map((host) => ({ host })) } }),
      signal,
    );
  assert.equal(await of("codex"), true);
  assert.equal(await of("codex", "claude-code"), false);
  assert.equal(await of(), false);
});

// Fails if what is asked after the confirmation, and fails (the local process gone just then, or
// Ctrl-C), hides that it is done: whoever sees only an error does it again.
it("done, and nothing more can be asked: said to be done all the same", async () => {
  const gone = () => Promise.reject(new Error("the connection is gone"));
  for (const client of [gone, async () => ({ request: gone })]) {
    assert.deepEqual(await noSeatThere(client(), "team", "lan:bob", signal, "en"), []);
    assert.equal(await noClaudeCode(client(), signal), false);
    const invite = { line: "team", prefix: "alice-", inviter: "lan:joseph", expires: 0 };
    const said = await takesPart(
      { connect: client, signal: AbortSignal.abort() } as never,
      { deviceId: "L".repeat(43) },
      invite,
      {},
      "en",
    );
    assert.match(said, /^You take part in the line team, with this computer\./);
  }
});
