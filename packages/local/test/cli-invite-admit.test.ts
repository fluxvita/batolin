import assert from "node:assert/strict";
import { verify } from "node:crypto";
import { PassThrough } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { type CommandContext, EXIT, UsageError } from "../src/cli/command.ts";
import { confirm } from "../src/cli/commands/confirm.ts";
import { inviteAdmit } from "../src/cli/commands/invite-admit.ts";
import { RequestError } from "../src/client.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { createConfirmKey, publicKeyOf } from "../src/confirm-key.ts";
import { deviceKey } from "../src/device-key.ts";
import { confirmationPreimage } from "../src/hub/lan/confirm-preimage.ts";
import { LAN_PIN, Sandbox } from "./helpers.ts";
import { hashOf } from "./hub/lan-rig.ts";

// `batolin invite admit` (5.11 "一段话加入", decision 0063) at a terminal, against a hub stood in for:
// what the person is asked, and that nothing is signed unless they said that the code is the same.

const PASS = "correct horse battery staple";
const DOWN = "\x1b[B";
const UP = "\x1b[A";
const CODE = "7QK2M-9XWPA";
const NONCE = Buffer.alloc(32, 7).toString("base64url");
const asking = (index: number, name: string, code: string) => ({
  ...{ index, device_name: `pc-${index}`, address: `192.0.2.${index}`, check_code: code },
  admission: { id: "i", name, line: "team" },
});

/** The command run; `keys`: what is pressed, each once what it answers is on the screen. */
async function run(
  t: TestContext,
  o: {
    joins?: object[];
    keys?: [string, string][];
    argv?: string[];
    as?: string;
    terminal?: boolean;
    outcome?: object;
    /** By `batolin confirm <id>` in place of `invite admit`. */
    byConfirm?: boolean;
    language?: "en" | "zh";
  },
) {
  const sb = new Sandbox(t);
  const jwk = createConfirmKey(sb.home, PASS);
  writeCloudFile(sb.home, {
    origin: "https://127.0.0.1:7443",
    device_id: deviceKey(sb.home).thumbprint,
    device_name: "box",
    ...LAN_PIN,
  });
  const ops: { op: string; params: Record<string, unknown> }[] = [];
  const contents: object[] = [];
  let claimed = 0;
  let open: object = { match: ["main-desk"], to: "bob-desk", wake: true };
  const idOf = (n: number) => String(n).repeat(22);
  const client = {
    caller: { kind: "operator" },
    request: async (name: string, frame: Record<string, unknown>) => {
      if (name === "status.get") {
        return ["api", "main-desk"].map((seat) => ({ line: "team", seat, instance: null }));
      }
      if (name === "collaborator.list") return { collaborators: [] };
      const [op, params] = [String(frame["operation"]), (frame["params"] ?? {}) as never];
      ops.push({ op, params });
      if (op === "join.list") return o.joins ?? [asking(1, "bob", CODE)];
      if (op === "join.claim") {
        open = (params as { open?: object }).open ?? open;
        return { proposal_id: idOf(++claimed) };
      }
      if (op === "proposal.show") {
        const proposal_id = (params as { proposal_id: string }).proposal_id;
        const content = {
          ...{ proposal_id, kind: "user.admit", exp: 1_900_000_000, created: 1_800_000_000 },
          initiator: { user: "lan:joseph" },
          params: {
            ...{ join: 1, invite: "i", name: "bob", line: "team", prefix: "bob-", open },
            ...{ device_name: "laptop", check_code: CODE, asked: {}, others: [] },
          },
        };
        contents.push(content);
        return { proposal_id, kind: "user.admit", state: "pending", content };
      }
      if (op === "proposal.challenge") return { nonce: NONCE };
      return o.outcome ?? { state: "confirmed" };
    },
    close: () => {},
  };
  const stdin = Object.assign(new PassThrough(), {
    isTTY: o.terminal !== false,
    setRawMode: () => stdin,
  }) as PassThrough & { isTTY: boolean; setRawMode: () => unknown };
  let screen = "";
  const keys = [...(o.keys ?? [])];
  let passphraseAsked = false;
  const press = () => {
    const next = keys[0];
    // Asked with nobody to answer it: the input ends, rather than wait for the time to be over.
    if (/passphrase[^\n]*: $/i.test(stripVTControlCharacters(screen))) {
      passphraseAsked = true;
      if (next?.[0] !== "assphrase") setImmediate(() => stdin.end());
    }
    if (next === undefined || !stripVTControlCharacters(screen).includes(next[0])) return;
    keys.shift();
    screen = "";
    setImmediate(() => stdin.write(next[1]));
  };
  let all = "";
  const output = () => {
    const s = Object.assign(new PassThrough(), {
      ...{ isTTY: o.terminal !== false, columns: 200, rows: 50 },
    });
    s.on("data", (d) => {
      screen += String(d);
      all += String(d);
      press();
    });
    return s;
  };
  const said: string[] = [];
  const ctx = {
    env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin", TERM: "xterm" },
    ...{ stdin, stdout: output(), stderr: output(), json: false },
    signal: AbortSignal.any([t.signal, AbortSignal.timeout(15_000)]),
    language: async () => o.language ?? "en",
    inHostSession: async () => false,
    connect: async () => client,
    emit: (_: unknown, words: () => string) => said.push(words()),
    readStdin: async () => "",
  } as unknown as CommandContext;
  const [command, positionals] =
    o.byConfirm === true ? [confirm, [idOf(9)]] : [inviteAdmit, o.argv ?? []];
  const code = await command.run(ctx, {
    values: (o.as === undefined ? {} : { as: o.as }) as never,
    positionals,
  });
  return {
    code,
    said,
    ops,
    jwk,
    contents,
    passphraseAsked,
    screen: stripVTControlCharacters(all),
    left: keys.length,
  };
}
const sent = (r: { ops: { op: string }[] }) => r.ops.map((x) => x.op);
const SIGNED = ["proposal.challenge", "proposal.confirm"];

describe("batolin invite admit (5.11, 0063)", () => {
  // Fails if saying that it is the same does not let them in, or it is signed with another key.
  it("the same, and it is them: signed with the passphrase", async (t) => {
    const r = await run(t, {
      keys: [
        [CODE, `${UP}\r`],
        ["assphrase", `${PASS}\r`],
      ],
    });
    assert.equal(r.code, EXIT.ok);
    assert.deepEqual(sent(r), ["join.list", "join.claim", "proposal.show", ...SIGNED]);
    assert.match(String(r.said), /^bob is in\. Their bob-desk and main-desk can write/);
    assert.match(r.screen, /Do not read yours out first/);
    const { signature } = (r.ops.at(-1) as (typeof r.ops)[0]).params as { signature: string };
    const signed = confirmationPreimage(
      "confirm",
      LAN_PIN.network_id,
      hashOf(r.contents.at(-1)),
      NONCE,
    );
    const key = { key: publicKeyOf(r.jwk), dsaEncoding: "ieee-p1363" } as const;
    assert.ok(verify("sha256", signed, key, Buffer.from(signature, "base64url")), "of this page");
  });

  // Fails if Enter alone, or giving up, is anything but the second answer; or that one sends
  // anything: whoever has not asked yet would clear somebody who waits.
  it("Enter alone, or given up: nothing is sent, and they wait", async (t) => {
    for (const key of ["\r", "\x03"]) {
      for (const byConfirm of [false, true]) {
        const r = await run(t, { byConfirm, keys: [[CODE, key]] });
        assert.equal(r.code, EXIT.ok, JSON.stringify(key));
        assert.equal(r.left, 0);
        assert.equal(r.passphraseAsked, false, `${JSON.stringify(key)}: no passphrase is asked`);
        assert.equal(sent(r).at(-1), "proposal.show");
        assert.match(r.screen, /Not let in\. If you have not asked yet, ask and run this again/);
      }
    }
  });

  // Fails if `batolin confirm` lets somebody in with a passphrase alone.
  it("by batolin confirm: the code is compared there too", async (t) => {
    const r = await run(t, {
      byConfirm: true,
      keys: [
        [CODE, `${UP}\r`],
        ["assphrase", `${PASS}\r`],
      ],
    });
    // Shown once by each: confirm, which sees what it is, and the comparison.
    assert.deepEqual(sent(r), ["proposal.show", "proposal.show", ...SIGNED]);
  });

  // Fails if what is changed is not claimed anew and shown again before it can be confirmed.
  it("changed: claimed anew with it, shown again, asked again", async (t) => {
    const r = await run(t, {
      keys: [
        [CODE, `${DOWN}\r`],
        ["main-desk", " \r"],
        ["wake", "\r"],
        [CODE, "\r"],
      ],
    });
    const again = r.ops.filter((x) => x.op === "join.claim")[1]?.params;
    const open = { match: ["api"], to: "bob-desk", wake: false };
    assert.deepEqual(again, { index: 1, name: "bob", open });
    assert.match(r.screen, /Their bob-desk and your api can write to each other without waking/);
    assert.ok(!sent(r).includes("proposal.confirm"));
  });

  // Fails if the other name is not what they are let in by, or one that is no account's is sent.
  it("--as: by another name", async (t) => {
    const r = await run(t, { as: "robert", keys: [[CODE, "\r"]] });
    const claimed = r.ops.find((x) => x.op === "join.claim")?.params;
    assert.deepEqual(claimed, { index: 1, name: "robert" });
    await assert.rejects(run(t, { as: "Not a name" }), UsageError);
  });

  // Fails if one of several is taken for the person, or another's name brings theirs.
  it("several asking: chosen by the person, each with its code", async (t) => {
    const joins = [asking(1, "bob", CODE), asking(2, "bob", "AAAAA-22222")];
    const r = await run(t, {
      joins: [...joins, asking(3, "cora", "BBBBB-33333"), { index: 4, device_name: "own" }],
      argv: ["bob"],
      keys: [
        ["AAAAA-22222", `${DOWN}\r`],
        [CODE, "\r"],
      ],
    });
    assert.deepEqual(r.ops.find((x) => x.op === "join.claim")?.params, { index: 2 });
    assert.ok(!r.screen.includes("BBBBB-33333"));
  });

  // Fails if not being let in is said as if it were over for them.
  it("not done: they wait still, and it is said why", async (t) => {
    const r = await run(t, {
      outcome: { state: "failed", reason: "rules_changed" },
      keys: [
        [CODE, `${UP}\r`],
        ["assphrase", `${PASS}\r`],
      ],
    });
    assert.equal(r.code, EXIT.error);
    assert.match(String(r.said), /^bob was not let in: .+\. They are still waiting, with the same/);
  });

  it("nobody asking, not a terminal, too many names: refused", async (t) => {
    const none = (e: unknown) => e instanceof RequestError && e.code === "not_found";
    await assert.rejects(run(t, { joins: [] }), none);
    await assert.rejects(run(t, { argv: ["cora"] }), none);
    await assert.rejects(run(t, { argv: ["a", "b"] }), UsageError);
    for (const byConfirm of [false, true]) {
      await assert.rejects(run(t, { terminal: false, byConfirm }), UsageError);
    }
  });
});
