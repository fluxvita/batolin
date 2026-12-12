// Which address the LAN hub listens on (5.11 "地址与监听", decision 0026): one private IPv4
// address of this machine, never all of them, besides 127.0.0.1. Candidates are the enabled
// IPv4 addresses that are not loopback, in 10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16; not
// link-local (169.254.0.0/16), not carrier-grade NAT (100.64.0.0/10, where VPNs such as
// Tailscale put their addresses), not on a tunnel interface (utun, tun, tap, wg, tailscale, zt).
// A VPN or IPv6 address is listened on only when written with --listen. A guardrail: what
// keeps others from impersonating the hub or acting as someone is the comparison code, the
// pinned certificate and the confirmation keys.
//
// Pure functions over os.networkInterfaces()'s result, so that the tests need no network.

import type { NetworkInterfaceInfo } from "node:os";

/** The hub's port when none is written (5.11). */
export const DEFAULT_PORT = 7443;

/** The interface name prefixes of tunnels and VPNs (5.11). */
const TUNNELS = ["utun", "tun", "tap", "wg", "tailscale", "zt"];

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
): Candidate[] {
  const out: Candidate[] = [];
  for (const [name, infos] of Object.entries(interfaces)) {
    if (TUNNELS.some((p) => name.toLowerCase().startsWith(p))) continue;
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

/** `--listen <address>[:<port>]` read: an IPv4 or IPv6 address (in brackets with a port). */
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
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const v4 = octets(address) !== null;
  const v6 = !v4 && address.includes(":") && /^[0-9a-fA-F:.]+$/.test(address);
  return v4 || v6 ? { address, port } : null;
}
