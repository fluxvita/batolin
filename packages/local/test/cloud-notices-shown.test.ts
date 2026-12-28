import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { PROTOCOL_VERSION } from "@fluxvita/batolin-protocol/limits.ts";
import { LANGUAGE_ENV } from "../src/cli/language.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { noticesText, thisDevice, worthTelling } from "../src/cli/notices.ts";
import { Client } from "../src/client.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import type { CloudHandler, CloudLink, Link, LinkParams } from "../src/cloud/cloud-link.ts";
import { helloNotices, parseNotice } from "../src/cloud/notices.ts";
import { CONFIRM_KEY_FILE, createConfirmKey } from "../src/confirm-key.ts";
import { deviceKey } from "../src/device-key.ts";
import { HOME_ENV } from "../src/home.ts";
import { thumbprint } from "../src/hub/jws.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { Connections, type Handlers } from "../src/local/connections.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Notice } from "../src/local/store/cloud-notices.ts";
import { Store } from "../src/local/store/store.ts";
import { LocalLog } from "../src/log.ts";
import { identity, inProcessWithStore, RawConn, Sandbox, until, writeFileSync } from "./helpers.ts";
import { world } from "./world.ts";

// Times in sentences are this computer's (4.13).
process.env["TZ"] = "UTC";

// The cloud's notices shown to the person (4.14 hello `cloud_notices`, 5.10): in an operator's
// hello reply, marked shown once written; not in a session's; written by the command line on
// standard error, also with --json.

const DEVICE = "A".repeat(43);
const ORIGIN = "https://cloud.example.test";

const n = (seq: number, event: string, extra: Record<string, unknown> = {}) =>
  parseNotice({ event, seq, at: 1_765_000_000 + seq, ...extra }) as Notice;

/** A stand-in for the local process's cloud link: joined as DEVICE, nothing more but `followed`. */
function link(
  device: string | null = DEVICE,
  followed: { seen: boolean } | null = null,
): CloudLink {
  return {
    start() {},
    stop() {},
    deviceId: () => device,
    linkName: () => null,
    pinned: () => null,
    status: () => ({
      ...{ state: "connected", origin: ORIGIN, device_id: device },
      ...{ other_hubs: [], hub_followed: followed },
    }),
    hubFollowedSeen: () => {
      if (followed !== null) followed.seen = true;
    },
    connect: () => "not_joined",
    request: async () => {
      throw new Error("not in these tests");
    },
  } as unknown as CloudLink;
}

/** The process table: this process with no host session above it (the CLI is an operator). */
function table(): ProcessSnapshots {
  const uid = process.geteuid?.() ?? 0;
  const text = `${process.pid} 1 ${uid} Wed Dec  2 11:03:10 2026 node node`;
  return new ProcessSnapshots({ read: async () => text });
}

async function joined(t: TestContext) {
  const w = await world(t, { version: 1 }, { cloud: link(), snapshots: table() });
  w.store.cloudNotices.keep(DEVICE, n(1, "passkey.added"));
  w.store.cloudNotices.keep(
    DEVICE,
    n(2, "device.added", { device_name: "ci-box", method: "join_key" }),
  );
  return w;
}

describe("cloud_notices in hello", () => {
  // Fails if a session's hello reply carries the notices or marks them shown (they are the
  // person's), an operator's does not carry them as 4.14 gives them, they are not marked shown
  // once written, or they come again.
  it("an operator's, once; not a session's", async (t) => {
    const w = await joined(t);
    w.store.identities.newInstance("default", "dev", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    const { credential } = w.store.identities.issueCredential("seat", "default", "dev");
    const seat = await w.sb.raw();
    t.after(() => seat.close());
    const seatReply = await seat.helloReply({ credential });
    assert.equal(seatReply["ok"], true);
    assert.equal("cloud_notices" in seatReply, false, "not a session's");
    assert.equal(w.store.cloudNotices.unshown(DEVICE).length, 2, "nor marked");

    const op = await w.sb.raw();
    t.after(() => op.close());
    const reply = await op.helloReply({});
    assert.deepEqual((reply["caller"] as Record<string, unknown>)["kind"], "operator");
    assert.deepEqual(reply["cloud_notices"], [
      { action: "passkey.added", at: 1_765_000_001, device: null, reason: null },
      { action: "device.added", at: 1_765_000_002, device: "ci-box", reason: "join_key" },
    ]);
    await until(() => w.store.cloudNotices.unshown(DEVICE).length === 0, 5_000);
    const again = await w.sb.raw();
    t.after(() => again.close());
    assert.equal("cloud_notices" in (await again.helloReply({})), false, "shown once");
  });

  // Fails if this device's own word, that it went over to another hub (0052), counts as said by a
  // command that shows it to nobody: its person has 30 days to go back, and would not know.
  it("that the device follows another hub: the same, left for who shows it", async (t) => {
    const followed = {
      ...{ at: "2026-12-26T10:00:00.000Z", from: "https://192.0.2.7:7443", seen: false },
      ...{ certificate: "7Q2M4-XK9TD-0B6HR-W3ENV", until: "2027-01-25T10:00:00.000Z" },
    };
    const cloud = link(DEVICE, followed);
    const w = await world(t, { version: 1 }, { cloud, snapshots: table() });
    const hello = async (client: object) => {
      const c = await w.sb.raw();
      t.after(() => c.close());
      return (await c.helloReply({ client: { kind: "cli", ...client } }))["cloud_notices"];
    };
    assert.equal(await hello({ notices: false }), undefined);
    assert.equal(followed.seen, false);
    const [said] = (await hello({ notices: true })) as Record<string, unknown>[];
    assert.deepEqual([said?.["action"], said?.["back_until"]], ["hub.followed", followed.until]);
    await until(() => followed.seen, 5_000);
    assert.equal(await hello({ notices: true }), undefined);
  });

  // Fails if a client that shows them to nobody is given them, or they count as shown by it; if one
  // that does not say, an earlier one, is not given them; or if what is no answer passes for one.
  it("a client that shows them to nobody: kept; one that does not say: as before", async (t) => {
    const w = await joined(t);
    const hello = async (client: object) => {
      const c = await w.sb.raw();
      t.after(() => c.close());
      return c.helloReply({ client: { kind: "cli", ...client } });
    };
    const unshown = () => w.store.cloudNotices.unshown(DEVICE).length;
    assert.equal("cloud_notices" in (await hello({ notices: false })), false);
    assert.equal(unshown(), 2);
    const wrong = (await hello({ notices: "no" })) as { error?: { code?: string } };
    assert.equal(wrong.error?.code, "bad_request");
    // Any connection of this version's, unless it says that it shows them: start's, the page's.
    const own = { home: w.sb.home, autospawn: false };
    const quiet = await Client.connect({ client: { kind: "cli" }, ...own });
    quiet.close();
    assert.deepEqual([quiet.cloudNotices, unshown()], [[], 2]);
    assert.equal(((await hello({}))["cloud_notices"] as unknown[]).length, 2);
    await until(() => unshown() === 0, 5_000);
  });

  // Fails if a command in no terminal takes them or prints them, or the next one in a terminal does
  // not say them, once.
  it("not where nobody reads: kept until a command in a terminal", async (t) => {
    const w = await joined(t);
    const run = async (isTTY: boolean, argv: string[]) => {
      const [stdout, stderr] = [new PassThrough(), Object.assign(new PassThrough(), { isTTY })];
      const io = { env: { [HOME_ENV]: w.sb.home }, stdin: Readable.from([]), stdout, stderr };
      assert.equal(await main(argv, { ...io, inHostSession: async () => false }), 0);
      await new Promise((r) => setImmediate(r));
      return String(stderr.read() ?? "");
    };
    for (const argv of [["line", "ls"], ["--json", "local", "status"], ["status"]]) {
      assert.doesNotMatch(await run(false, argv), /passkey|notices from/, argv.join(" "));
    }
    assert.equal(w.store.cloudNotices.unshown(DEVICE).length, 2);
    assert.match(await run(true, ["line", "ls"]), /a passkey was registered on your account/);
    assert.doesNotMatch(await run(true, ["line", "ls"]), /passkey/);
  });

  // Fails if the command line does not write them prominently to standard error, or puts
  // them in --json's standard output.
  it("the command line: on standard error, also with --json", async (t) => {
    const w = await joined(t);
    const stdout = new PassThrough();
    const stderr = Object.assign(new PassThrough(), { isTTY: true });
    const out: string[] = [];
    const err: string[] = [];
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const code = await main(["--json", "local", "status"], {
      env: { [HOME_ENV]: w.sb.home },
      stdin: Readable.from([]),
      stdout,
      stderr,
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(code, 0);
    JSON.parse(out.join(""));
    const text = err.join("");
    assert.match(text, /notices from the cloud/);
    assert.match(text, /a passkey was registered on your account/);
    assert.match(text, /device “ci-box” was registered on your account \(with a join key\)/);
  });

  // Fails if they go by the command and not by the person (0054, 4): they are for security, and
  // shown once, on whichever command was typed first. Nor is the command half in Chinese then.
  it("in the person's language, whatever the command's", async (t) => {
    const w = await joined(t);
    const at = () => Object.assign(new PassThrough(), { isTTY: true });
    const [stdout, stderr] = [at(), at()];
    assert.notEqual(COMMANDS.find((c) => c.name === "line ls")?.chinese, true, "none yet");
    const code = await main(["line", "ls"], {
      env: { [HOME_ENV]: w.sb.home, [LANGUAGE_ENV]: "zh" },
      stdin: Readable.from([]),
      stdout,
      stderr,
      inHostSession: async () => false,
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(code, 0);
    assert.match(
      String(stderr.read()),
      /云端的通知，关于你的账号：[\s\S]*有一把通行密钥登记到了你的账号/,
    );
    assert.doesNotMatch(String(stdout.read()), /\p{Script=Han}/u);
  });
});

describe("helloNotices and noticesText", () => {
  // Fails if notices are marked shown when the reply could not be written, given with no
  // device, or given when there are none.
  it("marked only once written", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "bl-shown-"));
    const store = Store.open(join(dir, "local.db"));
    t.after(() => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const notices = store.cloudNotices;
    assert.equal(helloNotices(notices, DEVICE), null, "none");
    notices.keep(DEVICE, n(1, "passkey.reset"));
    assert.equal(helloNotices(notices, null), null, "no device");
    const failed = helloNotices(notices, DEVICE);
    failed?.written(false);
    assert.equal(notices.unshown(DEVICE).length, 1);
    helloNotices(notices, DEVICE)?.written(true);
    assert.equal(notices.unshown(DEVICE).length, 0);
  });

  // Fails if what the local process sends can put control characters or escapes on the
  // terminal, or an action the command line does not know is dropped.
  it("nothing a terminal acts on; unknown actions still shown", () => {
    const text = noticesText([
      { action: "device.added", at: 1, device: "x\u001b[2J\ny", reason: "join_key" },
      { action: "passkey.\u202eadded", at: "soon" },
      { action: "passkey.counter_regressed", at: 2 },
    ]);
    const unsafe = [...text].filter((c) => {
      const code = c.codePointAt(0) ?? 0;
      return (code < 0x20 && c !== "\n") || code === 0x7f || code === 0x202e;
    });
    assert.deepEqual(unsafe, []);
    assert.equal(text.trimEnd().split("\n").length, 5, "one line each, and two around");
    assert.match(text, /notice passkey\.\?added/);
    assert.match(text, /signature counter went back/);
    // Not seen as it is, though not a control or format character (as device names).
    assert.match(noticesText([{ action: "device.added", at: 1, device: "a\u115fb" }]), /“a\?b”/);
    assert.match(text, /1970-01-01 00:00: /);
  });

  // Fails if a time a Date cannot show breaks the command line (the notices are marked shown
  // already then, and would be lost).
  it("a time that cannot be shown: ?", () => {
    const text = noticesText([{ action: "passkey.added", at: 1e14 }]);
    assert.match(text, /batolin: !! \?: a passkey was registered/);
  });
});

describe("helloExtra and the wiring", () => {
  // Fails if a hello extra can replace the base fields of the hello reply (ok, caller, v,
  // limits), or is not carried.
  it("the base fields stay", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "bl-hx-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const net = new Connections(new LocalLog(join(dir, "log")), {
      identify: () => ({ kind: "operator", line: "default" }),
      helloExtra: () => ({ fields: { ok: false, caller: "x", v: 9, limits: null, extra: 1 } }),
      requests: new Map(),
      streams: new Map(),
    } as Handlers);
    await net.listen(join(dir, "s.sock"));
    t.after(() => net.close());
    const raw = await RawConn.open(join(dir, "s.sock"));
    t.after(() => raw.close());
    const reply = await raw.helloReply({});
    assert.equal(reply["ok"], true);
    assert.deepEqual(reply["caller"], { kind: "operator", line: "default" });
    assert.equal(reply["v"], PROTOCOL_VERSION);
    assert.equal(typeof reply["limits"], "object");
    assert.equal(reply["extra"], 1);
  });

  // Fails if the local process as localParts makes it does not hang the notice keeper on its
  // cloud link, or does not record a notice in the run log, or does not acknowledge it there.
  it("localParts: on the cloud link, recorded, acknowledged", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats: [] }), {
      mode: 0o600,
    });
    const key = deviceKey(sb.home);
    writeCloudFile(sb.home, { origin: ORIGIN, device_id: key.thumbprint, device_name: "box" });
    let handlers: readonly CloudHandler[] | null = null;
    const acks: unknown[] = [];
    const makeLink = (p: LinkParams): Link => {
      handlers = p.handlers ?? [];
      return {
        state: "connected",
        start() {},
        stop() {},
        wake() {},
        connectNow() {},
        request: async (op: string, params: Record<string, unknown> = {}) => {
          acks.push([op, params]);
          return { id: "1", ok: true, result: {} };
        },
        skew: () => null,
      } as unknown as Link;
    };
    const local = inProcessWithStore(t, sb, (store) => ({
      ...localParts(sb.paths, store, () => {}, undefined, makeLink),
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
    }));
    await local.start(identity(sb.home));
    await until(() => handlers !== null, 10_000);
    const port = { request: async () => ({ ok: true }) };
    for (const h of handlers as unknown as CloudHandler[]) {
      await h.hello?.(
        { v: 1, lines: [], notices: [{ event: "passkey.reset", seq: 1, at: 1 }] },
        port,
      );
    }
    const store = local.store as Store;
    await until(() => acks.length > 0, 10_000);
    assert.deepEqual(acks, [["notice.ack", { seq: 1 }]]);
    assert.deepEqual(
      store
        .events()
        .filter((e) => e.type === "notice")
        .map((e) => e.action),
      ["passkey.reset"],
    );
  });
});

describe("the confirm key this device has just registered itself (5.11)", () => {
  // Fails if it is told of on this device (it would only alarm the person who made it), or if
  // any other is not: another device's, a reset's, a key that is not the one here, one an older
  // hub says less of, or one when this device's own files cannot tell.
  it("not told of here; every other is", async (t) => {
    const sb = new Sandbox(t);
    const mine = "M".repeat(43);
    const jwk = createConfirmKey(sb.home, "correct horse battery staple");
    const own = {
      action: "confirm_key.added",
      at: 10,
      device: "box",
      reason: null,
      device_id: mine,
      key: thumbprint(jwk),
      first: true,
    };
    const others = [
      { ...own, device_id: "O".repeat(43) },
      { ...own, first: false },
      { ...own, key: "K".repeat(43) },
      { ...own, action: "confirm_key.revoked" },
      { action: own.action, at: 10, device: "box", reason: null },
    ];
    let asked = 0;
    const told = (list: Record<string, unknown>[], id: string | null = mine) =>
      worthTelling(list, sb.home, async () => {
        asked++;
        return id;
      });
    assert.deepEqual(await told(others.slice(1, 2)), others.slice(1, 2));
    assert.equal(asked, 0, "nothing asked for any other notice");
    assert.deepEqual(await told([own]), []);
    assert.deepEqual(await told([own], null), [own], "not known which device this is");
    const failed = worthTelling([own], sb.home, () => Promise.reject(new Error("gone")));
    assert.deepEqual(await failed, [own], "not answered");
    assert.deepEqual(await told([own, ...others]), others);
    writeFileSync(join(sb.home, CONFIRM_KEY_FILE), "{}", { mode: 0o600 });
    assert.deepEqual(await told([own]), [own], "its key not to be read");
    rmSync(join(sb.home, CONFIRM_KEY_FILE));
    assert.deepEqual(await told([own]), [own], "no key here");
  });

  // Fails if a reserved connection's one local.status is used up for it (the command's own would be
  // refused then), or an ordinary one is not asked.
  it("which device this is: not asked on a reserved connection", async () => {
    const asked: string[] = [];
    const client = (reserved: boolean) => ({
      reserved,
      request: async (op: string) => {
        asked.push(op);
        return { cloud: { device_id: DEVICE } };
      },
    });
    const { signal } = new AbortController();
    assert.equal(await thisDevice(client(true), signal), null);
    assert.deepEqual(asked, []);
    assert.equal(await thisDevice(client(false), signal), DEVICE);
  });

  // Fails if, between the hub and the command line, it is lost that a device or its key was
  // registered as the hub was restored (0052, #1027), or with it which device and key they are; or
  // if what is no `true` passes for it.
  it("registered as the hub was restored: kept, and given, with all else", (t) => {
    const sb = new Sandbox(t);
    const store = Store.open(sb.paths.store, { fullfsync: false });
    t.after(() => store.close());
    const [device, key, proposal] = ["L".repeat(43), "K".repeat(43), "P".repeat(22)];
    store.cloudNotices.recordApproval(proposal, { device, confirmKey: key });
    const added = { device_name: "spare", method: "join_key" };
    const keyed = { device_name: "spare", by: null };
    const kept = [
      n(1, "device.added", { ...added, restored: true }),
      n(2, "device.added", { ...added, restored: true, device_id: device, proposal_id: proposal }),
      n(3, "confirm_key.added", { ...keyed, restored: true }),
      n(4, "confirm_key.added", { ...keyed, restored: true, device_id: device, key, first: true }),
      n(5, "device.added", { ...added, restored: "yes" }),
      n(6, "confirm_key.revoked", { ...keyed, restored: true }),
    ];
    for (const one of kept) store.cloudNotices.keep(DEVICE, one);
    const given = helloNotices(store.cloudNotices, DEVICE)?.fields.cloud_notices ?? [];
    assert.deepEqual(
      given.map((g) => g.restored),
      [true, true, true, true, undefined, undefined],
    );
    assert.deepEqual(
      given.map((g) => (g as { approved_here?: boolean }).approved_here),
      [undefined, true, undefined, true, undefined, undefined],
      "by which device and key, as before",
    );
    assert.deepEqual([given[3]?.device_id, given[3]?.key, given[3]?.first], [device, key, true]);
  });

  // Fails if a device approved on this computer, or its first confirm key, is told of here; or if
  // any other is not: approved elsewhere, another proposal or device or key than the one confirmed
  // here, a reset's key, one the hub says less of, or one approved longer ago than a notice is kept.
  it("a device approved here, and its confirm key: not told of; every other is", async (t) => {
    const sb = new Sandbox(t);
    let now = Date.parse("2026-12-24T00:00:00Z");
    const store = Store.open(sb.paths.store, { fullfsync: false, now: () => now });
    t.after(() => store.close());
    const [device, key, proposal] = ["L".repeat(43), "K".repeat(43), "P".repeat(22)];
    store.cloudNotices.recordApproval(proposal, { device, confirmKey: key });
    const added = { device_name: "laptop", method: "device_code" };
    const keyed = { device_name: "laptop", by: "box" };
    const own = [
      n(1, "device.added", { ...added, device_id: device, proposal_id: proposal }),
      n(2, "confirm_key.added", { ...keyed, device_id: device, key, first: true }),
    ];
    const other = "X".repeat(43);
    const others = [
      n(3, "device.added", { ...added, device_id: device, proposal_id: "Q".repeat(22) }),
      n(4, "device.added", { ...added, device_id: other, proposal_id: proposal }),
      n(5, "device.added", added),
      n(6, "confirm_key.added", { ...keyed, device_id: device, key, first: false }),
      n(7, "confirm_key.added", { ...keyed, device_id: device, key: other, first: true }),
      n(8, "confirm_key.added", { ...keyed, device_id: other, key, first: true }),
      n(9, "confirm_key.revoked", { ...keyed, device_id: device, key, first: true }),
    ];
    for (const x of [...own, ...others]) store.cloudNotices.keep(DEVICE, x);
    const told = async () => {
      const given = helloNotices(store.cloudNotices, DEVICE)?.fields.cloud_notices ?? [];
      const ask = async () => DEVICE;
      const list = given as unknown as Record<string, unknown>[];
      return (await worthTelling(list, sb.home, ask)).length;
    };
    assert.equal(await told(), others.length);
    now += 89 * 24 * 3600_000;
    assert.equal(await told(), others.length, "as long as the notices themselves");
    now += 2 * 24 * 3600_000;
    assert.equal(await told(), others.length + own.length, "long ago");
  });

  // Fails if the hub's word on the key is lost between its connection and an operator's hello.
  it("which key it is reaches the command line", (t) => {
    const sb = new Sandbox(t);
    const store = Store.open(sb.paths.store, { fullfsync: false });
    t.after(() => store.close());
    const key = { device_id: DEVICE, key: "K".repeat(43), first: true };
    const notice = n(1, "confirm_key.added", { device_name: "box", by: null, ...key });
    store.cloudNotices.keep(DEVICE, notice);
    store.cloudNotices.keep(DEVICE, n(2, "passkey.added"));
    const given = helloNotices(store.cloudNotices, DEVICE)?.fields.cloud_notices;
    assert.deepEqual(given?.[0], {
      action: "confirm_key.added",
      at: 1_765_000_001,
      device: "box",
      reason: null,
      ...key,
    });
    assert.deepEqual(Object.keys(given?.[1] ?? {}), ["action", "at", "device", "reason"]);
  });
});
