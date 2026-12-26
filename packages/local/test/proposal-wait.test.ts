import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { waitForProposal } from "../src/cli/proposal-wait.ts";
import { type Client, RequestError } from "../src/client.ts";

describe("waiting for a proposal while the hub cannot be reached (4.13)", () => {
  // Fails if the command says that nothing changed at all: another device may have confirmed it in
  // time, which this one cannot know while it is offline.
  it("past its expiry: nothing changed here, and a confirmation elsewhere shows later", async () => {
    let clock = 0;
    const client = {
      request: async () => {
        throw new RequestError({ code: "offline", message: "not connected" });
      },
    } as unknown as Client;
    const ctx = { env: {}, signal: new AbortController().signal } as unknown as CommandContext;
    await assert.rejects(
      waitForProposal(
        ctx,
        client,
        "p",
        { what: "the rule change", unchanged: "the rules stay as they were", ms: 0 },
        {
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
            // Without an end it would spin here for ever: fail instead.
            if (clock > 3_600_000) throw new Error("still polling");
          },
        },
      ),
      (err: unknown) => {
        assert.ok(err instanceof RequestError);
        assert.equal(err.code, "offline");
        assert.match(
          err.message,
          / cannot be reached, and the time to confirm the rule change is over; nothing changed on this computer, the rules stay as they were\. If it was confirmed elsewhere in time, that shows once connected$/,
        );
        return true;
      },
    );
  });
});
