import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { writeResetFile } from "../src/confirm-key-reset.ts";
import { Sandbox } from "./helpers.ts";
import { confirmJwk } from "./hub/confirm-jwk.ts";

// `batolin hub user reset <name> --local --key <file>` (4.13, 5.11 "忘了口令"): what the command
// refuses before it asks the hub (the reset itself, through the running hub, is tested in
// hub/lan-local-reset.test.ts).

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr }, COMMANDS);
  return { code, stdout: out.join(""), stderr: err.join("") };
}

function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-reset-file-")));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("batolin hub user reset (4.13, 5.11)", () => {
  // Fails if the command goes further without --local or --key, from a session, with a reset
  // file that is not one, or with no hub running here (it must not change the store itself).
  it("refused: usage, a session, a bad file, no hub", async (t) => {
    const sb = new Sandbox(t);
    const env = { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" };
    const dir = tempDir(t);
    const good = writeResetFile(dir, "A".repeat(43), confirmJwk() as never);
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{}\n", { mode: 0o600 });
    for (const args of [
      ["hub", "user", "reset", "julian", "--key", good],
      ["hub", "user", "reset", "julian", "--local"],
      ["hub", "user", "reset", "--local", "--key", good],
    ]) {
      assert.equal((await cli(args, env)).code, EXIT.usage, args.join(" "));
    }
    const session = await cli(["hub", "user", "reset", "julian", "--local", "--key", good], {
      ...env,
      CLAUDE_CODE_SESSION_ID: "s",
    });
    assert.match(session.stderr, /not_allowed/);
    const badFile = await cli(["hub", "user", "reset", "julian", "--local", "--key", bad], env);
    assert.match(badFile.stderr, /bad_request: .*bad\.json/);
    const noHub = await cli(["hub", "user", "reset", "julian", "--local", "--key", good], env);
    assert.equal(noHub.code, EXIT.error);
    assert.match(noHub.stderr, /no hub runs on this machine/);
  });
});
