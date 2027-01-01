import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { yesNoIn } from "../src/cli/asking.ts";
import { type CommandContext, EXIT, UsageError } from "../src/cli/command.ts";
import {
  deviceApproveCommand,
  looksLikeCheckCode,
  userCodeOf,
} from "../src/cli/commands/device-approve.ts";
import { RequestError } from "../src/client.ts";
import { certificateFingerprint, writeCloudFile } from "../src/cloud/cloud-file.ts";
import { createConfirmKey } from "../src/confirm-key.ts";
import { deviceKey } from "../src/device-key.ts";
import { thumbprint } from "../src/hub/jws.ts";
import { initNetwork } from "../src/hub/lan/accounts.ts";
import { currentConfirmKey } from "../src/hub/lan/confirm-keys.ts";
import { initHub } from "../src/hub/lan/hub-data.ts";
import { joinCheckCode } from "../src/hub/lan/join-check-code.ts";
import { openLanStores, startLanHub } from "../src/hub/lan/start.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { connect, identity, inProcessWithStore, LAN_PIN, Sandbox } from "./helpers.ts";
import { FakeDevice } from "./hub/fake-device.ts";
import { postPinned } from "./hub/lan-rig.ts";

// `batolin device approve` (4.13, 5.11 "设备加入"): this device, the administrator's, approving a
// new device's join on a LAN hub started in this process, through its local process
// (cloud.control); the new device a fake one that commits and reveals as a device does.

const NETWORK = Buffer.alloc(16, 0x3c).toString("base64url");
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

async function rig(t: TestContext) {
  const sb = new Sandbox(t);
  const key = deviceKey(sb.home);
  const confirmJwk = createConfirmKey(sb.home, PASS);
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
  initNetwork(stores.control, {
    admin: "alice",
    device: { id: key.thumbprint, name: "box", confirmKey: confirmJwk },
  });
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
  const origin = `https://127.0.0.1:${running.port}`;
  /** A new device's join, committed and revealed: its id, user code and check code. */
  const join_ = async () => {
    const device = await FakeDevice.create();
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const j = publicKey.export({ format: "jwk" });
    const confirm = { kty: "EC", crv: "P-256", x: j.x as string, y: j.y as string };
    const nD = randomBytes(32);
    const post = async (path: string, form: Record<string, string>) => {
      const url = `${origin}${path}`;
      const r = await postPinned(running.port, hub.der, url, {
        dpop: await device.proof({ htm: "POST", htu: url }),
        body: new URLSearchParams(form).toString(),
      });
      return JSON.parse(r.body) as Record<string, unknown>;
    };
    const c = await post("/lan/join/commit", {
      device_jwk: JSON.stringify(device.jwk),
      confirm_jwk: JSON.stringify(confirm),
      device_name: "laptop",
      commit: createHash("sha256").update(nD).digest("base64url"),
      rejoin: "false",
    });
    const v = await post("/lan/join/reveal", {
      join_id: c["join_id"] as string,
      n_d: nD.toString("base64url"),
    });
    const expected = joinCheckCode({
      device: device.id,
      confirmKey: thumbprint(confirm),
      certificate: certificateFingerprint(hub.der),
      nD: nD.toString("base64url"),
      nH: c["n_h"] as string,
    });
    assert.equal(v["check_code"], expected);
    return { id: device.id, userCode: v["user_code"] as string, checkCode: expected };
  };
  const onHub = <T>(f: (db: ReturnType<typeof openLanStores>["control"]) => T): T => {
    const s = openLanStores(dir);
    try {
      return f(s.control);
    } finally {
      s.relay.close();
      s.control.close();
    }
  };
  /** The command, run as the command line runs it, `ask` answering for the person. */
  const run = async (
    args: string[],
    o: {
      ask?: (q: string) => boolean | "mine" | "theirs" | "no";
      values?: Record<string, unknown>;
      /** Chooses among the joins listed (their lines); recorded in `offered`. */
      choose?: (options: readonly string[]) => number | null;
      /** A person whose terminal is Chinese. */
      chinese?: boolean;
    } = {},
  ) => {
    const offered: string[][] = [];
    const results: unknown[] = [];
    const said: string[] = [];
    const err: string[] = [];
    const questions: string[] = [];
    const stderr = new PassThrough();
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const clients: { close(): void }[] = [];
    t.after(() => {
      for (const c of clients) c.close();
    });
    const ctx = {
      env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr,
      signal: new AbortController().signal,
      json: true,
      language: async () => (o.chinese === true ? "zh" : "en"),
      inHostSession: async () => false,
      connect: async () => {
        const c = await connect(sb.home, { client: { kind: "cli", version: "0.0.0" } });
        clients.push(c);
        return c;
      },
      emit: (r: unknown, text: () => string) => {
        results.push(r);
        said.push(text());
      },
      readStdin: async () => "",
    } as unknown as CommandContext;
    const ask = o.ask;
    // The passphrase as the person would type it in the terminal (device approve asks it there
    // only, 4.15).
    const choose = o.choose;
    const command = deviceApproveCommand({
      passphrase: async () => PASS,
      ...(choose === undefined
        ? {}
        : {
            choose: async (_ctx: CommandContext, _title: string, options: readonly string[]) => {
              offered.push([...options]);
              return choose(options);
            },
          }),
      ...(ask === undefined
        ? {}
        : {
            ask: async (_ctx: CommandContext, q: string) => {
              questions.push(q);
              return ask(q) === true;
            },
            // Of a new device: a yes is "mine", a no "not the same", and what is said is said.
            whose: async (_ctx: CommandContext, q: string) => {
              questions.push(q);
              const said = await ask(q);
              return said === true ? "mine" : said === false ? "no" : said;
            },
          }),
    });
    const code = await command.run(ctx, { values: (o.values ?? {}) as never, positionals: args });
    return { code, results, said, err: err.join(""), questions, offered };
  };
  /** local.status's cloud.confirmable, as the local process has it (4.13). */
  const confirmable = async () => {
    const c = await connect(sb.home, { client: { kind: "cli", version: "0.0.0" } });
    try {
      const s = (await c.request("local.status", {})) as { cloud: { confirmable: unknown } };
      return s.cloud.confirmable;
    } finally {
      c.close();
    }
  };
  return { join: join_, onHub, run, confirmable };
}

describe("batolin device approve (4.13, 5.11)", () => {
  // Fails if the command does not claim the code, show and ask about the proposal's own content
  // (the device's name, its key, the check code the new device computed), and confirm it with
  // the confirm key: the device registered with its confirm key.
  it("at hand, the check code the same: approved", async (t) => {
    const r = await rig(t);
    const j = await r.join();
    // Typed in lower case, without the hyphen: taken.
    const typed = j.userCode.replace("-", "").toLowerCase();
    const done = await r.run([typed], { ask: () => true });
    assert.equal(done.code, EXIT.ok, done.err);
    assert.equal((done.results[0] as { state: string }).state, "confirmed");
    assert.ok(done.err.includes(j.checkCode), "the check code shown");
    assert.ok(done.err.includes(j.id), "the device's key shown");
    assert.ok(done.questions[0]?.includes(j.checkCode), done.questions.join("\n"));
    r.onHub((db) => {
      assert.ok(db.prepare("SELECT 1 FROM devices WHERE id = ?").get(j.id));
      assert.notEqual(currentConfirmKey(db, j.id), null);
    });
  });

  // Fails if a no leaves the approval pending, or approves the device.
  it("not at hand: rejected with the confirm key, not left pending", async (t) => {
    const r = await rig(t);
    const j = await r.join();
    const done = await r.run([j.userCode], { ask: () => false });
    assert.equal(done.code, EXIT.ok, done.err);
    const id = (done.results[0] as { proposal_id: string; state: string }).proposal_id;
    assert.equal((done.results[0] as { state: string }).state, "rejected");
    r.onHub((db) => {
      const p = db.prepare("SELECT state FROM proposals WHERE id = ?").get(id) as { state: string };
      assert.equal(p.state, "rejected");
      assert.equal(db.prepare("SELECT 1 FROM devices WHERE id = ?").get(j.id), undefined);
    });
  });

  // Fails if somebody else's computer is approved, is left waiting to be, or the person is not told
  // how somebody else is let in; or if that is said to who compared a code that is not the same.
  it("somebody else's: rejected, and how to let them in", async (t) => {
    const r = await rig(t);
    const j = await r.join();
    const done = await r.run([j.userCode], { ask: () => "theirs" });
    assert.equal(done.code, EXIT.ok, done.err);
    assert.equal((done.results[0] as { state: string }).state, "rejected");
    assert.match(
      String(done.said),
      /^Not approved\. To let somebody else in, .*: batolin hub user add <name>,/,
    );
    r.onHub((db) =>
      assert.equal(db.prepare("SELECT 1 FROM devices WHERE id = ?").get(j.id), undefined),
    );
    const no = await r.run([(await r.join()).userCode], { ask: () => "no" });
    assert.deepEqual(no.said, ["refused: the device was not approved; it can join again"]);
  });

  // Fails if the question interrupted is taken as a yes.
  it("interrupted while asked: rejected", async (t) => {
    const r = await rig(t);
    const j = await r.join();
    const done = await r.run([j.userCode], {
      ask: () => {
        throw new Error("interrupted");
      },
    });
    assert.equal((done.results[0] as { state: string }).state, "rejected");
  });

  // Fails if, without a user code, the one join waiting is not claimed and approved after its
  // check code is compared (4.13, 5.11 #258), the person is asked to choose among one, or the
  // proposal's page is not shown.
  it("without a user code, one waiting: claimed by its index, approved", async (t) => {
    const r = await rig(t);
    const j = await r.join();
    const done = await r.run([], { ask: () => true, choose: () => assert.fail("one: no choice") });
    assert.equal(done.code, EXIT.ok, done.err);
    assert.equal((done.results[0] as { state: string }).state, "confirmed");
    assert.ok(done.questions[0]?.includes(j.checkCode), done.questions.join("\n"));
    r.onHub((db) => assert.ok(db.prepare("SELECT 1 FROM devices WHERE id = ?").get(j.id)));
  });

  // Fails if, without a user code and several joins waiting, the person is not offered each by
  // its index, name and address (never its user code), the one chosen is not the one claimed,
  // or none chosen claims one anyway.
  it("without a user code, several waiting: the one chosen; none chosen, none claimed", async (t) => {
    const r = await rig(t);
    const first = await r.join();
    const second = await r.join();
    const none = await r.run([], { ask: () => true, choose: () => null });
    assert.equal(none.code, EXIT.ok, none.err);
    assert.deepEqual(none.results, []);
    assert.match(none.err, /none chosen: nothing claimed/);
    r.onHub((db) =>
      assert.equal(
        (db.prepare("SELECT count(*) AS n FROM proposals").get() as { n: number }).n,
        0,
        "nothing claimed",
      ),
    );
    const done = await r.run([], { ask: () => false, choose: () => 1 });
    const options = done.offered[0] as string[];
    assert.equal(options.length, 2);
    for (const o of options) assert.match(o, /^\d+ {2}"laptop" {2}from 127\.0\.0\.1 {2}since /);
    for (const j of [first, second]) {
      assert.ok(!options.join("\n").includes(j.userCode.replace("-", "")), "no user code");
      assert.ok(!options.join("\n").includes(j.userCode), "no user code");
    }
    // The second listed is the second joined: its check code is the one asked about.
    assert.ok(done.questions[0]?.includes(second.checkCode), done.questions.join("\n"));
    assert.equal((done.results[0] as { state: string }).state, "rejected");
  });

  // Fails if, without a user code and none waiting, the command does not say so and end with
  // exit 1 (not_found), or goes on out of a terminal.
  it("without a user code: none waiting is not_found; out of a terminal, a usage error", async (t) => {
    const r = await rig(t);
    await assert.rejects(r.run([], { ask: () => true }), (e: unknown) => {
      assert.ok(e instanceof RequestError, String(e));
      assert.equal(e.code, "not_found");
      assert.match(e.message, /no join is waiting for approval: run batolin device join --lan/);
      return true;
    });
    await r.join();
    await assert.rejects(r.run([]), /not in a terminal/);
  });

  // Fails if the local process's count of the proposals waiting for this device (4.13
  // cloud.confirmable) does not follow the hub's proposals.changed: none, one once a join is
  // claimed (its approval this account's to confirm), none again once it is decided.
  it("cloud.confirmable follows proposals.changed", async (t) => {
    const r = await rig(t);
    const until = async (want: unknown) => {
      for (let i = 0; i < 200; i++) {
        if ((await r.confirmable()) === want) return true;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return false;
    };
    assert.ok(await until(0), `none waiting: ${String(await r.confirmable())}`);
    const j = await r.join();
    let answer: (yes: boolean) => void = () => {};
    let asked: () => void = () => {};
    const askedNow = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const running = r.run([j.userCode], {
      ask: () => {
        asked();
        return new Promise<boolean>((resolve) => {
          answer = resolve;
        }) as unknown as boolean;
      },
    });
    await askedNow;
    assert.ok(await until(1), `claimed: ${String(await r.confirmable())}`);
    answer(false);
    assert.equal(((await running).results[0] as { state: string }).state, "rejected");
    assert.ok(await until(0), `decided: ${String(await r.confirmable())}`);
  });

  // Fails if --list shows a user code or misses a join, or --reject does not clear it.
  it("--list and --reject", async (t) => {
    const r = await rig(t);
    const j = await r.join();
    const listed = await r.run([], { values: { list: true } });
    const rows = listed.results[0] as Record<string, unknown>[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.["device_name"], "laptop");
    assert.ok(!JSON.stringify(rows).includes(j.userCode.replace("-", "")));
    const index = String(rows[0]?.["index"]);
    const cleared = await r.run([], { values: { reject: index } });
    assert.deepEqual(cleared.results[0], { index: Number(index), state: "cleared" });
    assert.deepEqual((await r.run([], { values: { list: true } })).results[0], []);
  });

  // Fails if a code not of 5.10's form is sent (and counted), an unknown one is not explained,
  // or the command goes on out of a terminal with no one to compare the check code.
  it("the user code's form; an unknown one; no terminal", async (t) => {
    const r = await rig(t);
    await assert.rejects(r.run(["ABCD-EFGH"], { ask: () => true }), UsageError, "vowels");
    await assert.rejects(r.run(["BCDF-GHJ"], { ask: () => true }), UsageError, "seven");
    // The check code typed instead (#254's acceptance): said to be one, the user code asked for.
    for (const check of ["HVPXC-5254M", "hvpxc5254m"]) {
      await assert.rejects(r.run([check], { ask: () => true }), (e: Error) => {
        assert.ok(e instanceof UsageError, String(e));
        assert.match(e.message, /that is the check code, which is for comparing/);
        assert.match(e.message, /type the user code the new device shows \(XXXX-XXXX/);
        return true;
      });
    }
    await assert.rejects(r.run(["BCDF-GHJ"], { ask: () => true }), (e: Error) =>
      /a user code is 8 letters/.test(e.message),
    );
    await assert.rejects(r.run(["BCDF-GHJK"], { ask: () => true }), (e: Error) =>
      /Wrong codes are counted/.test(e.message),
    );
    await assert.rejects(r.run(["BCDF-GHJK"]), /not in a terminal/);
  });
});

describe("batolin device approve at a Chinese terminal (0054)", () => {
  const HAN = /\p{Script=Han}/u;

  // Fails if part of it is English, the check code is not in the page and in the question, or a
  // no is not a rejection there.
  it("the page, what a check code is, the question and the result", async (t) => {
    const r = await rig(t);
    const j = await r.join();
    const done = await r.run([j.userCode], { ask: () => true, chinese: true });
    assert.equal(done.code, EXIT.ok, done.err);
    assert.deepEqual(done.questions, [`那台电脑显示的核对码也是 ${j.checkCode} 吗？它是谁的？`]);
    assert.ok(
      done.err.includes(`  核对码：${j.checkCode}（那台电脑不在手边，就不要批准）\n`),
      done.err,
    );
    assert.match(done.err, /\n核对码用来证明两台电脑是直接在和对方通信，中间没有别人。/);
    assert.deepEqual(done.said, ['已批准，它加入了你的账号："laptop"']);
    for (const l of done.err.split("\n").filter((x) => x.trim() !== "" && !x.includes("│"))) {
      assert.match(l, HAN, l);
    }
    const other = await r.join();
    const no = await r.run([other.userCode], { ask: () => false, chinese: true });
    assert.match(no.err, /\n要去掉的是：让电脑 "laptop" 成为你的电脑\n/);
    assert.deepEqual(no.said, ["已拒绝：那台电脑没有被批准，它可以再申请"]);
  });

  // Fails if what is on the screen changes in either language: read both, side by side
  // (test/fixtures/device-approve.*.txt; BATOLIN_TEST_WRITE=1 writes them anew).
  it("the whole screen, as kept", async (t) => {
    for (const language of ["en", "zh"] as const) {
      const r = await rig(t);
      const j = await r.join();
      const parts: string[] = [];
      for (const whose of ["mine", "theirs", "no"] as const) {
        const { userCode } = whose === "mine" ? j : await r.join();
        const done = await r.run([userCode], { ask: () => whose, chinese: language === "zh" });
        const [page, rest] = done.err.split(/(?=\n(?:To confirm|To drop|要确认的是|要去掉的是))/);
        parts.push(`# ${whose}\n${page}\n${done.questions[0]}${rest}${done.said[0]}\n`);
      }
      const screen = parts
        .join("\n")
        .replace(/[\w-]{43}/g, "<key>")
        .replace(/[\w-]{22}(?![\w-])/g, "<proposal>")
        .replace(/[0-9A-Z]{5}-[0-9A-Z]{5}/g, "7KQ2M-9XTRB")
        .replace(/(?:\d{4}-\d\d-\d\d )?\d\d:\d\d/g, "14:02")
        .replace(/\{"kty".*?\}/g, "<key>");
      const file = new URL(`./fixtures/device-approve.${language}.txt`, import.meta.url);
      if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, screen);
      assert.equal(screen, readFileSync(file, "utf8"), language);
    }
  });

  // Fails if one of its refusals or the joins listed are English there.
  it("the joins waiting, and what is refused", async (t) => {
    const r = await rig(t);
    const list = async () => (await r.run([], { values: { list: true }, chinese: true })).said;
    assert.deepEqual(await list(), ["没有电脑在等批准"]);
    const j = await r.join();
    assert.match(
      String(await list()),
      /^1 {2}"laptop" {2}来自 127\.0\.0\.1 {2}\d{4}-\d\d-\d\d \d\d:\d\d 起在等$/,
    );
    const refused = async (args: string[], o: object = {}) =>
      r.run(args, { ask: () => true, chinese: true, ...o }).then(
        () => assert.fail("not refused"),
        (e: Error) => e.message,
      );
    assert.match(await refused([j.checkCode]), /^这是核对码，是用来比对的。/);
    assert.match(await refused(["nonsense"]), /^加入码是 8 个字母（/);
    assert.match(await refused(["BBBB-BBBB"]), /^没有电脑在用这个加入码等。输错会计数/);
    assert.match(await refused(["a", "b"]), /^写新电脑显示的加入码/);
    assert.match(await refused(["a"], { values: { list: true } }), /^--list 和 --reject <index>/);
    assert.match(await refused([], { values: { reject: "x" } }), /^--reject 后面写 batolin device/);
  });
});

describe("a user code as typed (5.10)", () => {
  // Fails if case or the hyphen matter, or a letter outside the alphabet is taken.
  it("any case, with or without the hyphen; consonants only", () => {
    assert.equal(userCodeOf("bcdf-ghjk"), "BCDF-GHJK");
    assert.equal(userCodeOf("BCDFGHJK"), "BCDF-GHJK");
    assert.equal(userCodeOf(" bcdf-ghjk "), "BCDF-GHJK", "the ends trimmed");
    assert.equal(userCodeOf("ACDF-GHJK"), null);
    assert.equal(userCodeOf("BCDF-GHJ"), null);
    assert.equal(userCodeOf("BCDF-GHJKL"), null);
    // The check code's form: 10 of Crockford's base32 (no I, L, O, U), a hyphen at most.
    assert.ok(looksLikeCheckCode("HVPXC5254M") && looksLikeCheckCode(" v6pec-1mka2 "));
    for (const not of ["BCDF-GHJK", "HVPXC-5254", "HVPXC-5254MM", "HVPXI-5254M", "HV-PXC5254M"]) {
      assert.equal(looksLikeCheckCode(not), false, not);
    }
    // Not made into the letters by upper-casing, nor spaces or hyphens taken away inside.
    for (const odd of [
      "BCDF-GHJß",
      "BCDF-GHJſ",
      "BCDF-GHﬀ",
      "BCDF\u3000GHJK",
      "BCDF\u2028GHJK",
      "bcdf ghjk",
      "BC-DF-GHJK",
      "BCDF--GHJK",
    ]) {
      assert.equal(userCodeOf(odd), null, JSON.stringify(odd));
    }
  });
});

describe("device approve against a hub that answers otherwise", () => {
  // Fails if a proposal of another kind than device.approve, given for the claimed code, is
  // decided: nothing may be signed for it.
  it("join.claim giving another kind's proposal: nothing sent", async (t) => {
    const sb = new Sandbox(t);
    createConfirmKey(sb.home, PASS);
    writeCloudFile(sb.home, {
      origin: "https://127.0.0.1:7443",
      device_id: deviceKey(sb.home).thumbprint,
      device_name: "box",
      ...LAN_PIN,
    });
    const ops: string[] = [];
    const id = "R".repeat(22);
    const client = {
      caller: { kind: "operator" },
      request: async (_name: string, frame: Record<string, unknown>) => {
        const op = frame["operation"] as string;
        ops.push(op);
        if (op === "join.claim") return { proposal_id: id };
        if (op === "proposal.show") {
          return {
            proposal_id: id,
            kind: "line.rules",
            state: "pending",
            content: { proposal_id: id, kind: "line.rules", params: {} },
          };
        }
        return {};
      },
      close: () => {},
    };
    const ctx = {
      env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      language: async () => "en",
      json: true,
      inHostSession: async () => false,
      connect: async () => client,
      emit: () => {},
      readStdin: async () => "",
    } as unknown as CommandContext;
    const command = deviceApproveCommand({
      ask: async () => true,
      whose: async () => "mine",
      passphrase: async () => PASS,
    });
    await assert.rejects(
      command.run(ctx, { values: {} as never, positionals: ["BCDF-GHJK"] }),
      /another proposal's content/,
    );
    assert.deepEqual(ops, ["join.claim", "proposal.show"], "no challenge, nothing signed");
  });
});

describe("device approve --list against a hub that says more", () => {
  // Fails if --list passes on what the hub adds beyond 5.11's fields (a user code, say), or has
  // somebody else's computer among one's own.
  it("only index, device_name, address, created, rejoin", async (t) => {
    const sb = new Sandbox(t);
    writeCloudFile(sb.home, {
      origin: "https://127.0.0.1:7443",
      device_id: deviceKey(sb.home).thumbprint,
      device_name: "box",
      ...LAN_PIN,
    });
    const results: unknown[] = [];
    const ctx = {
      env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      language: async () => "en",
      json: true,
      inHostSession: async () => false,
      connect: async () => ({
        caller: { kind: "operator" },
        request: async () => [
          {
            index: 3,
            device_name: "laptop",
            address: "192.0.2.7",
            created: "x",
            user_code: "BCDF-GHJK",
          },
          // Somebody else's, who asked with an invitation (0063): let in with invite admit.
          { index: 4, device_name: "pc", address: "192.0.2.8", created: "x", admission: {} },
        ],
        close: () => {},
      }),
      emit: (r: unknown) => results.push(r),
      readStdin: async () => "",
    } as unknown as CommandContext;
    await deviceApproveCommand().run(ctx, { values: { list: true } as never, positionals: [] });
    assert.deepEqual(results, [
      [{ index: 3, device_name: "laptop", address: "192.0.2.7", created: "x", rejoin: false }],
    ]);
  });
});

describe("asking in the terminal (4.13)", () => {
  /** `keys`: whether it gives each key as it is pressed, so that the choices can be drawn. */
  function tty(keys = true) {
    const input = new PassThrough() as PassThrough & {
      isTTY: boolean;
      isRaw: boolean;
      setRawMode?: (raw: boolean) => void;
    };
    input.isTTY = true;
    input.isRaw = false;
    if (keys) {
      input.setRawMode = (raw) => {
        input.isRaw = raw;
      };
    }
    let drawn = "";
    const output = new Writable({
      write(chunk, _e, cb) {
        drawn += String(chunk);
        cb();
      },
    });
    const stop = new AbortController();
    const ctx = {
      env: {},
      stdin: input,
      stdout: output,
      stderr: output,
      signal: stop.signal,
    } as unknown as CommandContext;
    return { ctx, input, stop, drawn: () => drawn };
  }
  const tick = () => new Promise((r) => setImmediate(r));

  // Fails if anything but y or yes (any case) is a yes: an empty line, n, nay, the input ended,
  // an interruption; or if a language has an answer of its own (0054, 3).
  for (const language of ["en", "zh"] as const)
    it(`yes for y or yes only (${language})`, async () => {
      const yesNo = yesNoIn(language);
      for (const [typed, want] of [
        ["y\r", true],
        ["yes\r", true],
        ["YES\r", true],
        ["\r", false],
        ["n\r", false],
        ["nay\r", false],
        ["yess\r", false],
        // A check code typed in its place, a y in it.
        ["MY72B-18J9Y\r", false],
        ["YB72B-18J9Y\r", false],
        ["是\r", false],
        ["yb\x7f\r", true],
        ["y\x1b[B\r", false],
        ["\x1b[A\r", true],
      ] as const) {
        const x = tty();
        const answer = yesNo(x.ctx, "Is it?");
        await tick();
        x.input.write(typed);
        assert.equal(await answer, want, JSON.stringify(typed));
      }
      const ended = tty();
      const eof = yesNo(ended.ctx, "Is it?");
      await tick();
      ended.input.end();
      assert.equal(await eof, false, "the input ended");
      const cut = tty();
      const interrupted = yesNo(cut.ctx, "Is it?");
      await tick();
      cut.stop.abort();
      await assert.rejects(interrupted, { name: "AbortError" });
      const ctrlC = tty();
      const quit = yesNo(ctrlC.ctx, "Is it?");
      await tick();
      ctrlC.input.write("y\x03");
      await assert.rejects(quit, { name: "AbortError" });
    });

  // Fails if the word for no is what says yes, or the other way round: chosen by what is read, a
  // computer would be approved by who refuses it.
  for (const [language, yes, no] of [
    ["en", "Yes", "No"],
    ["zh", "是", "否"],
  ] as const)
    it(`what is chosen is what is read (${language})`, async () => {
      for (const [typed, label, want] of [
        ["\x1b[A\r", yes, true],
        ["y\r", yes, true],
        ["\r", no, false],
        ["n\r", no, false],
      ] as const) {
        const x = tty();
        const answer = yesNoIn(language)(x.ctx, "Is it?");
        await tick();
        // Both are there, yes first, before anything is chosen.
        const rows = x.drawn().split("\n");
        const at = (word: string) =>
          rows.findIndex((r) => new RegExp(`[●○] ${word}$`).test(plain(r)));
        assert.ok(at(yes) >= 0 && at(no) === at(yes) + 1, x.drawn());
        const before = x.drawn().length;
        x.input.write(typed);
        assert.equal(await answer, want, JSON.stringify(typed));
        // What it leaves on the screen: the one chosen, and not the other.
        const left = plain(x.drawn().slice(before)).split("\n").slice(-4).join("\n");
        assert.match(left, new RegExp(`(?:^|\\s)${label}(?:\\s|$)`), left);
      }
    });

  // Fails if anything but y or yes is a yes where the choices cannot be drawn and a line is typed.
  for (const language of ["en", "zh"] as const)
    it(`typed on a line: yes for y or yes only (${language})`, async () => {
      for (const [typed, want] of [
        ["y\n", true],
        ["YES\n", true],
        ["\n", false],
        ["n\n", false],
        ["yess\n", false],
        ["是\n", false],
        ["否\n", false],
        ["MY72B-18J9Y\n", false],
        ["YB72B-18J9Y\n", false],
      ] as const) {
        const x = tty(false);
        const answer = yesNoIn(language)(x.ctx, "Is it?");
        await tick();
        assert.ok(x.drawn().endsWith("Is it? [y/N] "), x.drawn());
        x.input.write(typed);
        assert.equal(await answer, want, JSON.stringify(typed));
      }
      // The input's end, also after a y that was not entered; and an interruption.
      for (const typed of ["", "y"]) {
        const ended = tty(false);
        const eof = yesNoIn(language)(ended.ctx, "Is it?");
        await tick();
        ended.input.end(typed);
        assert.equal(await eof, false, `the input ended after ${JSON.stringify(typed)}`);
      }
      const cut = tty(false);
      const stopped = yesNoIn(language)(cut.ctx, "Is it?");
      await tick();
      cut.stop.abort();
      assert.equal(await stopped, false, "interrupted");
    });
});

/** Text as it is read: without what colours it and moves the cursor. */
const plain = (text: string) => stripVTControlCharacters(text);
