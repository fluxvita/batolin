import assert from "node:assert/strict";
import type { KeyObject } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type CommandContext, EXIT } from "../src/cli/command.ts";
import { deviceJoinCommand, lanPendingText } from "../src/cli/commands/device-join.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { AdvisedError } from "../src/client.ts";
import { certificateFingerprint, readCloudFile, writeCloudFile } from "../src/cloud/cloud-file.ts";
import type { LanJoinError } from "../src/cloud/lan-join.ts";
import {
  CONFIRM_KEY_FILE,
  createConfirmKey,
  readConfirmKey,
  signConfirmation,
} from "../src/confirm-key.ts";
import { deviceKey } from "../src/device-key.ts";
import { makeCertificate } from "../src/hub/lan/certificate.ts";
import { secretHash, writeSecretCode } from "../src/hub/lan/secret-code.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { identity, inProcessWithStore, LAN_PIN, Sandbox } from "./helpers.ts";
import { type Channel, hashOf, NETWORK, result, rig } from "./hub/lan-rig.ts";

// `batolin device join --lan` (4.13, 5.11 "设备加入", #182): the confirm key prepared, the join
// with a committed check code, approved on a member's device, cloud.json written and the local
// process connected. The hub runs in this process in a temporary directory; the joining device
// is a sandbox with a temporary BATOLIN_HOME and its own local process.

const PASS = "correct horse battery staple";

/** The command, its standard output given to `onLine` line by line as it comes. */
async function cli(
  argv: string[],
  env: NodeJS.ProcessEnv,
  onLine?: (line: string) => void,
  signal?: AbortSignal,
  /** At a terminal of a person's that is Chinese. */
  chinese = false,
) {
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
  if (chinese) for (const x of [stdout, stderr]) Object.assign(x, { isTTY: true });
  const code = await main(
    argv,
    {
      ...{ env: chinese ? { ...env, BATOLIN_LANG: "zh", NO_COLOR: "1" } : env, stdout, stderr },
      stdin: Readable.from([]),
      ...(signal === undefined ? {} : { signal }),
      ...(chinese ? { inHostSession: async () => false } : {}),
    },
    COMMANDS,
  );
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
        "lan:joseph",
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
  // --lan, no address, --pair (not in this version), --rejoin with --account or --name (a rejoin
  // keeps both), --account malformed, or no --account out of a terminal.
  it("usage errors (exit 2)", async (t) => {
    const j = joiner(t);
    for (const args of [
      ["device", "join", "https://cloud.example", "--account", "lan:joseph"],
      ["device", "join", "https://cloud.example", "--rejoin"],
      ["device", "join", "--lan", "--account", "lan:joseph"],
      ["device", "join", "--lan", "127.0.0.1", "--pair", "x", "--account", "lan:joseph"],
      ["device", "join", "--lan", "127.0.0.1", "--rejoin", "--account", "lan:joseph"],
      ["device", "join", "--lan", "127.0.0.1", "--rejoin", "--name", "x"],
      ["device", "join", "--lan", "127.0.0.1", "--account", "joseph"],
      ["device", "join", "--lan", "127.0.0.1", "--passphrase-file", j.passFile],
      ["device", "join", "--lan", "https://127.0.0.1", "--account", "lan:joseph"],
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
    const nowhere = ["device", "join", "--lan", "127.0.0.1:9", "--account", "lan:joseph"];
    const made = await cli([...nowhere, "--passphrase-file", j.passFile], j.env);
    assert.equal(made.code, EXIT.error, made.stderr);
    assert.ok(!existsSync(join(j.sb.home, CONFIRM_KEY_FILE)), "the one made here is gone");
    createConfirmKey(j.sb.home, PASS);
    const wrong = join(tempDir(t), "wrong");
    writeFileSync(wrong, "not the passphrase at all\n", { mode: 0o600 });
    const refused = await cli([...nowhere, "--passphrase-file", wrong], j.env);
    assert.equal(refused.code, EXIT.error);
    assert.match(refused.stderr, /nothing sent/);
    // A way that works said: revoked from another device, then reset-key and join again here.
    assert.match(refused.stderr, /batolin device revoke .*batolin device reset-key/s);
    const kept = await cli([...nowhere, "--passphrase-file", j.passFile], j.env);
    assert.equal(kept.code, EXIT.error, "unreachable");
    assert.ok(existsSync(join(j.sb.home, CONFIRM_KEY_FILE)), "the one there is kept");
  });
});

describe("batolin device join --lan at a Chinese terminal (0054)", () => {
  const HAN = /\p{Script=Han}/u;

  // Fails if part of what it says is English there, or the codes and the command to run on the
  // other computer are not in it.
  it("waiting for the approval, then joined", async (t) => {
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
    const approvals: Promise<unknown>[] = [];
    const args = joinArgs(r, j.passFile).filter((a) => a !== "--json");
    const done = await cli(
      [...args, "--timeout", "20"],
      j.env,
      (line) => {
        const code = /^ {2}batolin device approve (\S+)$/.exec(line)?.[1];
        if (code !== undefined) approvals.push(approve(r, admin, code));
      },
      undefined,
      true,
    );
    assert.equal(done.code, EXIT.ok, done.stderr + done.stdout);
    assert.deepEqual(await Promise.all(approvals), [{ state: "confirmed" }]);
    assert.match(done.stdout, /\n核对码（到那边比对，不要在那边输入）：[0-9A-Z]{5}-[0-9A-Z]{5}\n/);
    assert.match(
      done.stdout,
      /\n已加入局域网中枢 https:\/\/127\.0\.0\.1:\d+，名字是 "laptop"（\S+），已连上\n$/,
    );
    const lines = done.stdout.split("\n").filter((l) => l !== "" && !l.startsWith("  batolin "));
    for (const l of lines) assert.match(l, HAN, l);
  });

  // Fails if a refusal is English there, its code left out, or a passphrase forgotten is told
  // without the commands that help.
  it("what is refused", async (t) => {
    const j = joiner(t);
    const said = async (...args: string[]) =>
      (await cli(["device", "join", ...args], j.env, undefined, undefined, true)).stderr;
    const lan = ["--lan", "127.0.0.1:9", "--account", "lan:alice", "--passphrase-file"];
    assert.match(await said(), /^batolin: 用法不对：写云端的地址\n用法：batolin device join /);
    assert.match(
      await said("--lan", "https://x"),
      /用法不对：中枢的地址写成 <address>\[:<port>\]\n/,
    );
    assert.match(
      await said("--lan", "127.0.0.1", "--name", "a\u200bb", "--account", "lan:x"),
      /用法不对：电脑的名字里有看不见的字符。用 --name 另起一个\n/,
    );
    assert.match(
      await said(...lan, j.passFile),
      /^batolin: 中枢没有接受这次加入：.*\n错误码：unreachable$/m,
    );
    createConfirmKey(j.sb.home, PASS);
    const wrong = join(tempDir(t), "wrong");
    writeFileSync(wrong, "not the passphrase at all\n", { mode: 0o600 });
    const forgotten = await said(...lan, wrong);
    assert.match(
      forgotten,
      /batolin: 口令不对，.*什么都没有发出去。忘了口令的话：.*\n错误码：bad_request\n/,
    );
    for (const c of [
      "device revoke <this device>",
      "device reset-key",
      "device confirm-key reset --local",
    ])
      assert.ok(forgotten.includes(`batolin ${c}`), c);
  });
});

/** The command's arguments for a join to the rig's hub. */
const joinArgs = (r: Awaited<ReturnType<typeof rig>>, passFile: string, account = "lan:joseph") => [
  "device",
  "join",
  "--lan",
  `127.0.0.1:${new URL(r.origin).port}`,
  "--account",
  account,
  "--name",
  "laptop",
  "--passphrase-file",
  passFile,
  "--json",
];

const keyOf = (home: string) => readConfirmKey(home)?.public_jwk.x ?? null;

describe("batolin device join --lan: what stays and what goes (#187's review)", () => {
  // Fails if a session can join a public cloud (4.13: the device commands are operators').
  it("a session, to a public cloud: not_allowed", async (t) => {
    const j = joiner(t);
    const r = await cli(["device", "join", "https://cloud.example"], {
      ...j.env,
      CLAUDE_CODE_SESSION_ID: "s",
    });
    assert.equal(r.code, EXIT.error);
    assert.match(r.stderr, /not_allowed: .*for operators/);
    assert.equal(readCloudFile(j.sb.home).kind, "absent");
  });

  // Fails if a session can join a LAN hub (it would know the confirm key's passphrase).
  it("a session: not_allowed, nothing made", async (t) => {
    const j = joiner(t);
    const r = await cli(
      [
        "device",
        "join",
        "--lan",
        "127.0.0.1",
        "--account",
        "lan:joseph",
        "--passphrase-file",
        j.passFile,
      ],
      { ...j.env, CLAUDE_CODE_SESSION_ID: "s" },
    );
    assert.equal(r.code, EXIT.error);
    assert.match(r.stderr, /not_allowed: .*for operators/);
    assert.equal(keyOf(j.sb.home), null);
  });

  // Fails if a device joined already is asked a passphrase or given a key, or one joined to
  // another hub goes further than saying so.
  it("joined already: nothing asked; joined elsewhere: refused first", async (t) => {
    const r = await rig(t);
    const j = joiner(t);
    const key = deviceKey(j.sb.home);
    writeCloudFile(j.sb.home, {
      origin: r.origin,
      device_id: key.thumbprint,
      device_name: "laptop",
      ...LAN_PIN,
      network_id: NETWORK,
    });
    const port = new URL(r.origin).port;
    // No passphrase file: a passphrase asked out of a terminal would be a usage error.
    const already = await cli(
      ["device", "join", "--lan", `127.0.0.1:${port}`, "--account", "lan:joseph", "--timeout", "1"],
      j.env,
    );
    assert.notEqual(already.code, EXIT.usage, already.stderr);
    assert.match(already.stderr, /joined .* already/);
    assert.equal(keyOf(j.sb.home), null, "no key made");
    const elsewhere = await cli(
      ["device", "join", "--lan", "127.0.0.1:9", "--account", "lan:joseph"],
      j.env,
    );
    assert.equal(elsewhere.code, EXIT.error);
    assert.match(elsewhere.stderr, /not_allowed: this device is registered to/);
    // A member, no hub of its own: revoked there in the ordinary way, and what that means.
    assert.match(
      elsewhere.stderr,
      /\n {2}batolin device reset-key\n {2}batolin device join --lan 127/,
    );
    assert.match(elsewhere.stderr, /no longer synced/);
    assert.doesNotMatch(elsewhere.stderr, /hub stop|--force/);
  });

  // Fails if a device registered elsewhere comes in by a pairing code with the key it has there. Its
  // check code is 50 bits of that key, enough to tell whose computer it is only as long as nobody
  // knew the key before (decision 0053): one that is to bring its key along needs a longer code.
  it("a pairing code: never with a key registered elsewhere", async (t) => {
    const r = await rig(t);
    const j = joiner(t);
    const key = deviceKey(j.sb.home);
    writeCloudFile(j.sb.home, {
      origin: "https://127.0.0.1:9",
      device_id: key.thumbprint,
      device_name: "laptop",
      ...LAN_PIN,
      network_id: NETWORK,
    });
    const code = writeSecretCode({
      secret: Buffer.alloc(16, 7).toString("base64url"),
      fingerprint: r.fingerprint,
    });
    const port = new URL(r.origin).port;
    const pass = join(j.sb.home, "pass");
    writeFileSync(pass, "a passphrase of some length\n", { mode: 0o600 });
    const said = await cli(
      ["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", code, "--passphrase-file", pass],
      j.env,
    );
    assert.equal(said.code, EXIT.error);
    assert.match(said.stderr, /not_allowed: this device is registered to/);
    assert.match(said.stderr, /batolin device reset-key/, "which makes a new key");
    const known = r.reopen().prepare("SELECT 1 FROM devices WHERE id = ?").get(key.thumbprint);
    assert.equal(known, undefined);
  });

  /** A pairing code of the hub's that nobody has used, and what the hub has of it and of devices. */
  async function given(t: TestContext) {
    const r = await rig(t);
    const secret = Buffer.alloc(16, 7).toString("base64url");
    const db = r.reopen();
    db.prepare(
      `INSERT INTO lan_pair_codes (key_hash, user_id, created, expires, fingerprint)
       SELECT ?, id, 0, ?, ? FROM users LIMIT 1`,
    ).run(secretHash(secret), Date.now() + 600_000, r.fingerprint);
    const atHub = () => [
      db.prepare("SELECT count(*) AS n FROM devices").get()?.["n"],
      db.prepare("SELECT used FROM lan_pair_codes").get()?.["used"],
    ];
    const code = writeSecretCode({ secret, fingerprint: r.fingerprint });
    return { code, at: `127.0.0.1:${new URL(r.origin).port}`, atHub };
  }
  const WHO_READS = "Whoever runs this hub can read what goes through it: ";

  // Fails if a person who joins another's hub is asked for anything before being told what its owner
  // can read and do; or if Ctrl-C then leaves a key here, or anything at the hub.
  for (const [asked, first] of [
    ["the pairing code", /The pairing code \(what you paste is not shown\): $/],
    ["the passphrase", /passphrase[^\n]*: $/],
  ] as const) {
    it(`a pairing code: said who can read, before ${asked}; Ctrl-C leaves nothing`, async (t) => {
      const h = await given(t);
      const before = h.atHub();
      const { sb, env } = joiner(t);
      const was = readdirSync(sb.home);
      const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
      let shown = "";
      let stopped = false;
      const screen = () =>
        Object.assign(new PassThrough(), { isTTY: true }).on("data", (d: Buffer) => {
          shown += d.toString();
          if (stopped || !first.test(shown)) return;
          stopped = true;
          setImmediate(() => input.write("\x03"));
        });
      const code = await main(
        ["device", "join", "--lan", h.at, "--pair", asked === "the passphrase" ? h.code : "-"],
        {
          ...{ env: { ...env, NO_COLOR: "1" }, stdin: input, stdout: screen(), stderr: screen() },
          inHostSession: async () => false,
        },
        COMMANDS,
      );
      assert.ok(stopped, shown);
      if (asked === "the passphrase") assert.match(shown, /nothing [^\n]*sent/);
      else assert.notEqual(code, EXIT.ok);
      assert.ok(shown.startsWith(WHO_READS), shown);
      assert.equal(shown.split(WHO_READS).length, 2, "once");
      assert.deepEqual(readdirSync(sb.home), was, "nothing made here");
      assert.deepEqual(h.atHub(), before, "nor at the hub, and the code is unused");
    });
  }

  // Fails if it is left out where nobody is asked, gets into the result, or is said of one's own hub.
  it("a pairing code off a terminal, --json: said on standard error; without one, not", async (t) => {
    const h = await given(t);
    const j = joiner(t);
    const args = (...more: string[]) => ["device", "join", "--lan", h.at, "--json", ...more];
    const file = ["--passphrase-file", join(j.sb.home, "none")];
    const paired = await cli(args("--pair", h.code, ...file), j.env);
    assert.ok(paired.stderr.startsWith(WHO_READS), paired.stderr);
    assert.doesNotMatch(paired.stdout, /Whoever runs/);
    const own = await cli(args("--account", "lan:joseph", ...file), j.env);
    assert.doesNotMatch(own.stderr + own.stdout, /Whoever runs/);
  });

  // Fails if the steps to join elsewhere leave out the account where it must be said (--json, run
  // off a terminal next), do not say that it is to be filled in, or ask for it in a terminal,
  // where the command asks by itself; or if the one given is not kept.
  it("joined elsewhere: the account in the steps", async (t) => {
    const j = joiner(t);
    writeCloudFile(j.sb.home, {
      origin: "https://127.0.0.1:9",
      device_id: deviceKey(j.sb.home).thumbprint,
      device_name: "laptop",
      ...LAN_PIN,
      network_id: NETWORK,
    });
    const advice = async (json: boolean, account?: string) => {
      const ctx = {
        env: j.env,
        stdin: Object.assign(Readable.from([]), { isTTY: true }),
        stdout: Object.assign(new PassThrough(), { isTTY: true }),
        stderr: new PassThrough(),
        signal: new AbortController().signal,
        language: async () => "en",
        json,
        inHostSession: async () => false,
      } as unknown as CommandContext;
      const values = { lan: true, ...(account === undefined ? {} : { account }) };
      const e = await Promise.resolve(
        deviceJoinCommand().run(ctx, { values, positionals: ["127.0.0.1:8"] }),
      ).catch((x: unknown) => x);
      assert.ok(e instanceof AdvisedError, String(e));
      return e.advice;
    };
    const join_ = (lines: readonly string[]) => lines.find((l) => l.includes("device join"));
    const plain = await advice(false);
    assert.equal(join_(plain), "  batolin device join --lan 127.0.0.1:8");
    const json = await advice(true);
    assert.equal(join_(json), "  batolin device join --lan 127.0.0.1:8 --account lan:<name>");
    assert.ok(json.some((l) => l.startsWith("Fill in <name>")));
    const given = await advice(true, "lan:maria");
    assert.equal(join_(given), "  batolin device join --lan 127.0.0.1:8 --account lan:maria");
    assert.ok(![...plain, ...given].some((l) => l.includes("<name>")));
  });

  // Fails if a key made here is left when the join is interrupted before approval, or one
  // another join made meanwhile is taken away instead.
  it("interrupted before approval: the key made here goes, another one stays", async (t) => {
    const r = await rig(t);
    const j = joiner(t);
    const stop = new AbortController();
    const gone = await cli(joinArgs(r, j.passFile), j.env, () => stop.abort(), stop.signal);
    assert.notEqual(gone.code, EXIT.ok);
    assert.equal(keyOf(j.sb.home), null, "the one made here is gone");
    const again = new AbortController();
    let theirs: string | null = null;
    const kept = await cli(
      joinArgs(r, j.passFile),
      j.env,
      () => {
        // Another join replaced the key meanwhile: it is not this one's to take away.
        unlinkSync(join(j.sb.home, CONFIRM_KEY_FILE));
        createConfirmKey(j.sb.home, PASS);
        theirs = keyOf(j.sb.home);
        again.abort();
      },
      again.signal,
    );
    assert.notEqual(kept.code, EXIT.ok);
    assert.ok(theirs !== null);
    assert.equal(keyOf(j.sb.home), theirs, "the other join's key stays");
  });

  // Fails if the key made here is taken away once the device is approved (the hub has its public
  // half): approved into another account (withdrawn), or cloud.json not writable after.
  it("approved: the key made here stays, whatever fails after", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const j = joiner(t);
    const other = await cli(joinArgs(r, j.passFile, "lan:maria"), j.env, (line) => {
      const f = JSON.parse(line) as Record<string, unknown>;
      if (f["state"] === "pending") void approve(r, admin, f["user_code"] as string);
    });
    assert.equal(other.code, EXIT.error);
    // With --json the error is on standard output.
    assert.match(other.stdout + other.stderr, /withdrew itself/);
    assert.notEqual(keyOf(j.sb.home), null, "kept: registered on the hub");
    const k = joiner(t);
    const unwritable = await cli(joinArgs(r, k.passFile), k.env, (line) => {
      const f = JSON.parse(line) as Record<string, unknown>;
      if (f["state"] !== "pending") return;
      // cloud.json cannot be written once approved: a directory where it goes.
      mkdirSync(join(k.sb.home, "cloud.json"));
      void approve(r, admin, f["user_code"] as string);
    });
    assert.equal(unwritable.code, EXIT.error, unwritable.stderr);
    assert.notEqual(keyOf(k.sb.home), null, "kept: registered on the hub");
  });
});

describe("batolin device join --lan interrupted once approved (5.11)", () => {
  // Fails if Ctrl-C between the token and cloud.json leaves the device valid and unwritten (it
  // must withdraw), or takes away its confirm key (the hub has its public half).
  it("withdrawn; the key kept", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const j = joiner(t);
    const stop = new AbortController();
    const command = deviceJoinCommand({ onApproved: () => stop.abort() });
    const ctx = {
      env: j.env,
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: stop.signal,
      language: async () => "en",
      json: true,
      inHostSession: async () => false,
      connect: async () => {
        throw new Error("not reached");
      },
      emit: (f: Record<string, unknown>) => {
        if (f["state"] === "pending") void approve(r, admin, f["user_code"] as string);
      },
      readStdin: async () => "",
    } as unknown as CommandContext;
    const e = await command
      .run(ctx, {
        values: {
          lan: true,
          account: "lan:joseph",
          name: "laptop",
          "passphrase-file": j.passFile,
        } as never,
        positionals: [`127.0.0.1:${new URL(r.origin).port}`],
      })
      .catch((x: LanJoinError) => x);
    assert.ok(e instanceof Error, "refused");
    assert.equal((e as LanJoinError).registered, true);
    assert.equal((e as LanJoinError).withdrawn, true, (e as Error).message);
    assert.notEqual(keyOf(j.sb.home), null, "the key kept");
    assert.equal(readCloudFile(j.sb.home).kind, "absent");
    const db = r.reopen();
    const row = db.prepare("SELECT revoked_at FROM devices WHERE name = 'laptop'").get() as {
      revoked_at: string | null;
    };
    assert.notEqual(row.revoked_at, null, "withdrawn on the hub");
  });
});

describe("the pending text (4.13)", () => {
  // Fails if the hub's text reaches the terminal with its control characters.
  it("the user code and check code shown as data", () => {
    const text = lanPendingText(
      {
        user_code: "\u001b[2JEVIL",
        check_code: "\u2028X",
        verification_uri: null,
        verification_uri_complete: null,
        expires_in: 300,
      },
      "en",
    );
    assert.ok(!text.includes("\u001b") && !text.includes("\u2028"), text);
  });

  // Fails if the check code is not first, on a line that says it is compared and not typed; or if
  // the hub's own computer, which asks by itself while start waits there, is not named before the
  // command for when it does not.
  it("says which code is typed and which compared", () => {
    const text = lanPendingText(
      {
        user_code: "VQBC-WKMG",
        check_code: "V6PEC-1MKA2",
        verification_uri: null,
        verification_uri_complete: null,
        expires_in: 300,
      },
      "en",
    );
    // What a check code is first, then the code on a line of its own (0049).
    const [what, gap, check, look, command] = text.split("\n");
    assert.match(what ?? "", /^A check code proves that the two computers/);
    assert.equal(gap, "");
    assert.equal(check, "Check code (compare it there, do not type it): V6PEC-1MKA2");
    assert.match(look ?? "", /hub's computer.*asks about this device now\. If nothing asks there/);
    assert.equal(command, "  batolin device approve VQBC-WKMG");
  });
});

describe("batolin device join --lan --rejoin (5.11 移交中枢)", () => {
  /** A device joined to the rig's hub through the command line, its local process running. */
  async function joined(t: TestContext) {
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
    const first = await cli([...joinArgs(r, j.passFile), "--timeout", "20"], j.env, (line) => {
      const f = JSON.parse(line) as Record<string, unknown>;
      if (f["state"] === "pending") void approve(r, admin, f["user_code"] as string);
    });
    assert.equal(first.code, EXIT.ok, first.stderr);
    const state = readCloudFile(j.sb.home);
    assert.ok(state.kind === "present");
    return { r, admin, j, file: state.file };
  }

  /** The administrator marks device `id` for rejoining and confirms it. */
  async function mark(r: Awaited<ReturnType<typeof rig>>, admin: Channel, id: string) {
    const pid = result(await r.submit(admin, r.members.admin, "device.rejoin", { device: id }))[
      "proposal_id"
    ] as string;
    assert.deepEqual(result(await r.decide(admin, r.members.admin, pid)), { state: "confirmed" });
  }

  const rejoinArgs = (r: Awaited<ReturnType<typeof rig>>, passFile: string) => [
    "device",
    "join",
    "--lan",
    `127.0.0.1:${new URL(r.origin).port}`,
    "--rejoin",
    "--passphrase-file",
    passFile,
    "--timeout",
    "20",
    "--json",
  ];

  // Fails if a device marked for rejoining does not join again as itself: its id, name and
  // network kept, the hub's certificate and epoch written in place of what it had (a hub.moved it
  // could not follow left another pin and a higher epoch), no new device on the hub, connected.
  it("marked: joins again as itself, the hub's pin and epoch written", async (t) => {
    const { r, admin, j, file } = await joined(t);
    const other = makeCertificate("an-old-hub");
    writeCloudFile(j.sb.home, {
      ...file,
      certificate: other.der.toString("base64url"),
      fingerprint: certificateFingerprint(other.der),
      epoch: 7,
    });
    await mark(r, admin, file.device_id);
    const devices = () =>
      (r.reopen().prepare("SELECT count(*) AS n FROM devices").get() as { n: number }).n;
    const before = devices();
    const done = await cli(rejoinArgs(r, j.passFile), j.env, (line) => {
      const f = JSON.parse(line) as Record<string, unknown>;
      if (f["state"] === "pending") void approve(r, admin, f["user_code"] as string);
    });
    assert.equal(done.code, EXIT.ok, done.stderr + done.stdout);
    const after = readCloudFile(j.sb.home);
    assert.ok(after.kind === "present");
    assert.deepEqual(
      [after.file.device_id, after.file.device_name, after.file.network_id],
      [file.device_id, file.device_name, file.network_id],
    );
    assert.deepEqual([after.file.fingerprint, after.file.epoch], [r.fingerprint, 1]);
    assert.equal(devices(), before, "no new device");
  });

  // Fails if a rejoin interrupted once approved (Ctrl-C between the token and cloud.json)
  // withdraws the device: it was valid on the hub and must stay so, cloud.json as it was.
  it("interrupted once approved: not withdrawn, still valid, cloud.json as it was", async (t) => {
    const { r, admin, j, file } = await joined(t);
    await mark(r, admin, file.device_id);
    const stop = new AbortController();
    const command = deviceJoinCommand({ onApproved: () => stop.abort() });
    const ctx = {
      env: j.env,
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: stop.signal,
      language: async () => "en",
      json: true,
      inHostSession: async () => false,
      connect: async () => {
        throw new Error("not reached");
      },
      emit: (f: Record<string, unknown>) => {
        if (f["state"] === "pending") void approve(r, admin, f["user_code"] as string);
      },
      readStdin: async () => "",
    } as unknown as CommandContext;
    const e = await command
      .run(ctx, {
        values: { lan: true, rejoin: true, "passphrase-file": j.passFile } as never,
        positionals: [`127.0.0.1:${new URL(r.origin).port}`],
      })
      .catch((x: Error) => x);
    assert.ok(e instanceof Error, "refused");
    assert.match(e.message, /cloud.json is as it was/);
    const row = r
      .reopen()
      .prepare("SELECT revoked_at FROM devices WHERE id = ?")
      .get(file.device_id) as {
      revoked_at: string | null;
    };
    assert.equal(row.revoked_at, null, "still valid on the hub");
    const after = readCloudFile(j.sb.home);
    assert.deepEqual(after.kind === "present" ? after.file : null, file);
  });

  // Fails if a rejoin to a hub of another network goes on: refused before anything is shown or
  // approved, cloud.json as it was.
  it("another network: refused, cloud.json as it was", async (t) => {
    const { r, admin, j, file } = await joined(t);
    await mark(r, admin, file.device_id);
    const elsewhere = { ...file, network_id: Buffer.alloc(16, 9).toString("base64url") };
    writeCloudFile(j.sb.home, elsewhere);
    const lines: string[] = [];
    const done = await cli(rejoinArgs(r, j.passFile), j.env, (l) => lines.push(l));
    assert.equal(done.code, EXIT.error);
    assert.ok(!lines.some((l) => l.includes('"pending"')), "nothing to approve was shown");
    assert.match(done.stdout + done.stderr, /another network than the one this device joined/);
    const after = readCloudFile(j.sb.home);
    assert.deepEqual(after.kind === "present" ? after.file : null, elsewhere);
  });

  // Fails if batolin device rejoin does not mark a device of the account by its name (submitted
  // through cloud.propose, shown, confirmed with this device's confirm key), or, joseph being the
  // administrator, another account's device by its id, the page naming that account. (Anyone
  // else marking another account's device is refused on the hub: hub/lan-rejoin.test.ts.)
  it("batolin device rejoin: by name; the administrator, by id, for maria", async (t) => {
    const { r, j } = await joined(t);
    const marked = (id: string) =>
      r.reopen().prepare("SELECT 1 FROM lan_rejoins WHERE device = ?").get(id) !== undefined;
    const ok = await cli(
      ["device", "rejoin", "spare", "--passphrase-file", j.passFile, "--json"],
      j.env,
    );
    assert.equal(ok.code, EXIT.ok, ok.stderr + ok.stdout);
    const said = JSON.parse(ok.stdout.trim().split("\n").at(-1) as string) as Record<
      string,
      unknown
    >;
    assert.equal(said["state"], "marked");
    assert.equal(marked(r.members.spare.device.id), true);
    assert.match(ok.stderr, /mark a device of lan:joseph.*\n {2}device name:\n {2}│ "spare"/);
    const theirs = await cli(
      // --id=<id>: a device id is base64url and may start with "-" (as the usage writes it).
      ["device", "rejoin", `--id=${r.members.other.device.id}`, "--passphrase-file", j.passFile],
      j.env,
    );
    assert.equal(theirs.code, EXIT.ok, theirs.stderr);
    assert.match(theirs.stderr, /mark a device of lan:maria.*\n {2}device name:\n {2}│ "other"/);
    assert.equal(marked(r.members.other.device.id), true);
  });

  // Fails if batolin hub handover does not submit the hand-over to a device named among the
  // administrator's own, show what it is, and confirm it first here, leaving it for the target's
  // account (staged); or if the withdrawal it tells of (batolin confirm --reject) does not stop it.
  it("batolin hub handover: confirmed first here; then withdrawn with batolin confirm --reject", async (t) => {
    const { r, j } = await joined(t);
    const staged = () =>
      (
        r
          .reopen()
          .prepare("SELECT count(*) AS n FROM lan_handovers WHERE state = 'staged'")
          .get() as {
          n: number;
        }
      ).n;
    // An invitation of joining with one text, not used yet: it ends with this hub (0063).
    r.reopen()
      .prepare(
        `INSERT INTO lan_admissions
           (id, name, line, prefix, open, user_id, device, by_session, created, expires)
         VALUES ('i', 'bob', 'team', 'bob-', '[]', 'u', 'd', 0, ?, ?)`,
      )
      .run(Date.now(), Date.now() + 3600_000);
    const done = await cli(
      ["hub", "handover", "spare", "--passphrase-file", j.passFile, "--json"],
      j.env,
    );
    assert.equal(done.code, EXIT.ok, done.stderr + done.stdout);
    const said = JSON.parse(done.stdout.trim().split("\n").at(-1) as string) as Record<
      string,
      unknown
    >;
    assert.equal(said["state"], "awaiting_target");
    assert.match(
      done.stderr,
      /hand this LAN hub over to a device of lan:joseph.*\n {2}device name:\n {2}│ "spare"/,
    );
    assert.deepEqual(said["invitations_ending"], [{ name: "bob", line: "team" }]);
    const told = done.stderr.indexOf("have to be sent again: bob (team)");
    assert.ok(told >= 0 && told < done.stderr.indexOf("hand this LAN hub over"), done.stderr);
    assert.equal(staged(), 1);
    const id = said["proposal_id"] as string;
    const withdrawn = await cli(
      ["confirm", "--reject", "--passphrase-file", j.passFile, "--json", "--", id],
      j.env,
    );
    assert.equal(withdrawn.code, EXIT.ok, withdrawn.stderr + withdrawn.stdout);
    assert.match(withdrawn.stdout, /"rejected"/);
    assert.equal(staged(), 0);
  });

  // Fails if hub handover or device rejoin, off a terminal and without --passphrase-file, does
  // anything but submit and say how to confirm it (4.13): nothing confirmed, nothing asked.
  it("off a terminal, no --passphrase-file: submitted, batolin confirm <id> said", async (t) => {
    const { r, j } = await joined(t);
    const db = () => r.reopen();
    const count = (sql: string) => (db().prepare(sql).get() as { n: number }).n;
    const before = count("SELECT count(*) AS n FROM proposals WHERE state = 'pending'");
    for (const args of [
      ["hub", "handover", "spare"],
      ["device", "rejoin", "spare"],
    ]) {
      const done = await cli(args, j.env);
      assert.equal(done.code, EXIT.ok, `${args.join(" ")}: ${done.stderr}`);
      assert.match(
        done.stderr,
        /submitted, not confirmed\. To be confirmed by .*: batolin confirm /,
      );
    }
    assert.equal(count("SELECT count(*) AS n FROM proposals WHERE state = 'pending'"), before + 2);
    assert.equal(count("SELECT count(*) AS n FROM lan_handovers"), 0, "nothing confirmed");
    assert.equal(count("SELECT count(*) AS n FROM lan_rejoins"), 0, "nothing confirmed");
  });

  // Fails if a device that never joined a LAN hub, or has no confirm key, is taken to rejoin:
  // nothing sent, nothing made.
  it("nothing to rejoin: refused, nothing made", async (t) => {
    const j = joiner(t);
    const r = await cli(
      ["device", "join", "--lan", "127.0.0.1", "--rejoin", "--passphrase-file", j.passFile],
      j.env,
    );
    assert.equal(r.code, EXIT.error);
    assert.match(r.stderr, /nothing to rejoin/);
    assert.ok(!existsSync(join(j.sb.home, CONFIRM_KEY_FILE)));
  });

  // Fails if a joined device whose confirm key is gone is taken to rejoin (the hub checks the
  // key it has for it; a new one is a new join): refused before anything is sent, none made.
  it("its confirm key gone: refused, none made", async (t) => {
    const { r, j } = await joined(t);
    unlinkSync(join(j.sb.home, CONFIRM_KEY_FILE));
    const done = await cli(rejoinArgs(r, j.passFile), j.env);
    assert.equal(done.code, EXIT.error);
    assert.match(done.stdout + done.stderr, /no confirm key: it joins anew/);
    assert.ok(!existsSync(join(j.sb.home, CONFIRM_KEY_FILE)));
  });
});

describe("batolin device join --lan without an address (5.11 发现)", () => {
  /** deviceJoinCommand run with `deps`, its pending answer approved on the admin's device. */
  async function run(
    t: TestContext,
    deps: Parameters<typeof deviceJoinCommand>[0],
    approveWith?: { r: Awaited<ReturnType<typeof rig>>; admin: Channel },
  ) {
    const j = joiner(t);
    const err: string[] = [];
    const stderr = new PassThrough();
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const ctx = {
      env: j.env,
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr,
      signal: new AbortController().signal,
      language: async () => "en",
      json: true,
      inHostSession: async () => false,
      connect: async () => {
        throw new Error("no local process here");
      },
      emit: (f: Record<string, unknown>) => {
        if (f["state"] === "pending" && approveWith !== undefined) {
          void approve(approveWith.r, approveWith.admin, f["user_code"] as string);
        }
      },
      readStdin: async () => "",
    } as unknown as CommandContext;
    const result = await deviceJoinCommand(deps)
      .run(ctx, {
        values: {
          lan: true,
          account: "lan:joseph",
          name: "laptop",
          "passphrase-file": j.passFile,
          timeout: "0",
        } as never,
        positionals: [],
      })
      .catch((e: Error) => e);
    return { j, result, err: err.join("") };
  }

  // Fails if the hubs found are not offered by address and fingerprint's first 10, or the one
  // chosen is not the one joined (its check code compared, cloud.json pinned to it).
  it("found, listed, the one chosen joined", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const port = Number(new URL(r.origin).port);
    let offered: string[] = [];
    const { j, result } = await run(
      t,
      {
        discover: async () => [
          {
            address: "192.0.2.50",
            port: 7443,
            networkId: "A".repeat(22),
            fingerprint10: "x".repeat(10),
          },
          {
            address: "127.0.0.1",
            port,
            networkId: NETWORK,
            fingerprint10: r.fingerprint.slice(0, 10),
          },
        ],
        choose: async (_ctx, lines) => {
          offered = lines;
          return 1;
        },
      },
      { r, admin },
    );
    assert.deepEqual(offered.length, 2);
    assert.match(
      offered[1] as string,
      new RegExp(`127\\.0\\.0\\.1:${port}  certificate ${r.fingerprint.slice(0, 10)}`),
    );
    // Joined (cloud.json written); only waiting for a local process, which there is none of.
    const state = readCloudFile(j.sb.home);
    assert.ok(state.kind === "present", String(result));
    assert.equal(state.file.origin, `https://127.0.0.1:${port}`);
    assert.equal(state.file.fingerprint, r.fingerprint);
  });

  // Fails if nothing found goes on, or a choice not made sends anything.
  it("nothing found: not_found; nothing chosen: nothing sent", async (t) => {
    const none = await run(t, { discover: async () => [], choose: async () => 0 });
    assert.ok(none.result instanceof Error);
    assert.match((none.result as Error).message, /no LAN hub answered nearby/);
    const declined = await run(t, {
      discover: async () => [
        {
          address: "192.0.2.50",
          port: 7443,
          networkId: "A".repeat(22),
          fingerprint10: "x".repeat(10),
        },
      ],
      choose: async () => null,
    });
    assert.equal(declined.result, EXIT.ok);
    assert.match(declined.err, /nothing chosen, nothing sent/);
    assert.equal(readCloudFile(declined.j.sb.home).kind, "absent");
  });
});
