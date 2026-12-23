// Loaded (node --import) into every process of a test of several devices: its commands, their
// local processes and hubs (devices.ts passes it on in NODE_OPTIONS). Each then has the loopback
// interface alone and no UDP:
//
// - the real network is out of reach by the commands' own ways: no LAN address to pick for a hub,
//   no mDNS (a socket opened for it throws, as where it cannot be used), whatever they are given;
// - and the computer's own network does not reach the test: a local process connects to its hub
//   again whenever the machine's addresses change (cloud-link.ts), and a request in that moment
//   is answered offline.

import dgram from "node:dgram";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
// This test is where the process tree begins, as in the other tests (BL_TEST_ROOT_PID): it may
// itself run inside a host's session, and what it runs is a person's all the same.
import "../root-tree.ts";
import { E2E_ALSO_ENV, E2E_CONFINED } from "./root.ts";

os.networkInterfaces = () => ({
  lo: [
    {
      address: "127.0.0.1",
      netmask: "255.0.0.0",
      family: "IPv4",
      mac: "00:00:00:00:00:00",
      internal: true,
      cidr: "127.0.0.1/8",
    },
  ],
});
dgram.createSocket = () => {
  throw new Error("no UDP in these tests (test/e2e/loopback.ts)");
};
syncBuiltinESMExports();
// Last: only once all of the above holds. entry.ts refuses to run without it.
(globalThis as Record<symbol, unknown>)[E2E_CONFINED] = true;

// A device made another in some way (Device.also), confined by now.
const also = process.env[E2E_ALSO_ENV];
if (also !== undefined && also !== "") await import(also);
