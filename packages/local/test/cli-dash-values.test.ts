import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type Command, EXIT } from "../src/cli/command.ts";
import { deviceRevoke } from "../src/cli/commands/device-list-revoke.ts";
import { deviceRejoinCommand } from "../src/cli/commands/device-rejoin.ts";
import { hubHandoverCommand } from "../src/cli/commands/hub-handover.ts";
import { main } from "../src/cli/main.ts";
import { Sandbox } from "./helpers.ts";

// A device id is base64url and may start with "-" (4.13): `--id -abc` is taken for an option by
// the command line's parser, so the commands that take one write it --id=<device id>, and a value
// given apart is said how to write. A fixed id starting with "-", never left to chance.

const DASHED = "-K".padEnd(43, "x");

async function run(t: TestContext, argv: string[], commands?: readonly Command[]) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const sb = new Sandbox(t);
  const code = await main(
    argv,
    {
      env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout,
      stderr,
    },
    commands,
  );
  return { code, out: out.join(""), err: err.join("") };
}

describe("a device id starting with - (4.13)", () => {
  // Fails if --id=<id> does not give the command the id as written, or `--id <id>` is refused
  // without saying to write --id=<id>.
  it("--id=-… taken; --id -… said how to write", async (t) => {
    let got: unknown = null;
    const probe: Command = {
      name: "probe",
      summary: "takes an id",
      usage: "batolin probe --id=<device id>",
      options: { id: { type: "string" } },
      run: async (_ctx, { values }) => {
        got = values["id"];
        return EXIT.ok;
      },
    };
    assert.equal((await run(t, ["probe", `--id=${DASHED}`], [probe])).code, EXIT.ok);
    assert.equal(got, DASHED);
    const apart = await run(t, ["probe", "--id", DASHED], [probe]);
    assert.equal(apart.code, EXIT.usage);
    assert.match(
      apart.err,
      /--id's value starts with "-" \(a device id may\): write it as --id=<value>, as in --id=-abc/,
    );
  });

  // Fails if a command that takes a device id writes its usage --id <device id> (followed, it
  // breaks for an id starting with -), or refuses `--id -…` without saying how to write it.
  it("device revoke, device rejoin, hub handover: --id=<device id>", async (t) => {
    for (const c of [deviceRevoke, deviceRejoinCommand(), hubHandoverCommand()]) {
      assert.match(c.usage, /--id=<device id>/, c.name);
      assert.doesNotMatch(c.usage, /--id <device id>/, c.name);
      const apart = await run(t, [...c.name.split(" "), "--id", DASHED]);
      assert.equal(apart.code, EXIT.usage, c.name);
      assert.match(apart.err, /write it as --id=<value>/, c.name);
    }
  });
});
