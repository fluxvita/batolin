import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubBackupHooks } from "../../src/cli/commands/hub-backup.ts";
import { main } from "../../src/cli/main.ts";
import { writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { deviceKey } from "../../src/device-key.ts";
import { HOME_ENV } from "../../src/home.ts";
import { openBackup } from "../../src/hub/lan/backup.ts";
import { hubDir, initializeHub } from "../../src/hub/lan/control.ts";
import { readHub } from "../../src/hub/lan/hub-data.ts";
import { readLastBackup } from "../../src/hub/lan/last-backup.ts";
import { readAll, Sandbox, writeFileSync } from "../helpers.ts";
import { TEST_COMMANDS } from "../test-commands.ts";
import { confirmJwk } from "./confirm-jwk.ts";

// `batolin hub backup` (5.11, decision 0052), on a hub made here and not running.

/** Types back the end of the passphrase shown on this command's standard error, as `how` puts it. */
function typesBack(how: (end: string) => string = (end) => end): typeof hubBackupHooks.line {
  return async (ctx) => {
    const screen = ctx.stderr as PassThrough;
    const shown = readAll(screen);
    screen.unshift(shown);
    return how(/^ {2}([0-9A-Z-]{31})$/m.exec(shown)?.[1]?.slice(-7) ?? "nothing shown");
  };
}

function place(t: TestContext, o: { hub?: boolean } = {}) {
  const sb = new Sandbox(t);
  if (o.hub !== false) {
    const listen = { address: null, explicit: true, interface: null, network: null, gateway: null };
    initializeHub(sb.home, {
      port: 7443,
      listen,
      admin: "joseph",
      device: { id: "A".repeat(43), name: "box", confirmKey: confirmJwk() },
    });
  }
  const was = { ...hubBackupHooks };
  t.after(() => Object.assign(hubBackupHooks, was));
  const run = async (args: string[], env: NodeJS.ProcessEnv = {}) => {
    const [stdout, stderr] = [new PassThrough(), new PassThrough()];
    const code = await main(
      ["hub", "backup", ...args],
      {
        env: { [HOME_ENV]: sb.home, PATH: "/usr/bin:/bin", ...env },
        stdin: Readable.from([]),
        stdout,
        stderr,
      },
      TEST_COMMANDS,
    );
    return { code, out: readAll(stdout), err: readAll(stderr) };
  };
  return { home: sb.home, dir: hubDir(sb.home), to: join(sb.home, "kept.backup"), run };
}

// Fails if the passphrase made is not the file's, is on standard output (a file, a log) or kept on
// the disk, if anyone else can read the file, or if it does not say which computer it is of.
it("in a terminal: a passphrase made, shown there once, and on no disk", async (t) => {
  const p = place(t);
  hubBackupHooks.interactive = () => true;
  hubBackupHooks.line = typesBack();
  const own = deviceKey(p.home).thumbprint;
  const hub = readHub(p.dir);
  assert.ok(hub !== null);
  writeCloudFile(p.home, {
    origin: "https://127.0.0.1:7443",
    device_id: own,
    device_name: "box",
    mode: "lan",
    certificate: hub.der.toString("base64url"),
    fingerprint: hub.file.certificate.fingerprint,
    network_id: hub.file.network_id,
    epoch: hub.file.epoch,
  });
  const r = await p.run([p.to]);
  assert.equal(r.code, EXIT.ok, r.err);
  const shown = /^ {2}([0-9A-Z-]{31})$/m.exec(r.err)?.[1] ?? "";
  const b = openBackup(readFileSync(p.to, "utf8"), shown);
  // What a restore asks about: whether this very computer is lost.
  assert.equal(b.own, own);
  assert.equal(statSync(p.to).mode & 0o777, 0o600);
  assert.ok(!r.out.includes(shown));
  for (const e of readdirSync(p.home, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    assert.ok(!readFileSync(join(e.parentPath, e.name)).includes(shown), e.name);
  }
  assert.deepEqual(readLastBackup(p.dir), {
    at: b.at.toISOString(),
    fingerprint: b.hub.certificate.fingerprint,
    path: p.to,
  });
});

// Fails if a backup is written though nobody showed they have its passphrase; if a wrong answer or
// an empty one is taken, or ends it; or if it must be typed exactly as it was shown.
it("the end of the passphrase asked back, before anything is written", async (t) => {
  const p = place(t);
  hubBackupHooks.interactive = () => true;
  hubBackupHooks.line = async () => null;
  const left = await p.run([p.to]);
  assert.match(left.err, /nothing was backed up/);
  assert.deepEqual([existsSync(p.to), readLastBackup(p.dir)], [false, null]);
  const asked: string[] = [];
  const right = typesBack((end) => end.toLowerCase().replace("-", " ").replace("0", "o"));
  hubBackupHooks.line = async (ctx, q) => {
    assert.equal(existsSync(p.to), false);
    asked.push(q);
    // The last group alone, one character, is not enough.
    const lastGroup = typesBack((end) => end.slice(-1));
    if (asked.length < 3) return ["", "wrong"][asked.length - 1] ?? "";
    return asked.length === 3 ? lastGroup(ctx, q) : right(ctx, q);
  };
  const r = await p.run([p.to]);
  assert.equal(r.code, EXIT.ok, r.err);
  assert.equal(asked.length, 4);
  assert.equal(existsSync(p.to), true);
});

// Fails if a backup is made without a terminal with a passphrase nobody sees; if a short one is
// taken; or if one's own does not open the file.
it("a passphrase of one's own: from a file, or typed; 20 characters", async (t) => {
  const p = place(t);
  const none = await p.run([p.to]);
  assert.equal(none.code, EXIT.usage);
  assert.match(none.err, /--passphrase-file/);
  const file = join(p.home, "pass");
  writeFileSync(file, "nineteen characters\n", { mode: 0o600 });
  const short = await p.run([p.to, "--passphrase-file", file]);
  assert.equal(short.code, EXIT.usage);
  assert.match(short.err, /at least 20/);
  assert.equal(existsSync(p.to), false);
  writeFileSync(file, "twenty characters it is\n", { mode: 0o600 });
  const r = await p.run([p.to, "--passphrase-file", file]);
  assert.equal(r.code, EXIT.ok, r.err);
  openBackup(readFileSync(p.to, "utf8"), "twenty characters it is");
  hubBackupHooks.passphrase = async () => "typed in the terminal, twice";
  const typed = await p.run([`${p.to}2`, "--own-passphrase"]);
  assert.equal(typed.code, EXIT.ok, typed.err);
  openBackup(readFileSync(`${p.to}2`, "utf8"), "typed in the terminal, twice");
  hubBackupHooks.passphrase = async () => null;
  assert.match((await p.run([`${p.to}3`, "--own-passphrase"])).err, /nothing was backed up/);
  assert.equal(existsSync(`${p.to}3`), false);
  assert.equal(
    (await p.run([`${p.to}4`, "--own-passphrase", "--passphrase-file", file])).code,
    EXIT.usage,
  );
});

// Fails if a file there is replaced, a session makes a backup, or one is made of no hub.
it("never over a file, never for a session, never of nothing", async (t) => {
  const p = place(t);
  hubBackupHooks.interactive = () => true;
  writeFileSync(p.to, "mine", { mode: 0o600 });
  // Not asked to write a passphrase down for nothing either.
  hubBackupHooks.line = async () => assert.fail("asked");
  const there = await p.run([p.to]);
  assert.notEqual(there.code, EXIT.ok);
  assert.match(there.err, /there already/);
  assert.equal(readFileSync(p.to, "utf8"), "mine");
  assert.equal(readLastBackup(p.dir), null);
  const session = await p.run([`${p.to}2`], { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s" });
  assert.notEqual(session.code, EXIT.ok);
  assert.match(session.err, /for an operator/);
  assert.equal(existsSync(`${p.to}2`), false);
  const empty = place(t, { hub: false });
  hubBackupHooks.interactive = () => true;
  hubBackupHooks.line = async () => assert.fail("asked");
  const r = await empty.run([empty.to]);
  assert.match(r.err, /no hub on this computer/);
  assert.deepEqual([r.code === EXIT.ok, existsSync(empty.to)], [false, false]);
});
