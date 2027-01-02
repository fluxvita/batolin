import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import type { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import {
  CLOUD_FILE,
  type CloudFile,
  certificateFingerprint,
  parseCloudFile,
  readCloudFile,
  writeCloudFile,
} from "../src/cloud/cloud-file.ts";
import {
  CHECK_MS,
  CloudLink,
  type CloudLinkOptions,
  connectionOptionsFor,
  dispatchEvent,
  dispatchHello,
  dispatchState,
  type Link,
  type LinkParams,
  linkOf,
  SEEK_FIRST_MS,
  SEEK_TRY_MS,
  WAKE_GAP_MS,
} from "../src/cloud/cloud-link.ts";
import type { ConnectionState } from "../src/cloud/connection.ts";
import { ConnectionLost } from "../src/cloud/connection.ts";
import type { Incoming } from "../src/cloud/line-names.ts";
import { deviceKey } from "../src/device-key.ts";
import { makeCertificate } from "../src/hub/lan/certificate.ts";
import { signMoved } from "../src/hub/lan/moved.ts";
import { assertNotRoot, LAN_PIN, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

// cloud.json (4.15 "云端登记") and the local process's side of the cloud: the connection made
// when the file is there, made again when it changes, closed when it goes; waking up and network
// changes connecting again; device.connect.

const FILE: CloudFile = {
  origin: "https://batolin.example.com",
  device_id: "A".repeat(43),
  device_name: "laptop",
};

describe("cloud.json", () => {
  // Fails if what is written does not read back, is not mode 600, or a temporary file is left.
  it("written atomically, mode 600; read back", (t: TestContext) => {
    const sb = new Sandbox(t);
    assert.deepEqual(readCloudFile(sb.home), { kind: "absent" });
    writeCloudFile(sb.home, { ...FILE, origin: "HTTPS://Batolin.Example.com:443" });
    assert.deepEqual(readCloudFile(sb.home), { kind: "present", file: FILE });
    assert.equal(statSync(join(sb.home, CLOUD_FILE)).mode & 0o777, 0o600);
    // mode (4.15): lan kept, with its pinned certificate; cloud, as absent, not written back.
    writeCloudFile(sb.home, { ...FILE, ...LAN_PIN });
    assert.deepEqual(readCloudFile(sb.home), { kind: "present", file: { ...FILE, ...LAN_PIN } });
    writeCloudFile(sb.home, { ...FILE, device_name: "desk" });
    assert.deepEqual(readCloudFile(sb.home), {
      kind: "present",
      file: { ...FILE, device_name: "desk" },
    });
    assert.deepEqual(
      readdirSync(sb.home).filter((n) => n.includes(CLOUD_FILE) && n !== CLOUD_FILE),
      [],
    );
    assert.throws(() => writeCloudFile(sb.home, { ...FILE, origin: "http://x.example" }));
    // The rename fails (a directory is where cloud.json goes): nothing is left behind.
    const other = new Sandbox(t);
    mkdirSync(join(other.home, CLOUD_FILE));
    assert.throws(() => writeCloudFile(other.home, FILE));
    assert.deepEqual(
      readdirSync(other.home).filter((n) => n.endsWith(".tmp")),
      [],
      "no temporary file left when the rename fails",
    );
    assert.equal(
      readdirSync(sb.home).filter((n) => n.endsWith(".tmp")).length,
      0,
      "nothing left by a refused write",
    );
  });

  // Fails if a file that is not exactly 4.15's cloud.json, or not only the owner's, is used.
  it("refused unless exactly as 4.15 says", (t: TestContext) => {
    const sb = new Sandbox(t);
    const path = join(sb.home, CLOUD_FILE);
    const good = { version: 1, ...FILE };
    const bad: [string, unknown][] = [
      ["not JSON", "{"],
      ["an array", [good]],
      ["an unknown key", { ...good, token: "x" }],
      ["version 2", { ...good, version: 2 }],
      ["http", { ...good, origin: "http://batolin.example.com" }],
      ["a path", { ...good, origin: "https://batolin.example.com/x" }],
      ["device_id short", { ...good, device_id: "A".repeat(42) }],
      ["device_id characters", { ...good, device_id: `${"A".repeat(42)}=` }],
      ["no device_name", { ...good, device_name: "" }],
      ["device_name over 64 bytes", { ...good, device_name: "é".repeat(33) }],
      ["a mode that is none", { ...good, mode: "hub" }],
    ];
    for (const [what, doc] of bad) {
      writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc), { mode: 0o600 });
      assert.equal(readCloudFile(sb.home).kind, "unusable", what);
    }
    writeFileSync(path, JSON.stringify(good), { mode: 0o600 });
    chmodSync(path, 0o644);
    assert.equal(readCloudFile(sb.home).kind, "unusable", "mode 644");
    unlinkSync(path);
    const elsewhere = join(sb.home, "elsewhere.json");
    writeFileSync(elsewhere, JSON.stringify(good), { mode: 0o600 });
    symlinkSync(elsewhere, path);
    assert.equal(readCloudFile(sb.home).kind, "unusable", "a symbolic link");
  });
});

/** A fake clock: advance(ms) runs what falls due; jump(ms) moves the time without running. */
function clock() {
  let now = 1_800_000_000_000;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    timers: {
      setTimeout(fn: () => void, ms: number) {
        const id = next++;
        due.set(id, { at: now + ms, fn });
        return id;
      },
      clearTimeout(h: unknown) {
        due.delete(h as number);
      },
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const first = [...due.entries()].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (first === undefined || first[1].at > until) break;
        due.delete(first[0]);
        now = Math.max(now, first[1].at);
        first[1].fn();
      }
      now = Math.max(now, until);
    },
    jump(ms: number) {
      now += ms;
    },
    pending: () => due.size,
  };
}

class FakeLink implements Link {
  state: ConnectionState = "connecting";
  started = 0;
  stopped = 0;
  wakes = 0;
  connects = 0;
  readonly p: LinkParams;
  constructor(p: LinkParams) {
    this.p = p;
  }
  start() {
    this.started++;
  }
  stop() {
    this.stopped++;
  }
  wake() {
    this.wakes++;
  }
  connectNow() {
    this.connects++;
  }
  /** The address the open connection goes from; null: no connection. */
  from: string | null = null;
  localAddress() {
    return this.from;
  }
  answer: () => Promise<Record<string, unknown>> = async () => ({ id: "1", ok: true });
  private nextId = 1;
  readonly sent: { op: string; params: Record<string, unknown>; id: string }[] = [];
  request(
    op = "",
    params: Record<string, unknown> = {},
    named?: (id: string) => void,
  ): Promise<Incoming> {
    const id = String(this.nextId++);
    this.sent.push({ op, params, id });
    named?.(id);
    return this.answer() as Promise<Incoming>;
  }
  /** An event from the cloud, as the connection hands it to the handlers. */
  push(frame: Record<string, unknown>): boolean {
    return dispatchEvent(this.p.handlers ?? [], frame as Incoming, () => {});
  }
  skewNow: number | null = null;
  skew(): number | null {
    return this.skewNow;
  }
}

function rig(t: TestContext, extra: Partial<CloudLinkOptions> = {}) {
  const sb = new Sandbox(t);
  const c = clock();
  const links: FakeLink[] = [];
  const logs: string[] = [];
  let addresses = "10.0.0.2";
  const link = new CloudLink({
    home: sb.home,
    version: "0.0.0-test",
    log: (l) => logs.push(l),
    now: c.now,
    timers: c.timers,
    addresses: () => addresses,
    // The wait before another certificate is followed: hub-follow-waits.test.ts.
    followAfterMs: 0,
    makeLink: (p) => {
      const l = new FakeLink(p);
      links.push(l);
      return l;
    },
    ...extra,
  });
  t.after(() => link.stop());
  const key = () => deviceKey(sb.home);
  const join_ = (over: Partial<CloudFile> = {}) =>
    writeCloudFile(sb.home, { ...FILE, device_id: key().thumbprint, ...over });
  return {
    sb,
    c,
    link,
    links,
    logs,
    key,
    join: join_,
    setAddresses: (a: string) => {
      addresses = a;
    },
  };
}

// Fails if a cloud.json is taken whose LAN fields are missing in lan mode, present in cloud mode,
// or do not agree (a fingerprint that is not the certificate's: the pin would be another than the
// one compared), or are not in their written form (4.15).
describe("cloud.json's pinned certificate", () => {
  const text = (o: Record<string, unknown>) => JSON.stringify({ version: 1, ...FILE, ...o });
  it("lan mode: all four, agreeing; cloud mode: none", () => {
    assert.deepEqual(parseCloudFile(text(LAN_PIN)), { ...FILE, ...LAN_PIN });
    const other = makeCertificate("other").der;
    const refused: [Record<string, unknown>, RegExp][] = [
      [{ mode: "lan" }, /needs fingerprint/],
      [{ ...LAN_PIN, epoch: undefined }, /needs epoch/],
      [{ ...LAN_PIN, certificate: other.toString("base64url") }, /not the certificate's/],
      [{ ...LAN_PIN, certificate: `${LAN_PIN.certificate}=` }, /base64url without padding/],
      [{ ...LAN_PIN, fingerprint: LAN_PIN.fingerprint.slice(1) }, /43 characters/],
      [{ ...LAN_PIN, network_id: "short" }, /22 characters/],
      // The same 16 bytes as …CA, the last character's unused bits set: not its one spelling.
      [{ ...LAN_PIN, network_id: "CCCCCCCCCCCCCCCCCCCCCC" }, /one spelling/],
      [{ ...LAN_PIN, epoch: 0 }, /from 1/],
      [{ ...LAN_PIN, epoch: 1.5 }, /from 1/],
      [{ ...LAN_PIN, mode: "cloud" }, /only for mode lan/],
      [{ fingerprint: LAN_PIN.fingerprint }, /only for mode lan/],
    ];
    for (const [o, why] of refused) {
      const r = parseCloudFile(JSON.stringify({ version: 1, ...FILE, ...o }));
      assert.equal(typeof r, "string", JSON.stringify(o));
      assert.match(r as string, why);
    }
  });
});

describe("the cloud link", () => {
  // Fails if no file is not `none`, or a file appearing is not connected to at the next look
  // with this device's key, or the status does not follow the connection.
  it("cloud.json appears: connected to at the next look", (t) => {
    const r = rig(t);
    r.link.start();
    assert.deepEqual(r.link.status(), {
      state: "none",
      origin: null,
      device_id: null,
      problem: null,
      skew_ms: null,
      mode: null,
      last_connected_at: null,
      last_failure: null,
      not_followed: null,
      hub_waiting: false,
      not_known: false,
      other_hubs: [],
      hub_followed: null,
    });
    r.join();
    r.c.advance(CHECK_MS);
    assert.equal(r.links.length, 1);
    const l = r.links[0] as FakeLink;
    assert.equal(l.started, 1);
    assert.equal(l.p.key.thumbprint, r.key().thumbprint);
    assert.equal(l.p.file.origin, FILE.origin);
    l.state = "connected";
    assert.deepEqual(r.link.status(), {
      state: "connected",
      origin: FILE.origin,
      device_id: r.key().thumbprint,
      problem: null,
      skew_ms: null,
      mode: "cloud",
      last_connected_at: null,
      last_failure: null,
      not_followed: null,
      hub_waiting: false,
      not_known: false,
      other_hubs: [],
      hub_followed: null,
    });
    l.skewNow = -1500;
    assert.equal(r.link.status().skew_ms, -1500, "the connection's skew");
  });

  // Fails if a cloud.json that is there but cannot be used (refused; no device key; another
  // device's) reports anything but unusable with the problem (4.14 as of !220), or the origin
  // and device_id of a readable one are not shown, or mending it does not clear the problem.
  it("cloud.json refused, no key, or another device's: unusable, with the problem", (t) => {
    const refused = rig(t);
    refused.join();
    chmodSync(join(refused.sb.home, CLOUD_FILE), 0o644);
    refused.link.start();
    const r1 = refused.link.status();
    assert.equal(r1.state, "unusable");
    assert.match(r1.problem ?? "", /^cloud\.json refused: /);
    assert.deepEqual(
      { origin: r1.origin, device_id: r1.device_id, skew_ms: r1.skew_ms },
      { origin: null, device_id: null, skew_ms: null },
      "a refused cloud.json is not read",
    );

    const keyless = rig(t);
    writeCloudFile(keyless.sb.home, FILE);
    keyless.link.start();
    assert.deepEqual(keyless.link.status(), {
      state: "unusable",
      origin: FILE.origin,
      device_id: FILE.device_id,
      problem: "cloud.json is there but there is no device key",
      skew_ms: null,
      mode: null,
      last_connected_at: null,
      last_failure: null,
      not_followed: null,
      hub_waiting: false,
      not_known: false,
      other_hubs: [],
      hub_followed: null,
    });

    const other = rig(t);
    other.key();
    writeCloudFile(other.sb.home, FILE);
    other.link.start();
    assert.deepEqual(other.link.status(), {
      state: "unusable",
      origin: FILE.origin,
      device_id: FILE.device_id,
      problem: "cloud.json's device_id is not this device key's",
      skew_ms: null,
      mode: null,
      last_connected_at: null,
      last_failure: null,
      not_followed: null,
      hub_waiting: false,
      not_known: false,
      other_hubs: [],
      hub_followed: null,
    });
    // Mended: connecting, no problem; gone: none.
    other.join();
    other.c.advance(CHECK_MS);
    assert.equal(other.link.status().state, "connecting");
    assert.equal(other.link.status().problem, null);
    unlinkSync(join(other.sb.home, CLOUD_FILE));
    other.c.advance(CHECK_MS);
    assert.deepEqual(other.link.status(), {
      state: "none",
      origin: null,
      device_id: null,
      problem: null,
      skew_ms: null,
      mode: null,
      last_connected_at: null,
      last_failure: null,
      not_followed: null,
      hub_waiting: false,
      not_known: false,
      other_hubs: [],
      hub_followed: null,
    });
  });

  // Fails if an unchanged cloud.json is read again at every look (it is cached by identity).
  it("an unchanged cloud.json is not read again", (t) => {
    const sb = new Sandbox(t);
    const c = clock();
    let reads = 0;
    const link = new CloudLink({
      home: sb.home,
      version: "0.0.0-test",
      log: () => {},
      now: c.now,
      timers: c.timers,
      addresses: () => "",
      readFile: (home) => {
        reads++;
        return readCloudFile(home);
      },
      makeLink: (p) => new FakeLink(p),
    });
    t.after(() => link.stop());
    writeCloudFile(sb.home, FILE);
    link.start();
    c.advance(CHECK_MS * 5);
    assert.equal(reads, 1);
  });

  // Fails if a rewrite with the same cloud and device makes a new connection, or another cloud
  // does not replace it, or the file going does not close it.
  it("rewritten: kept, or replaced for another cloud; removed: closed", (t) => {
    const r = rig(t);
    r.join();
    r.link.start();
    r.join({ device_name: "desk" });
    r.c.advance(CHECK_MS);
    assert.equal(r.links.length, 1, "the same cloud and device: kept");
    r.join({ origin: "https://other.example.com" });
    r.c.advance(CHECK_MS);
    assert.equal(r.links.length, 2);
    assert.equal((r.links[0] as FakeLink).stopped, 1);
    assert.equal(r.link.status().origin, "https://other.example.com");
    unlinkSync(join(r.sb.home, CLOUD_FILE));
    r.c.advance(CHECK_MS);
    assert.equal((r.links[1] as FakeLink).stopped, 1);
    assert.equal(r.link.status().state, "none");
  });

  // Fails if a LAN hub's cloud.json rewritten with another pin (certificate and fingerprint, a
  // new network or epoch: hub.moved, a rejoin) keeps the link made with the old one, which would
  // go on trusting the old certificate and naming the old network; or a rewrite of the name only
  // makes a new one.
  it("a LAN hub's pin rewritten: a new link with it", (t) => {
    const r = rig(t);
    r.join(LAN_PIN);
    r.link.start();
    r.join({ ...LAN_PIN, device_name: "desk" });
    r.c.advance(CHECK_MS);
    assert.equal(r.links.length, 1, "the name only: kept");
    const der = makeCertificate("moved").der;
    const moved = {
      ...LAN_PIN,
      certificate: der.toString("base64url"),
      fingerprint: certificateFingerprint(der),
    };
    const rewrites: Partial<CloudFile>[] = [
      moved,
      { ...moved, network_id: "LCwsLCwsLCwsLCwsLCwsLA" },
      { ...moved, network_id: "LCwsLCwsLCwsLCwsLCwsLA", epoch: 2 },
    ];
    for (const [i, over] of rewrites.entries()) {
      r.join(over);
      r.c.advance(CHECK_MS);
      assert.equal(r.links.length, i + 2, JSON.stringify(over));
      assert.equal((r.links[i] as FakeLink).stopped, 1);
      assert.deepEqual((r.links[i + 1] as FakeLink).p.file, {
        ...FILE,
        device_id: r.key().thumbprint,
        ...over,
      });
    }
  });

  // Fails if a hub.moved the pinned hub signed (5.11) is not followed: cloud.json rewritten with
  // the new address, certificate, fingerprint and epoch, a new link made with them at once; or
  // one not to follow is followed (another key's signature, an epoch not later, in cloud mode):
  // cloud.json then as it was, the link kept.
  it("hub.moved: followed when the pinned hub signed it, else not", async (t) => {
    const old = makeCertificate("old-hub");
    const pin = {
      mode: "lan" as const,
      certificate: old.der.toString("base64url"),
      fingerprint: certificateFingerprint(old.der),
      network_id: Buffer.alloc(16, 7).toString("base64url"),
      epoch: 1,
    };
    const r = rig(t);
    const at = Math.floor(r.c.now() / 1000);
    const neu = makeCertificate("new-hub");
    const content = {
      v: 1 as const,
      network_id: pin.network_id,
      epoch: 2,
      address: "https://192.0.2.9:7443",
      fingerprint: certificateFingerprint(neu.der),
      certificate: neu.der.toString("base64url"),
      at,
      exp: at + 3600,
    };
    r.join(pin);
    r.link.start();
    const first = r.links[0] as FakeLink;
    const other = makeCertificate("someone-else");
    const refused = [
      signMoved(other.keyPem, content),
      signMoved(old.keyPem, { ...content, epoch: 1 }),
      signMoved(old.keyPem, { ...content, address: "https://hub.example.com:7443" }),
    ];
    for (const moved of refused) {
      assert.equal(first.push({ event: "hub.moved", moved }), true, "taken by the handler");
      await new Promise((res) => setImmediate(res));
    }
    assert.equal(r.links.length, 1, "not followed");
    const kept = readCloudFile(r.sb.home);
    assert.equal(kept.kind === "present" ? kept.file.fingerprint : null, pin.fingerprint);
    assert.match(
      r.logs.join("\n"),
      /hub.moved not followed: the signature is not the pinned hub's/,
    );
    first.push({ event: "hub.moved", moved: signMoved(old.keyPem, content) });
    await new Promise((res) => setImmediate(res));
    const file = readCloudFile(r.sb.home);
    assert.equal(file.kind, "present");
    const f = (file as { file: CloudFile }).file;
    assert.deepEqual(
      [f.origin, f.certificate, f.fingerprint, f.epoch, f.network_id, f.device_name],
      [
        content.address,
        content.certificate,
        content.fingerprint,
        2,
        pin.network_id,
        FILE.device_name,
      ],
    );
    assert.equal(r.links.length, 2, "a new link, with the new pin");
    assert.equal(first.stopped, 1);
    assert.equal((r.links[1] as FakeLink).p.file.fingerprint, content.fingerprint);
  });

  // Fails if two hub.moved on the one link, in one turn of the event loop (before it is read
  // anew), are both followed: epoch 3 then 2 would leave cloud.json at epoch 2, back. The first
  // is followed; the second, on the link being left, is not; cloud.json stays at 3.
  it("hub.moved twice in one turn: the first followed, never back", async (t) => {
    const m = movedRig(t);
    m.first.push({
      event: "hub.moved",
      moved: signMoved(m.old.keyPem, { ...m.content, epoch: 3 }),
    });
    m.first.push({
      event: "hub.moved",
      moved: signMoved(m.old.keyPem, { ...m.content, epoch: 2 }),
    });
    await new Promise((res) => setImmediate(res));
    const f = readCloudFile(m.r.sb.home);
    assert.equal(f.kind === "present" ? f.file.epoch : null, 3);
    assert.match(m.r.logs.join("\n"), /followed on this link already/);
    assert.equal(m.r.links.length, 2);
  });

  // Fails if cloud.json is taken back to an earlier epoch when it says a later one already
  // (another process followed a later hub.moved): what is on disk is compared, not what this
  // link was made with.
  it("hub.moved earlier than cloud.json on disk: not followed", async (t) => {
    const m = movedRig(t);
    const on = readCloudFile(m.r.sb.home);
    assert.ok(on.kind === "present");
    writeCloudFile(m.r.sb.home, { ...on.file, epoch: 5 });
    m.first.push({ event: "hub.moved", moved: signMoved(m.old.keyPem, m.content) });
    await new Promise((res) => setImmediate(res));
    const f = readCloudFile(m.r.sb.home);
    assert.equal(f.kind === "present" ? f.file.epoch : null, 5);
    assert.match(m.r.logs.join("\n"), /epoch is not earlier/);
  });

  // Fails if the hand-over's target is pointed at its new hub's LAN address instead of the origin
  // its own hook gives (127.0.0.1), or the hook is asked of a hub.moved not checked, or one it
  // does not claim (null) is not followed to its address as any device's.
  it("hub.moved claimed as this device's own hub: its origin", async (t) => {
    const asked: unknown[] = [];
    const mine = movedRig(t, {
      ownMoved: (_m, c) => {
        asked.push(c.epoch);
        return "https://127.0.0.1:7443";
      },
    });
    const other = makeCertificate("someone-else");
    mine.first.push({ event: "hub.moved", moved: signMoved(other.keyPem, mine.content) });
    mine.first.push({ event: "hub.moved", moved: signMoved(mine.old.keyPem, mine.content) });
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(asked, [2], "asked only of the checked one");
    const f = readCloudFile(mine.r.sb.home);
    assert.equal(f.kind === "present" ? f.file.origin : null, "https://127.0.0.1:7443");
    const notMine = movedRig(t, { ownMoved: () => null });
    notMine.first.push({
      event: "hub.moved",
      moved: signMoved(notMine.old.keyPem, notMine.content),
    });
    await new Promise((res) => setImmediate(res));
    const g = readCloudFile(notMine.r.sb.home);
    assert.equal(g.kind === "present" ? g.file.origin : null, notMine.content.address);
  });

  // Fails if a link made without an address check (as the local process makes it) follows a
  // hub.moved to loopback, or one given a check that takes it (in-process tests) does not.
  it("hub.moved to loopback: not followed by default; followed with a check that takes it", async (t) => {
    const loop = "https://127.0.0.1:7443";
    const plain = movedRig(t);
    plain.first.push({
      event: "hub.moved",
      moved: signMoved(plain.old.keyPem, { ...plain.content, address: loop }),
    });
    await new Promise((res) => setImmediate(res));
    assert.match(plain.r.logs.join("\n"), /not one other devices reach/);
    assert.equal(plain.r.links.length, 1);
    const taking = movedRig(t, { movedAddress: () => null });
    taking.first.push({
      event: "hub.moved",
      moved: signMoved(taking.old.keyPem, { ...taking.content, address: loop }),
    });
    await new Promise((res) => setImmediate(res));
    const f = readCloudFile(taking.r.sb.home);
    assert.equal(f.kind === "present" ? f.file.origin : null, loop);
  });

  // Fails if a hub.moved is followed on a public deployment's link (nothing pinned to check it by).
  it("hub.moved in cloud mode: not followed", async (t) => {
    const r = rig(t);
    r.join();
    r.link.start();
    const hub = makeCertificate("x");
    const at = Math.floor(r.c.now() / 1000);
    (r.links[0] as FakeLink).push({
      event: "hub.moved",
      moved: signMoved(hub.keyPem, {
        v: 1,
        network_id: Buffer.alloc(16, 7).toString("base64url"),
        epoch: 2,
        address: "https://192.0.2.9:7443",
        fingerprint: certificateFingerprint(hub.der),
        certificate: hub.der.toString("base64url"),
        at,
        exp: at + 3600,
      }),
    });
    await new Promise((res) => setImmediate(res));
    assert.equal(r.links.length, 1);
    assert.match(r.logs.join("\n"), /not pinned in lan mode/);
  });

  // Fails if a cloud.json for another key, or with no key, is connected to; or the reason is
  // logged at every look.
  it("another device's cloud.json, or no key: not connected, logged once", (t) => {
    const r = rig(t);
    writeCloudFile(r.sb.home, FILE);
    r.link.start();
    r.c.advance(CHECK_MS * 3);
    assert.equal(r.links.length, 0);
    assert.equal(r.logs.filter((l) => /not connecting/.test(l)).length, 1);
    assert.match(r.logs.join("\n"), /there is no device key/);
    // The file rewritten as it was (read again, the same reason): still logged once.
    writeCloudFile(r.sb.home, FILE);
    r.c.advance(CHECK_MS);
    assert.equal(r.logs.filter((l) => /not connecting/.test(l)).length, 1, "the same reason");
    r.key();
    writeCloudFile(r.sb.home, { ...FILE, device_name: "again" });
    r.c.advance(CHECK_MS);
    assert.equal(r.links.length, 0);
    assert.match(r.logs.join("\n"), /not this device key's/);
  });

  // Fails if waking up or a network change does not connect again at once, or does so after
  // replaced, revoked or reregister_required.
  it("woke up, or the network changed: connected again; not after replaced", (t) => {
    const r = rig(t);
    r.join();
    r.link.start();
    const l = r.links[0] as FakeLink;
    r.c.advance(CHECK_MS * 2);
    assert.equal(l.wakes, 0, "looks on time: nothing");
    r.c.jump(CHECK_MS + WAKE_GAP_MS + 1);
    r.c.advance(CHECK_MS);
    assert.equal(l.wakes, 1, "woke up");
    r.setAddresses("192.168.1.9");
    r.c.advance(CHECK_MS);
    assert.equal(l.wakes, 2, "the network changed");
    for (const state of ["replaced", "revoked", "reregister_required"] as const) {
      l.state = state;
      r.c.jump(CHECK_MS + WAKE_GAP_MS + 1);
      r.setAddresses(state);
      r.c.advance(CHECK_MS);
      assert.equal(l.wakes, 2, state);
    }
  });

  // Fails if an address that came or went elsewhere (AirDrop's awdl0, a VPN) cuts an open
  // connection, with the requests on their way; or if the connection's own address going does
  // not connect again at once, or waking up does not, its address there or not.
  it("connected: only its own address going cuts it", (t) => {
    const r = rig(t);
    r.setAddresses("192.168.1.5,fe80::1");
    r.join();
    r.link.start();
    const l = r.links[0] as FakeLink;
    l.state = "connected";
    const wakesAfter = (from: string | null, addresses: string) => {
      const before = l.wakes;
      l.from = from;
      r.setAddresses(addresses);
      r.c.advance(CHECK_MS);
      return l.wakes - before;
    };
    assert.equal(wakesAfter("192.168.1.5", "192.168.1.5,fe80::2"), 0, "another's changed");
    assert.equal(wakesAfter("192.168.1.5", "10.8.0.2,192.168.1.5"), 0, "another came");
    assert.equal(wakesAfter("::ffff:192.168.1.5", "192.168.1.5"), 0, "IPv4 given as IPv6");
    assert.equal(wakesAfter("127.0.0.1", "192.168.1.5,fe80::3"), 0, "loopback");
    assert.equal(wakesAfter("fe80::3%en0", "192.168.1.5,fe80::3,fe80::4"), 0, "with its zone");
    assert.equal(wakesAfter("192.168.1.5", "192.168.1.50"), 1, "its own went");
    assert.equal(wakesAfter(null, "192.168.1.51"), 1, "no connection: tried at once");
    l.from = "192.168.1.51";
    r.c.jump(CHECK_MS + WAKE_GAP_MS + 1);
    r.c.advance(CHECK_MS);
    assert.equal(l.wakes, 3, "woke up");
  });

  // Fails if device.connect does not read the file now (written since the last look), connect
  // again, and say whether there was a cloud to connect to.
  it("connect(): not_joined, unusable, or connecting (again at once)", (t) => {
    const r = rig(t);
    r.link.start();
    assert.equal(r.link.connect(), "not_joined");
    r.join();
    assert.equal(r.link.connect(), "connecting", "read now, not at the next look");
    const l = r.links[0] as FakeLink;
    assert.equal(l.started, 1);
    assert.equal(l.connects, 0, "made just now: not told to connect again");
    assert.equal(r.link.connect(), "connecting");
    assert.equal(l.connects, 1, "an existing one connects again (out of replaced too)");
    chmodSync(join(r.sb.home, CLOUD_FILE), 0o644);
    assert.equal(r.link.connect(), "unusable");
  });

  // Fails if a cloud.json refused for its mode is still refused once mended (a chmod changes no
  // size or modification time), or a device key that appears after cloud.json is not noticed.
  it("mended by a chmod, or a key that appears later: connected", (t) => {
    const r = rig(t);
    r.join();
    chmodSync(join(r.sb.home, CLOUD_FILE), 0o644);
    r.link.start();
    assert.equal(r.links.length, 0);
    chmodSync(join(r.sb.home, CLOUD_FILE), 0o600);
    r.c.advance(CHECK_MS);
    assert.equal(r.links.length, 1, "the chmod is a change");

    const later = rig(t);
    later.join();
    const keyFile = join(later.sb.home, "device-key.json");
    renameSync(keyFile, `${keyFile}.away`);
    later.link.start();
    assert.equal(later.links.length, 0, "no key yet");
    renameSync(`${keyFile}.away`, keyFile);
    later.c.advance(CHECK_MS);
    assert.equal(later.links.length, 1, "the key appeared");
  });

  // Fails if cloud.json naming another device (same cloud, with that device's key) keeps the
  // old connection.
  it("the same cloud, another device: a new connection", (t) => {
    const r = rig(t);
    r.join();
    r.link.start();
    const first = r.links[0] as FakeLink;
    const keyFile = join(r.sb.home, "device-key.json");
    unlinkSync(keyFile);
    const other = r.key();
    r.join({ device_id: other.thumbprint });
    r.c.advance(CHECK_MS);
    assert.equal(r.links.length, 2);
    assert.equal(first.stopped, 1);
    assert.equal((r.links[1] as FakeLink).p.key.thumbprint, other.thumbprint);
  });

  // Fails if a look that throws (the addresses, cloud.json) escapes, or stops the looks.
  it("a look that throws: logged, and the next one still comes", (t) => {
    const sb = new Sandbox(t);
    const c = clock();
    const logs: string[] = [];
    let broken = true;
    const links: FakeLink[] = [];
    const link = new CloudLink({
      home: sb.home,
      version: "0.0.0-test",
      log: (l) => logs.push(l),
      now: c.now,
      timers: c.timers,
      addresses: () => {
        throw new Error("no interfaces here");
      },
      readFile: (home) => {
        if (broken) throw new Error("cannot read");
        return readCloudFile(home);
      },
      makeLink: (p) => {
        const l = new FakeLink(p);
        links.push(l);
        return l;
      },
    });
    t.after(() => link.stop());
    link.start();
    deviceKey(sb.home);
    writeCloudFile(sb.home, { ...FILE, device_id: deviceKey(sb.home).thumbprint });
    c.advance(CHECK_MS);
    assert.match(logs.join("\n"), /no interfaces here/);
    assert.match(logs.join("\n"), /cannot read/);
    assert.equal(c.pending(), 1, "the next look is due");
    broken = false;
    writeCloudFile(sb.home, {
      ...FILE,
      device_id: deviceKey(sb.home).thumbprint,
      device_name: "x",
    });
    c.advance(CHECK_MS);
    assert.equal(links.length, 1);
  });

  // Fails if stop() leaves the connection or a timer behind.
  it("stop(): the connection closed, no timer left", (t) => {
    const r = rig(t);
    r.join();
    r.link.start();
    r.link.stop();
    assert.equal((r.links[0] as FakeLink).stopped, 1);
    assert.equal(r.c.pending(), 0);
    assert.equal(r.link.status().state, "none");
    assert.equal(existsSync(join(r.sb.home, CLOUD_FILE)), true, "the file is left alone");
    assert.ok(readFileSync(join(r.sb.home, CLOUD_FILE), "utf8").includes(FILE.origin));
  });
});

// Fails if cloud.json going does not forget the cache of the cloud's lines, or a cloud.json
// (again or another) is connected to without making the cache that cloud's and device's.
it("cloud.json gone: the cache cleared; a cloud.json: the cache claimed for it", (t) => {
  const sb = new Sandbox(t);
  const c = clock();
  const calls: string[] = [];
  const sync = {
    clear: () => calls.push("clear"),
    claim: (...of: string[]) => calls.push(`claim ${of.join(" ")}`),
  };
  const link = new CloudLink({
    home: sb.home,
    version: "0.0.0-test",
    log: () => {},
    now: c.now,
    timers: c.timers,
    addresses: () => "",
    makeLink: (p) => new FakeLink(p),
    cache: sync as never,
  });
  t.after(() => link.stop());
  link.start();
  assert.deepEqual(calls, ["clear"], "no cloud.json at start: whatever was cached goes");
  const id = deviceKey(sb.home).thumbprint;
  writeCloudFile(sb.home, { ...FILE, device_id: id });
  c.advance(CHECK_MS);
  assert.deepEqual(calls.at(-1), `claim ${FILE.origin} ${id} ${FILE.origin}`);
  chmodSync(join(sb.home, CLOUD_FILE), 0o644);
  c.advance(CHECK_MS);
  assert.notEqual(calls.at(-1), "clear", "refused is not gone");
  unlinkSync(join(sb.home, CLOUD_FILE));
  c.advance(CHECK_MS);
  assert.equal(calls.at(-1), "clear");
});

// Fails if request() does not say offline when there is no answer, or does not say whether
// the request went out (none, not connected: not sent; no reply, the connection gone: sent).
it("request(): the reply; offline with whether it was sent", async (t) => {
  const sb = new Sandbox(t);
  const c = clock();
  const links: FakeLink[] = [];
  const link = new CloudLink({
    home: sb.home,
    version: "0.0.0-test",
    log: () => {},
    now: c.now,
    timers: c.timers,
    addresses: () => "",
    makeLink: (p) => {
      const l = new FakeLink(p);
      links.push(l);
      return l;
    },
  });
  t.after(() => link.stop());
  link.start();
  await assert.rejects(link.request("name.register"), { code: "offline", extra: { sent: false } });
  writeCloudFile(sb.home, { ...FILE, device_id: deviceKey(sb.home).thumbprint });
  c.advance(CHECK_MS);
  const l = links[0] as FakeLink;
  assert.deepEqual(await link.request("sync.ready"), { id: "1", ok: true });
  for (const [why, sent, message] of [
    ["not_connected", false, /cannot be reached/],
    ["no_reply", true, /did not answer sync.ready in time/],
    ["gone", true, /connection went before/],
  ] as const) {
    l.answer = async () => {
      throw new ConnectionLost("lost", why);
    };
    await assert.rejects(link.request("sync.ready"), (err: ProtocolError) => {
      assert.equal(err.code, "offline", why);
      assert.equal(err.extra["sent"], sent, why);
      assert.match(err.message, message);
      return true;
    });
  }
  l.answer = async () => {
    throw new TypeError("something else");
  };
  await assert.rejects(link.request("sync.ready"), TypeError);
});

// Fails if the looks while connected do not call onConnectedLook (declared seats reconciled
// when config.json changes), or the looks while not connected do.
it("onConnectedLook: at each look while connected only", (t) => {
  const sb = new Sandbox(t);
  const c = clock();
  let calls = 0;
  const links: FakeLink[] = [];
  const link = new CloudLink({
    home: sb.home,
    version: "0.0.0-test",
    log: () => {},
    now: c.now,
    timers: c.timers,
    addresses: () => "",
    makeLink: (p) => {
      const l = new FakeLink(p);
      links.push(l);
      return l;
    },
    onConnectedLook: () => {
      calls++;
    },
  });
  t.after(() => link.stop());
  writeCloudFile(sb.home, { ...FILE, device_id: deviceKey(sb.home).thumbprint });
  link.start();
  c.advance(CHECK_MS * 2);
  assert.equal(calls, 0, "connecting");
  (links[0] as FakeLink).state = "connected";
  c.advance(CHECK_MS * 2);
  assert.equal(calls, 2);
});

describe("handlers: hello, events and states for the parts of the local process", () => {
  // Fails if a hello does not reach every handler (one that throws or rejects included), an
  // event does not stop at the first handler that takes it, or a state misses a handler.
  it("hello and states to all; an event until one takes it", async () => {
    const seen: string[] = [];
    const logs: string[] = [];
    const port = { request: async () => ({}) as never };
    const handlers = [
      {
        hello: () => {
          seen.push("a hello");
          throw new Error("boom");
        },
        event: (f: Record<string, unknown>) => {
          seen.push(`a ${f["event"]}`);
          return f["event"] === "mine";
        },
        state: (s: string) => {
          seen.push(`a ${s}`);
          throw new Error("bang");
        },
      },
      {
        hello: async () => {
          seen.push("b hello");
          throw new Error("rejected");
        },
        event: (f: Record<string, unknown>) => {
          seen.push(`b ${f["event"]}`);
          return true;
        },
        state: (s: string) => seen.push(`b ${s}`),
      },
      { event: () => true },
    ];
    dispatchHello(handlers, { ok: true } as never, port, (l) => logs.push(l));
    assert.equal(
      dispatchEvent(handlers, { event: "mine" } as never, (l) => logs.push(l)),
      true,
    );
    assert.equal(
      dispatchEvent(handlers, { event: "other" } as never, (l) => logs.push(l)),
      true,
    );
    assert.equal(
      dispatchEvent([], { event: "x" } as never, () => {}),
      false,
    );
    dispatchState(handlers, "offline", (l) => logs.push(l));
    await new Promise((x) => setImmediate(x));
    assert.deepEqual(seen, [
      "a hello",
      "b hello",
      "a mine",
      "a other",
      "b other",
      "a offline",
      "b offline",
    ]);
    assert.equal(logs.filter((l) => /handler failed/.test(l)).length, 3);
  });

  // Fails if the handlers given to CloudLink do not reach each connection it makes.
  it("CloudLink hands its handlers to each connection", (t) => {
    const sb = new Sandbox(t);
    const c = clock();
    const handlers = [{ event: () => true }];
    const links: FakeLink[] = [];
    const link = new CloudLink({
      home: sb.home,
      version: "0.0.0-test",
      log: () => {},
      now: c.now,
      timers: c.timers,
      addresses: () => "",
      handlers,
      makeLink: (p) => {
        const l = new FakeLink(p);
        links.push(l);
        return l;
      },
    });
    t.after(() => link.stop());
    writeCloudFile(sb.home, { ...FILE, device_id: deviceKey(sb.home).thumbprint });
    link.start();
    // After hub.moved's, the streams' own (which take the events that carry a stream) and the
    // count of failed connections (5.11 "地址变了").
    assert.equal(links[0]?.p.handlers?.length, 4);
    assert.equal(links[0]?.p.handlers?.[3]?.event?.({ event: "mine" } as never), true);
  });
});

describe("read-only: lastProblem, skew", () => {
  // Fails if lastProblem does not say why cloud.json is not connected to (refused, or another
  // key's), or is not null without cloud.json and once mended.
  it("lastProblem: null, the reason, null again", (t) => {
    const r = rig(t);
    r.link.start();
    assert.equal(r.link.lastProblem(), null, "no cloud.json");
    writeCloudFile(r.sb.home, FILE);
    r.c.advance(CHECK_MS);
    assert.match(r.link.lastProblem() ?? "", /no device key/);
    r.key();
    r.c.advance(CHECK_MS);
    assert.match(r.link.lastProblem() ?? "", /not this device key's/);
    r.join();
    r.c.advance(CHECK_MS);
    assert.equal(r.link.lastProblem(), null);
  });

  // Fails if skew is not the connection's (null without one).
  it("skew: the connection's; null without one", (t) => {
    const r = rig(t);
    r.link.start();
    assert.equal(r.link.skew(), null);
    r.join();
    r.c.advance(CHECK_MS);
    (r.links[0] as FakeLink).skewNow = -1500;
    assert.equal(r.link.skew(), -1500);
  });
});

describe("openStream: a stream's events to it alone, in order", () => {
  /** A link connected, with the stream's request answered when `reply` is called. */
  function streaming(t: TestContext) {
    const r = rig(t);
    const seen: Record<string, unknown>[] = [];
    const others: Record<string, unknown>[] = [];
    const link = new CloudLink({
      home: r.sb.home,
      version: "0.0.0-test",
      log: () => {},
      now: r.c.now,
      timers: r.c.timers,
      addresses: () => "",
      handlers: [
        {
          event: (f) => {
            others.push(f);
            return true;
          },
        },
      ],
      makeLink: (p) => {
        const l = new FakeLink(p);
        r.links.push(l);
        return l;
      },
    });
    t.after(() => link.stop());
    r.join();
    link.start();
    const l = r.links.at(-1) as FakeLink;
    l.state = "connected";
    let reply!: (f: Record<string, unknown>) => void;
    let fail!: (err: Error) => void;
    l.answer = () =>
      new Promise((res, rej) => {
        reply = res;
        fail = rej;
      });
    const ends: string[] = [];
    const handlers = {
      onEvent: (f: Record<string, unknown>) => seen.push(f),
      onEnd: (reason: string) => ends.push(reason),
    };
    return {
      link,
      l,
      seen,
      others,
      ends,
      handlers,
      reply: (f: Record<string, unknown>) => reply(f),
      fail: (err: Error) => fail(err),
    };
  }
  const tick = () => new Promise((res) => setImmediate(res));

  // Fails if an event the cloud sends before its reply (the current value) is lost, handed
  // over before the caller has the stream, out of order with later ones, or given to the
  // connection's handlers.
  it("events before the reply: kept, then handed over first, in order", async (t) => {
    const s = streaming(t);
    const opening = s.link.openStream("status.follow", { line: "ops", seat: "dev" }, s.handlers);
    const id = s.l.sent[0]?.id as string;
    assert.deepEqual(s.l.sent[0]?.params, { line: "ops", seat: "dev" });
    s.l.push({ event: "state", stream: id, n: 1 });
    s.reply({ id, ok: true, result: {} });
    const stream = await opening;
    assert.deepEqual(s.seen, [], "not before the caller has it");
    s.l.push({ event: "state", stream: id, n: 2 });
    await tick();
    s.l.push({ event: "state", stream: id, n: 3 });
    assert.deepEqual(
      s.seen.map((f) => f["n"]),
      [1, 2, 3],
    );
    assert.deepEqual(s.others, [], "never the connection's handlers'");
    s.l.push({ event: "sync.changed", line: "ops", version: 2 });
    assert.equal(s.others.length, 1, "events without a stream go on as before");
    // Closed: stream.close sent, nothing more told.
    stream.close();
    assert.deepEqual(s.l.sent.at(-1), { op: "stream.close", params: { stream: id }, id: "2" });
    s.l.push({ event: "state", stream: id, n: 4 });
    assert.equal(s.seen.length, 3);
    assert.equal(s.others.length, 1, "a closed stream's events go nowhere");
    assert.deepEqual(s.ends, []);
  });

  // Fails if the cloud's end is not told once with its reason (also one that came before the
  // caller had the stream, after the kept events), or the connection going does not end every
  // open stream with offline.
  it("ended: the cloud's reason; the connection gone: offline", async (t) => {
    const s = streaming(t);
    const a = s.link.openStream("status.follow", {}, s.handlers);
    const ida = s.l.sent[0]?.id as string;
    s.l.push({ event: "state", stream: ida, n: 1 });
    s.l.push({ event: "end", stream: ida, reason: "released" });
    s.reply({ id: ida, ok: true, result: {} });
    await a;
    await tick();
    assert.deepEqual(
      s.seen.map((f) => f["n"]),
      [1],
    );
    assert.deepEqual(s.ends, ["released"]);
    const b = s.link.openStream("status.follow", {}, s.handlers);
    s.reply({ id: s.l.sent[1]?.id, ok: true, result: {} });
    await b;
    await tick();
    dispatchState(s.l.p.handlers ?? [], "offline", () => {});
    assert.deepEqual(s.ends, ["released", "offline"]);
  });

  // Fails if a refusal is not the cloud's code (or internal with cloud_code for one 4.14 does
  // not have), or no connection is not offline; or a refused stream's events still go anywhere.
  it("refused: the cloud's code; not connected: offline", async (t) => {
    const s = streaming(t);
    const a = s.link.openStream("status.follow", {}, s.handlers);
    s.reply({ id: "1", ok: false, error: { code: "not_found", message: "no" } });
    await assert.rejects(a, { code: "not_found" });
    const b = s.link.openStream("status.follow", {}, s.handlers);
    s.reply({ id: "2", ok: false, error: { code: "not_joined", message: "no" } });
    // A code of 4.14 since 0035: passed on as it is.
    await assert.rejects(b, { code: "not_joined" });
    s.l.push({ event: "state", stream: "1", n: 1 });
    assert.deepEqual(s.seen, []);
    assert.deepEqual(s.others, [], "nor to the connection's handlers");
    // The connection goes while a stream is being opened: offline, and never ended.
    const c = s.link.openStream("status.follow", {}, s.handlers);
    dispatchState(s.l.p.handlers ?? [], "offline", () => {});
    s.fail(new ConnectionLost("gone", "gone"));
    await assert.rejects(c, { code: "offline" });
    s.l.answer = async () => {
      throw new ConnectionLost("gone", "not_connected");
    };
    await assert.rejects(s.link.openStream("status.follow", {}, s.handlers), {
      code: "offline",
    });
    assert.deepEqual(s.ends, [], "never opened: never ended");
  });
});

// Fails if the cache is not claimed for the hub's network, the same before and after it moved.
it("hub.moved followed: the cache claimed for the same network", async (t) => {
  const claims: string[][] = [];
  const cache = { clear: () => {}, claim: (...of: string[]) => claims.push(of) };
  const s = movedRig(t, { cache: cache as never });
  s.first.push({ event: "hub.moved", moved: signMoved(s.old.keyPem, s.content) });
  await new Promise((r) => setImmediate(r));
  const network = `lan:${Buffer.alloc(16, 7).toString("base64url")}`;
  assert.deepEqual(
    claims.map((c) => c[0]),
    [network, network],
  );
  assert.notEqual(claims[0]?.[2], claims[1]?.[2], "at another address");
});

/** A started link pinned to an old LAN hub; a hub.moved to epoch 2 it signed, to push. */
function movedRig(
  t: TestContext,
  extra: Partial<CloudLinkOptions> = {},
  joined: { origin?: string } = {},
) {
  const old = makeCertificate("old-hub");
  const r = rig(t, extra);
  r.join({
    mode: "lan",
    certificate: old.der.toString("base64url"),
    fingerprint: certificateFingerprint(old.der),
    network_id: Buffer.alloc(16, 7).toString("base64url"),
    epoch: 1,
    ...joined,
  });
  r.link.start();
  const at = Math.floor(r.c.now() / 1000);
  const neu = makeCertificate("new-hub");
  const content = {
    v: 1 as const,
    network_id: Buffer.alloc(16, 7).toString("base64url"),
    epoch: 2,
    address: "https://192.0.2.9:7443",
    fingerprint: certificateFingerprint(neu.der),
    certificate: neu.der.toString("base64url"),
    at,
    exp: at + 3600,
  };
  return { r, old, neu, content, first: r.links[0] as FakeLink };
}

describe("a LAN hub looked for by mDNS (5.11 地址变了)", () => {
  /** A hub found, its observed connection a stand-in recording what was asked of it. */
  function seen(der: Buffer, moved: unknown) {
    const asked: string[] = [];
    return {
      asked,
      observed: {
        certificate: der,
        moved: async () => {
          asked.push("moved");
          return moved;
        },
        close: () => asked.push("close"),
      },
    };
  }
  const tick = () => new Promise((res) => setImmediate(res));
  /** `n` connections failed in a row, as the link reports them. */
  const fail = async (m: ReturnType<typeof movedRig>, n: number) => {
    for (let i = 0; i < n; i++) {
      dispatchState(m.first.p.handlers ?? [], "offline", () => {});
      await tick();
    }
  };
  const there = (address: string, network: string) => ({
    address,
    port: 7443,
    networkId: network,
    fingerprint10: "x".repeat(10),
  });

  // Fails if mDNS is asked before 3 failures in a row, or more than once a backoff interval
  // (no multicast at every failure), or the count is not reset by a connection that connects.
  it("after 3 failures; then once a backoff interval; a connection resets it", async (t) => {
    let looks = 0;
    const m = movedRig(t, {
      findHub: {
        discover: async () => {
          looks++;
          return [];
        },
      },
    });
    await fail(m, 2);
    assert.equal(looks, 0);
    await fail(m, 1);
    assert.equal(looks, 1);
    await fail(m, 3);
    assert.equal(looks, 1, "not again within the backoff");
    m.r.c.advance(SEEK_FIRST_MS);
    await fail(m, 1);
    assert.equal(looks, 2);
    dispatchState(m.first.p.handlers ?? [], "connected", () => {});
    await fail(m, 2);
    assert.equal(looks, 2, "counted anew");
  });

  // Fails if a network change (or waking) does not let the hub be looked for at once, the
  // looks' backoff started anew (5.11: a laptop opened on another network finds it quickly).
  it("a network change: looked for again at once", async (t) => {
    let looks = 0;
    const m = movedRig(t, {
      findHub: {
        discover: async () => {
          looks++;
          return [];
        },
      },
    });
    await fail(m, 3);
    assert.equal(looks, 1);
    await fail(m, 1);
    assert.equal(looks, 1, "within the backoff");
    m.r.setAddresses("10.9.9.9");
    m.r.c.advance(CHECK_MS);
    await fail(m, 1);
    assert.equal(looks, 2, "the backoff started anew");
    // From its first step: the next look 30 s on, not the 60 s it had doubled to before.
    m.r.c.advance(SEEK_FIRST_MS);
    await fail(m, 1);
    assert.equal(looks, 3, "30 s on");
  });

  // Fails if batolin device connect does not have the hub looked for at once (0052).
  it("device connect: looked for again at once", async (t) => {
    let looks = 0;
    const discover = async () => {
      looks++;
      return [];
    };
    const m = movedRig(t, { findHub: { discover } });
    await fail(m, 4);
    assert.equal(looks, 1, "within the backoff");
    assert.equal(m.r.link.connect(), "connecting");
    await fail(m, 1);
    assert.equal(looks, 2);
  });

  // Fails if the pinned hub found at another address is not followed by its address alone, or
  // anything is asked on the connection (its hub.moved) when its certificate is the pinned one.
  it("the pinned certificate elsewhere: only the address changes, nothing asked", async (t) => {
    let s: ReturnType<typeof seen> | null = null;
    const m = movedRig(t, {
      findHub: {
        discover: async () => [there("192.0.2.40", m.content.network_id)],
        observe: async () => {
          s = seen(m.old.der, null);
          return s.observed;
        },
      },
    });
    await fail(m, 3);
    await tick();
    const f = readCloudFile(m.r.sb.home);
    assert.ok(f.kind === "present");
    assert.deepEqual(
      [f.file.origin, f.file.fingerprint, f.file.epoch],
      ["https://192.0.2.40:7443", certificateFingerprint(m.old.der), 1],
    );
    assert.deepEqual((s as unknown as ReturnType<typeof seen>).asked, ["close"]);
  });

  // Fails if a hub found with another certificate is pinned unless its hub.moved was signed by
  // the pinned hub, is later, and hands over to the very certificate it presented; or anything
  // but its hub.moved is asked on that connection.
  it("another certificate: only with a hub.moved for it, signed by the pinned hub", async (t) => {
    const stranger = makeCertificate("stranger");
    const cases = (m: ReturnType<typeof movedRig>) => [
      {
        what: "signed by another",
        der: m.neu.der,
        moved: signMoved(stranger.keyPem, m.content),
        followed: false,
      },
      { what: "none", der: m.neu.der, moved: null, followed: false },
      {
        what: "for another certificate",
        der: stranger.der,
        moved: signMoved(m.old.keyPem, m.content),
        followed: false,
      },
      { what: "right", der: m.neu.der, moved: signMoved(m.old.keyPem, m.content), followed: true },
    ];
    for (const i of [0, 1, 2, 3]) {
      let s: ReturnType<typeof seen> | null = null;
      let c: ReturnType<typeof cases>[number] | null = null;
      const m: ReturnType<typeof movedRig> = movedRig(t, {
        findHub: {
          discover: async () => [there("192.0.2.40", m.content.network_id)],
          observe: async () => {
            c = cases(m)[i] as ReturnType<typeof cases>[number];
            s = seen(c.der, c.moved);
            return s.observed;
          },
        },
      });
      await fail(m, 3);
      await tick();
      const cc = c as unknown as ReturnType<typeof cases>[number];
      const f = readCloudFile(m.r.sb.home);
      assert.ok(f.kind === "present");
      if (cc.followed) {
        assert.deepEqual(
          [f.file.origin, f.file.fingerprint, f.file.epoch],
          ["https://192.0.2.40:7443", m.content.fingerprint, 2],
          cc.what,
        );
      } else {
        assert.equal(f.file.fingerprint, certificateFingerprint(m.old.der), cc.what);
        // Said, for doctor (0052), until connected; what its hub.moved is for is not looked at.
        const said = m.r.link.status().not_followed;
        if (cc.what !== "for another certificate") {
          assert.equal(said?.origin, "https://192.0.2.40:7443", cc.what);
          dispatchState(m.first.p.handlers ?? [], "connected", () => {});
          assert.equal(m.r.link.status().not_followed, null);
        }
      }
      assert.deepEqual(
        (s as unknown as ReturnType<typeof seen>).asked,
        ["moved", "close"],
        cc.what,
      );
    }
  });

  // Fails if a found hub that never finishes (holds the connection, never answers) keeps the
  // look from going on: the next one is tried once its time is out, and followed.
  it("one that never finishes: the next tried after its time", async (t) => {
    const tried: string[] = [];
    const m: ReturnType<typeof movedRig> = movedRig(t, {
      findHub: {
        discover: async () => [
          there("192.0.2.40", m.content.network_id),
          there("192.0.2.41", m.content.network_id),
        ],
        observe: async (origin) => {
          tried.push(origin);
          if (origin.includes("192.0.2.40")) return new Promise(() => {});
          return seen(m.old.der, null).observed;
        },
      },
    });
    await fail(m, 3);
    await tick();
    assert.deepEqual(tried, ["https://192.0.2.40:7443"]);
    m.r.c.advance(SEEK_TRY_MS);
    await tick();
    await tick();
    assert.deepEqual(tried, ["https://192.0.2.40:7443", "https://192.0.2.41:7443"]);
    const f = readCloudFile(m.r.sb.home);
    assert.equal(f.kind === "present" ? f.file.origin : null, "https://192.0.2.41:7443");
  });

  // Fails if a look rolls cloud.json back: a later pin written meanwhile (a hub.moved followed
  // while the look went on) is never replaced by what the look found from the older one.
  it("a later pin written meanwhile: not rolled back", async (t) => {
    const m: ReturnType<typeof movedRig> = movedRig(t, {
      findHub: {
        discover: async () => [there("192.0.2.40", m.content.network_id)],
        observe: async () => {
          const on = readCloudFile(m.r.sb.home);
          assert.ok(on.kind === "present");
          writeCloudFile(m.r.sb.home, {
            ...on.file,
            fingerprint: m.content.fingerprint,
            certificate: m.content.certificate,
            epoch: 2,
          });
          return seen(m.old.der, null).observed;
        },
      },
    });
    await fail(m, 3);
    await tick();
    const f = readCloudFile(m.r.sb.home);
    assert.ok(f.kind === "present");
    assert.deepEqual([f.file.epoch, f.file.fingerprint], [2, m.content.fingerprint]);
    assert.match(m.r.logs.join("\n"), /cloud.json changed meanwhile/);
  });

  // Fails if an address a hub may not be at (loopback, link-local, multicast) is tried, or a
  // device reaching its hub on 127.0.0.1 (the hub's own machine) looks for it at all.
  it("addresses not a hub's: not tried; a device on 127.0.0.1: never looks", async (t) => {
    let observed = 0;
    let looked = 0;
    const m: ReturnType<typeof movedRig> = movedRig(t, {
      findHub: {
        discover: async () => {
          looked++;
          return ["127.0.0.1", "fe80::1", "224.0.0.251"].map((a) => there(a, m.content.network_id));
        },
        observe: async () => {
          observed++;
          throw new Error("not to be tried");
        },
      },
    });
    await fail(m, 3);
    await tick();
    assert.deepEqual([looked, observed], [1, 0]);
    const own: ReturnType<typeof movedRig> = movedRig(t, {
      findHub: {
        discover: async () => {
          looked++;
          return [];
        },
      },
    });
    const on = readCloudFile(own.r.sb.home);
    assert.ok(on.kind === "present");
    writeCloudFile(own.r.sb.home, { ...on.file, origin: "https://127.0.0.1:7443" });
    own.r.c.advance(CHECK_MS);
    const link = own.r.links.at(-1) as FakeLink;
    for (let i = 0; i < 3; i++) dispatchState(link.p.handlers ?? [], "offline", () => {});
    await tick();
    assert.equal(looked, 1, "the hub's own machine: not looked for");
  });

  // Fails if hubs advertising the pinned certificate are not tried before the others.
  it("the pinned certificate's first", async (t) => {
    const tried: string[] = [];
    const m: ReturnType<typeof movedRig> = movedRig(t, {
      findHub: {
        discover: async () => [
          there("192.0.2.40", m.content.network_id),
          {
            ...there("192.0.2.41", m.content.network_id),
            fingerprint10: certificateFingerprint(m.old.der).slice(0, 10),
          },
        ],
        observe: async (origin) => {
          tried.push(origin);
          throw new Error("refused");
        },
      },
    });
    await fail(m, 3);
    await tick();
    await tick();
    assert.equal(tried[0], "https://192.0.2.41:7443");
  });

  // Fails if another hub made with the pinned one's key is followed while the pinned one is there,
  // wherever it is: whoever has a backup of it could take its devices (0052). Gone, it is followed.
  it("the pinned certificate there, and another's hub.moved: stays; gone: follows", async (t) => {
    const gone = new Error("nobody there");
    // "back": not there at first, and there again when the other one has been found.
    for (const place of ["same", "elsewhere", "back", "gone"]) {
      let asked = 0;
      const pinnedAt = place === "elsewhere" ? "https://192.0.2.40:7443" : null;
      const m = movedRig(
        t,
        {
          findHub: {
            discover: async () => [
              there("192.0.2.9", m.content.network_id),
              // Advertised as the pinned one: tried first.
              {
                ...there("192.0.2.40", m.content.network_id),
                fingerprint10: certificateFingerprint(m.old.der).slice(0, 10),
              },
            ],
            observe: async (origin) => {
              if (origin === "https://192.0.2.9:7443") {
                return seen(m.neu.der, signMoved(m.old.keyPem, m.content)).observed;
              }
              const own = origin === was?.origin;
              const back = place === "back" && own && ++asked > 1;
              const here = back || (place === "same" ? own : origin === pinnedAt);
              if (!here) throw gone;
              return seen(m.old.der, null).observed;
            },
          },
        },
        { origin: "https://192.0.2.7:7443" },
      );
      const now = () => {
        const f = readCloudFile(m.r.sb.home);
        return f.kind === "present" ? f.file : null;
      };
      const was = now();
      await fail(m, 3);
      for (let i = 0; i < 5; i++) await tick();
      const { origin, fingerprint, epoch } = now() ?? {};
      assert.deepEqual(
        [origin, fingerprint, epoch],
        place === "gone"
          ? ["https://192.0.2.9:7443", m.content.fingerprint, 2]
          : [pinnedAt ?? was?.origin, was?.fingerprint, 1],
        place,
      );
    }
  });

  // Fails if the hub that has no such device is not named by its certificate, by which alone an
  // invitation is told to be of it; or its word outlives the connection it was said on.
  it("the hub has no such device: which hub, and only as long as it is so", async (t) => {
    const m = movedRig(t);
    const link = m.first as { notKnown?: () => boolean };
    assert.equal(m.r.link.knownNotBy(), null);
    link.notKnown = () => true;
    const f = readCloudFile(m.r.sb.home);
    assert.equal(f.kind, "present");
    assert.equal(m.r.link.knownNotBy(), f.kind === "present" ? f.file.fingerprint : "");
    assert.equal(m.r.link.status().not_known, true);
    // batolin's cloud is no hub restored from a backup: not said of it.
    const { file } = (m.r.link as unknown as { current: { file: { mode?: string } } }).current;
    file.mode = "cloud";
    assert.deepEqual([m.r.link.knownNotBy(), m.r.link.status().not_known], [null, false]);
    file.mode = "lan";
    link.notKnown = () => false;
    assert.deepEqual([m.r.link.knownNotBy(), m.r.link.status().not_known], [null, false]);
  });

  // Fails if a device whose hub answers that it waits for a person counts that as failures, and
  // looks for another; or does not say so.
  it("the hub waits for a person: not looked for, and said", async (t) => {
    let looks = 0;
    const discover = async () => {
      looks++;
      return [];
    };
    const m = movedRig(t, { findHub: { discover } });
    const link = m.first as { hubWaits?: () => boolean };
    link.hubWaits = () => true;
    await fail(m, 6);
    assert.deepEqual([looks, m.r.link.status().hub_waiting], [0, true]);
    // Gone then: three failures, as ever.
    link.hubWaits = () => false;
    await fail(m, 2);
    assert.deepEqual([looks, m.r.link.status().hub_waiting], [0, false]);
    await fail(m, 1);
    assert.equal(looks, 1);
  });

  // Fails if a hub of another network found is tried at all.
  it("another network's hub: not tried", async (t) => {
    let observed = 0;
    const m = movedRig(t, {
      findHub: {
        discover: async () => [there("192.0.2.41", "B".repeat(22))],
        observe: async () => {
          observed++;
          throw new Error("not to be tried");
        },
      },
    });
    await fail(m, 3);
    await tick();
    assert.equal(observed, 0);
  });
});

describe("the last connection and the mode (4.14 local.status cloud)", () => {
  // Fails if a connection accepted is not recorded (kept by the caller: the store), or status()
  // does not give it (RFC 3339) and cloud.json's mode.
  it("recorded when connected; given with the mode", async (t) => {
    let kept: { link: string; ms: number } | null = null;
    const m = movedRig(t, {
      lastConnected: {
        get: (link) => (kept?.link === link ? kept.ms : null),
        set: (link, ms) => (kept = { link, ms }),
      },
    });
    assert.equal(m.r.link.status().last_connected_at, null);
    assert.equal(m.r.link.status().mode, "lan");
    dispatchState(m.first.p.handlers ?? [], "connected", () => {});
    // Recorded against the hub's network (the same across a hand-over, as the hub is).
    assert.deepEqual(kept, { link: `lan:${m.content.network_id}`, ms: m.r.c.now() });
    // The first ever, then not: only a device that knew the hub is told it was restored (0052).
    assert.equal(m.r.link.firstConnection(), true);
    dispatchState(m.first.p.handlers ?? [], "connected", () => {});
    assert.equal(m.r.link.firstConnection(), false);
    assert.equal(m.r.link.status().last_connected_at, new Date(m.r.c.now()).toISOString());
  });
});

describe("what a connection takes from cloud.json (5.11)", () => {
  // Fails if a LAN hub's connection is not pinned and backed off to a minute at most, or a public
  // deployment's is either.
  it("a LAN hub: pinned, 60 s at most; a public deployment: neither", () => {
    const cert = makeCertificate("a-hub");
    const lan = connectionOptionsFor({
      ...FILE,
      mode: "lan",
      certificate: cert.der.toString("base64url"),
      fingerprint: certificateFingerprint(cert.der),
      network_id: Buffer.alloc(16, 7).toString("base64url"),
      epoch: 1,
    });
    assert.equal(lan.backoffMaxMs, 60_000);
    assert.ok(lan.tls !== undefined);
    const pub = connectionOptionsFor({ ...FILE });
    assert.deepEqual(pub, {});
  });
});

describe("what the last connection is recorded against (4.14, 5.11)", () => {
  // Fails if a LAN hub's is not its network (another hub's time then shown as this one's), or a
  // public deployment's not its origin.
  it("a LAN hub: its network; a public deployment: its origin", () => {
    const lan = { ...FILE, mode: "lan" as const, network_id: "N".repeat(22) };
    assert.equal(linkOf(lan), `lan:${"N".repeat(22)}`);
    assert.equal(
      linkOf({ ...lan, origin: "https://192.0.2.9:7443" }),
      linkOf(lan),
      "moved: the same",
    );
    assert.equal(linkOf({ ...FILE }), FILE.origin);
  });
});
