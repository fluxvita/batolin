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

import { randomInt } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { isIP } from "node:net";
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
  /** To the mDNS groups (both families), at the mDNS port. */
  multicast(packet: Buffer): void;
  /** To one peer (a legacy unicast asker). */
  unicast(packet: Buffer, to: Peer): void;
  close(): void;
}

/** Opens an endpoint: on the mDNS port joined to its groups (`responder`), or on one of its own. */
export type MdnsTransport = (
  o: { responder: boolean },
  onPacket: (packet: Buffer, from: Peer) => void,
) => Promise<MdnsEndpoint>;

/** The instance a hub advertises (5.11): no text for people. */
export function instanceName(networkId: string, fingerprint: string): string {
  return `${networkId.slice(0, 10)}-${fingerprint.slice(0, 10)}`;
}

/** What a hub advertises. */
export interface Advertised {
  networkId: string;
  /** Its certificate's fingerprint (the text form, 4.15). */
  fingerprint: string;
  port: number;
  /** Its LAN addresses (never loopback: a hub on loopback only does not advertise). */
  addresses: string[];
}

/** A record's time to live (RFC 6762 10: 120 s for host records; the same for all here). */
const TTL_S = 120;
/** For a legacy unicast asker (RFC 6762 6.7: 10 s at most). */
const UNICAST_TTL_S = 10;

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

/**
 * A hub's advertisement: answers questions for the service, announces itself when started or
 * changed, says goodbye (TTL 0) when stopped. Never throws past itself: what fails is logged.
 */
export class Advertiser {
  private endpoint: MdnsEndpoint | null = null;
  private current: Advertised | null = null;
  private readonly o: { transport?: MdnsTransport; log: (line: string) => void };
  constructor(o: { transport?: MdnsTransport; log: (line: string) => void }) {
    this.o = o;
  }

  async start(a: Advertised): Promise<void> {
    this.current = a;
    try {
      this.endpoint = await (this.o.transport ?? udpTransport)({ responder: true }, (p, from) =>
        this.answer(p, from),
      );
    } catch (err) {
      this.o.log(`mdns: not advertising: ${String(err)}`);
      return;
    }
    this.announce(a, TTL_S);
  }

  /** The address or port changed: the old records said goodbye, the new ones announced. */
  update(a: Advertised): void {
    const before = this.current;
    this.current = a;
    if (before !== null) this.announce(before, 0);
    this.announce(a, TTL_S);
  }

  stop(): void {
    if (this.current !== null) this.announce(this.current, 0);
    this.endpoint?.close();
    this.endpoint = null;
    this.current = null;
  }

  private announce(a: Advertised, ttl: number): void {
    try {
      this.endpoint?.multicast(
        encode({ id: 0, response: true, questions: [], ...records(a, ttl) }),
      );
    } catch (err) {
      this.o.log(`mdns: announcing failed: ${String(err)}`);
    }
  }

  private answer(packet: Buffer, from: Peer): void {
    const a = this.current;
    const m = decode(packet);
    if (a === null || m === null || m.response || !asksFor(m, a)) return;
    try {
      if (from.port !== MDNS_PORT) {
        // A legacy unicast asker (RFC 6762 6.7): to it alone, its id and questions back.
        this.endpoint?.unicast(
          encode({
            id: m.id,
            response: true,
            questions: m.questions,
            ...records(a, UNICAST_TTL_S),
          }),
          from,
        );
        return;
      }
      this.endpoint?.multicast(
        encode({ id: 0, response: true, questions: [], ...records(a, TTL_S) }),
      );
    } catch (err) {
      this.o.log(`mdns: answering failed: ${String(err)}`);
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

const NETWORK_ID = /^[A-Za-z0-9_-]{22}$/;
const FINGERPRINT10 = /^[A-Za-z0-9_-]{10}$/;

/** What the answers gathered say, each instance checked for its form and its own name. */
function found(answers: DnsRecord[]): Found[] {
  const by = (type: number) => answers.filter((r) => r.type === type);
  const out: Found[] = [];
  const seen = new Set<string>();
  // Every record for an instance is weighed, not the first: one an impostor sent before (a TXT
  // not a hub's) does not hide a real hub's of the same name.
  const instances = new Set<string>();
  for (const ptr of by(TYPE.PTR)) {
    if (ptr.type === TYPE.PTR && sameName(ptr.name, SERVICE))
      instances.add(ptr.target.toLowerCase());
  }
  for (const full of instances) {
    const txts = answers.filter((r) => r.type === TYPE.TXT && sameName(r.name, full));
    const srvs = answers.filter((r) => r.type === TYPE.SRV && sameName(r.name, full));
    for (const txt of txts) {
      if (txt.type !== TYPE.TXT) continue;
      const kv = new Map(
        txt.strings.map((s) => [s.slice(0, s.indexOf("=")), s.slice(s.indexOf("=") + 1)] as const),
      );
      const n = kv.get("n") ?? "";
      const f = kv.get("f") ?? "";
      // The form, and the instance named as its TXT says: anything else is not a hub's.
      if (!NETWORK_ID.test(n) || !FINGERPRINT10.test(f)) continue;
      if (!sameName(full, `${instanceName(n, f)}.${SERVICE}`)) continue;
      for (const srv of srvs) {
        if (srv.type !== TYPE.SRV || srv.port < 1) continue;
        for (const r of answers) {
          if ((r.type !== TYPE.A && r.type !== TYPE.AAAA) || !sameName(r.name, srv.target))
            continue;
          const key = `${r.address}|${srv.port}|${n}|${f}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ address: r.address, port: srv.port, networkId: n, fingerprint10: f });
          if (out.length >= MAX_FOUND) return out;
        }
      }
    }
  }
  return out;
}

/**
 * The hubs that answer within `timeoutMs` (5.11 "发现"): a question for the service sent to the
 * mDNS groups from a port of its own, the answers gathered. Not trusted: a list to choose from,
 * or to try (each still recognized by its certificate). Empty when nothing answers, or the
 * network cannot be used.
 */
export async function discover(
  o: { transport?: MdnsTransport; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<Found[]> {
  const gathered: DnsRecord[] = [];
  const id = randomInt(1, 0xffff);
  let endpoint: MdnsEndpoint;
  try {
    endpoint = await (o.transport ?? udpTransport)({ responder: false }, (packet) => {
      const m = decode(packet);
      if (m === null || !m.response) return;
      // Bounded: what a flood of answers can make this keep.
      if (gathered.length > MAX_FOUND * 16) return;
      gathered.push(...m.answers, ...m.additional);
    });
  } catch {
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
    endpoint.close();
  }
  return found(gathered);
}

/**
 * UDP sockets, IPv4 and (where there is one and `v6` is given) IPv6: a responder binds `port`
 * (on `bind4`/`bind6`, every address by default) and joins the groups when `join`; an asker binds
 * a port of its own. "Multicast" sends to `v4` and `v6` at `port`. Tests give 127.0.0.1 and no
 * group: a test never sends to the LAN (5.11).
 */
export function udpTransportWith(o: {
  port: number;
  v4: string;
  v6: string | null;
  join: boolean;
  bind4?: string;
}): MdnsTransport {
  return async ({ responder }, onPacket) => {
    const open = async (family: "udp4" | "udp6"): Promise<Socket | null> => {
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
        if (responder && o.join) s.addMembership(family === "udp4" ? o.v4 : (o.v6 as string));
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
      s?.send(packet, port, address, () => {});
    };
    return {
      multicast: (packet) => {
        send(v4, packet, o.port, o.v4);
        if (o.v6 !== null) send(v6, packet, o.port, o.v6);
      },
      unicast: (packet, to) => send(isIP(to.address) === 6 ? v6 : v4, packet, to.port, to.address),
      close: () => {
        v4?.close();
        v6?.close();
      },
    };
  };
}

/** The real network: the mDNS port and groups, IPv4 and IPv6. */
export const udpTransport: MdnsTransport = udpTransportWith({
  port: MDNS_PORT,
  v4: MDNS_V4,
  v6: MDNS_V6,
  join: true,
});
