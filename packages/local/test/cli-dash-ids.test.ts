import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { confirmWhere } from "../src/cli/proposal-wait.ts";
import { newProposalId } from "../src/hub/proposals/proposals.ts";
import { Sandbox } from "./helpers.ts";

// Ids starting with "-" (#183): random base64url ids do one time in 64, and the argument parser
// takes such an argument for an option. Of the ids the command line takes, only a proposal id
// can (message ids are ULIDs, user codes letters, log tokens numbers): new ones never start with
// "-", ones issued before go after "--", and the hint that names one puts "--" before it.

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const err: string[] = [];
  const stderr = new PassThrough();
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(
    argv,
    { env, stdin: Readable.from([]), stdout: new PassThrough(), stderr },
    COMMANDS,
  );
  return { code, stderr: err.join("") };
}

describe("ids starting with - (#183)", () => {
  // Fails if a new proposal id may start with "-" (one in 64 would, unchecked: 3000 draws
  // without one is a chance of about 1 in 10^20 for a generator that does not check), or is not
  // 22 base64url characters.
  it("a new proposal id never starts with -", () => {
    for (let i = 0; i < 3000; i++) {
      const id = newProposalId();
      assert.match(id, /^[A-Za-z0-9_][A-Za-z0-9_-]{21}$/, id);
    }
  });

  // Fails if an id issued before, starting with "-", cannot be given to batolin confirm after
  // "--" (it reaches the command: here, a device not joined, not a usage error), or the hint
  // naming it cannot be pasted as it is.
  it("an issued one: after --, and in the hint", async (t) => {
    const sb = new Sandbox(t);
    const env = { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" };
    const id = `-${"A".repeat(21)}`;
    const taken = await cli(["confirm", "--", id], env);
    assert.equal(taken.code, EXIT.error, taken.stderr);
    assert.match(taken.stderr, /not_found: this device has not joined a LAN hub/);
    const bare = await cli(["confirm", id], env);
    assert.equal(bare.code, EXIT.usage, "without --, an option to the parser");
    const hint = confirmWhere({ proposal_id: id, confirm_url: null }, "en");
    assert.match(hint, new RegExp(`^batolin confirm -- ${id} `));
  });
});
