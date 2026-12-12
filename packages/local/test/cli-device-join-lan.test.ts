import assert from "node:assert/strict";
import type { KeyObject } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { readCloudFile } from "../src/cloud/cloud-file.ts";
import { CONFIRM_KEY_FILE, createConfirmKey, signConfirmation } from "../src/confirm-key.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { identity, inProcessWithStore, Sandbox } from "./helpers.ts";
import { type Channel, hashOf, NETWORK, result, rig } from "./hub/lan-rig.ts";

// `batolin device join --lan` (4.13, 5.11 "设备加入", #182): the confirm key prepared, the join
// with a committed check code, approved on a member's device, cloud.json written and the local
// process connected. The hub runs in this process in a temporary directory; the joining device
// is a sandbox with a temporary BATOLIN_HOME and its own local process.

const PASS = "correct horse battery staple";

/** The command, its standard output given to `onLine` line by line as it comes. */
async function cli(argv: string[], env: NodeJS.ProcessEnv, onLine?: (line: string) => void) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let partial = "";
  stdout.on("data", (d: Buffer) => {
    out.push(d.toString());
    partial += d.toString();
    for (let i = partial.indexOf("\n"); i >= 0; i = partial.indexOf("\n")) {
      onLine?.(partial.slice(0, i));
      partial = partial.slice(i + 1);
    }
  });
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr }, COMMANDS);
  return { code, stdout: out.join(""), stderr: err.join("") };
}

/** The admin claims `userCode` and confirms the approval with their confirm key. */
async function approve(r: Awaited<ReturnType<typeof rig>>, ch: Channel, userCode: string) {
  const { proposal_id: id } = result(await ch.ask("join.claim", { user_code: userCode })) as {
    proposal_id: string;
  };
  const shown = result(await ch.ask("proposal.show", { proposal_id: id }));
  const { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
    nonce: string;
  };
  const signature = signConfirmation(
    r.members.admin.key as KeyObject,
    "confirm",
    NETWORK,
    hashOf(shown["content"]),
    nonce,
  );
  return result(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature }));
}

/** A directory of the test's own, removed after it. */
function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-pass-")));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The joining device: a sandbox, its passphrase file, its env. */
function joiner(t: TestContext) {
  const sb = new Sandbox(t);
  const passFile = join(tempDir(t), "pass");
  writeFileSync(passFile, `${PASS}\n`, { mode: 0o600 });
  return { sb, passFile, env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" } };
}

describe("batolin device join --lan (4.13, 5.11)", () => {
  // Fails if the command does not make the confirm key, join with a committed check code, take
  // the approval given on a member's device for --account's account, write cloud.json pinned to
  // the hub's certificate and wait until its local process is connected.
  it("approved on a member's device: cloud.json written, connected", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const j = joiner(t);
    const local = inProcessWithStore(t, j.sb, (store) => ({
      ...localParts(j.sb.paths, store, () => {}),
      snapshots: new ProcessSnapshots({
        read: async () => `${process.pid} 1 ${process.geteuid?.() ?? 0} x`,
      }),
      envReader: async () => null,
    }));
    await local.start(identity(j.sb.home));
    const port = new URL(r.origin).port;
    const approvals: Promise<unknown>[] = [];
    const done = await cli(
      [
        "device",
        "join",
        "--lan",
        `127.0.0.1:${port}`,
        "--account",
        "lan:julian",
        "--name",
        "laptop",
        "--passphrase-file",
        j.passFile,
        "--timeout",
        "20",
        "--json",
      ],
      j.env,
      (line) => {
        const f = JSON.parse(line) as Record<string, unknown>;
        if (f["state"] === "pending") approvals.push(approve(r, admin, f["user_code"] as string));
      },
    );
    assert.equal(done.code, EXIT.ok, done.stderr + done.stdout);
    const [pending, connected] = done.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(pending.state, "pending");
    assert.equal(pending.verification_uri, null);
    assert.match(pending.check_code, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    assert.equal(connected.state, "connected");
    assert.deepEqual(await Promise.all(approvals), [{ state: "confirmed" }]);
    const state = readCloudFile(j.sb.home);
    assert.ok(state.kind === "present");
    assert.equal(state.file.mode, "lan");
    assert.equal(state.file.fingerprint, r.fingerprint);
    assert.ok(existsSync(join(j.sb.home, CONFIRM_KEY_FILE)));
  });

  // Fails if the command line takes what 4.13 makes a usage error: a LAN hub's options without
  // --lan, no address, --pair or --rejoin (not in this version), --account malformed, or no
  // --account out of a terminal.
  it("usage errors (exit 2)", async (t) => {
    const j = joiner(t);
    for (const args of [
      ["device", "join", "https://cloud.example", "--account", "lan:julian"],
      ["device", "join", "https://cloud.example", "--rejoin"],
      ["device", "join", "--lan", "--account", "lan:julian"],
      ["device", "join", "--lan", "127.0.0.1", "--pair", "x", "--account", "lan:julian"],
      ["device", "join", "--lan", "127.0.0.1", "--rejoin", "--account", "lan:julian"],
      ["device", "join", "--lan", "127.0.0.1", "--account", "julian"],
      ["device", "join", "--lan", "127.0.0.1", "--passphrase-file", j.passFile],
      ["device", "join", "--lan", "https://127.0.0.1", "--account", "lan:julian"],
    ]) {
      const r = await cli(args, j.env);
      assert.equal(r.code, EXIT.usage, `${args.join(" ")}: ${r.stderr}`);
    }
    assert.ok(!existsSync(join(j.sb.home, CONFIRM_KEY_FILE)), "no confirm key made");
  });

  // Fails if a confirm key made for a join that ends before it is approved is left behind, or a
  // confirm key that was there already is taken without its passphrase, or removed.
  it("the confirm key: made and taken away again; one there unlocked, never removed", async (t) => {
    const j = joiner(t);
    // Nothing listens there: the join ends before any approval.
    const nowhere = ["device", "join", "--lan", "127.0.0.1:9", "--account", "lan:julian"];
    const made = await cli([...nowhere, "--passphrase-file", j.passFile], j.env);
    assert.equal(made.code, EXIT.error, made.stderr);
    assert.ok(!existsSync(join(j.sb.home, CONFIRM_KEY_FILE)), "the one made here is gone");
    createConfirmKey(j.sb.home, PASS);
    const wrong = join(tempDir(t), "wrong");
    writeFileSync(wrong, "not the passphrase at all\n", { mode: 0o600 });
    const refused = await cli([...nowhere, "--passphrase-file", wrong], j.env);
    assert.equal(refused.code, EXIT.error);
    assert.match(refused.stderr, /nothing sent/);
    const kept = await cli([...nowhere, "--passphrase-file", j.passFile], j.env);
    assert.equal(kept.code, EXIT.error, "unreachable");
    assert.ok(existsSync(join(j.sb.home, CONFIRM_KEY_FILE)), "the one there is kept");
  });
});
