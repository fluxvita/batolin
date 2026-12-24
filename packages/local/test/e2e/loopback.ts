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
import { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { E2E_ALSO_ENV, E2E_CONFINED, E2E_SRC_ENV } from "./root.ts";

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
// A device made another in some way (Device.also), before anything of batolin's own is loaded: what
// is loaded already is not made another (next-version.ts).
const also = process.env[E2E_ALSO_ENV];
if (also !== undefined && also !== "") await import(also);

// This test is where the process tree begins, as in the other tests (BL_TEST_ROOT_PID): it may
// itself run inside a host's session, and what it runs is a person's all the same.
await import("../root-tree.ts");

// Nor do the user's own hosts: batolin start looks for their programs in the system's places too
// (Homebrew's, say) and runs what it finds for its version. Here only the device's PATH is left.
// And a release run from its sources (release.ts) has modules of its own: its process tree begins
// at the test too, as root-tree.ts has it for this checkout's. An early one has neither.
const release = process.env[E2E_SRC_ENV];
for (const src of [new URL("../../src/", import.meta.url).href, release]) {
  if (src === undefined || src === "") continue;
  const has = (file: string) => existsSync(new URL(file, src));
  if (has("local/host-exe.ts")) {
    const m = await import(new URL("local/host-exe.ts", src).href);
    if (Array.isArray(m.SYSTEM_DIRS)) m.SYSTEM_DIRS.length = 0;
  }
  if (has("local/proctree.ts")) {
    const m = await import(new URL("local/proctree.ts", src).href);
    const root = Number(process.env["BL_TEST_ROOT_PID"]);
    if (m.processTableForTests !== undefined && root > 1) m.processTableForTests.root = root;
  }
}
// A test ended from outside (killed) takes down nothing it started: a hub and a local process, on
// their own by design, would run on for good. Each looks for itself whether its test is there.
const test = Number(process.env["BL_TEST_ROOT_PID"]);
if (test > 1 && test !== process.pid) {
  setInterval(() => {
    try {
      process.kill(test, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") process.kill(process.pid, "SIGKILL");
    }
  }, 2_000).unref();
}
// Last: only once all of the above holds. entry.ts refuses to run without it.
(globalThis as Record<symbol, unknown>)[E2E_CONFINED] = true;
