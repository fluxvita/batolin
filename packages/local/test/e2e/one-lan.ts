// Loaded by the processes of devices on one local network of a test's own (Device.also): the
// commands that choose an address of the computer's by themselves (batolin start --several) find
// one here, and nothing leaves the computer. Beside loopback, each has an Ethernet interface at
// LAN, a made-up private address; listening there, and connecting to it, is on another loopback
// address. The hub's own port is one the test found free: 7443 may be the user's own hub's.
//
// With BL_E2E_TRANSFER_MS, a hub that hands over waits so long for the other to take it, frozen, in
// place of ten minutes.
//
// Anything else that would listen or connect off loopback throws.

import { existsSync, readFileSync } from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import net from "node:net";
import os from "node:os";
import type { Found } from "../../src/hub/lan/mdns/service.ts";
import { E2E_SRC_ENV } from "./root.ts";

/** The made-up address, as devices.ts's tests type it. */
const LAN = "192.168.77.1";
const real = process.env["BL_E2E_LAN_ON"] as string;
const port = Number(process.env["BL_E2E_LAN_PORT"]);
if (!/^(::1|127\.\d+\.\d+\.\d+)$/.test(real) || !(port > 1024))
  throw new Error("one-lan: not set up");

const loopback = os.networkInterfaces();
os.networkInterfaces = () => ({
  ...loopback,
  [process.platform === "darwin" ? "en0" : "eth0"]: [
    {
      address: LAN,
      netmask: "255.255.255.0",
      family: "IPv4",
      mac: "02:00:00:00:00:01",
      internal: false,
      cidr: `${LAN}/24`,
    },
  ],
});
syncBuiltinESMExports();

const onLoopback = (host: unknown): string => {
  const h = String(host ?? "localhost");
  if (h === LAN) return real;
  if (h === "localhost" || h === "::1" || /^127\./.test(h)) return h;
  throw new Error(`one-lan: ${h} is off loopback`);
};
type Any = (this: unknown, ...args: unknown[]) => unknown;
const listen = net.Server.prototype.listen as unknown as Any;
net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
  // By port, a host; or by path (a socket file).
  if (typeof args[0] === "number") args[1] = onLoopback(args[1]);
  else if (typeof args[0] === "object" && args[0] !== null) {
    const o = args[0] as { port?: number; host?: string };
    if (o.port !== undefined) args[0] = { ...o, host: onLoopback(o.host) };
  }
  return listen.apply(this, args);
} as typeof net.Server.prototype.listen;
const connect = net.Socket.prototype.connect as unknown as Any;
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  // As net.connect normalizes its arguments ([options, callback]), or as they are given.
  const list = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  const o = list[0] as { host?: string; port?: number; path?: string | null } | number | string;
  if (typeof o === "object" && o.port !== undefined && !o.path) o.host = onLoopback(o.host);
  else if (typeof o === "number") list[1] = onLoopback(list[1]);
  return connect.apply(this, args);
} as typeof net.Socket.prototype.connect;

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    const wait = process.env["BL_E2E_TRANSFER_MS"];
    if (wait !== undefined && url.endsWith("/src/hub/lan/handover.ts")) {
      const text = String(r.source);
      const source = text.replace(/TRANSFER_MS = 10 \* 60_000\b/, `TRANSFER_MS = ${Number(wait)}`);
      if (source === text) throw new Error("one-lan: no TRANSFER_MS in handover.ts");
      return { ...r, source };
    }
    if (!url.endsWith("/src/hub/lan/addresses.ts")) return r;
    const text = String(r.source);
    const source = text.replace(/DEFAULT_PORT = 7443\b/, `DEFAULT_PORT = ${port}`);
    if (source === text) throw new Error("one-lan: no DEFAULT_PORT in addresses.ts");
    return { ...r, source };
  },
});

// With BL_E2E_LAN_FOUND, the hubs that a hub, or a device, finds on this network, as mDNS would give them: the file's
// JSON as it is then, none while it is not there.
const found = process.env["BL_E2E_LAN_FOUND"];
const { seekHooks } = await import("../../src/cloud/cloud-link.ts");
const FOLLOW_MS = Number(process.env["BL_E2E_LAN_FOLLOW_MS"] ?? 0);
// How long a device looks for its hub before it follows another: 10 minutes for a person's, too
// long for a test.
seekHooks.followAfterMs = FOLLOW_MS;
// A release run from its sources (release.ts) has a module of its own; an early one does not wait.
const release = process.env[E2E_SRC_ENV];
if (release !== undefined && release !== "") {
  const its = await import(new URL("cloud/cloud-link.ts", release).href);
  if (its.seekHooks !== undefined) its.seekHooks.followAfterMs = FOLLOW_MS;
}
if (found !== undefined) {
  const { startHooks } = await import("../../src/hub/lan/start.ts");
  startHooks.discover = seekHooks.discover = async () =>
    existsSync(found) ? (JSON.parse(readFileSync(found, "utf8")) as Found[]) : [];
}
