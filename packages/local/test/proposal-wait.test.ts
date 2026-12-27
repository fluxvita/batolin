import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { type WaitOptions, waitForProposal } from "../src/cli/proposal-wait.ts";
import { type Client, RequestError } from "../src/client.ts";
import { TEST_HOME } from "./helpers.ts";

/** Waits on a clock of its own, the local process answering as `answer` says; what it ends with. */
async function endOf(answer: () => object, o: Partial<WaitOptions>): Promise<RequestError> {
  let clock = 0;
  const client = { request: async () => answer() } as unknown as Client;
  const ctx = {
    language: async () => "en",
    env: { BATOLIN_HOME: join(TEST_HOME, "not-joined") },
    signal: new AbortController().signal,
  } as unknown as CommandContext;
  try {
    await waitForProposal(
      ctx,
      client,
      "p",
      {
        ...{ language: "en", what: "the revocation", unchanged: "the device is not revoked" },
        ...{ ms: 0, ...o },
      },
      {
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
          // Without an end it would spin here for ever: fail instead.
          if (clock > 3_600_000) throw new Error("still polling");
        },
      },
    );
  } catch (err) {
    assert.ok(err instanceof RequestError, String(err));
    return err;
  }
  return assert.fail("the wait ended as if confirmed");
}

const offline = () => {
  throw new RequestError({ code: "offline", message: "not connected" });
};

// Fails if a command that waits takes the same done by another for a failure, or says nothing of it (#1021); or
// if any other end of one made void passes for done.
it("done by another meanwhile: said, and the command goes on", async () => {
  let said = "";
  const client = (reason: string) =>
    ({ request: async () => ({ state: "cancelled", reason }) }) as unknown as Client;
  const ctx = {
    env: { BATOLIN_HOME: join(TEST_HOME, "not-joined") },
    signal: new AbortController().signal,
    stderr: { write: (text: string) => (said += text) },
  } as unknown as CommandContext;
  const o: WaitOptions = { language: "en", what: "it", unchanged: "as before", ms: 0 };
  await waitForProposal(ctx, client("superseded"), "p", o);
  assert.equal(said, "batolin: this was done already, by another proposal\n");
  await assert.rejects(waitForProposal(ctx, client("collaborator_gone"), "p", o), {
    code: "cancelled",
  });
  // Accepted on another computer: this one takes part, or does not.
  const accepted = (lines: string[]) =>
    ({
      request: async (op: string) =>
        op === "local.status" ? { cloud: { lines } } : { state: "cancelled", reason: "superseded" },
    }) as unknown as Client;
  const accept = { ...o, kind: "invite.accept", line: "team" };
  await waitForProposal(ctx, accepted(["ops", "team"]), "p", accept);
  await assert.rejects(waitForProposal(ctx, accepted(["ops"]), "p", accept), {
    code: "cancelled",
    message:
      /this one does not take part yet\. To have it take part: batolin device lines add team$/,
  });
  const invite = { ...o, kind: "invite.create", who: "lan:bob" };
  await assert.rejects(waitForProposal(ctx, client("superseded"), "p", invite), {
    code: "cancelled",
  });
});

// Offline, another device may have confirmed it, which this one cannot know: nothing may be said
// of how things stand on the hub ("the device is not revoked").
describe("waiting for a proposal while the hub cannot be reached (4.13)", () => {
  // Fails if its expiry is told as if the outcome were known.
  it("past its expiry", async () => {
    const err = await endOf(offline, {});
    assert.equal(err.code, "offline");
    assert.match(
      err.message,
      / cannot be reached, and the time to confirm the revocation is over; nothing changed on this computer\. If it was confirmed elsewhere in time, that shows once connected$/,
    );
  });

  // Fails if --timeout running out offline says "not confirmed yet", as it does connected.
  it("--timeout running out", async () => {
    const err = await endOf(offline, { ms: 60_000 });
    assert.equal(err.code, "timeout");
    assert.match(
      err.message,
      / cannot be reached, so it is not known whether the revocation was confirmed; nothing changed on this computer\. That shows once connected$/,
    );
    const own = await endOf(offline, { ms: 60_000, timeoutMessage: "not confirmed yet" });
    assert.equal(own.message, err.message);
  });

  // Fails if an earlier offline answer is still told once connected again.
  it("--timeout running out once connected again: not confirmed yet", async () => {
    let asked = 0;
    const err = await endOf(() => (asked++ === 0 ? offline() : { state: "pending" }), {
      ms: 60_000,
    });
    assert.equal(err.code, "timeout");
    assert.equal(
      err.message,
      "the revocation is not confirmed yet; nothing changed, the device is not revoked (the proposal can still be confirmed)",
    );
  });
});
