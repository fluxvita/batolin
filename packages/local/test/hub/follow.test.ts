// A LAN hub following its interface's address (5.11 "地址与监听", hub/lan/follow.ts): what it
// decides from the interfaces, and a hub doing it (its LAN server, hub.json, its advertisement).

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { type NetworkInterfaceInfo, networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { networkOf } from "../../src/hub/lan/addresses.ts";
import { followAddress } from "../../src/hub/lan/follow.ts";
import { initHub, type Listen, readHub } from "../../src/hub/lan/hub-data.ts";
import type { MdnsEndpoint, MdnsTransport } from "../../src/hub/lan/mdns/service.ts";
import { decode, type Message, TYPE } from "../../src/hub/lan/mdns/wire.ts";
import { openLanStores, startLanHub } from "../../src/hub/lan/start.ts";

const v4 = (address: string, netmask = "255.255.255.0"): NetworkInterfaceInfo => ({
  address,
  netmask,
  family: "IPv4",
  mac: "00:00:00:00:00:00",
  internal: false,
  cidr: null,
});
const followed: Listen = {
  address: "192.168.1.20",
  explicit: false,
  interface: "en0",
  network: "192.168.1.0/24",
  gateway: null,
};

describe("what a hub does when its interface's address changes (5.11)", () => {
  // Fails if a hub keeps an address its interface no longer has, moves to one on another
  // network or another interface, or does not move to a new one on the same network.
  it("the same interface and network: moved; another network: loopback", () => {
    assert.deepEqual(followAddress(followed, { en0: [v4("192.168.1.20")] }, "darwin"), {
      kind: "keep",
    });
    assert.deepEqual(followAddress(followed, { en0: [v4("192.168.1.31")] }, "darwin"), {
      kind: "move",
      listen: { ...followed, address: "192.168.1.31" },
    });
    assert.equal(followAddress(followed, { en0: [v4("10.0.0.5")] }, "darwin").kind, "loopback");
    assert.equal(followAddress(followed, { en1: [v4("192.168.1.31")] }, "darwin").kind, "loopback");
    assert.equal(followAddress(followed, {}, "darwin").kind, "loopback");
  });

  // Fails if a mask changed on the same address is not followed as a network change (who the
  // hub answers and advertises to), or is taken for a move (a server opened anew on it).
  it("the same address, another mask: its network, nothing moved", () => {
    assert.deepEqual(
      followAddress(followed, { en0: [v4("192.168.1.20", "255.255.0.0")] }, "darwin"),
      {
        kind: "network",
        listen: { ...followed, network: "192.168.0.0/16" },
      },
    );
  });

  // Fails if an address written with --listen is ever followed (moved), or kept once gone.
  it("written with --listen: never moved; gone, loopback", () => {
    const written = { ...followed, explicit: true };
    assert.deepEqual(followAddress(written, { en0: [v4("192.168.1.20")] }, "darwin"), {
      kind: "keep",
    });
    assert.equal(followAddress(written, { en0: [v4("192.168.1.31")] }, "darwin").kind, "loopback");
    assert.deepEqual(
      followAddress({ ...written, address: null }, { en0: [v4("192.168.1.31")] }, "darwin"),
      {
        kind: "keep",
      },
    );
  });

  // Fails if a hub that lost its address does not come back when its network does, or one with
  // nothing recorded to follow (loopback from the start) does anything.
  it("lost, then its network back: moved back; nothing recorded: kept", () => {
    const lost = { ...followed, address: null };
    assert.deepEqual(followAddress(lost, { en0: [v4("192.168.1.44")] }, "darwin"), {
      kind: "move",
      listen: { ...followed, address: "192.168.1.44" },
    });
    assert.deepEqual(followAddress(lost, { en0: [v4("10.0.0.5")] }, "darwin"), { kind: "keep" });
    const none: Listen = {
      address: null,
      explicit: false,
      interface: null,
      network: null,
      gateway: null,
    };
    assert.deepEqual(followAddress(none, { en0: [v4("192.168.1.44")] }, "darwin"), {
      kind: "keep",
    });
  });
});

describe("a hub following its address", () => {
  /** This machine's first private IPv4 address on a physical interface, as candidates() takes. */
  function realLan(): { iface: string; address: string; network: string } {
    for (const [iface, infos] of Object.entries(networkInterfaces())) {
      if (!/^(en|eth|wl)/.test(iface)) continue;
      for (const i of infos ?? []) {
        if (i.family !== "IPv4" || i.internal) continue;
        if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)) continue;
        const network = networkOf(i.address, i.netmask);
        if (network !== null) return { iface, address: i.address, network };
      }
    }
    throw new Error("this machine has no private IPv4 address on a physical interface");
  }

  /** The advertisements sent (on a network made here: nothing reaches the LAN). */
  function adverts() {
    const sent: Message[] = [];
    const transport: MdnsTransport = async () =>
      ({
        multicast: (p: Buffer) => {
          const m = decode(p);
          if (m !== null) sent.push(m);
        },
        unicast: () => {},
        close: async () => {},
      }) as MdnsEndpoint;
    return { sent, transport };
  }

  async function hubOn(
    t: TestContext,
    listen: Listen,
    interfaces: () => ReturnType<typeof networkInterfaces>,
    transport: MdnsTransport,
  ) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-follow-")));
    chmodSync(dir, 0o700);
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    initHub(dir, { networkId: "KioqKioqKioqKioqKioqKg", port: 0, listen });
    const s = openLanStores(dir);
    s.relay.close();
    s.control.close();
    const hub = await startLanHub(dir, {
      log: () => {},
      mdns: transport,
      interfaces,
      followMs: 20,
    });
    t.after(() => hub.close());
    return { dir, hub };
  }

  async function until(f: () => boolean, ms = 5000): Promise<boolean> {
    const end = Date.now() + ms;
    while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    return f();
  }

  // Fails if a hub whose address was gone does not listen again, advertise, and record it (and
  // no address as lost) when its interface has an address on its network again; or, that address
  // gone in turn, keeps listening on it, advertising it or recording it, or does not record it as
  // lost (hub.json's listen.lost: doctor's error, 5.11).
  it("its address back: listened on, advertised, recorded; gone again: 127.0.0.1 only", async (t) => {
    const lan = realLan();
    let interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces();
    const a = adverts();
    const { dir, hub } = await hubOn(
      t,
      {
        address: null,
        explicit: false,
        interface: lan.iface,
        network: lan.network,
        gateway: null,
        lost: lan.address,
      },
      () => interfaces,
      a.transport,
    );
    const onLan = () => hub.bound().some((b) => b.startsWith(`${lan.address}:`));
    assert.ok(await until(onLan), hub.bound().join(", "));
    assert.equal(readHub(dir)?.file.listen.address, lan.address);
    assert.equal(readHub(dir)?.file.listen.lost, undefined, "listening on a LAN: nothing lost");
    assert.ok(
      hub.origins().includes(`https://${lan.address}:${hub.port}`),
      hub.origins().join(", "),
    );
    const announced = a.sent.find((m) => m.additional.some((r) => r.type === TYPE.A && r.ttl > 0));
    assert.ok(announced !== undefined, "advertised");
    // The address gone from the interface (the interfaces given from now on).
    interfaces = { [lan.iface]: [v4("10.123.45.6")] };
    assert.ok(await until(() => !onLan()), hub.bound().join(", "));
    assert.deepEqual(
      hub.bound().map((b) => b.split(":")[0]),
      ["127.0.0.1"],
    );
    assert.equal(readHub(dir)?.file.listen.address, null);
    assert.equal(readHub(dir)?.file.listen.lost, lan.address, "recorded as lost");
    assert.ok(
      a.sent.at(-1)?.additional.every((r) => r.ttl === 0),
      "goodbye said",
    );
    assert.ok(hub.origins().every((o) => o.startsWith("https://127.0.0.1:")));
    // And nothing listens there any more: a connection to it refused.
    const refused = await new Promise<boolean>((resolve) => {
      const s = connect({ host: lan.address, port: hub.port });
      s.once("connect", () => {
        s.destroy();
        resolve(false);
      });
      s.once("error", () => resolve(true));
    });
    assert.ok(refused, "the old LAN server closed");
  });
});

describe("a hub closing while it follows (the review of #216)", () => {
  // Fails if a look at the LAN address under way when the hub closes goes on after it: a LAN
  // server opened, hub.json written, an advertisement started (an endpoint left answering for a
  // hub that is closed). The look is made to be under way then: close() is called while the
  // interfaces are read, and the mDNS transport takes 150 ms to open.
  it("closed during a look: nothing opened, written or advertised after", async (t) => {
    let lan: { iface: string; address: string; network: string };
    lan = realLanForClose();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-follow-close-")));
    chmodSync(dir, 0o700);
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    initHub(dir, {
      networkId: "KioqKioqKioqKioqKioqKg",
      port: 0,
      listen: {
        address: null,
        explicit: false,
        interface: lan.iface,
        network: lan.network,
        gateway: null,
      },
    });
    const s = openLanStores(dir);
    s.relay.close();
    s.control.close();
    let open = 0;
    const transport: MdnsTransport = async () => {
      await new Promise((r) => setTimeout(r, 150));
      open++;
      return {
        multicast: () => {},
        unicast: () => {},
        close: async () => {
          open--;
        },
      } as MdnsEndpoint;
    };
    let closing: Promise<void> | null = null;
    let hub: Awaited<ReturnType<typeof startLanHub>> | null = null;
    hub = await startLanHub(dir, {
      log: () => {},
      mdns: transport,
      followMs: 20,
      interfaces: () => {
        if (closing === null && hub !== null) closing = hub.close();
        return networkInterfaces();
      },
    });
    const started = hub;
    for (let i = 0; i < 100 && closing === null; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(closing !== null, "closed during a look");
    await closing;
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(readHub(dir)?.file.listen.address, null, "hub.json not written after");
    assert.equal(open, 0, "no advertisement left");
    const refused = await new Promise<boolean>((resolve) => {
      const c = connect({ host: lan.address, port: started.port });
      c.once("connect", () => {
        c.destroy();
        resolve(false);
      });
      c.once("error", () => resolve(true));
    });
    assert.ok(refused, "no LAN server left");
  });
});

describe("a hub closing while it starts advertising a new address", () => {
  // Fails if the advertisement a look starts while the hub closes is left answering for a hub
  // that is closed (an endpoint not closed), or a LAN server is left: close() then happens while
  // the advertisement's sockets open (150 ms). What the look wrote before (hub.json) stands.
  it("closed while the advertisement opens: no endpoint, no server left", async (t) => {
    const lan = realLanForClose();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-follow-close2-")));
    chmodSync(dir, 0o700);
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    initHub(dir, {
      networkId: "KioqKioqKioqKioqKioqKg",
      port: 0,
      listen: {
        address: null,
        explicit: false,
        interface: lan.iface,
        network: lan.network,
        gateway: null,
      },
    });
    const s = openLanStores(dir);
    s.relay.close();
    s.control.close();
    let open = 0;
    let closing: Promise<void> | null = null;
    let hub: Awaited<ReturnType<typeof startLanHub>> | null = null;
    const transport: MdnsTransport = async () => {
      // The look is starting the advertisement: the hub closes now.
      if (closing === null && hub !== null) closing = hub.close();
      await new Promise((r) => setTimeout(r, 150));
      open++;
      return {
        multicast: () => {},
        unicast: () => {},
        close: async () => {
          open--;
        },
      } as MdnsEndpoint;
    };
    hub = await startLanHub(dir, { log: () => {}, mdns: transport, followMs: 20 });
    const started = hub;
    for (let i = 0; i < 200 && closing === null; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(closing !== null, "closed while advertising started");
    await closing;
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(open, 0, "no advertisement left");
    const refused = await new Promise<boolean>((resolve) => {
      const c = connect({ host: lan.address, port: started.port });
      c.once("connect", () => {
        c.destroy();
        resolve(false);
      });
      c.once("error", () => resolve(true));
    });
    assert.ok(refused, "no LAN server left");
  });
});

/** This machine's first private IPv4 address on a physical interface. */
function realLanForClose(): { iface: string; address: string; network: string } {
  for (const [iface, infos] of Object.entries(networkInterfaces())) {
    if (!/^(en|eth|wl)/.test(iface)) continue;
    for (const i of infos ?? []) {
      if (i.family !== "IPv4" || i.internal) continue;
      if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)) continue;
      const network = networkOf(i.address, i.netmask);
      if (network !== null) return { iface, address: i.address, network };
    }
  }
  throw new Error("this machine has no private IPv4 address on a physical interface");
}
