// A LAN address for a hub started in the test's own process, without listening on this computer's
// real one: tests stay on loopback (5.11). The address is made up; what listens on it is on ::1
// (HERE) instead, and says it is on the made-up one, as a server on a real address would.

import { type AddressInfo, Server } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import type { TestContext } from "node:test";

export const LAN = { iface: "en0", address: "192.168.1.20", network: "192.168.1.0/24" };
/** Where what listens on LAN.address is really reached. */
export const HERE = "::1";

/** The interfaces as the system would give them with LAN.address there (startLanHub's option). */
export function lanInterfaces(): Record<string, NetworkInterfaceInfo[]> {
  const mac = "00:00:00:00:00:00";
  const { address } = LAN;
  return {
    [LAN.iface]: [
      { address, netmask: "255.255.255.0", family: "IPv4", mac, internal: false, cidr: null },
    ],
  };
}

/** For the length of the test: LAN.address is on loopback. The hosts listened on, as asked for. */
export function lanOnLoopback(t: TestContext): string[] {
  const asked: string[] = [];
  const { listen } = Server.prototype;
  t.mock.method(Server.prototype, "listen", function (this: Server, ...a: unknown[]) {
    asked.push(String(a[1]));
    if (a[1] === LAN.address) {
      a[1] = HERE;
      const address = this.address.bind(this);
      this.address = () => {
        const at = address() as AddressInfo | null;
        return at === null ? null : { ...at, address: LAN.address, family: "IPv4" };
      };
    }
    return (listen as (...x: unknown[]) => Server).apply(this, a);
  });
  return asked;
}
