// A LAN hub following its own interface's address (5.11 "地址与监听"): the interface chosen at
// the first start, its network then, are in hub.json. When that interface's address changes
// (DHCP gave another), the new one is taken if it is a candidate still (5.11's checks) on the same
// network; otherwise the hub listens on 127.0.0.1 only until a person says where (hub start
// --listen), and comes back by itself if the network does. An address written with --listen is
// never followed: gone, the hub listens on 127.0.0.1 only. What to do is decided here, from the
// interfaces as the system gives them; start.ts does it.

import type { NetworkInterfaceInfo } from "node:os";
import { candidates } from "./addresses.ts";
import type { Listen } from "./hub-data.ts";

export type Follow =
  | { kind: "keep" }
  | { kind: "move"; listen: Listen }
  /** The same address, its network changed (its mask): recorded, nothing reopened. */
  | { kind: "network"; listen: Listen }
  | { kind: "loopback"; why: string };

/** How often the hub looks at its interface (5.11: initial value 30 s). */
export const FOLLOW_MS = 30_000;

/** What a hub listening as `listen` is to do, the interfaces being `interfaces` now. */
export function followAddress(
  listen: Listen,
  interfaces: Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>,
  platform: string = process.platform,
): Follow {
  const present = (address: string, only?: string) =>
    Object.entries(interfaces).some(
      ([name, infos]) =>
        (only === undefined || name === only) && (infos ?? []).some((i) => i.address === address),
    );
  if (listen.explicit) {
    // Written, it is used, never followed (5.11); waiting for hub start --listen once gone.
    if (listen.address === null || present(listen.address)) return { kind: "keep" };
    return {
      kind: "loopback",
      why: `${listen.address} (given with --listen) is not an address of this machine any more`,
    };
  }
  // Nothing recorded to follow (a hub on loopback from the start).
  if (listen.interface === null || listen.network === null) return { kind: "keep" };
  if (listen.address !== null && present(listen.address, listen.interface)) {
    // Its mask may have changed: the network it answers and advertises to follows.
    const now = candidates(interfaces, platform).find(
      (c) => c.interface === listen.interface && c.address === listen.address,
    );
    if (now !== undefined && now.network !== listen.network) {
      return { kind: "network", listen: { ...listen, network: now.network } };
    }
    return { kind: "keep" };
  }
  // The same interface, a candidate still, the same network.
  const next = candidates(interfaces, platform).find(
    (c) => c.interface === listen.interface && c.network === listen.network,
  );
  if (next !== undefined) {
    return { kind: "move", listen: { ...listen, address: next.address, network: next.network } };
  }
  if (listen.address === null) return { kind: "keep" };
  return {
    kind: "loopback",
    why: `${listen.interface} has no address on ${listen.network} now: listening on 127.0.0.1 only (batolin hub start --listen <address> to say where)`,
  };
}
