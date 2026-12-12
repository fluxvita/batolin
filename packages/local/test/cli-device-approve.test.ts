import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type CommandContext, EXIT, UsageError } from "../src/cli/command.ts";
import { deviceApproveCommand, userCodeOf } from "../src/cli/commands/device-approve.ts";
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
import { connect, identity, inProcessWithStore, Sandbox } from "./helpers.ts";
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
    admin: "julian",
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
  const passFile = join(tempDir(t, "bl-pass-"), "pass");
  writeFileSync(passFile, `${PASS}\n`, { mode: 0o600 });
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
    o: { ask?: (q: string) => boolean; values?: Record<string, unknown> } = {},
  ) => {
    const results: unknown[] = [];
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
      inHostSession: async () => false,
      connect: async () => {
        const c = await connect(sb.home, { client: { kind: "cli", version: "0.0.0" } });
        clients.push(c);
        return c;
      },
      emit: (r: unknown) => results.push(r),
      readStdin: async () => "",
    } as unknown as CommandContext;
    const ask = o.ask;
    const command = deviceApproveCommand(
      ask === undefined
        ? {}
        : {
            ask: async (_ctx, q) => {
              questions.push(q);
              return ask(q);
            },
          },
    );
    const values = { "passphrase-file": passFile, ...o.values };
    const flags = Object.fromEntries(
      Object.entries(values).filter(([k]) => !args.includes(`--${k}`)),
    );
    const code = await command.run(ctx, { values: flags as never, positionals: args });
    return { code, results, err: err.join(""), questions };
  };
  return { join: join_, onHub, run };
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
    await assert.rejects(r.run(["BCDF-GHJK"], { ask: () => true }), (e: Error) =>
      /Wrong codes are counted/.test(e.message),
    );
    await assert.rejects(r.run(["BCDF-GHJK"]), /not in a terminal/);
  });
});

describe("a user code as typed (5.10)", () => {
  // Fails if case or the hyphen matter, or a letter outside the alphabet is taken.
  it("any case, with or without the hyphen; consonants only", () => {
    assert.equal(userCodeOf("bcdf-ghjk"), "BCDF-GHJK");
    assert.equal(userCodeOf("BCDFGHJK"), "BCDF-GHJK");
    assert.equal(userCodeOf(" bcdf ghjk "), "BCDF-GHJK");
    assert.equal(userCodeOf("ACDF-GHJK"), null);
    assert.equal(userCodeOf("BCDF-GHJ"), null);
    assert.equal(userCodeOf("BCDF-GHJKL"), null);
  });
});
