// Loaded by the processes of a device (Device.also) whose network the test changes while they run:
// its interfaces are those in the file BL_E2E_NETWORK, {<interface>: <address>}, read each time they
// are asked for, beside loopback. Its connections go over loopback as before, and say they go from
// the address en0 had when they were opened. Nothing leaves this computer.

import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import os from "node:os";

const file = process.env["BL_E2E_NETWORK"] as string;
const now = () => JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;

const loopback = os.networkInterfaces();
os.networkInterfaces = () => ({
  ...loopback,
  ...Object.fromEntries(
    Object.entries(now()).map(([name, address]) => [
      name,
      [
        address.includes(":")
          ? {
              ...{ address, netmask: "ffff:ffff:ffff:ffff::", family: "IPv6" as const },
              ...{ mac: "02:00:00:00:00:02", internal: false, cidr: `${address}/64`, scopeid: 1 },
            }
          : {
              ...{ address, netmask: "255.255.255.0", family: "IPv4" as const },
              ...{ mac: "02:00:00:00:00:02", internal: false, cidr: `${address}/24` },
            },
      ],
    ]),
  ),
});
syncBuiltinESMExports();

type Any = (this: unknown, ...args: unknown[]) => unknown;
const connect = net.Socket.prototype.connect as unknown as Any;
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  const o = (Array.isArray(args[0]) ? args[0][0] : args[0]) as { port?: number; path?: string };
  // By a port, not a socket file: over the network, as the device sees it.
  if (typeof o === "object" && o.port !== undefined && !o.path) {
    Object.defineProperty(this, "localAddress", { value: now()["en0"], configurable: true });
  }
  return connect.apply(this, args);
} as typeof net.Socket.prototype.connect;
