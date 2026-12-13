// A LAN hub's mDNS advertisement and its discovery (5.11 "发现"): one service type,
// `_batolin._tcp.local`. The hub advertises an instance named `<network_id's first 10>-<the
// certificate fingerprint's first 10>` (no text for people: anything advertised is anyone's to
// fill), a TXT of n=<network_id> and f=<fingerprint's first 10>, its port and its LAN address(es).
// Discovery asks for the service from a port of its own (an ephemeral one: RFC 6762 6.7 has the
// answer sent back to it by unicast) and gathers what comes within a time.
//
// What is advertised is not trusted by anyone: a hub is recognized by its check code, pairing
// code or pinned certificate, never by being found (5.11). The packets read here are read as
// untrusted input (wire.ts); what discovery keeps is checked for its form and bounded in count.
//
// A hub answers only on its chosen interface, only askers on its own network or link-local (RFC
// 6762 11: never one on a VPN or a public interface), at most once a second for the group and
// once a second for each asker (no reflection), and never a response (two hubs do not set each
// other off). Its goodbye is sent before its sockets close.

import { randomInt } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { BlockList, isIP } from "node:net";
import { movedAddressProblem } from "../moved.ts";
import {
  type DnsRecord,
  decode,
  encode,
  MDNS_PORT,
  MDNS_V4,
  MDNS_V6,
  type Message,
  SERVICE,
  sameName,
  TYPE,
} from "./wire.ts";

/** Where a packet came from. */
export interface Peer {
  address: string;
  port: number;
}

/** A pair of UDP sockets (IPv4, and IPv6 where there is one), as advertising or asking needs. */
export interface MdnsEndpoint {
  /** To the mDNS groups, at the mDNS port (on the chosen interface when a responder's). */
  multicast(packet: Buffer): void;
  /** To one peer (a legacy unicast asker). */
  unicast(packet: Buffer, to: Peer): void;
  /** Closed once what was sent has gone (or a short time has passed). */
  close(): Promise<void>;
}

/** The interface a responder speaks on: its IPv4 address, its name (IPv6's scope). */
export interface MdnsInterface {
  v4: string | null;
  name: string | null;
}

/**
 * Opens an endpoint: on the mDNS port joined to its groups on `iface` (`responder`), or on a
 * port of its own.
 */
export type MdnsTransport = (
  o: { responder: boolean; iface?: MdnsInterface },
  onPacket: (packet: Buffer, from: Peer) => void,
) => Promise<MdnsEndpoint>;

/** The instance a hub advertises (5.11): no text for people. */
export function instanceName(networkId: string, fingerprint: string): string {
  return `${networkId.slice(0, 10)}-${fingerprint.slice(0, 10)}`;
}

const LOOPBACK = (() => {
  const b = new BlockList();
  b.addSubnet("127.0.0.0", 8, "ipv4");
  b.addAddress("::1", "ipv6");
  return b;
})();

/** Whether a hub listening on `address` advertises (5.11: never on loopback, in any spelling). */
export function advertisable(address: string | null): address is string {
  if (address === null) return false;
  const family = isIP(address);
  if (family === 0) return false;
  return !LOOPBACK.check(address, family === 6 ? "ipv6" : "ipv4");
}

/** What a hub advertises. */
export interface Advertised {
  networkId: string;
  /** Its certificate's fingerprint (the text form, 4.15). */
  fingerprint: string;
  port: number;
  /** Its LAN addresses (never loopback: a hub on loopback only does not advertise). */
  addresses: string[];
  /** Its network (CIDR), from hub.json; null: the address's /24 (IPv4) or /64 (IPv6). */
  network: string | null;
  /** Its interface's name (IPv6's scope), or null. */
  interface: string | null;
}

/** A record's time to live (RFC 6762 10: 120 s for host records; the same for all here). */
const TTL_S = 120;
/** For a legacy unicast asker (RFC 6762 6.7: 10 s at most). */
const UNICAST_TTL_S = 10;
/** The least time between two answers to the group, and to one asker. */
const ANSWER_GAP_MS = 1000;
/** The most askers remembered for that (more: forgotten, all of them). */
const ASKERS_KEPT = 1024;
/** The least time between two log lines of failures. */
const LOG_GAP_MS = 60_000;

function records(a: Advertised, ttl: number): { answers: DnsRecord[]; additional: DnsRecord[] } {
  const instance = instanceName(a.networkId, a.fingerprint);
  const full = `${instance}.${SERVICE}`;
  const host = `${instance}.local`;
  return {
    answers: [{ name: SERVICE, type: TYPE.PTR, target: full, ttl, flush: false }],
    additional: [
      {
        name: full,
        type: TYPE.SRV,
        priority: 0,
        weight: 0,
        port: a.port,
        target: host,
        ttl,
        flush: true,
      },
      {
        name: full,
        type: TYPE.TXT,
        strings: [`n=${a.networkId}`, `f=${a.fingerprint.slice(0, 10)}`],
        ttl,
        flush: true,
      },
      ...a.addresses.map(
        (address): DnsRecord =>
          isIP(address) === 6
            ? { name: host, type: TYPE.AAAA, address, ttl, flush: true }
            : { name: host, type: TYPE.A, address, ttl, flush: true },
      ),
    ],
  };
}

/** Whether `m` asks for this service, or this instance by name. */
function asksFor(m: Message, a: Advertised): boolean {
  const instance = instanceName(a.networkId, a.fingerprint);
  return m.questions.some(
    (q) =>
      (sameName(q.name, SERVICE) && (q.type === TYPE.PTR || q.type === TYPE.ANY)) ||
      sameName(q.name, `${instance}.${SERVICE}`) ||
      sameName(q.name, `${instance}.local`),
  );
}

/** The askers a hub answers: its own network, and link-local (RFC 6762 11). */
function askers(a: Advertised): BlockList {
  const b = new BlockList();
  b.addSubnet("169.254.0.0", 16, "ipv4");
  b.addSubnet("fe80::", 10, "ipv6");
  const [net, bits] = (a.network ?? "").split("/");
  if (net !== undefined && bits !== undefined && isIP(net) !== 0) {
    b.addSubnet(net, Number(bits), isIP(net) === 6 ? "ipv6" : "ipv4");
  } else {
    for (const address of a.addresses) {
      if (isIP(address) === 6) b.addSubnet(address, 64, "ipv6");
      else if (isIP(address) === 4) b.addSubnet(address, 24, "ipv4");
    }
  }
  return b;
}

/**
 * A hub's advertisement: answers questions for the service, announces itself when started or
 * changed, says goodbye (TTL 0) when stopped. Never throws past itself: what fails is logged
 * (at most once a minute, never with what a packet said).
 */
export class Advertiser {
  private endpoint: MdnsEndpoint | null = null;
  private current: Advertised | null = null;
  private allowed: BlockList | null = null;
  private lastGroupAnswer = 0;
  private readonly lastAnswer = new Map<string, number>();
  private lastLog = 0;
  private readonly o: {
    transport?: MdnsTransport;
    log: (line: string) => void;
    now?: () => number;
  };
  constructor(o: { transport?: MdnsTransport; log: (line: string) => void; now?: () => number }) {
    this.o = o;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private fault(what: string, err: unknown): void {
    if (this.now() - this.lastLog < LOG_GAP_MS) return;
    this.lastLog = this.now();
    this.o.log(`mdns: ${what} failed (${err instanceof Error ? err.name : "error"})`);
  }

  async start(a: Advertised): Promise<void> {
    this.current = a;
    this.allowed = askers(a);
    const v4 = a.addresses.find((x) => isIP(x) === 4) ?? null;
    try {
      this.endpoint = await (this.o.transport ?? udpTransport)(
        { responder: true, iface: { v4, name: a.interface } },
        (p, from) => this.answer(p, from),
      );
    } catch (err) {
      this.fault("advertising", err);
      return;
    }
    this.announce(a, TTL_S);
  }

  /** The address or port changed: the old records said goodbye, the new ones announced. */
  update(a: Advertised): void {
    const before = this.current;
    this.current = a;
    this.allowed = askers(a);
    if (before !== null) this.announce(before, 0);
    this.announce(a, TTL_S);
  }

  /** Goodbye said (TTL 0), then the sockets closed once it has gone. */
  async stop(): Promise<void> {
    const endpoint = this.endpoint;
    if (this.current !== null) this.announce(this.current, 0);
    this.endpoint = null;
    this.current = null;
    await endpoint?.close();
  }

  private announce(a: Advertised, ttl: number): void {
    try {
      this.endpoint?.multicast(
        encode({ id: 0, response: true, questions: [], ...records(a, ttl) }),
      );
    } catch (err) {
      this.fault("announcing", err);
    }
  }

  private answer(packet: Buffer, from: Peer): void {
    const a = this.current;
    if (a === null) return;
    // Only askers on its own network, or link-local (never a VPN's or a public interface's).
    const address = from.address.replace(/%.*$/, "");
    const family = isIP(address);
    if (family === 0 || !this.allowed?.check(address, family === 6 ? "ipv6" : "ipv4")) return;
    const m = decode(packet);
    // A response is never answered (two hubs would set each other off).
    if (m === null || m.response || !asksFor(m, a)) return;
    const now = this.now();
    try {
      if (from.port !== MDNS_PORT) {
        // A legacy unicast asker (RFC 6762 6.7): to it alone, once a second at most, its id and
        // the question this answers (its own, never echoed: they are not ours to write).
        if (now - (this.lastAnswer.get(address) ?? 0) < ANSWER_GAP_MS) return;
        if (this.lastAnswer.size >= ASKERS_KEPT) this.lastAnswer.clear();
        this.lastAnswer.set(address, now);
        this.endpoint?.unicast(
          encode({
            id: m.id,
            response: true,
            questions: [{ name: SERVICE, type: TYPE.PTR, unicast: false }],
            ...records(a, UNICAST_TTL_S),
          }),
          from,
        );
        return;
      }
      if (now - this.lastGroupAnswer < ANSWER_GAP_MS) return;
      this.lastGroupAnswer = now;
      this.endpoint?.multicast(
        encode({ id: 0, response: true, questions: [], ...records(a, TTL_S) }),
      );
    } catch (err) {
      this.fault("answering", err);
    }
  }
}

/** A hub found: one address of it, its port, its network and fingerprint's first 10. */
export interface Found {
  address: string;
  port: number;
  networkId: string;
  fingerprint10: string;
}

/** How long discovery listens by default (5.11: initial value 2 s). */
export const DISCOVER_MS = 2000;
/** The most hubs (address and port) discovery keeps: a flood of answers is not kept. */
const MAX_FOUND = 32;
/** The most instances, and records of a kind for one name, weighed. */
const MAX_INSTANCES = 64;
const MAX_PER_NAME = 8;

const NETWORK_ID = /^[A-Za-z0-9_-]{22}$/;
const FINGERPRINT10 = /^[A-Za-z0-9_-]{10}$/;

/** Tests only: found() as it is. */
export const foundForTest = (answers: DnsRecord[]): Found[] => found(answers);

/** What the answers gathered say, each instance checked for its form and its own name. */
function found(answers: DnsRecord[]): Found[] {
  // Indexed by name and kind, a few of each: no product of floods to go through.
  const index = new Map<string, DnsRecord[]>();
  const instances: string[] = [];
  for (const r of answers) {
    if (r.type === TYPE.PTR) {
      if (!sameName(r.name, SERVICE)) continue;
      const target = r.target.toLowerCase();
      if (!instances.includes(target) && instances.length < MAX_INSTANCES) instances.push(target);
      continue;
    }
    const key = `${r.type}|${r.name.toLowerCase()}`;
    const list = index.get(key) ?? [];
    if (list.length >= MAX_PER_NAME) continue;
    list.push(r);
    index.set(key, list);
  }
  const of = (type: number, name: string) => index.get(`${type}|${name.toLowerCase()}`) ?? [];
  const out: Found[] = [];
  const seen = new Set<string>();
  // Every record for an instance is weighed, not the first: one an impostor sent before (a TXT
  // not a hub's) does not hide a real hub's of the same name.
  for (const full of instances) {
    for (const txt of of(TYPE.TXT, full)) {
      if (txt.type !== TYPE.TXT) continue;
      const kv = new Map(
        txt.strings.map((s) => [s.slice(0, s.indexOf("=")), s.slice(s.indexOf("=") + 1)] as const),
      );
      const n = kv.get("n") ?? "";
      const f = kv.get("f") ?? "";
      // The form, and the instance named as its TXT says: anything else is not a hub's.
      if (!NETWORK_ID.test(n) || !FINGERPRINT10.test(f)) continue;
      if (!sameName(full, `${instanceName(n, f)}.${SERVICE}`)) continue;
      for (const srv of of(TYPE.SRV, full)) {
        if (srv.type !== TYPE.SRV || srv.port < 1) continue;
        for (const r of [...of(TYPE.A, srv.target), ...of(TYPE.AAAA, srv.target)]) {
          if (r.type !== TYPE.A && r.type !== TYPE.AAAA) continue;
          // Only an address a hub may be at (moved.ts: not loopback, unspecified, multicast,
          // link-local without its zone).
          // An IPv6 address in its one written form (as a URL writes it), then checked.
          const address =
            r.type === TYPE.AAAA
              ? new URL(`https://[${r.address}]`).hostname.slice(1, -1)
              : r.address;
          const host = r.type === TYPE.AAAA ? `[${address}]` : address;
          if (movedAddressProblem(`https://${host}:${srv.port}`) !== null) continue;
          const key = `${address}|${srv.port}|${n}|${f}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ address, port: srv.port, networkId: n, fingerprint10: f });
          if (out.length >= MAX_FOUND) return out;
        }
      }
    }
  }
  return out;
}

/**
 * The hubs that answer within `timeoutMs` (5.11 "发现"): a question for the service sent to the
 * mDNS groups from a port of its own, the answers gathered: only those that answer it (its id)
 * or come from the mDNS port. Not trusted: a list to choose from, or to try (each still
 * recognized by its certificate). Empty when nothing answers, or the network cannot be used.
 */
export async function discover(
  o: {
    transport?: MdnsTransport;
    timeoutMs?: number;
    signal?: AbortSignal;
    /** Thrown when the network cannot be used, rather than nothing found (doctor). */
    strict?: boolean;
  } = {},
): Promise<Found[]> {
  const gathered: DnsRecord[] = [];
  const id = randomInt(1, 0xffff);
  let endpoint: MdnsEndpoint;
  try {
    endpoint = await (o.transport ?? udpTransport)({ responder: false }, (packet, from) => {
      const m = decode(packet);
      if (m === null || !m.response) return;
      if (from.port !== MDNS_PORT && m.id !== id) return;
      // Bounded: what a flood of answers can make this keep.
      if (gathered.length > MAX_FOUND * 16) return;
      gathered.push(...m.answers, ...m.additional);
    });
  } catch (err) {
    if (o.strict === true) throw err;
    return [];
  }
  try {
    endpoint.multicast(
      encode({
        id,
        response: false,
        questions: [{ name: SERVICE, type: TYPE.PTR, unicast: true }],
        answers: [],
        additional: [],
      }),
    );
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, o.timeoutMs ?? DISCOVER_MS);
      o.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  } finally {
    await endpoint.close();
  }
  return found(gathered);
}

/** How long closing waits for what was sent to go. */
const CLOSE_WAIT_MS = 500;

/**
 * UDP sockets, IPv4 and IPv6. A responder binds `port` (on `bind4`, every address by default)
 * and, when `join`, joins the groups on its interface only (IPv4 by its address, IPv6 by its
 * name as the scope) and sends there; with no interface of a family, that family is not used. An
 * asker binds a port of its own. "Multicast" sends to `v4` and `v6` at `sendPort` (`port` by
 * default). Tests give 127.0.0.1 and no group: a test never sends to the LAN (5.11).
 */
export function udpTransportWith(o: {
  port: number;
  v4: string;
  v6: string | null;
  join: boolean;
  bind4?: string;
  sendPort?: number;
}): MdnsTransport {
  return async ({ responder, iface }, onPacket) => {
    let pending = 0;
    let drained: (() => void) | null = null;
    const open = async (family: "udp4" | "udp6"): Promise<Socket | null> => {
      const scope = family === "udp4" ? (iface?.v4 ?? null) : (iface?.name ?? null);
      // A responder on the LAN speaks on its own interface only, or not at all in that family.
      if (responder && o.join && scope === null) return null;
      const s = createSocket({ type: family, reuseAddr: true });
      s.on("message", (packet, rinfo) =>
        onPacket(packet, { address: rinfo.address, port: rinfo.port }),
      );
      s.on("error", () => {});
      try {
        await new Promise<void>((resolve, reject) => {
          s.once("error", reject);
          const address = family === "udp4" ? o.bind4 : undefined;
          s.bind(
            { port: responder ? o.port : 0, ...(address === undefined ? {} : { address }) },
            () => {
              s.off("error", reject);
              resolve();
            },
          );
        });
        if (responder && o.join && scope !== null) {
          const on = family === "udp4" ? scope : `::%${scope}`;
          s.addMembership(family === "udp4" ? o.v4 : (o.v6 as string), on);
          s.setMulticastInterface(on);
        }
        if (o.join) s.setMulticastTTL(255);
        return s;
      } catch {
        s.close();
        return null;
      }
    };
    const v4 = await open("udp4");
    const v6 = o.v6 === null ? null : await open("udp6");
    if (v4 === null && v6 === null) throw new Error("no UDP socket for mDNS");
    const send = (s: Socket | null, packet: Buffer, port: number, address: string) => {
      if (s === null) return;
      pending++;
      s.send(packet, port, address, () => {
        pending--;
        if (pending === 0) drained?.();
      });
    };
    const group6 = o.v6 === null ? null : iface?.name ? `${o.v6}%${iface.name}` : o.v6;
    return {
      multicast: (packet) => {
        send(v4, packet, o.sendPort ?? o.port, o.v4);
        if (group6 !== null) send(v6, packet, o.sendPort ?? o.port, group6);
      },
      unicast: (packet, to) =>
        send(isIP(to.address.replace(/%.*$/, "")) === 6 ? v6 : v4, packet, to.port, to.address),
      close: async () => {
        // What was sent goes first (a goodbye, an answer): a socket closed at once drops it.
        if (pending > 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, CLOSE_WAIT_MS);
            drained = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        }
        v4?.close();
        v6?.close();
      },
    };
  };
}

const lanTransport = udpTransportWith({ port: MDNS_PORT, v4: MDNS_V4, v6: MDNS_V6, join: true });

/**
 * The real network: the mDNS port and groups, IPv4 and IPv6. Under node:test it throws instead
 * (a guardrail: a test that forgot to give its own transport fails rather than sending to the
 * LAN, 5.11); advertising and discovery alike take it as unusable.
 */
export const udpTransport: MdnsTransport = (how, onPacket) => {
  if (process.env["NODE_TEST_CONTEXT"] !== undefined) {
    return Promise.reject(
      new Error("mDNS on the LAN is not used under node:test: give a transport"),
    );
  }
  return lanTransport(how, onPacket);
};
