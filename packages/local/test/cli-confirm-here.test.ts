import assert from "node:assert/strict";
import { createHash, randomBytes, verify } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { proposeAndWait } from "../src/cli/cloud-lines.ts";
import { type Command, type CommandContext, EXIT } from "../src/cli/command.ts";
import { deviceResetKeyCommand } from "../src/cli/commands/device-reset-key.ts";
import { rulesPushCommand } from "../src/cli/commands/rules.ts";
import { askInTerminal, type Choice, confirmHere } from "../src/cli/confirming.ts";
import { main } from "../src/cli/main.ts";
import { LeftPending } from "../src/cli/proposal-wait.ts";
import type { Client } from "../src/client.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { createConfirmKey, publicKeyOf } from "../src/confirm-key.ts";
import { deviceKey } from "../src/device-key.ts";
import { confirmationPreimage } from "../src/hub/lan/confirm-preimage.ts";
import { canonicalize } from "../src/hub/proposals/jcs.ts";
import { LAN_PIN, Sandbox } from "./helpers.ts";

// 4.13 "局域网上交了就当场确认" (confirming.ts confirmHere), against a fake hub behind
// cloud.control that checks signatures as the hub does.

const NETWORK = Buffer.alloc(16, 0x5a).toString("base64url");
const PASS = "correct horse battery staple";
const ID = "Q".repeat(22);

function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-here-")));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** This device on a LAN hub; a fake hub listing `listed` and holding a proposal of `kind`. */
function fake(
  t: TestContext,
  o: {
    listed?: Record<string, unknown>[];
    kind?: string;
    /** The kind the command expects (line.rules by default). */
    expect?: string;
    contentId?: string;
    /** What proposal.confirm answers (a first confirmation of two: pending, confirm_by). */
    confirmed?: Record<string, unknown>;
    /** A person whose terminal is Chinese. */
    chinese?: boolean;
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
  const content = {
    v: 1,
    proposal_id: o.contentId ?? ID,
    kind: o.kind ?? "line.rules",
    params: { line: "team" },
    initiator: { user: "lan:joseph", device: "D".repeat(43), device_name: "box" },
    created: 1_800_000_000,
    exp: 1_800_000_900,
    origin: `lan:${NETWORK}`,
  };
  const ops: string[] = [];
  let connected = 0;
  /** How often the command asked how the proposal stands (waitForProposal). */
  let polls = 0;
  let decided: string | null = null;
  const client = {
    caller: { kind: "operator" },
    request: async (name: string, frame: Record<string, unknown>) => {
      if (name === "rules.push" || name === "cloud.propose") {
        return { proposal_id: ID, confirm_url: null };
      }
      if (name === "local.status") {
        return {
          cloud: {
            state: "connected",
            origin: "https://127.0.0.1:7443",
            device_id: key.thumbprint,
          },
        };
      }
      if (name === "cloud.proposal") {
        polls++;
        return { state: decided ?? "confirmed" };
      }
      const op = frame["operation"] as string;
      const params = (frame["params"] ?? {}) as Record<string, unknown>;
      ops.push(op);
      if (op === "proposal.list") return o.listed ?? [{ proposal_id: ID, may_confirm: true }];
      if (op === "proposal.show") return { proposal_id: ID, state: "pending", content };
      if (op === "proposal.challenge") {
        return { nonce: randomBytes(32).toString("base64url"), expires_in: 300 };
      }
      const kind = op === "proposal.reject" ? "reject" : "confirm";
      const hash = createHash("sha256").update(canonicalize(content)).digest();
      const ok = verify(
        "sha256",
        confirmationPreimage(kind, NETWORK, hash, params["nonce"] as string),
        { key: publicKeyOf(jwk), dsaEncoding: "ieee-p1363" },
        Buffer.from(params["signature"] as string, "base64url"),
      );
      assert.ok(ok, "signed as the hub checks");
      decided = kind === "reject" ? "rejected" : "confirmed";
      if (kind === "confirm" && o.confirmed !== undefined) return o.confirmed;
      return { state: decided };
    },
    close: () => {},
  } as unknown as Client;
  const err: string[] = [];
  const stderr = new PassThrough();
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const ctx = {
    language: async () => (o.chinese === true ? "zh" : "en"),
    env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" },
    stdin: Readable.from([]),
    stdout: new PassThrough(),
    stderr,
    signal: new AbortController().signal,
    json: true,
    inHostSession: async () => false,
    connect: async () => {
      connected++;
      return client;
    },
    emit: () => {},
    readStdin: async () => "",
  } as unknown as CommandContext;
  const passFile = join(tempDir(t), "pass");
  writeFileSync(passFile, `${PASS}\n`, { mode: 0o600 });
  const here = (
    h: {
      url?: string | null;
      by?: { account: string; device_name: string | null } | null;
      file?: boolean;
      ask?: ((q: string) => Promise<Choice>) | null;
      /** Typed in a terminal, no passphrase file given. */
      typed?: string | null;
    } = {},
  ) =>
    confirmHere(ctx, {
      language: o.chinese === true ? "zh" : "en",
      command: "batolin rules push",
      submitted: { proposal_id: ID, confirm_url: h.url ?? null, confirm_by: h.by ?? null },
      kind: o.expect ?? "line.rules",
      passphraseFile: h.file === false || h.typed !== undefined ? undefined : passFile,
      ask: h.typed === undefined ? (h.ask ?? null) : async () => assert.fail("asked besides"),
      ...(h.typed === undefined ? {} : { passphrase: async () => h.typed ?? null }),
    });
  const push = (values: Record<string, unknown>, ask?: () => Promise<Choice>) =>
    rulesPushCommand({ sleep: async () => {}, ...(ask === undefined ? {} : { ask }) }).run(ctx, {
      values: values as never,
      positionals: ["team"],
    });
  const resetKey = (ask: () => Promise<Choice>) =>
    deviceResetKeyCommand({ sleep: async () => {}, ask }).run(ctx, {
      values: { "passphrase-file": passFile } as never,
      positionals: [],
    });
  const propose = (ask: () => Promise<Choice>) =>
    proposeAndWait(
      ctx,
      client,
      {
        command: "batolin line share",
        kind: o.kind ?? "line.rules",
        params: { line: "team" },
        toConfirm: "To put team on the hub, confirm at:",
        language: "en",
        what: "putting team on the hub",
        unchanged: "team stays this device's own",
        values: { "passphrase-file": passFile },
      },
      { sleep: async () => {}, ask },
    );
  return {
    here,
    push,
    resetKey,
    propose,
    polls: () => polls,
    passFile,
    ops,
    err: () => err.join(""),
    connected: () => connected,
  };
}

describe("confirmed right here on a LAN hub (4.13)", () => {
  // Fails if a proposal this account may confirm is not confirmed here with the passphrase file,
  // or not as the hub checks (its content's JCS hash, the network id, the nonce).
  it("may_confirm: confirmed with the passphrase file", async (t) => {
    const f = fake(t);
    assert.equal(await f.here(), "confirmed");
    assert.deepEqual(f.ops, [
      "proposal.list",
      "proposal.show",
      "proposal.challenge",
      "proposal.confirm",
    ]);
  });

  // Fails if the person, who has just asked for this change, is asked whether they want it besides
  // their passphrase; if Enter alone or giving up signs anything, or does not say how to confirm it
  // later; or if a wrong passphrase leaves them without a word of the proposal that is there (0049).
  it("in a terminal: the passphrase is the confirmation, Enter alone is not now", async (t) => {
    const f = fake(t);
    assert.equal(await f.here({ typed: PASS }), "confirmed");
    assert.match(f.err(), /^Change the rules of the line "team"\n/, "its page first");
    for (const typed of ["", null]) {
      const n = fake(t);
      assert.equal(await n.here({ typed }), "leave");
      assert.ok(!n.ops.includes("proposal.challenge"), "nothing signed");
      assert.match(n.err(), /Left pending: confirm it later with: batolin confirm /);
      assert.match(n.err(), /or reject it with: batolin confirm --reject \S+\n$/);
    }
    const w = fake(t);
    await assert.rejects(w.here({ typed: "not the passphrase at all" }), {
      message: /not the batolin passphrase of this computer.*still pending: batolin confirm /,
    });
    assert.ok(!w.ops.includes("proposal.challenge"));
  });

  // Fails if, with a passphrase file, where nothing is typed, the person's choice in the terminal is
  // not followed: reject signs a rejection,
  // anything else (or an interruption) leaves it pending and signs nothing.
  it("in a terminal: confirm, reject, or leave it", async (t) => {
    const r = fake(t);
    assert.equal(await r.here({ ask: async () => "reject" }), "rejected");
    assert.equal(r.ops.at(-1), "proposal.reject");
    const l = fake(t);
    assert.equal(await l.here({ ask: async () => "leave" }), "leave");
    assert.ok(!l.ops.includes("proposal.challenge"));
    const i = fake(t);
    assert.equal(
      await i.here({
        ask: async () => {
          throw new Error("interrupted");
        },
      }),
      "leave",
    );
    assert.ok(!i.ops.includes("proposal.challenge"));
  });

  // Fails if a proposal listed but not may_confirm (one only to reject, a staged hand-over's to
  // its administrator), or not listed, is confirmed here.
  it("not may_confirm, or not listed: said who confirms, nothing signed", async (t) => {
    for (const listed of [
      [{ proposal_id: ID, may_confirm: false }],
      [{ proposal_id: ID }],
      [{ proposal_id: "R".repeat(22), may_confirm: true }],
      [],
    ]) {
      const f = fake(t, { listed });
      assert.equal(await f.here(), "not_ours", JSON.stringify(listed));
      assert.deepEqual(f.ops, ["proposal.list"]);
      assert.match(f.err(), new RegExp(`batolin confirm ${ID}`));
    }
  });

  // Fails if another proposal's content, or one of another kind, is signed.
  it("another proposal's content, or another kind: nothing signed", async (t) => {
    for (const o of [{ kind: "device.revoke" }, { contentId: "S".repeat(22) }]) {
      const f = fake(t, o);
      await assert.rejects(f.here(), /another proposal's content/);
      assert.ok(!f.ops.includes("proposal.challenge"), JSON.stringify(o));
    }
  });

  // Fails if a public deployment's proposal is acted on here (its page is the way), or one out of
  // a terminal with no passphrase file goes further than saying how to confirm it.
  it("a public deployment: nothing; no terminal, no file: only said", async (t) => {
    const p = fake(t);
    assert.equal(await p.here({ url: "https://c.example/confirm/x" }), "public");
    assert.equal(p.connected(), 0);
    const n = fake(t);
    assert.equal(await n.here({ file: false }), "left");
    assert.equal(n.connected(), 0);
    assert.match(n.err(), new RegExp(`batolin confirm ${ID}`));
  });
});

describe("rules push on a LAN hub (4.13)", () => {
  // Fails if rules push does not confirm right here with --passphrase-file, or confirms without
  // one out of a terminal instead of only saying how.
  it("--passphrase-file: confirmed here; without it: only said", async (t) => {
    const f = fake(t);
    await f.push({ "passphrase-file": f.passFile });
    assert.ok(f.ops.includes("proposal.confirm"), f.ops.join());
    const n = fake(t);
    await assert.rejects(n.push({}), LeftPending);
    assert.deepEqual(n.ops, []);
    assert.match(n.err(), new RegExp(`batolin confirm ${ID}`));
  });
});

describe("left pending by the person: not waited for (4.13)", () => {
  // Fails if leaving it pending does not say until when it can be confirmed and that nothing
  // changes until then (its expiry only when the hub lists one).
  it("said: how to confirm it later, until when, nothing changing", async (t) => {
    const expires = new Date(2026, 11, 14, 16, 5).getTime();
    const f = fake(t, { listed: [{ proposal_id: ID, may_confirm: true, expires_at: expires }] });
    assert.equal(await f.here({ ask: async () => "leave" }), "leave");
    assert.match(
      f.err(),
      new RegExp(
        `Left pending: confirm it later with: batolin confirm ${ID} \\(it expires at 16:05; ` +
          "nothing changes until it is confirmed\\)",
      ),
    );
    const g = fake(t);
    assert.equal(await g.here({ ask: async () => "leave" }), "leave");
    assert.match(g.err(), /\(nothing changes until it is confirmed\)/);
  });

  // Fails if, out of a terminal with no passphrase file (a session's command, most often), it is
  // not said at once who confirms it, on which device, and until about when; or it is waited for.
  it("no terminal, no passphrase file: who confirms it and until when, not waited for", async (t) => {
    const n = fake(t);
    const before = Date.now();
    await assert.rejects(n.push({}), (e: unknown) => {
      assert.ok(e instanceof LeftPending, String(e));
      return true;
    });
    assert.equal(n.polls(), 0, "not waited for");
    const at = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
    const ends = [at(before + 900_000), at(Date.now() + 900_000)];
    const said = n.err();
    assert.match(said, /submitted, not confirmed/);
    assert.match(
      said,
      new RegExp(
        `To be confirmed by the account that confirms it now, which runs: batolin confirm ${ID}`,
      ),
    );
    assert.ok(
      ends.some((e) =>
        said.includes(`(it expires at about ${e}; nothing changes until it is confirmed)`),
      ),
      said,
    );
    // Who, when the hub says.
    const by = fake(t);
    const where = { account: "lan:maria", device_name: "desk" };
    assert.equal(await by.here({ file: false, by: where }), "left");
    assert.match(
      by.err(),
      /To be confirmed by lan:maria on the device "desk", who runs: batolin confirm/,
    );
  });

  // Fails if rules push, a proposal of cloud-lines (line share, device lines) or device reset-key
  // goes on waiting for the proposal the person left pending: it ends (LeftPending), the
  // proposal never asked after, nothing signed.
  it("rules push, line share and the like, device reset-key: they end", async (t) => {
    const runs: [string, (f: ReturnType<typeof fake>) => Promise<unknown>][] = [
      ["rules push", (f) => f.push({ "passphrase-file": f.passFile }, async () => "leave")],
      ["line share", (f) => f.propose(async () => "leave")],
      ["device reset-key", (f) => f.resetKey(async () => "leave")],
    ];
    for (const [name, run] of runs) {
      const f = fake(t, name === "device reset-key" ? { kind: "device.revoke" } : {});
      await assert.rejects(run(f), (e: unknown) => {
        assert.ok(e instanceof LeftPending, `${name}: ${String(e)}`);
        assert.equal(e.proposalId, ID);
        return true;
      });
      assert.equal(f.polls(), 0, `${name}: not waited for`);
      assert.ok(!f.ops.includes("proposal.challenge"), `${name}: nothing signed`);
    }
  });

  // Fails if a command ending so is not exit 0, with {state: "pending", proposal_id, confirm_by}
  // for --json and what is left to do said otherwise.
  it("exit 0; --json: state pending", async () => {
    const left: Command = {
      name: "left",
      summary: "leaves a proposal pending",
      usage: "batolin left",
      run: async () => {
        throw new LeftPending(
          {
            proposal_id: ID,
            confirm_url: null,
            confirm_by: { account: "lan:maria", device_name: null },
          },
          "the old key stays in use: once it is confirmed, run this again",
        );
      },
    };
    const run = async (argv: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      stdout.on("data", (d: Buffer) => out.push(d.toString()));
      stderr.on("data", (d: Buffer) => err.push(d.toString()));
      const code = await main(
        argv,
        { env: { PATH: "/usr/bin:/bin" }, stdin: Readable.from([]), stdout, stderr },
        [left],
      );
      return { code, out: out.join(""), err: err.join("") };
    };
    const json = await run(["left", "--json"]);
    assert.equal(json.code, EXIT.ok);
    assert.deepEqual(JSON.parse(json.out), {
      state: "pending",
      proposal_id: ID,
      confirm_by: { account: "lan:maria", device_name: null },
    });
    const text = await run(["left"]);
    assert.equal(text.code, EXIT.ok);
    assert.match(text.err, /once it is confirmed, run this again/);
    assert.doesNotMatch(text.err, /internal|error/);
  });
});

describe("device reset-key on a LAN hub (4.13)", () => {
  // Fails if device reset-key does not take the revocation it submitted to the person right
  // here (rejected here: nothing changed, the key kept).
  it("the revocation decided here", async (t) => {
    const f = fake(t, { kind: "device.revoke" });
    await assert.rejects(
      f.resetKey(async () => "reject"),
      (e: { code?: string }) => e.code === "rejected",
    );
    assert.equal(f.ops.at(-1), "proposal.reject");
  });
});

describe("who confirms it, when this account does not (5.11 confirm_by)", () => {
  // Fails if the account and device the hub names are not said, with the command to run.
  it("the account, on any of its devices or on the one named", async (t) => {
    const listed = [{ proposal_id: ID, may_confirm: false }];
    const any = fake(t, { listed });
    await any.here({ by: { account: "lan:maria", device_name: null } });
    assert.match(any.err(), new RegExp(`lan:maria on one of its devices.*batolin confirm ${ID}`));
    const one = fake(t, { listed });
    await one.here({ by: { account: "lan:maria", device_name: "other" } });
    assert.match(one.err(), new RegExp(`lan:maria on the device "other".*batolin confirm ${ID}`));
  });
});

describe("confirmed here, another confirmation to come (5.11 confirm_by)", () => {
  // Fails if a first confirmation of two (a hub.handover's) is not said as such, with who
  // confirms next, on which device, and how (batolin hub accept).
  it("a hand-over: the target device, batolin hub accept", async (t) => {
    const f = fake(t, {
      kind: "hub.handover",
      expect: "hub.handover",
      confirmed: { state: "pending", confirm_by: { account: "lan:maria", device_name: "other" } },
    });
    assert.equal(await f.here(), "pending");
    assert.match(
      f.err(),
      /Confirmed here\. To be confirmed by lan:maria on the device "other", who runs: batolin hub accept/,
    );
    // A confirm_by that is not one: said without it.
    const g = fake(t, {
      kind: "hub.handover",
      expect: "hub.handover",
      confirmed: {
        state: "pending",
        confirm_by: { account: "lan:maria", device_name: "x\u001b[2J" },
      },
    });
    assert.equal(await g.here(), "pending");
    assert.doesNotMatch(g.err(), /lan:maria/);
    assert.ok(!g.err().includes("\u001b"));
    assert.match(g.err(), /Confirmed here\. To be confirmed by the account that confirms it now/);
  });
});

describe("confirmed here, answered pending for a kind with one confirmation (5.11)", () => {
  // Fails if pending is taken for done whatever the kind (only a hub.handover's is).
  it("line.rules answered pending: failed", async (t) => {
    const f = fake(t, {
      confirmed: { state: "pending", confirm_by: { account: "lan:maria", device_name: null } },
    });
    assert.equal(await f.here(), "failed");
    assert.doesNotMatch(f.err(), /lan:maria|hub accept/);
  });
});

describe("confirming on the spot at a Chinese terminal (0054)", () => {
  const HAN = /\p{Script=Han}/u;
  /** All that was written, each line of it Chinese but for names under their labels. */
  const chinese = (err: () => string): string => {
    const text = err();
    for (const l of text.split("\n").filter((x) => x.trim() !== "" && !x.includes("│")))
      if (!/^ {2,}[{\w]/.test(l)) assert.match(l, HAN, l);
    return text;
  };

  // Fails if the page or what follows is English there, or a proposal left, or a passphrase typed
  // wrong, is not told as still there with the command that goes on with it.
  it("confirmed; left; a wrong passphrase; another account's", async (t) => {
    const done = fake(t, { chinese: true });
    assert.equal(await done.here({ ask: async () => "confirm" }), "confirmed");
    assert.match(
      chinese(done.err),
      new RegExp(
        `^修改 line "team" 的规则\\n[^]*\\n  编号 ${ID}（line\\.rules）\\n要确认的是：修改 line "team" 的规则：`,
      ),
    );
    const listed = [{ proposal_id: ID, may_confirm: true, expires_at: 1_800_000_900_000 }];
    const until = fake(t, { chinese: true, listed });
    let question = "";
    const leave = async (q: string) => {
      question = q;
      return "leave" as const;
    };
    assert.equal(await until.here({ ask: leave }), "leave");
    assert.equal(question, "现在用这台电脑的确认密钥确认吗？");
    assert.match(
      chinese(until.err),
      new RegExp(
        `\\n先放着。\\d\\d:\\d\\d 之前可以确认：batolin confirm ${ID}；要拒绝：batolin confirm --reject ${ID}。确认之前什么都不变\\n$`,
      ),
    );
    const noTime = fake(t, { chinese: true });
    assert.equal(await noTime.here({ typed: "" }), "leave");
    assert.match(chinese(noTime.err), /\n先放着，以后可以确认：batolin confirm /);
    const wrong = fake(t, { chinese: true });
    await assert.rejects(wrong.here({ typed: "not the passphrase at all" }), (e: Error) => {
      assert.match(
        e.message,
        /^口令不对，.*什么都没有发出去。提案还在，可以再确认：batolin confirm /,
      );
      return true;
    });
    const theirs = fake(t, { chinese: true, listed: [] });
    const by = { account: "lan:bob", device_name: "mini" };
    assert.equal(await theirs.here({ ask: async () => "confirm", by }), "not_ours");
    assert.equal(
      chinese(theirs.err),
      `还要 lan:bob 在电脑 "mini" 上确认，执行：batolin confirm ${ID}\n在等……（确认之前什么都不变）\n`,
    );
  });

  // Fails if a proposal submitted where nobody can be asked is not said to be unconfirmed still, by
  // whom and until when it can be, and that nothing has changed: it would be taken for done.
  it("no terminal and no file: submitted, not confirmed", async (t) => {
    const r = fake(t, { chinese: true });
    const by = { account: "lan:alice", device_name: null };
    assert.equal(await r.here({ file: false, by }), "left");
    assert.match(
      r.err(),
      new RegExp(
        `^不在终端里，也没有给 --passphrase-file：已提交，还没有确认。还要 lan:alice 在自己的一台电脑上确认，执行：batolin confirm ${ID}（大约 \\d\\d:\\d\\d 过期；确认之前什么都不变）\\n$`,
      ),
    );
    assert.deepEqual(r.ops, []);
  });

  // Fails if the choices are not those read there, or anything but a choice made confirms.
  it("the choices, where they cannot be drawn", async () => {
    for (const [typed, want] of [
      ["y\n", "confirm"],
      ["r\n", "reject"],
      ["\n", "leave"],
      ["确认\n", "leave"],
    ] as const) {
      const [stdin, stderr] = [new PassThrough(), new PassThrough()];
      let drawn = "";
      stderr.on("data", (d: Buffer) => {
        drawn += d.toString();
      });
      const io = { env: {}, stdin, stdout: stderr, stderr, signal: new AbortController().signal };
      const answer = askInTerminal(io as unknown as CommandContext, "确认吗？", "zh");
      stdin.write(typed);
      assert.equal(await answer, want, JSON.stringify(typed));
      assert.equal(drawn, "确认吗？ y 确认，r 拒绝，其他：先放着 [y/r/N] ");
    }
  });
});
