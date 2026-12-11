import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { claimedLeft } from "../src/cli/commands/uninstall.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { deviceKey } from "../src/device-key.ts";
import { localParts } from "../src/local/process.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox } from "./helpers.ts";

assertNotRoot();

// batolin uninstall (4.13; 0021), with a temporary HOME: the hooks taken out, the disabled mark,
// the local process stopped, the data directory kept or purged; refusals.

async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-unhome-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  const env: NodeJS.ProcessEnv = { BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin" };
  return { sb, local, home, env };
}

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr }, COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

describe("batolin uninstall", () => {
  // Fails if, not in a terminal and without --yes, it is not a usage error, or a session may
  // run it.
  it("refused: no terminal without --yes, a session", async (t) => {
    const s = await serve(t);
    assert.equal((await cli(["uninstall"], s.env)).code, EXIT.usage);
    const session = await cli(["uninstall", "--yes"], { ...s.env, CLAUDE_CODE_SESSION_ID: "x" });
    assert.equal(session.code, EXIT.error);
    assert.match(session.stderr, /for operators, not sessions/);
  });

  // Fails if the hook start installed is not taken out, the disabled mark not written, the local
  // process not stopped, the data directory not kept, or the last step not said.
  it("--yes: hooks out, the mark, stopped, the data kept", async (t) => {
    const s = await serve(t);
    assert.ok(
      ([EXIT.ok, EXIT.problems] as number[]).includes((await cli(["start", "--yes"], s.env)).code),
    );
    const settings = join(s.home, ".claude", "settings.json");
    assert.ok(readFileSync(settings, "utf8").includes("hook claude-code"));
    const r = await cli(["uninstall", "--yes"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.ok(!readFileSync(settings, "utf8").includes("hook claude-code"), "the hook taken out");
    assert.ok(existsSync(join(s.sb.home, "disabled")), "the mark");
    await s.local.stopped;
    assert.ok(existsSync(join(s.sb.home, "config.json")), "the data directory kept");
    assert.match(r.stdout, /batolin start enables it again/);
    assert.match(r.stdout, /npm uninstall --global @fluxvita\/batolin/);
    const again = await cli(["status"], s.env);
    assert.equal(again.code, EXIT.unreachable, "nothing starts it now");
  });

  // Fails if --purge does not delete the data directory, or, with cloud.json and a revocation
  // that cannot be submitted (and no --force), deletes it anyway or does not end with 1.
  it("--purge: deleted; not revoked: kept", async (t) => {
    const s = await serve(t);
    assert.equal((await cli(["uninstall", "--yes", "--purge"], s.env)).code, EXIT.ok);
    assert.equal(existsSync(s.sb.home), false);
    const joined = await serve(t);
    writeCloudFile(joined.sb.home, {
      origin: "https://cloud.example.test",
      device_id: deviceKey(joined.sb.home).thumbprint,
      device_name: "box",
    });
    const r = await cli(["uninstall", "--yes", "--purge"], joined.env);
    assert.equal(r.code, EXIT.error, r.stdout);
    assert.match(r.stdout, /the data directory is kept: the device is not revoked/);
    assert.ok(existsSync(join(joined.sb.home, "cloud.json")));
    assert.ok(existsSync(join(joined.sb.home, "disabled")));
  });
});

describe("batolin uninstall: sessions a person opened", () => {
  // Fails if a seat whose instance local.stop is stopping is named as still claimed, or one it
  // is not stopping (a session a person opened) is not.
  it("claimedLeft: those not being stopped", () => {
    const live = [
      { line: "default", seat: "orch", session_id: "s1" },
      { line: "default", seat: "tester", session_id: "s2" },
      { line: "proj", seat: "orch", session_id: "s3" },
    ];
    assert.deepEqual(
      claimedLeft(live, [{ line: "default", seat: "tester" }]).map((l) => l.session_id),
      ["s1", "s3"],
    );
  });
});
