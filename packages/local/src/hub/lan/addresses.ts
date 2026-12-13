// Which address the LAN hub listens on (5.11 "地址与监听", decision 0026): one private IPv4
// address of this machine, never all of them, besides 127.0.0.1. Candidates come from physical
// Ethernet and wireless interfaces only, known by name (macOS en*; Linux eth*, en*, wl*): an
// allow-list, since the names of virtual ones (containers' docker0, br-*, bridge100; virtual
// machines' vboxnet*, vmnet*; VPNs' and tunnels') are too many to list. On those, the enabled
// IPv4 addresses that are not loopback, in 10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16; not
// link-local (169.254.0.0/16), not carrier-grade NAT (100.64.0.0/10, where VPNs such as
// Tailscale put their addresses). A VPN or IPv6 address is listened on only when written with
// --listen. A guardrail: what keeps others from impersonating the hub or acting as someone is the
// comparison code, the pinned certificate and the confirmation keys.
//
// Pure functions over os.networkInterfaces()'s result, so that the tests need no network.

import type { NetworkInterfaceInfo } from "node:os";

/** The hub's port when none is written (5.11). */
export const DEFAULT_PORT = 7443;

/** The name prefixes of physical Ethernet and wireless interfaces, by platform (5.11). */
const PHYSICAL: Readonly<Record<string, readonly string[]>> = {
  darwin: ["en"],
  linux: ["eth", "en", "wl"],
};

/** A candidate: the address, its interface, and its network (address and mask). */
export interface Candidate {
  address: string;
  interface: string;
  /** CIDR, e.g. 192.168.1.0/24. */
  network: string;
}

function octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const out = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : Number.NaN));
  return out.every((n) => n >= 0 && n <= 255) ? out : null;
}

/** Whether an IPv4 address is in one of the private ranges (RFC 1918). */
export function isPrivateIPv4(ip: string): boolean {
  const o = octets(ip);
  if (o === null) return false;
  const [a, b] = o as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** The network of an address and its mask, as CIDR. */
export function networkOf(ip: string, mask: string): string | null {
  const a = octets(ip);
  const m = octets(mask);
  if (a === null || m === null) return null;
  const bits = m.reduce((n, x) => n + x.toString(2).replaceAll("0", "").length, 0);
  return `${a.map((x, i) => x & (m[i] as number)).join(".")}/${bits}`;
}

/** The candidates among this machine's interfaces, in the order the system gives them. */
export function candidates(
  interfaces: Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>,
  platform: string = process.platform,
): Candidate[] {
  const physical = PHYSICAL[platform] ?? [];
  const out: Candidate[] = [];
  for (const [name, infos] of Object.entries(interfaces)) {
    if (!physical.some((p) => name.toLowerCase().startsWith(p))) continue;
    for (const info of infos ?? []) {
      if (info.family !== "IPv4" || info.internal) continue;
      // Private only: link-local (169.254/16) and carrier-grade NAT (100.64/10) are not.
      if (!isPrivateIPv4(info.address)) continue;
      const network = networkOf(info.address, info.netmask);
      if (network === null) continue;
      out.push({ address: info.address, interface: name, network });
    }
  }
  return out;
}

/**
 * Why `address` cannot be listened on as the hub's one LAN address, or null: it must be one
 * address of a machine (unicast, specified). Refused: the unspecified addresses (0.0.0.0, ::, and
 * ::ffff:0.0.0.0), which would listen on every interface; multicast and broadcast addresses; an
 * IPv4 address with a leading zero in a part (010.0.0.1 may be read as octal elsewhere) or
 * otherwise not written plainly; anything that is not an address. A public or VPN address written
 * with --listen is taken (5.11: written, it is used).
 */
export function listenProblem(address: string): string | null {
  const v4 = (ip: string) => {
    const parts = ip.split(".");
    if (parts.length !== 4 || !parts.every((x) => /^(0|[1-9]\d{0,2})$/.test(x))) return null;
    const o = parts.map(Number);
    return o.every((n) => n <= 255) ? o : null;
  };
  const v4Problem = (o: number[]) => {
    const [a] = o as [number];
    if (o.every((n) => n === 0)) return "an unspecified address listens on every interface";
    if (a >= 224 && a <= 239) return "a multicast address";
    if (o.every((n) => n === 255)) return "the broadcast address";
    if (a === 0) return "not an address of a machine (0.0.0.0/8)";
    return null;
  };
  if (address.includes(".") && !address.includes(":")) {
    const o = v4(address);
    if (o === null) return "not an IPv4 address written plainly (four parts, no leading zeros)";
    return v4Problem(o);
  }
  if (!address.includes(":") || !/^[0-9a-fA-F:.]+$/.test(address)) return "not an address";
  let canonical: string;
  try {
    canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return "not an IPv6 address";
  }
  // One spelling only (::1, never 0:0:0:0:0:0:0:1 or ::0001): what is written is what checks see.
  if (canonical !== address.toLowerCase()) return "an IPv6 address not written in its normal form";
  if (canonical === "::") return "an unspecified address listens on every interface";
  if (/^ff/i.test(canonical)) return "a multicast address";
  // IPv4-mapped (::ffff:a.b.c.d, written by URL as ::ffff:xxxx:xxxx): the IPv4 address's rules.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(canonical);
  if (mapped !== null) {
    const hi = Number.parseInt(mapped[1] as string, 16);
    const lo = Number.parseInt(mapped[2] as string, 16);
    return v4Problem([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  }
  return null;
}

/**
 * `--listen <address>[:<port>]` read: an IPv4 or IPv6 address (in brackets with a port) that
 * listenProblem takes, and a port from 0 (the system picks one, 5.11) to 65535.
 */
export function parseListen(value: string): { address: string; port: number } | null {
  let address = value;
  let port = DEFAULT_PORT;
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(value);
  if (bracketed !== null) {
    address = bracketed[1] as string;
    if (bracketed[2] !== undefined) port = Number(bracketed[2]);
  } else if (value.split(":").length === 2) {
    const [a, p] = value.split(":") as [string, string];
    if (!/^\d+$/.test(p)) return null;
    address = a;
    port = Number(p);
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) return null;
  return listenProblem(address) === null ? { address, port } : null;
}
