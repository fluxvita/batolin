import assert from "node:assert/strict";
import { createHash, randomBytes, verify } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { type CommandContext, EXIT, UsageError } from "../src/cli/command.ts";
import { confirm } from "../src/cli/commands/confirm.ts";
import { confirmPage, confirmSummary, isKnownKind } from "../src/cli/confirm-page.ts";
import { decideWith, tellPending } from "../src/cli/confirming.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { visible } from "../src/cli/picker.ts";
import { DoneByAnother } from "../src/cli/proposal-wait.ts";
import { confirmWords, whyFailed } from "../src/cli/words/confirm.ts";
import { type Client, RequestError } from "../src/client.ts";
import { certificateFingerprint, writeCloudFile } from "../src/cloud/cloud-file.ts";
import { createConfirmKey, publicKeyOf } from "../src/confirm-key.ts";
import { deviceKey } from "../src/device-key.ts";
import { addLanDevice, initNetwork } from "../src/hub/lan/accounts.ts";
import { confirmationPreimage } from "../src/hub/lan/confirm-preimage.ts";
import { initHub } from "../src/hub/lan/hub-data.ts";
import { openLanStores, startLanHub } from "../src/hub/lan/start.ts";
import { canonicalize } from "../src/hub/proposals/jcs.ts";
import { PROPOSAL_KINDS } from "../src/hub/proposals/proposals.ts";
import { defaultRulesText } from "../src/local/line-files.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { connect, identity, inProcessWithStore, LAN_PIN, Sandbox } from "./helpers.ts";
import { FakeDevice } from "./hub/fake-device.ts";

// `batolin confirm` (4.13, 5.11 "人在场") against a LAN hub started in this process and this
// device's local process linked to it: the proposal shown, the passphrase from a file, the key
// unlocked and the hub's challenge signed on the command line's side, forwarded by cloud.control.

/** 16 bytes, 22 base64url characters (the preimage takes nothing else). */
const NETWORK = Buffer.alloc(16, 0x2c).toString("base64url");
const PASS = "correct horse battery staple";

function tempDir(t: TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function until(f: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return f();
}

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

/**
 * This device, the administrator's with its confirm key under PASS, linked to a LAN hub; the
 * administrator's other device `spare`, which a proposal revokes.
 */
async function rig(t: TestContext) {
  const sb = new Sandbox(t);
  const key = deviceKey(sb.home);
  const confirmJwk = createConfirmKey(sb.home, PASS);
  const spare = await FakeDevice.create();
  const dir = tempDir(t, "bl-hub-");
  const loopback = {
    address: null,
    explicit: false,
    interface: null,
    network: null,
    gateway: null,
  };
  const hub = initHub(dir, { networkId: NETWORK, port: 0, listen: loopback });
  const stores = openLanStores(dir);
  const { user } = initNetwork(stores.control, {
    admin: "joseph",
    device: { id: key.thumbprint, name: "box", confirmKey: confirmJwk },
  });
  addLanDevice(stores.control, { id: spare.id, user, name: "spare" });
  stores.relay.close();
  stores.control.close();
  const running = await startLanHub(dir, { log: () => {} });
  t.after(() => running.close());
  writeCloudFile(sb.home, {
    origin: `https://127.0.0.1:${running.port}`,
    device_id: key.thumbprint,
    device_name: "box",
    mode: "lan",
    certificate: hub.der.toString("base64url"),
    fingerprint: certificateFingerprint(hub.der),
    network_id: NETWORK,
    epoch: 1,
  });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    // This process, not a session's: an operator (4.2).
    snapshots: new ProcessSnapshots({
      read: async () => `${process.pid} 1 ${process.geteuid?.() ?? 0} x`,
    }),
    envReader: async () => null,
  }));
  await local.start(identity(sb.home));
  const cloud = local.cloud;
  assert.ok(cloud !== null);
  assert.ok(await until(() => cloud.status().state === "connected", 15_000));
  const client = await connect(sb.home);
  t.after(() => client.close());
  /** The administrator's proposal to revoke `spare`, submitted from this device: its id. */
  const propose = async () =>
    (
      (await client.request("cloud.propose", {
        kind: "device.revoke",
        params: { device: spare.id },
      })) as { proposal_id: string }
    ).proposal_id;
  const state = async (id: string) =>
    ((await client.request("cloud.proposal", { proposal_id: id })) as { state: string }).state;
  const passFile = join(tempDir(t, "bl-pass-"), "pass");
  writeFileSync(passFile, `${PASS}\n`, { mode: 0o600 });
  const env = { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" };
  return { sb, propose, state, passFile, env, spare };
}

describe("batolin confirm (4.13, 5.11)", () => {
  // Fails if the command does not show the proposal, sign the hub's challenge over the content
  // it showed (the hub checks it), or report what came of it; or if --reject is not a rejection.
  it("confirmed, and rejected with --reject", async (t) => {
    const r = await rig(t);
    const id = await r.propose();
    const done = await cli(["confirm", "--passphrase-file", r.passFile, "--json", "--", id], r.env);
    assert.equal(done.code, EXIT.ok, done.stderr);
    assert.deepEqual(JSON.parse(done.stdout), { proposal_id: id, state: "confirmed" });
    assert.match(done.stderr, /revoke a device.*\n {2}device name:\n {2}│ "spare"/);
    assert.equal(await r.state(id), "confirmed");
    // Another one, rejected (the spare device is gone: a second revoke of it would fail, so the
    // proposal is made before the first is confirmed in a fresh rig).
  });

  it("--reject: rejected", async (t) => {
    const r = await rig(t);
    const id = await r.propose();
    const done = await cli(
      ["confirm", "--reject", "--passphrase-file", r.passFile, "--json", "--", id],
      r.env,
    );
    assert.equal(done.code, EXIT.ok, done.stderr);
    assert.deepEqual(JSON.parse(done.stdout), { proposal_id: id, state: "rejected" });
    assert.equal(await r.state(id), "rejected");
  });

  // Fails if one made void because another did the same is reported as a failure, or as confirmed;
  // before its page, or once the passphrase was typed (#1021).
  it("the same done by another: said so, and no failure", async (t) => {
    const r = await rig(t);
    const [one, two, three] = [await r.propose(), await r.propose(), await r.propose()];
    const confirm = (id: string, ...more: string[]) =>
      atTerminal(
        ["confirm", "--passphrase-file", r.passFile, ...more, "--", id],
        r.env,
        undefined,
        "en",
      );
    assert.equal((await confirm(one)).code, EXIT.ok);
    const said = await confirm(two);
    assert.deepEqual(
      [said.code, said.stdout, said.stderr],
      [EXIT.ok, "", "batolin: this was done already, by another proposal\n"],
    );
    const json = await confirm(three, "--json");
    assert.deepEqual(
      [json.code, JSON.parse(json.stdout)],
      [EXIT.ok, { state: "cancelled", reason: "superseded", proposal_id: three }],
    );
  });

  // Fails if one overtaken while the passphrase was typed is told as refused; or if a refusal for
  // any other reason passes for done.
  it("overtaken while the passphrase is typed", async (t) => {
    const { home } = new Sandbox(t);
    createConfirmKey(home, PASS);
    const id = "P".repeat(22);
    let of: object = { kind: "collaborator.remove", params: {} };
    /** The line this computer takes part in. */
    let here = "";
    const decided = (now: object, answer?: object) =>
      decideWith(
        {
          ...{ dir: home, networkId: NETWORK },
          control: Object.assign(
            async (op: string) => {
              if (op === "proposal.show") return { ...now };
              if (op === "proposal.challenge" && answer === undefined)
                throw new RequestError({ code: "not_allowed", message: "may not decide now" });
              return op === "proposal.challenge" ? { nonce: "A".repeat(43) } : { ...answer };
            },
            { takesPart: async (line: string) => line === here },
          ),
        },
        ...([id, { proposal_id: id, ...of }, "confirm", PASS, "en"] as const),
      );
    const done = { state: "cancelled", reason: "superseded" };
    await assert.rejects(decided(done), DoneByAnother);
    await assert.rejects(decided(done, { state: "not_pending" }), DoneByAnother);
    await assert.rejects(decided({ state: "pending" }), { code: "not_allowed" });
    assert.deepEqual(await decided({ state: "expired" }, { state: "not_pending" }), {
      state: "not_pending",
    });
    // What was asked for here was not given: no "done", and not the end of a success.
    for (const [kind, said] of [
      ["invite.create", /^lan:bob was invited by another proposal meanwhile, and this one was not/],
      ["user.add", /the code was shown there\. For a new one: batolin hub user add bob$/],
      ["user.reset", /the code was shown there\. For a new one: batolin hub user reset bob$/],
      ["invite.accept", /^the invitation was accepted on another computer of yours; .*add team$/],
    ] as const) {
      const params = kind === "invite.create" ? { bind: "lan:bob" } : { name: "bob", line: "team" };
      of = { kind, params };
      await assert.rejects(decided(done), (err: RequestError) => {
        assert.deepEqual([err.code, err.details["reason"]], ["cancelled", "superseded"], kind);
        assert.match(err.message, said);
        return true;
      });
    }
    // On the line already, this computer has what was asked for.
    here = "team";
    of = { kind: "invite.accept", params: { line: "team" } };
    await assert.rejects(decided(done), DoneByAnother);
    of = { kind: "invite.open", params: {} };
    await assert.rejects(decided({ state: "cancelled", reason: "collaborator_gone" }), {
      code: "cancelled",
      message: "they are on that line no more; nothing was changed",
    });
  });

  // Fails if why it could not be done is told by the hub's code alone, in either language, or
  // --json does not have the code.
  it("why it failed: in words", () => {
    assert.equal(
      confirmWords("en")("failed", { id: "x", reason: whyFailed("invite_invalid", "en") }),
      "proposal x: failed (the invitation does not hold any more: it was used or taken back, or its time is over); nothing was changed",
    );
    assert.equal(whyFailed("lines_changed", "zh"), "期间有别的改动：请重新执行那条命令");
    assert.equal(whyFailed("a_later_code", "en"), "a_later_code");
    assert.equal(whyFailed("toString", "en"), "toString");
  });

  // Fails if a wrong passphrase sends anything (the proposal is decided), or a session, or a
  // command line not in a terminal without an id, gets further than refusing.
  it("a wrong passphrase sends nothing; no session; no id out of a terminal", async (t) => {
    const r = await rig(t);
    const id = await r.propose();
    const wrong = join(tempDir(t, "bl-wrong-"), "pass");
    writeFileSync(wrong, "not the passphrase\n", { mode: 0o600 });
    const bad = await cli(["confirm", "--passphrase-file", wrong, "--", id], r.env);
    assert.equal(bad.code, EXIT.error);
    assert.match(bad.stderr, /nothing sent/);
    assert.equal(await r.state(id), "pending");
    const session = await cli(["confirm", "--passphrase-file", r.passFile, "--", id], {
      ...r.env,
      CLAUDE_CODE_SESSION_ID: "s",
    });
    assert.equal(session.code, EXIT.error);
    assert.match(session.stderr, /not_allowed/);
    assert.equal(await r.state(id), "pending");
    const noId = await cli(["confirm", "--passphrase-file", r.passFile], r.env);
    assert.equal(noId.code, EXIT.usage);
    assert.ok(noId.stderr.includes(id), noId.stderr);
  });
});

/** As cli, for a person at a terminal that is Chinese. */
async function atTerminal(
  argv: string[],
  env: NodeJS.ProcessEnv,
  stdin: Readable = Readable.from([]),
  language = "zh",
) {
  const text = { out: "", err: "" };
  const stream = (to: "out" | "err") => {
    const s = Object.assign(new PassThrough(), { isTTY: true });
    s.on("data", (d: Buffer) => {
      text[to] += d.toString();
    });
    return s;
  };
  const io = {
    stdin,
    stdout: stream("out"),
    stderr: stream("err"),
    inHostSession: async () => false,
  };
  const code = await main(
    argv,
    { env: { ...env, BATOLIN_LANG: language, NO_COLOR: "1" }, ...io },
    COMMANDS,
  );
  return { code, stdout: text.out, stderr: text.err };
}
const HAN = /\p{Script=Han}/u;

describe("batolin confirm at a Chinese terminal (0054)", () => {
  // Fails if part of what the command says there is English, or what it signs is not the same.
  it("the page, the line said again and the result are Chinese; it is confirmed all the same", async (t) => {
    const r = await rig(t);
    const id = await r.propose();
    const done = await atTerminal(["confirm", "--passphrase-file", r.passFile, "--", id], r.env);
    assert.equal(done.code, EXIT.ok, done.stderr);
    assert.ok(done.stderr.includes(`编号 ${id}（device.revoke）\n`), done.stderr);
    assert.match(done.stderr, / {2}撤不回，吊销一台电脑：\n {2}电脑的名字：\n {2}│ "spare"\n/);
    assert.ok(done.stderr.includes(`要确认的是：去掉电脑 "spare"，它再也连不上\n`), done.stderr);
    assert.equal(done.stdout, `提案 ${id}：confirmed（已确认）\n`);
    for (const l of done.stderr.split("\n").filter((x) => x.trim() !== "" && !x.includes("│"))) {
      assert.match(l, HAN, l);
    }
    assert.equal(await r.state(id), "confirmed");
  });

  // Fails if a refusal is not told in Chinese, its code left out, or a wrong passphrase sends
  // anything; or if --json is anything but English.
  it("refusals: Chinese, with their codes; --json English", async (t) => {
    const r = await rig(t);
    const id = await r.propose();
    const wrong = join(tempDir(t, "bl-wrong-"), "pass");
    writeFileSync(wrong, "not the passphrase\n", { mode: 0o600 });
    const args = ["confirm", "--reject", "--passphrase-file", wrong];
    const bad = await atTerminal([...args, "--", id], r.env);
    assert.equal(bad.code, EXIT.error);
    assert.match(
      bad.stderr,
      /batolin: 口令不对，或者确认密钥的文件被改过。要的是这台电脑的 batolin 口令，不是登录密码。什么都没有发出去\n错误码：bad_request\n$/,
    );
    assert.equal(await r.state(id), "pending");
    const json = await atTerminal([...args, "--json", "--", id], r.env);
    assert.doesNotMatch(json.stdout + json.stderr, HAN);
    const two = await atTerminal(["confirm", "a", "b"], r.env);
    assert.equal(two.code, EXIT.usage);
    assert.match(two.stderr, /^batolin: 用法不对：最多给一个提案编号\n用法：batolin confirm \[/);
  });

  // Fails if what every command may say (batolin disabled, not reached, no terminal to ask in) is
  // English there, or Chinese for a command that has none.
  it("what every command may say", async (t) => {
    // Joined to a hub, and disabled: nothing is started.
    const { home } = new Sandbox(t);
    createConfirmKey(home, PASS);
    writeCloudFile(home, {
      origin: "https://127.0.0.1:7443",
      device_id: deviceKey(home).thumbprint,
      device_name: "box",
      ...LAN_PIN,
    });
    const env = { BATOLIN_HOME: home, PATH: "/usr/bin:/bin" };
    writeFileSync(join(home, "disabled"), "", { mode: 0o600 });
    const off = await atTerminal(["confirm", "A".repeat(22)], env);
    assert.equal(off.code, EXIT.unreachable, off.stderr);
    assert.equal(
      off.stderr,
      "batolin: batolin 停用着（执行过 batolin uninstall）。重新启用：batolin start\n错误码：unreachable\n",
    );
    const r = await rig(t);
    const id = await r.propose();
    const listed = await atTerminal(["confirm"], r.env);
    assert.equal(listed.code, EXIT.usage);
    assert.match(
      listed.stderr,
      /^batolin: 用法不对：不在终端里：写明提案编号（batolin confirm -- <proposal_id>）。在等的有：\n/,
    );
    assert.ok(listed.stderr.includes(`${id}  device.revoke  `), listed.stderr);
    const open = join(tempDir(t, "bl-open-"), "home");
    mkdirSync(open, { mode: 0o755 });
    chmodSync(open, 0o755);
    const [said, english] = [
      await atTerminal(["confirm", id], { ...env, BATOLIN_HOME: open }),
      await atTerminal(["log"], { ...env, BATOLIN_HOME: open }),
    ];
    assert.equal(said.code, EXIT.unreachable, said.stderr);
    assert.match(
      said.stderr,
      /^batolin: 数据目录用不了：the data directory .* has mode 0755.*\n错误码：unreachable$/m,
    );
    assert.match(english.stderr, /^batolin: unreachable: the data directory /);
  });

  // Fails if a command not said in Chinese yet is so in part: the page it shares with confirm, the
  // question for the passphrase, its usage errors (0054, 4).
  it("a command that is English still is English throughout", async (t) => {
    const r = await rig(t);
    const args = ["device", "rejoin", "box", "--passphrase-file"];
    const usage = await atTerminal(["device", "rejoin"], r.env);
    assert.equal(usage.code, EXIT.usage);
    const wrong = join(tempDir(t, "bl-wrong-"), "pass");
    writeFileSync(wrong, "not the passphrase\n", { mode: 0o600 });
    const bad = await atTerminal(
      [...args, wrong],
      r.env,
      Object.assign(Readable.from(["y\n"]), { isTTY: true }),
    );
    assert.match(bad.stderr, /mark a device of lan:joseph to join again/);
    assert.match(bad.stderr, /batolin passphrase of this computer/);
    for (const x of [usage, bad]) assert.doesNotMatch(x.stdout + x.stderr, HAN);
  });
});

describe("batolin confirm without a LAN hub", () => {
  // Fails if the command goes further on a device that has not joined a LAN hub.
  it("not joined: not_found", async (t) => {
    const sb = new Sandbox(t);
    const r = await cli(["confirm", "A".repeat(22)], {
      BATOLIN_HOME: sb.home,
      PATH: "/usr/bin:/bin",
    });
    assert.equal(r.code, EXIT.error);
    assert.match(r.stderr, /not_found: this device has not joined a LAN hub/);
  });
});

describe("batolin confirm on a public deployment", () => {
  // Fails if the command goes further on a device joined to a public deployment, where
  // proposals are confirmed on the web page with a passkey.
  it("joined to a public cloud: not_found", async (t) => {
    const sb = new Sandbox(t);
    const key = deviceKey(sb.home);
    writeCloudFile(sb.home, {
      origin: "https://cloud.example",
      device_id: key.thumbprint,
      device_name: "box",
      mode: "cloud",
    });
    createConfirmKey(sb.home, PASS);
    const r = await cli(["confirm", "A".repeat(22)], {
      BATOLIN_HOME: sb.home,
      PATH: "/usr/bin:/bin",
    });
    assert.equal(r.code, EXIT.error);
    assert.match(r.stderr, /not_found: this device has not joined a LAN hub/);
  });
});

describe("the confirm page (5.10's contents, 5.11)", () => {
  // Fails if text the initiator gave can put control characters on the terminal, or a
  // line.rules proposal's privilege-raising changes are not listed before the rest.
  it("control characters shown as ?; line.rules' raising changes first", () => {
    const page = confirmPage(
      {
        proposal_id: "p",
        kind: "device.revoke",
        initiator: { user: "lan:joseph", device: "d", device_name: "evil\u001b[2Jbox" },
        created: 1_768_464_000,
        exp: 1_768_464_900,
        params: { device: "x", device_name: "lap\ntop" },
      },
      "en",
    ).join("\n");
    assert.ok(!page.includes("\u001b"), page);
    assert.match(page, /device name:\n {2}│ "lap\?top"/);
    assert.match(page, /asked for at 2026-01-1\d \d\d:\d\d, open until 2026-/);
    const rules = (o: Record<string, unknown>) => JSON.stringify({ v: 2, ...o });
    const lines = confirmPage(
      {
        proposal_id: "p",
        kind: "line.rules",
        initiator: { user: "lan:joseph", device: "d", device_name: "box" },
        created: 1_768_464_000,
        exp: 1_768_464_900,
        params: {
          line: "team",
          previous: rules({ star: false }),
          rules: rules({ star: true }),
          names_released: [],
        },
      },
      "en",
    );
    const raising = lines.indexOf("  MAY GIVE MORE THAN BEFORE:");
    assert.ok(raising > 0, lines.join("\n"));
    assert.match(lines[raising + 1] ?? "", /star/);
  });
});

/** The proposal's content as a hub would give it: keys out of order, text not ASCII. */
function contentOf(id: string): Record<string, unknown> {
  return {
    v: 1,
    origin: `lan:${NETWORK}`,
    proposal_id: id,
    kind: "device.revoke",
    params: { device_name: "ноутбук 笔记本", device: "D".repeat(43) },
    initiator: { user: "lan:joseph", device_name: "box", device: "E".repeat(43) },
    exp: 1_800_000_900,
    created: 1_800_000_000,
  };
}

/**
 * batolin confirm run against a fake hub behind cloud.control: `answer` answers each operation;
 * proposal.confirm and proposal.reject checked here as the hub checks the signature (over the
 * content's JCS hash, cloud.json's network id, the nonce given), else bad_credential.
 */
async function fake(
  t: TestContext,
  o: {
    answer?: (op: string, params: Record<string, unknown>, n: number) => unknown;
    content?: Record<string, unknown>;
    /** The content, made knowing this device's id. */
    contentFor?: (deviceId: string, id: string) => Record<string, unknown>;
    env?: NodeJS.ProcessEnv;
    passFile?: boolean;
    args?: string[];
    /** --reject. */
    reject?: boolean;
    /** A terminal's; none by default. */
    stdin?: Readable;
    stdout?: PassThrough;
  } = {},
) {
  const sb = new Sandbox(t);
  const key = deviceKey(sb.home);
  const jwk = createConfirmKey(sb.home, PASS);
  writeCloudFile(sb.home, {
    origin: "https://127.0.0.1:7443",
    device_id: key.thumbprint,
    device_name: "box",
    ...LAN_PIN,
    network_id: NETWORK,
  });
  const id = "P".repeat(22);
  const content = o.contentFor?.(key.thumbprint, id) ?? o.content ?? contentOf(id);
  const ops: string[] = [];
  const nonces: string[] = [];
  const client = {
    caller: { kind: "operator" },
    request: async (name: string, frame: Record<string, unknown>) => {
      assert.equal(name, "cloud.control");
      const op = frame["operation"] as string;
      const params = (frame["params"] ?? {}) as Record<string, unknown>;
      ops.push(op);
      const given = o.answer?.(op, params, ops.filter((x) => x === op).length);
      if (given !== undefined) {
        if (given instanceof Error) throw given;
        return given;
      }
      if (op === "proposal.show") {
        // A network id of the hub's own in the reply: never the one signed for.
        return {
          proposal_id: id,
          kind: "device.revoke",
          state: "pending",
          network_id: "A".repeat(22),
          content,
        };
      }
      if (op === "proposal.challenge") {
        const nonce = randomBytes(32).toString("base64url");
        nonces.push(nonce);
        return { nonce, expires_in: 300 };
      }
      const kind = op === "proposal.reject" ? "reject" : "confirm";
      const hash = createHash("sha256").update(canonicalize(content)).digest();
      const ok = verify(
        "sha256",
        confirmationPreimage(kind, NETWORK, hash, params["nonce"] as string),
        { key: publicKeyOf(jwk), dsaEncoding: "ieee-p1363" },
        Buffer.from(params["signature"] as string, "base64url"),
      );
      if (!ok) throw new RequestError({ code: "bad_credential", message: "the signature" });
      return { state: kind === "reject" ? "rejected" : "confirmed" };
    },
    close: () => {},
  } as unknown as Client;
  let connected = 0;
  const results: unknown[] = [];
  const err: string[] = [];
  const stderr = new PassThrough();
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const passFile = join(tempDir(t, "bl-pass-"), "pass");
  writeFileSync(passFile, `${PASS}\n`, { mode: 0o600 });
  const ctx = {
    env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin", ...o.env },
    stdin: o.stdin ?? Readable.from([]),
    stdout: o.stdout ?? new PassThrough(),
    stderr,
    signal: new AbortController().signal,
    language: async () => "en" as const,
    json: o.stdout === undefined,
    inHostSession: async () => false,
    connect: async () => {
      connected++;
      return client;
    },
    emit: (r: unknown) => results.push(r),
    readStdin: async () => "",
  } as unknown as CommandContext;
  const values: Record<string, unknown> = {
    ...(o.passFile === false ? {} : { "passphrase-file": passFile }),
    ...(o.reject === true ? { reject: true } : {}),
  };
  const run = () => confirm.run(ctx, { values: values as never, positionals: o.args ?? [id] });
  return { run, ops, nonces, results, err, connected: () => connected, id };
}

describe("the confirm page of a rejoin (5.11 移交中枢)", () => {
  const page = (onBehalf: boolean) =>
    confirmPage(
      {
        proposal_id: "p",
        kind: "device.approve",
        initiator: { user: "lan:joseph", device: null, device_name: null },
        created: 1_800_000_000,
        exp: 1_800_000_900,
        params: {
          device_name: "other",
          device: "d".repeat(43),
          authorized_at: 1_800_000_000,
          source: "192.0.2.7",
          confirm_key: "k".repeat(43),
          check_code: "ABCDE-FGHIJ",
          rejoin: true,
          account: "lan:maria",
          on_behalf: onBehalf,
        },
      },
      "en",
    ).join("\n");
  // Fails if a rejoin's approval does not say whose device it is, or says "on behalf of" when
  // the person approves their own account's device, or not when the administrator approves
  // another's.
  it("whose device; on behalf of it only when it is another account's", () => {
    assert.match(
      page(false),
      /a device of lan:maria joins again.*\n {2}the name it goes by:\n {2}│ "other"/,
    );
    assert.doesNotMatch(page(false), /ON BEHALF OF/);
    assert.match(page(true), /you approve it ON BEHALF OF lan:maria/);
  });
});

describe("batolin confirm against a hub that answers otherwise", () => {
  // Fails if the hash is not the content's JCS (keys in order, text as UTF-8), or the network id
  // signed for is not cloud.json's (the hub's reply names another).
  it("the content's JCS hash and cloud.json's network id", async (t) => {
    const f = await fake(t);
    assert.equal(await f.run(), EXIT.ok, f.err.join(""));
    assert.deepEqual(f.results, [{ proposal_id: f.id, state: "confirmed" }]);
  });

  // Fails if a hand-over of the hub to this device is confirmed here rather than by batolin hub
  // accept (5.11: confirmed here, the old hub freezes and no new one starts), or rejecting it is
  // refused, or a hand-over to another device (an administrator's first confirmation) is.
  it("a hand-over to this device: not confirmed here; rejected, or another's, as ever", async (t) => {
    const handover = (device: string, id: string) => ({
      ...contentOf(id),
      kind: "hub.handover",
      params: { device, device_name: "box" },
    });
    const mine = await fake(t, { contentFor: (me, id) => handover(me, id) });
    await assert.rejects(mine.run(), { code: "not_allowed", message: /batolin hub accept/ });
    assert.deepEqual(mine.ops, ["proposal.show"], "nothing signed");
    const rejected = await fake(t, { contentFor: (me, id) => handover(me, id), reject: true });
    const code = (run: () => Promise<number | undefined>) =>
      run().catch((e: { code?: string }) => `threw ${e.code}`);
    assert.equal(await code(rejected.run), EXIT.ok, rejected.err.join(""));
    assert.deepEqual(rejected.results, [{ proposal_id: rejected.id, state: "rejected" }]);
    const other = await fake(t, { contentFor: (_me, id) => handover("Z".repeat(43), id) });
    assert.equal(await code(other.run), EXIT.ok, other.err.join(""));
    assert.deepEqual(other.results, [{ proposal_id: other.id, state: "confirmed" }]);
  });

  // Fails if what this version cannot say is signed all the same, having said not to; if a
  // passphrase is asked for it; if the page does not show what there is of it; or if it cannot be
  // refused either.
  it("a kind it does not know: shown, not confirmed; rejected as ever", async (t) => {
    const paint = (id: string) => ({
      ...contentOf(id),
      kind: "line.paint",
      params: { colour: "blue" },
    });
    for (const passFile of [true, false]) {
      const f = await fake(t, { contentFor: (_me, id) => paint(id), passFile });
      const message = new RegExp(`nothing was signed.*line\\.paint.*Upgrade.*--reject ${f.id}`);
      await assert.rejects(f.run(), { code: "not_allowed", message });
      assert.deepEqual(f.ops, ["proposal.show"]);
      assert.match(f.err.join(""), /blue/);
      assert.doesNotMatch(f.err.join(""), /passphrase/);
    }
    const rejected = await fake(t, { contentFor: (_me, id) => paint(id), reject: true });
    assert.equal(await rejected.run(), EXIT.ok, rejected.err.join(""));
    assert.deepEqual(rejected.results, [{ proposal_id: rejected.id, state: "rejected" }]);
  });

  // Fails if a kind of the hub's is taken for one that cannot be said while there are words for it,
  // or the other way round.
  it("the kinds it knows are those it has words for", () => {
    for (const kind of [...PROPOSAL_KINDS, "line.paint", "constructor"]) {
      const content = { ...contentOf("P".repeat(22)), kind, params: {} };
      const said = !confirmSummary(content, "en").startsWith("Something this version");
      assert.equal(isKnownKind(content), said, kind);
    }
  });

  // Fails if the content of another proposal than the one asked for is signed.
  it("another proposal's content: nothing sent", async (t) => {
    const f = await fake(t, { content: contentOf("Q".repeat(22)) });
    await assert.rejects(f.run(), /another proposal's content/);
    assert.deepEqual(f.ops, ["proposal.show"], "no challenge asked");
  });

  // Fails if any error is retried, or bad_request more than once.
  it("a new challenge once on bad_request, never on another error", async (t) => {
    const once = await fake(t, {
      answer: (op, _p, n) =>
        op === "proposal.confirm" && n === 1
          ? new RequestError({ code: "bad_request", message: "the connection changed" })
          : undefined,
    });
    assert.equal(await once.run(), EXIT.ok);
    assert.equal(once.nonces.length, 2);
    const twice = await fake(t, {
      answer: (op) =>
        op === "proposal.confirm"
          ? new RequestError({ code: "bad_request", message: "the connection changed" })
          : undefined,
    });
    await assert.rejects(twice.run(), /connection changed/);
    assert.equal(twice.nonces.length, 2, "once more, no more");
    const other = await fake(t, {
      answer: (op) =>
        op === "proposal.confirm"
          ? new RequestError({ code: "not_allowed", message: "no" })
          : undefined,
    });
    await assert.rejects(other.run(), /no/);
    assert.equal(other.nonces.length, 1, "not retried");
  });

  // Fails if the passphrase is taken from an environment variable when not in a terminal and no
  // file is given.
  it("no passphrase from the environment", async (t) => {
    const f = await fake(t, {
      passFile: false,
      env: { BATOLIN_PASSPHRASE: PASS, BATOLIN_CONFIRM_PASSPHRASE: PASS, PASSPHRASE: PASS },
    });
    await assert.rejects(f.run(), UsageError);
    assert.ok(!f.ops.includes("proposal.challenge"));
  });

  // Fails if the command's own session check is gone: refused before it connects.
  it("a session: refused before connecting", async (t) => {
    const f = await fake(t, { env: { CLAUDE_CODE_SESSION_ID: "s" } });
    await assert.rejects(f.run(), /for operators/);
    assert.equal(f.connected(), 0);
  });

  // Fails if a listed proposal id goes to the terminal as it is.
  it("listed ids shown as data", async (t) => {
    const f = await fake(t, {
      args: [],
      answer: (op) =>
        op === "proposal.list"
          ? [{ proposal_id: "x\u001b[2Jy", kind: "k", created: 0, expires_at: 0 }]
          : undefined,
    });
    await assert.rejects(
      f.run(),
      (e: Error) => !e.message.includes("\u001b") && /x\?\[2Jy/.test(e.message),
    );
  });
});

describe("batolin confirm's list: what may be confirmed (5.11)", () => {
  const listed = [
    {
      proposal_id: "W".repeat(22),
      kind: "hub.handover",
      created: 0,
      expires_at: 0,
      may_confirm: false,
    },
    {
      proposal_id: "C".repeat(22),
      kind: "device.revoke",
      created: 0,
      expires_at: 0,
      may_confirm: true,
    },
  ];
  const offered = async (t: TestContext, reject: boolean) => {
    const f = await fake(t, {
      args: [],
      reject,
      answer: (op) => (op === "proposal.list" ? listed : undefined),
    });
    const e = (await f.run().catch((x: Error) => x)) as Error;
    assert.ok(e instanceof UsageError, String(e));
    return e.message;
  };
  // Fails if confirming offers a proposal the hub says this account may not confirm now (a
  // staged hand-over its administrator may only withdraw), or rejecting leaves it out.
  it("confirming: only may_confirm; rejecting: all", async (t) => {
    const confirming = await offered(t, false);
    assert.match(confirming, /C{22}/);
    assert.doesNotMatch(confirming, /W{22}/);
    const rejecting = await offered(t, true);
    assert.match(rejecting, /C{22}/);
    assert.match(rejecting, /W{22}/);
  });
});

describe("batolin confirm at a terminal, with no id (#1110)", () => {
  const A = "A".repeat(22);
  const B = "B".repeat(22);
  /** A new device to approve. */
  const N = "N".repeat(22);
  /** A computer of somebody else's that joins again. */
  const R = "R".repeat(22);
  const contents: Record<string, Record<string, unknown>> = {
    [A]: { ...contentOf(A), kind: "line.create", params: { name: "team", rules: "{}" } },
    [B]: contentOf(B),
    [R]: {
      ...{ ...contentOf(R), kind: "device.approve" },
      params: {
        ...{ device_name: "mini", device: "x", confirm_key: "k", check_code: "7KQ2M-9XTRB" },
        ...{ rejoin: true, account: "lan:bob", on_behalf: true },
      },
    },
    [N]: {
      ...{ ...contentOf(N), kind: "device.approve" },
      params: { device_name: "mini", device: "x", confirm_key: "k", check_code: "7KQ2M-9XTRB" },
    },
  };
  /** What is on the screen once `typed` was typed, each when its question is there. */
  const typing = async (
    t: TestContext,
    ids: string[],
    typed: [RegExp, string][],
    o: { reject?: boolean; gone?: string; slow?: string } = {},
  ) => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
    const output = Object.assign(new PassThrough(), { isTTY: true, columns: 100 });
    let screen = "";
    const left = [...typed];
    output.on("data", (d: Buffer) => {
      screen += d.toString();
      const next = left[0];
      if (next === undefined || !next[0].test(screen)) return;
      left.shift();
      setImmediate(() => input.write(next[1]));
    });
    const f = await fake(t, {
      args: [],
      passFile: false,
      ...(o.reject === true ? { reject: true } : {}),
      stdin: input,
      stdout: output,
      answer: (op, params) => {
        const of = { created: 0, expires_at: 0, may_confirm: true };
        if (op === "proposal.list") {
          return ids.map((id) => ({ proposal_id: id, kind: contents[id]?.["kind"], ...of }));
        }
        if (op !== "proposal.show") return undefined;
        const id = String(params["proposal_id"]);
        if (o.slow === id) return new Promise(() => {});
        return {
          proposal_id: id,
          state: o.gone === id ? "rejected" : "pending",
          content: contents[id],
        };
      },
    });
    // What is waited for and never asked is said, rather than waited for until the test's end.
    const waited = setTimeout(() => input.end(), 5_000);
    let late: NodeJS.Timeout | undefined;
    const over = new Promise<string>((done) => {
      late = setTimeout(() => done("still running after 10 s"), 10_000);
    });
    const code = await Promise.race([f.run(), over]).finally(() => {
      clearTimeout(waited);
      clearTimeout(late);
    });
    assert.deepEqual(left, [], screen);
    assert.equal(code, EXIT.ok);
    return { screen, said: f.err.join(""), ops: f.ops };
  };
  const PASSPHRASE = /Your batolin passphrase[\s\S]*: $/;

  // Fails if the only one is asked for among one, is not shown before the passphrase, or Enter
  // alone sends anything or does not say first that nothing has changed.
  it("one: its page at once; Enter alone: nothing has changed, and how to go on", async (t) => {
    const r = await typing(t, [A], [[PASSPHRASE, "\r"]]);
    assert.doesNotMatch(r.screen, /Which one/);
    assert.match(
      r.said,
      new RegExp(
        `^Put the line "team" on the hub\n[^]*\n  Id ${A} \\(line\\.create\\)\nTo confirm: Put the line "team" on the hub\n`,
      ),
    );
    assert.match(
      r.said,
      /\nNot confirmed: nothing has changed\. To confirm it, by [\d: -]+: batolin confirm\n$/,
    );
    assert.deepEqual(r.ops, ["proposal.list", "proposal.show"]);
    const no = await typing(t, [A], [[PASSPHRASE, "\r"]], { reject: true });
    assert.match(no.said, /\nTo drop: Put the line "team" on the hub\n/);
    assert.match(
      no.said,
      /\nLeft as it is: it still waits for you to confirm it \(open until [\d: -]+\)\n$/,
    );
  });

  // Fails if one of several cannot be told by what it does and where it was asked for, an id is
  // among them, or another is shown than the one picked.
  it("several: what each does and where it was asked for, without ids", async (t) => {
    const picking: [RegExp, string][] = [
      [/2 things wait for you to confirm\. Which one[\s\S]*Revoke/, "\u001b[B\r"],
      [PASSPHRASE, "\r"],
    ];
    const r = await typing(t, [A, B], picking);
    const menu = r.screen.slice(0, r.screen.indexOf("passphrase"));
    assert.match(menu, /Put the line "team" on the hub/);
    assert.match(menu, /Revoke the computer "/);
    assert.match(menu, /asked for on "/);
    assert.doesNotMatch(menu, /A{22}|B{22}|line\.create|device\.revoke/);
    assert.match(r.said, new RegExp(`\n  Id ${B} \\(device\\.revoke\\)\n`));
  });

  // Fails if a new device is approved by the passphrase alone: its check code not asked about, the
  // only thing that waits or not; or if Enter alone at the passphrase decides it.
  it("a new device: its check code is compared first, as device approve does", async (t) => {
    const WHOSE = /show 7KQ2M-9XTRB too, and whose is it\?[\s\S]*choose/;
    for (const [ids, before] of [
      [[N], []],
      [
        [A, N],
        [[/2 things wait for you[\s\S]*Make the computer "mini" one of yours/, "\u001b[B\r"]],
      ],
    ] as [string[], [RegExp, string][]][]) {
      const r = await typing(t, ids, [...before, [WHOSE, "m\r"], [PASSPHRASE, "\r"]]);
      assert.ok(
        stripVTControlCharacters(r.screen).includes(
          "○ The same, and it is mine\n│  ○ It is somebody else's\n│  ● It is not the same, or I am not adding a computer\n",
        ),
        r.screen,
      );
      assert.match(r.said, /\nTo confirm: Make the computer "mini" one of yours\n/);
      assert.ok(!r.ops.some((op) => /challenge|confirm|reject/.test(op)), r.ops.join());
      // Enter alone is the last; "it is mine" has to be chosen.
      for (const answer of ["\r", "n\r", "t\r"]) {
        const no = await typing(t, ids, [...before, [WHOSE, answer], [PASSPHRASE, "\r"]]);
        assert.match(no.said, /\nTo drop: Make the computer "mini" one of yours\n/);
        assert.equal(/hub user add/.test(no.said), answer === "t\r", answer);
        assert.match(
          no.said,
          answer === "t\r"
            ? /\nNot approved\. To let .*pairing code\nIts request ends by itself at [\d: -]+\n$/
            : /\nNot approved\. Its request ends by itself at [\d: -]+\n$/,
        );
        assert.ok(!no.ops.some((op) => /challenge|confirm|reject/.test(op)), no.ops.join());
      }
    }
  });

  // Fails if one that joins again, whoever's it is, is asked about as a new one: "mine" is not so of
  // a colleague's that the administrator approves, and it does not become theirs.
  it("one that joins again: at hand and the code the same, yes or no", async (t) => {
    const AGAIN =
      /Is that device at hand, and does it show the check code 7KQ2M-9XTRB\?[\s\S]*choose/;
    for (const [answer, said] of [
      ["y\r", /\nTo confirm: Let the computer "mini" of lan:bob join the hub again\n/],
      ["\r", /\nTo drop: Let the computer "mini" of lan:bob join the hub again\n/],
    ] as const) {
      const r = await typing(
        t,
        [R],
        [
          [AGAIN, answer],
          [PASSPHRASE, "\r"],
        ],
      );
      assert.match(r.said, said);
      assert.doesNotMatch(r.screen + r.said, /whose is it|one of yours|hub user add/);
    }
  });

  // Fails if a script with the passphrase in a file approves a device nobody compared.
  it("a new device, not in a terminal: refused, nothing sent", async (t) => {
    const f = await fake(t, { contentFor: (_me, id) => ({ ...contents[N], proposal_id: id }) });
    const e = (await f.run().catch((x: Error) => x)) as Error;
    assert.ok(e instanceof UsageError, String(e));
    assert.match(e.message, /comparing its check code, which a person does/);
    assert.deepEqual(f.ops, ["proposal.show"]);
  });

  // Fails if a hub that does not answer for one keeps the list from being shown, or every one of
  // many is asked for.
  it("a slow one by its kind; no more than 20 asked for", async (t) => {
    const Q = /things wait for you to confirm\. Which one[\s\S]*choose/;
    const slow = await typing(
      t,
      [A, B],
      [
        [Q, "\u001b[B\r"],
        [PASSPHRASE, "\r"],
      ],
      { slow: A },
    );
    assert.match(slow.screen, /line\.create/);
    const many = [...Array<string>(20).fill(B), A];
    const r = await typing(t, many, [
      [Q, "\r"],
      [PASSPHRASE, "\r"],
    ]);
    assert.match(r.screen, /21 things wait/);
    // Those of the list, and the one picked.
    assert.equal(r.ops.filter((op) => op === "proposal.show").length, 21);
  });

  // Fails if one decided while the list was made takes the others with it.
  it("one of them decided meanwhile: by its kind, the others as they are", async (t) => {
    const picking: [RegExp, string][] = [
      [/2 things wait for you to confirm\. Which one[\s\S]*Revoke/, "\u001b[B\r"],
      [PASSPHRASE, "\r"],
    ];
    const r = await typing(t, [A, B], picking, { gone: A });
    assert.match(r.screen, /line\.create/);
    assert.match(r.said, new RegExp(`\n  Id ${B} \\(device\\.revoke\\)\n`));
  });
});

describe("the confirm page's devices and users (5.10)", () => {
  // Fails if a device bound by rules is shown without its name and check code, a revoked one
  // unmarked, or a user without their name; or line.create does not say what its rules give.
  it("devices by name and check code, users by name; line.create's grants", () => {
    const dev = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
    const rules = (o: Record<string, unknown>) => JSON.stringify({ version: 2, ...o });
    const page = confirmPage(
      {
        proposal_id: "p",
        kind: "line.rules",
        initiator: { user: "lan:joseph", device: "d", device_name: "box" },
        created: 1_800_000_000,
        exp: 1_800_000_900,
        params: {
          line: "team",
          previous: rules({}),
          rules: rules({
            devices: [{ device: dev, match: [{ exact: "boss" }] }],
            grants: [{ user: "lan:maria", give: ["star"] }],
          }),
          devices_shown: [{ device: dev, name: "maria-laptop", revoked: true }],
          users_shown: [{ user: "lan:maria", name: "Maria" }],
          names_released: [],
        },
      },
      "en",
    ).join("\n");
    assert.match(page, /"maria-laptop" \(check code 000G4-0R40M\) \(REVOKED\)/, page);
    const created = confirmPage(
      {
        proposal_id: "p",
        kind: "line.create",
        initiator: { user: "lan:joseph", device: "d", device_name: "box" },
        created: 1_800_000_000,
        exp: 1_800_000_900,
        params: {
          name: "team",
          rules: rules({ devices: [{ device: dev, match: [{ prefix: "ops-" }] }] }),
          devices_shown: [{ device: dev, name: "maria-laptop", revoked: false }],
        },
      },
      "en",
    ).join("\n");
    assert.match(
      created,
      /only "maria-laptop" \(check code 000G4-0R40M\) can register names starting ops-/,
      created,
    );
    assert.match(
      confirmSummary(
        {
          proposal_id: "p",
          kind: "line.rules",
          params: { previous: rules({ star: false }), rules: rules({ star: true }) },
        },
        "en",
      ),
      /1 change that MAY GIVE MORE/,
    );
  });

  // Fails if the default rules are shown whole, or any others, however near, are said to be them.
  it("line.create: the default rules in a line, any others whole", () => {
    const page = (text: string) =>
      confirmPage(
        {
          proposal_id: "p",
          kind: "line.create",
          initiator: { user: "lan:joseph", device: "d", device_name: "box" },
          created: 1_800_000_000,
          exp: 1_800_000_900,
          params: { name: "team", rules: text },
        },
        "en",
      );
    for (const text of [defaultRulesText(), '{ "version": 1 }']) {
      const said = page(text);
      assert.match(said.at(-2) ?? "", /create line "team" with the default rules/);
      assert.equal(said.length, 6, said.join("\n"));
    }
    const doc = JSON.parse(defaultRulesText()) as { limits: Record<string, unknown> };
    const [limit] = Object.keys(doc.limits) as [string];
    const others = [
      { ...doc, sources: { gh: { publish: ["t.>"] } } },
      { ...doc, limits: { ...doc.limits, [limit]: 1 } },
      { ...doc, $commen: "x" },
    ];
    for (const other of others) {
      const said = page(JSON.stringify(other)).join("\n");
      assert.doesNotMatch(said, /with the default rules/);
      assert.match(said, /its rules:/);
    }
  });

  // Fails if a proposal asked about right here is first said to be confirmed elsewhere and waited
  // for; if one confirmed elsewhere is not; or if --json lacks the pending event in either case.
  it("pending: where it is confirmed is said only when that is not here", () => {
    const said = (json: boolean, url: string | null, here: { ask: unknown; file?: string }) => {
      const out: unknown[] = [];
      const ctx = { json, emit: (r: { state: string }) => out.push(r.state) };
      tellPending(
        ctx as unknown as CommandContext,
        { proposal_id: "p", confirm_url: url } as never,
        { ask: here.ask, passphraseFile: here.file },
        () => "To …, confirm at:",
      );
      return out.length;
    };
    const ask = () => {};
    assert.equal(said(false, null, { ask }), 0, "asked here");
    assert.equal(said(false, null, { ask: null, file: "/f" }), 0, "confirmed here, by a file");
    assert.equal(said(false, null, { ask: null }), 1, "nobody to ask here");
    assert.equal(said(false, "https://cloud.example.test/c", { ask }), 1, "on a page");
    assert.equal(said(true, null, { ask }), 1, "--json always");
  });

  // Fails if a line or paragraph separator, or a Hangul filler, reaches the terminal.
  it("separators and fillers shown as ?", () => {
    assert.equal(visible("a\u2028b\u2029c\u3164d\u115Fe\u1160f\uFFA0g"), "a?b?c?d?e?f?g");
  });
});

describe("batolin confirm: a first confirmation of two (5.11 confirm_by)", () => {
  // Fails if a hand-over confirmed first is reported as a failure, or without who confirms next,
  // on which device and how (batolin hub accept).
  it("pending, the target device named, batolin hub accept", async (t) => {
    const id = "P".repeat(22);
    const f = await fake(t, {
      content: {
        ...contentOf(id),
        kind: "hub.handover",
        params: { device: "s".repeat(43), device_name: "other", user: "lan:maria" },
      },
      answer: (op) =>
        op === "proposal.confirm"
          ? { state: "pending", confirm_by: { account: "lan:maria", device_name: "other" } }
          : undefined,
    });
    assert.equal(await f.run(), EXIT.ok);
    assert.deepEqual(f.results, [{ proposal_id: id, state: "pending" }]);
    assert.match(
      f.err.join(""),
      /To be confirmed by lan:maria on the device "other", who runs: batolin hub accept/,
    );
  });
});

describe("batolin confirm: pending after a kind with one confirmation (5.11)", () => {
  // Fails if pending is taken for done whatever the kind: only a hub.handover has a second
  // confirmation; after any other it is an error.
  it("a revocation answered pending: an error", async (t) => {
    const f = await fake(t, {
      answer: (op) =>
        op === "proposal.confirm"
          ? { state: "pending", confirm_by: { account: "lan:maria", device_name: null } }
          : undefined,
    });
    assert.equal(await f.run(), EXIT.error);
    assert.deepEqual(f.results, [{ proposal_id: f.id, state: "pending" }]);
    assert.doesNotMatch(f.err.join(""), /lan:maria|hub accept/);
  });
});
