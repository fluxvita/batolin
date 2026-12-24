// mDNS for a LAN hub (5.11 "发现", hub/lan/mdns): the wire format read as untrusted input (its
// limits, malformed packets dropped, a fuzz with a fixed seed that never throws), the hub's
// advertisement and discovery over a network made here, what discovery keeps and what it drops,
// and the real UDP sockets on 127.0.0.1 (no test sends to the LAN: 5.11).

import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { listenProblem } from "../../src/hub/lan/addresses.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import {
  type Advertised,
  Advertiser,
  advertisable,
  DISCOVER_MS,
  discover,
  foundForTest,
  instanceName,
  type MdnsEndpoint,
  type MdnsTransport,
  type Peer,
  udpTransportWith,
} from "../../src/hub/lan/mdns/service.ts";
import {
  type DnsRecord,
  decode,
  encode,
  MAX_PACKET,
  type Message,
  SERVICE,
  TYPE,
} from "../../src/hub/lan/mdns/wire.ts";
import { openLanStores, startLanHub } from "../../src/hub/lan/start.ts";
import { LAN, lanInterfaces, lanOnLoopback } from "./lan-on-loopback.ts";
import { freePort } from "./ports.ts";

const NET = "KioqKioqKioqKioqKioqKg";
const FP = "BpHXP1pf7mO7KLVEw7aApGNHpxgVjve4W7vwIotBvQk";
const HUB: Advertised = {
  networkId: NET,
  fingerprint: FP,
  port: 7443,
  addresses: ["192.168.1.20", "fd00::5"],
  network: "192.168.1.0/24",
  interface: "en0",
};

/** A PRNG with a fixed seed (mulberry32): the same packets every run. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The longest a test looks for hubs: it ends once all is in, not by the clock (#586). */
const LONG_MS = 10_000;

/**
 * A network made here: every endpoint's multicast reaches every responder; unicast its peer. It
 * knows what is under way, so that nobody waits by the clock.
 */
function network(askerAddress = "192.168.1.30") {
  const responders = new Map<number, (p: Buffer, from: Peer) => void>();
  const askers = new Map<number, (p: Buffer, from: Peer) => void>();
  const sent: { packet: Buffer; to: string }[] = [];
  let ports = 40000;
  let flying = 0;
  let landed: (() => void) | null = null;
  const fly = (deliver: () => void) => {
    flying++;
    setImmediate(() => {
      deliver();
      if (--flying === 0) landed?.();
    });
  };
  const transport: MdnsTransport = async ({ responder }, onPacket) => {
    const port = responder ? 5353 : ++ports;
    const self: Peer = { address: responder ? "192.168.1.20" : askerAddress, port };
    (responder ? responders : askers).set(port, onPacket);
    const endpoint: MdnsEndpoint = {
      multicast: (packet) => {
        sent.push({ packet, to: "multicast" });
        if (!responder) asked = true;
        for (const [p, f] of [...responders, ...askers]) {
          if (p !== port) fly(() => f(packet, self));
        }
      },
      unicast: (packet, to) => {
        sent.push({ packet, to: `${to.address}:${to.port}` });
        const f = askers.get(to.port) ?? responders.get(to.port);
        if (f !== undefined) fly(() => f(packet, self));
      },
      close: async () => {
        (responder ? responders : askers).delete(port);
      },
    };
    return endpoint;
  };
  let asked = false;
  /** Once a question is out, and everything sent since, the answers too, has arrived. */
  const settled = () =>
    new Promise<void>((resolve) => {
      asked = false;
      landed = () => {
        if (!asked) return;
        landed = null;
        resolve();
      };
    });
  /** discover, ended as soon as nothing is under way any more. */
  const search = () => {
    const over = new AbortController();
    void settled().then(() => over.abort());
    return discover({ transport, signal: over.signal, timeoutMs: LONG_MS });
  };
  return { transport, sent, settled, search };
}

const valid = (): Buffer =>
  encode({
    id: 7,
    response: true,
    questions: [],
    answers: [{ name: SERVICE, type: TYPE.PTR, target: `x.${SERVICE}`, ttl: 120, flush: false }],
    additional: [
      {
        name: `x.${SERVICE}`,
        type: TYPE.SRV,
        priority: 0,
        weight: 0,
        port: 7443,
        target: "x.local",
        ttl: 120,
        flush: true,
      },
      { name: `x.${SERVICE}`, type: TYPE.TXT, strings: ["n=a", "f=b"], ttl: 120, flush: true },
      { name: "x.local", type: TYPE.A, address: "192.0.2.7", ttl: 120, flush: true },
      { name: "x.local", type: TYPE.AAAA, address: "fd00:0:0:0:0:0:0:5", ttl: 120, flush: true },
    ],
  });

describe("the wire format (RFC 1035, 6762), read as untrusted input", () => {
  // Fails if what is written is not read back as it was: names, types, flags, each record type.
  it("written, read back", () => {
    const m = decode(valid()) as Message;
    assert.ok(m !== null);
    assert.equal(m.id, 7);
    assert.equal(m.response, true);
    assert.deepEqual(
      m.additional.map((r) => r.type),
      [TYPE.SRV, TYPE.TXT, TYPE.A, TYPE.AAAA],
    );
    const aaaa = m.additional[3] as { address: string };
    assert.equal(aaaa.address, "fd00:0:0:0:0:0:0:5");
    assert.deepEqual((m.additional[1] as { strings: string[] }).strings, ["n=a", "f=b"]);
  });

  // Fails if a name made of a pointer back is not followed; or one pointing forward, to itself,
  // or in a chain longer than the limit is.
  it("compression: back only, bounded", () => {
    const header = Buffer.from([0, 1, 0x84, 0, 0, 0, 0, 2, 0, 0, 0, 0]);
    const name = Buffer.from([5, ...Buffer.from("local"), 0]);
    const rec = (n: Buffer) =>
      Buffer.concat([n, Buffer.from([0, 1, 0, 1, 0, 0, 0, 10, 0, 4, 1, 2, 3, 4])]);
    const ok = Buffer.concat([header, rec(name), rec(Buffer.from([0xc0, 12]))]);
    const m = decode(ok);
    assert.deepEqual(
      m?.answers.map((r) => r.name),
      ["local", "local"],
    );
    const self = Buffer.concat([
      header,
      rec(name),
      rec(Buffer.from([0xc0, 12 + rec(name).length])),
    ]);
    assert.equal(decode(self), null, "a pointer to itself");
    // A pointer forward to a name that is there (the second record's): refused all the same.
    const first = rec(Buffer.from([0xc0, 12 + 16]));
    assert.equal(first.length, 16);
    const forward = Buffer.concat([header, first, rec(name)]);
    assert.equal(decode(forward), null, "a pointer forward");
  });

  // Fails if a packet past any limit, or cut short, is read: too large, too many records, a
  // label or name too long, a record running past the packet or a name past its record.
  it("past the limits, or cut short: dropped", () => {
    const v = valid();
    assert.equal(decode(Buffer.alloc(MAX_PACKET + 1)), null, "too large");
    assert.equal(decode(v.subarray(0, v.length - 3)), null, "cut short");
    // 65 answers, each a whole record: refused for their number alone (64 are read).
    const record = Buffer.from([1, 0x61, 0, 0, 1, 0, 1, 0, 0, 0, 10, 0, 4, 1, 2, 3, 4]);
    const answers = (n: number) =>
      Buffer.concat([
        Buffer.from([0, 1, 0x84, 0, 0, 0, 0, n, 0, 0, 0, 0]),
        ...Array(n).fill(record),
      ]);
    assert.equal(decode(answers(64))?.answers.length, 64);
    assert.equal(decode(answers(65)), null, "too many records");
    const label = Buffer.concat([
      Buffer.from([0, 1, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]),
      Buffer.from([64]),
      Buffer.alloc(64, 0x61),
      Buffer.from([0, 0, 1, 0, 1, 0, 0, 0, 10, 0, 4, 1, 2, 3, 4]),
    ]);
    assert.equal(decode(label), null, "a label of 64");
    const long = Buffer.concat([
      Buffer.from([0, 1, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]),
      ...Array.from({ length: 5 }, () =>
        Buffer.concat([Buffer.from([60]), Buffer.alloc(60, 0x61)]),
      ),
      Buffer.from([0, 0, 1, 0, 1, 0, 0, 0, 10, 0, 4, 1, 2, 3, 4]),
    ]);
    assert.equal(decode(long), null, "a name over 255");
    assert.equal(decode(Buffer.alloc(11)), null, "shorter than a header");
  });

  // Fails if any packet, random or a valid one mutated, makes reading throw (rather than be
  // dropped), or takes long: a fixed seed, so a failure comes again the same.
  it("a fuzz with a fixed seed: never throws, never slow", () => {
    const rand = prng(0x5eed);
    const base = valid();
    const started = Date.now();
    for (let i = 0; i < 20_000; i++) {
      let p: Buffer;
      if (i % 2 === 0) {
        p = Buffer.from(
          Array.from({ length: Math.floor(rand() * 600) }, () => Math.floor(rand() * 256)),
        );
      } else {
        p = Buffer.from(base);
        const flips = 1 + Math.floor(rand() * 8);
        for (let k = 0; k < flips; k++) p[Math.floor(rand() * p.length)] = Math.floor(rand() * 256);
        if (rand() < 0.2) p = p.subarray(0, Math.floor(rand() * p.length));
      }
      decode(p);
    }
    assert.ok(Date.now() - started < 10_000, "bounded");
  });
});

describe("a hub's advertisement and discovery (5.11 发现)", () => {
  // Fails if a hub advertised is not found with its address(es), port, network and
  // fingerprint's first 10; or its instance carries text for people.
  it("advertised, then found", async () => {
    const n = network();
    const ad = new Advertiser({ transport: n.transport, log: () => {} });
    await ad.start(HUB);
    const hubs = await n.search();
    await ad.stop();
    assert.deepEqual(hubs.map((h) => [h.address, h.port, h.networkId, h.fingerprint10]).sort(), [
      ["192.168.1.20", 7443, NET, FP.slice(0, 10)],
      ["fd00::5", 7443, NET, FP.slice(0, 10)],
    ]);
    assert.equal(instanceName(NET, FP), `${NET.slice(0, 10)}-${FP.slice(0, 10)}`);
  });

  // Fails if an asker on a port of its own (legacy unicast) is answered by multicast instead of
  // to it alone, with its id, its question and TTL 10; or a question for something else is
  // answered at all.
  it("a legacy unicast asker: answered alone; another question: not answered", async () => {
    const n = network();
    let now = Date.now();
    const ad = new Advertiser({ transport: n.transport, log: () => {}, now: () => now });
    await ad.start(HUB);
    const before = n.sent.length;
    await n.search();
    const answer = n.sent.slice(before).find((s) => s.to !== "multicast");
    assert.ok(answer !== undefined, "answered by unicast");
    const m = decode(answer.packet) as Message;
    assert.equal(m.questions[0]?.name, SERVICE);
    assert.ok([...m.answers, ...m.additional].every((r) => r.ttl === 10));
    const asker = await n.transport({ responder: false }, () => {});
    /** What is sent once `name` is asked for, the question itself too. */
    const sentFor = async (name: string) => {
      // Past the gap in which an address is not answered again, whatever it asks.
      now += 60_000;
      const already = n.sent.length;
      const settled = n.settled();
      const questions = [{ name, type: TYPE.PTR, unicast: true }];
      asker.multicast(encode({ id: 9, response: false, questions, answers: [], additional: [] }));
      await settled;
      return n.sent.length - already;
    };
    assert.equal(await sentFor("_http._tcp.local"), 1, "only the question itself");
    assert.equal(await sentFor(SERVICE), 2, "asked the same way for the hub's: answered");
    await asker.close();
    await ad.stop();
  });

  // Fails if stopping does not say goodbye (TTL 0), or a change does not say goodbye to the old
  // address and announce the new.
  it("goodbye when stopped; a change: the old said goodbye, the new announced", async () => {
    const n = network();
    const ad = new Advertiser({ transport: n.transport, log: () => {} });
    await ad.start(HUB);
    ad.update({ ...HUB, addresses: ["192.168.1.21"] });
    await ad.stop();
    const announced = n.sent
      .filter((s) => s.to === "multicast")
      .map((s) => decode(s.packet) as Message);
    const addrs = (m: Message) =>
      m.additional
        .filter((r) => r.type === TYPE.A)
        .map((r) => [(r as { address: string }).address, r.ttl]);
    assert.deepEqual(announced.map(addrs), [
      [["192.168.1.20", 120]],
      [["192.168.1.20", 0]],
      [["192.168.1.21", 120]],
      [["192.168.1.21", 0]],
    ]);
  });

  // Fails if discovery keeps an instance whose TXT is not a hub's (another network id form, a
  // fingerprint not 10 characters), whose name is not the one its TXT makes, or keeps more than
  // its bound from a flood.
  it("what is not a hub's dropped; a flood bounded", async () => {
    const n = network();
    const forged = (name: string, strings: string[], address = "192.0.2.9") =>
      encode({
        id: 0,
        response: true,
        questions: [],
        answers: [
          { name: SERVICE, type: TYPE.PTR, target: `${name}.${SERVICE}`, ttl: 120, flush: false },
        ],
        additional: [
          {
            name: `${name}.${SERVICE}`,
            type: TYPE.SRV,
            priority: 0,
            weight: 0,
            port: 7443,
            target: `${name}.local`,
            ttl: 120,
            flush: true,
          },
          { name: `${name}.${SERVICE}`, type: TYPE.TXT, strings, ttl: 120, flush: true },
          { name: `${name}.local`, type: TYPE.A, address, ttl: 120, flush: true },
        ],
      });
    const good = instanceName(NET, FP);
    const liar = await n.transport({ responder: true }, (_p, from) => {
      liar.unicast(
        forged("Hello-Click-Me", [`n=${NET}`, `f=${FP.slice(0, 10)}`], "198.51.100.1"),
        from,
      );
      liar.unicast(forged(good, ["n=short", `f=${FP.slice(0, 10)}`]), from);
      liar.unicast(forged(good, [`n=${NET}`, "f=abc"]), from);
      for (let i = 0; i < 100; i++) {
        liar.unicast(forged(good, [`n=${NET}`, `f=${FP.slice(0, 10)}`], `192.0.2.${i}`), from);
      }
    });
    const hubs = await n.search();
    await liar.close();
    assert.ok(hubs.length <= 32, String(hubs.length));
    assert.ok(hubs.length > 0);
    assert.ok(hubs.every((h) => h.networkId === NET && h.fingerprint10 === FP.slice(0, 10)));
    // An instance not named as its TXT makes it: not kept, whatever its TXT says.
    assert.ok(!hubs.some((h) => h.address === "198.51.100.1"));
  });

  // Fails if the real sockets (dgram, IPv4) do not carry a question and its unicast answer:
  // on 127.0.0.1, a port of the test's own, no group (a test never sends to the LAN).
  it("real UDP on 127.0.0.1: found", async () => {
    // Off the ephemeral range (ports.ts): no other socket is given it meanwhile.
    const port = await freePort("127.0.0.1");
    const transport = udpTransportWith({
      port,
      v4: "127.0.0.1",
      v6: null,
      join: false,
      bind4: "127.0.0.1",
    });
    const ad = new Advertiser({ transport, log: () => {} });
    await ad.start({ ...HUB, addresses: ["192.168.1.20"], network: "127.0.0.0/8" });
    // Over with the first answer, which has all of it.
    const over = new AbortController();
    const hearing: MdnsTransport = (as, onPacket) =>
      transport(as, (packet, from) => {
        onPacket(packet, from);
        over.abort();
      });
    const hubs = await discover({
      transport: hearing,
      signal: over.signal,
      timeoutMs: LONG_MS,
    });
    await ad.stop();
    assert.deepEqual(
      hubs.map((h) => [h.address, h.port]),
      [["192.168.1.20", 7443]],
    );
    assert.equal(DISCOVER_MS, 2000);
  });
});

describe("the hub advertises with a LAN address only (5.11)", () => {
  /** A hub initialized in a directory of the test's own, listening on `address`. */
  async function hubOn(
    t: import("node:test").TestContext,
    address: string,
    transport: MdnsTransport,
  ) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-mdns-")));
    chmodSync(dir, 0o700);
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const hub = initHub(dir, {
      networkId: NET,
      // The same port on both addresses, off the ephemeral range (ports.ts).
      port: await freePort("127.0.0.1", "::1"),
      listen: { address, explicit: true, interface: null, network: null, gateway: null },
    });
    const s = openLanStores(dir);
    s.relay.close();
    s.control.close();
    const started = await startLanHub(dir, {
      log: () => {},
      mdns: transport,
      interfaces: lanInterfaces,
    });
    t.after(() => started.close());
    return { hub, started };
  }

  // Fails if a hub on a LAN address does not advertise itself (its network, fingerprint, port and
  // that address), or does not say goodbye when it closes; or one on loopback (::1 here, as the
  // tests' hubs) advertises at all.
  it("a LAN address: advertised, goodbye on close; loopback: nothing", async (t) => {
    const asked = lanOnLoopback(t);
    const n = network();
    const { hub, started } = await hubOn(t, LAN.address, n.transport);
    assert.ok(asked.includes(LAN.address), "it listens on its LAN address");
    assert.ok(n.sent.length > 0, "advertised");
    const first = decode((n.sent[0] as { packet: Buffer }).packet) as Message;
    const srv = first.additional.find((r) => r.type === TYPE.SRV) as { port: number };
    const a = first.additional.find((r) => r.type === TYPE.A) as { address: string };
    assert.deepEqual([srv.port, a.address], [started.port, LAN.address]);
    assert.ok(first.answers[0]?.type === TYPE.PTR);
    assert.match(JSON.stringify(first), new RegExp(hub.file.certificate.fingerprint.slice(0, 10)));
    await started.close();
    const last = decode((n.sent.at(-1) as { packet: Buffer }).packet) as Message;
    assert.ok(
      last.additional.every((r) => r.ttl === 0),
      "goodbye",
    );
    const quiet = network();
    await hubOn(t, "::1", quiet.transport);
    assert.equal(quiet.sent.length, 0, "loopback: not advertised");
  });
});

describe("who a hub answers, and how often (5.11, RFC 6762 11)", () => {
  const question = (id = 9) =>
    encode({
      id,
      response: false,
      questions: [{ name: SERVICE, type: TYPE.PTR, unicast: true }],
      answers: [],
      additional: [],
    });
  /** What an endpoint at `address` (a port of its own) gets back for `packets`. */
  async function asked(address: string, packets: Buffer[]) {
    const n = network(address);
    const ad = new Advertiser({ transport: n.transport, log: () => {} });
    await ad.start(HUB);
    const got: Message[] = [];
    const asker = await n.transport({ responder: false }, (p) => {
      const m = decode(p);
      if (m !== null) got.push(m);
    });
    const before = n.sent.length;
    for (const p of packets) asker.multicast(p);
    await new Promise((r) => setTimeout(r, 30));
    await asker.close();
    await ad.stop();
    return { got, after: n.sent.slice(before) };
  }

  // Fails if a hub answers an asker that is not on its network nor link-local (a VPN's, a
  // public interface's: it would tell them its network and address), or not one on its network.
  it("its network and link-local only", async () => {
    assert.equal((await asked("10.8.0.2", [question()])).got.length, 0, "a VPN's address");
    assert.equal((await asked("203.0.113.9", [question()])).got.length, 0, "a public one");
    assert.equal((await asked("192.168.1.77", [question()])).got.length, 1, "its network");
    assert.equal((await asked("fe80::1%en0", [question()])).got.length, 1, "link-local");
  });

  // Fails if one asker is answered more than once a second (reflection), or a response is
  // answered at all (two hubs would set each other off).
  it("once a second per asker; a response never answered", async () => {
    assert.equal(
      (await asked("192.168.1.77", [question(1), question(2), question(3)])).got.length,
      1,
    );
    const response = encode({
      id: 0,
      response: true,
      questions: [{ name: SERVICE, type: TYPE.PTR, unicast: false }],
      answers: [],
      additional: [],
    });
    const r = await asked("192.168.1.77", [response]);
    assert.equal(r.got.length, 0);
    // Nothing sent but the asker's own packet (and the hub's goodbye when it stopped).
    assert.equal(
      r.after.filter((s) => decode(s.packet)?.additional.some((x) => x.ttl > 0)).length,
      0,
    );
  });

  // Fails if the question in an answer is the asker's own (written back as it came, it can be
  // anything) rather than the hub's.
  it("the answer's question is the hub's own", async () => {
    const theirs = encode({
      id: 4,
      response: false,
      questions: [
        { name: SERVICE, type: TYPE.PTR, unicast: true },
        { name: "evil.example", type: TYPE.A, unicast: true },
      ],
      answers: [],
      additional: [],
    });
    const { got } = await asked("192.168.1.77", [theirs]);
    assert.deepEqual(
      got[0]?.questions.map((q) => q.name),
      [SERVICE],
    );
  });

  // Fails if a hub on loopback, in any spelling, would advertise; or such a spelling may be
  // listened on.
  it("loopback in any spelling: never advertised; one spelling of IPv6 only", () => {
    for (const a of ["::1", "127.0.0.5", "::ffff:127.0.0.1"])
      assert.equal(advertisable(a), false, a);
    assert.equal(advertisable("192.168.1.20"), true);
    assert.equal(advertisable(null), false);
    assert.match(String(listenProblem("0:0:0:0:0:0:0:1")), /normal form/);
    assert.match(String(listenProblem("::0001")), /normal form/);
    assert.equal(listenProblem("fd00::5"), null);
  });
});

describe("what discovery takes (5.11)", () => {
  // Fails if discovery takes an answer not to its question (another id, not from the mDNS
  // port), or an address no hub may be at (loopback, link-local without a zone, multicast).
  it("its question's answers only; a hub's addresses only", async () => {
    const n = network();
    const answer = (id: number, address: string) =>
      encode({
        id,
        response: true,
        questions: [],
        answers: [
          {
            name: SERVICE,
            type: TYPE.PTR,
            target: `${instanceName(NET, FP)}.${SERVICE}`,
            ttl: 10,
            flush: false,
          },
        ],
        additional: [
          {
            name: `${instanceName(NET, FP)}.${SERVICE}`,
            type: TYPE.SRV,
            priority: 0,
            weight: 0,
            port: 7443,
            target: "h.local",
            ttl: 10,
            flush: true,
          },
          {
            name: `${instanceName(NET, FP)}.${SERVICE}`,
            type: TYPE.TXT,
            strings: [`n=${NET}`, `f=${FP.slice(0, 10)}`],
            ttl: 10,
            flush: true,
          },
          isIP(address) === 6
            ? { name: "h.local", type: TYPE.AAAA, address, ttl: 10, flush: true }
            : { name: "h.local", type: TYPE.A, address, ttl: 10, flush: true },
        ],
      });
    let theirId = 0;
    // On a port of its own (not the mDNS port): only answers carrying the question's id count.
    const liar = await n.transport({ responder: false }, (p, from) => {
      const q = decode(p);
      if (q === null || q.response) return;
      theirId = q.id;
      // Answered from port 40999 (not the mDNS port) with another id: not taken.
      liar.unicast(answer(theirId + 1, "192.0.2.10"), from);
      for (const a of ["127.0.0.1", "fe80:0:0:0:0:0:0:1", "224.0.0.251"])
        liar.unicast(answer(theirId, a), from);
      liar.unicast(answer(theirId, "192.0.2.11"), from);
    });
    const hubs = await n.search();
    await liar.close();
    assert.deepEqual(
      hubs.map((h) => h.address),
      ["192.0.2.11"],
    );
  });

  // Fails if a flood of TXT and SRV records for one instance is gone through as a product
  // (hundreds by hundreds): it is cut to a few of each.
  it("a flood for one instance: bounded work", () => {
    const full = `${instanceName(NET, FP)}.${SERVICE}`;
    // Each one valid (the instance's own TXT, one port, one address): without a bound, every TXT
    // by every SRV would be gone through, each address checked.
    const records = [
      { name: SERVICE, type: TYPE.PTR, target: full, ttl: 10, flush: false },
      ...Array.from({ length: 400 }, () => ({
        name: full,
        type: TYPE.TXT,
        strings: [`n=${NET}`, `f=${FP.slice(0, 10)}`],
        ttl: 10,
        flush: true,
      })),
      ...Array.from({ length: 400 }, () => ({
        name: full,
        type: TYPE.SRV,
        priority: 0,
        weight: 0,
        port: 7443,
        target: "h.local",
        ttl: 10,
        flush: true,
      })),
      { name: "h.local", type: TYPE.A, address: "192.0.2.5", ttl: 10, flush: true },
    ] as DnsRecord[];
    // The work counted by the records' reads, not by the clock: a few for each record at most,
    // where the product would be a hundred and sixty thousand.
    let reads = 0;
    const counted = records.map(
      (r) =>
        new Proxy(r, {
          get(of, key) {
            reads += 1;
            return Reflect.get(of, key);
          },
        }),
    );
    foundForTest(counted);
    assert.ok(reads > 0 && reads < 20 * records.length, `${reads} reads`);
  });
});

describe("a goodbye on real sockets (5.11)", () => {
  // Fails if a hub's goodbye (TTL 0) is not actually sent before its sockets close (a send
  // waits for the system, and a socket closed at once drops it): on 127.0.0.1, never the LAN.
  it("stop: the goodbye reaches the network", async (t) => {
    const listener = createSocket("udp4");
    const got: Message[] = [];
    listener.on("message", (p) => {
      const m = decode(p);
      if (m !== null) got.push(m);
    });
    await new Promise<void>((r) => listener.bind(0, "127.0.0.1", () => r()));
    t.after(() => listener.close());
    const sendPort = (listener.address() as { port: number }).port;
    // Off the ephemeral range (ports.ts): no other socket is given it meanwhile.
    const port = await freePort("127.0.0.1");
    const transport = udpTransportWith({
      port,
      v4: "127.0.0.1",
      v6: null,
      join: false,
      bind4: "127.0.0.1",
      sendPort,
    });
    const ad = new Advertiser({ transport, log: () => {} });
    await ad.start({ ...HUB, addresses: ["192.168.1.20"] });
    await ad.stop();
    const goodbye = () =>
      got.length >= 2 && (got.at(-1) as Message).additional.every((r) => r.ttl === 0);
    for (const end = Date.now() + 10_000; !goodbye() && Date.now() < end; ) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(goodbye(), `the last a goodbye, of ${got.length}`);
  });
});
