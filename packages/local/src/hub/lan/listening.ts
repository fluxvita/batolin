// Where a LAN hub is on the network (5.11 "地址与监听"): its TLS servers on 127.0.0.1 and on its LAN
// address, at one port; its advertisement by mDNS; and the following of its interface's address. The
// same for a hub that works (start.ts) and for one that waits for a person's answer (waiting.ts).

import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo, Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { hostForUrl } from "../process.ts";
import { pemOf } from "./certificate.ts";
import { FOLLOW_MS, followAddress } from "./follow.ts";
import { type Hub, type Listen, readHub, writeHubFile } from "./hub-data.ts";
import { Advertiser, advertisable, type MdnsTransport } from "./mdns/service.ts";

/** The LAN hub cannot start: a refusal, with the reason. */
export class LanHubStartError extends Error {}

/** How long the connections left have once the hub stops, before they are cut off (initial value). */
export const CLOSE_GRACE_MS = 3_000;

export interface ListeningOptions {
  dir: string;
  hub: Hub;
  log: (line: string) => void;
  /** Answers a request that came to the server on `host`. */
  answer: (host: string, req: IncomingMessage, res: ServerResponse) => void;
  /** Each server once it listens (the device connections'). */
  attach?: (server: Server) => void;
  mdns?: MdnsTransport;
  interfaces?: typeof networkInterfaces;
  followMs?: number;
}

export class Listening {
  /** 127.0.0.1's first, then the LAN address's (none while it is gone, 5.11). */
  readonly servers: Server[] = [];
  /** Every connection there is, before its handshake and after an upgrade too. */
  private readonly sockets = new Set<Socket>();
  /** The port listened on (hub.json's, or the one picked for 0). */
  port: number;
  /** What is listened on now, as hub.json has it. */
  now: Listen;
  /** Closing: nothing acts after (no server opened, hub.json written or advertisement started). */
  closed = false;
  private readonly o: ListeningOptions;
  private readonly hosts: string[];
  private readonly advertiser: Advertiser;
  private advertising = false;
  private looking: Promise<void> | null = null;
  private timer: NodeJS.Timeout | undefined;

  constructor(o: ListeningOptions) {
    this.o = o;
    this.now = o.hub.file.listen;
    this.port = o.hub.file.port;
    this.hosts = ["127.0.0.1", ...(this.now.address === null ? [] : [this.now.address])];
    // Only with a LAN address, never one on loopback (a trial or a test does not send to the LAN).
    this.advertiser = new Advertiser({
      ...(o.mdns === undefined ? {} : { transport: o.mdns }),
      log: o.log,
    });
  }

  origins(): string[] {
    return this.hosts.map((h) => `https://${hostForUrl(h)}:${this.port}`);
  }

  /** What each server is bound to, as the system says. */
  bound(): string[] {
    return this.servers.map((s) => {
      const a = s.address() as AddressInfo;
      return `${hostForUrl(a.address)}:${a.port}`;
    });
  }

  /** Listens on every address, is advertised, and follows its address from then on. Throws. */
  async open(): Promise<void> {
    const { hub, dir } = this.o;
    for (const host of [...this.hosts]) await this.openServer(host);
    // Port 0: the system picks one the first time, and it is kept from then on (5.11): written
    // back to hub.json, so that cloud.json and the join command stay right after a restart.
    if (hub.file.port === 0) writeHubFile(dir, { ...hub.file, port: this.port });
    for (const s of this.servers) this.o.attach?.(s);
    const { address } = this.now;
    if (advertisable(address)) {
      await this.advertiser.start(this.advertised({ ...this.now, address }));
      this.advertising = true;
    }
    // Following the interface's address (follow.ts): moved, the LAN server is opened anew on the new
    // address (the same port) before the old one closes, hub.json and the advertisement updated;
    // lost, 127.0.0.1 only.
    this.timer = setInterval(() => void this.follow(), this.o.followMs ?? FOLLOW_MS);
    this.timer.unref();
  }

  /** No address followed any more; a look under way is waited for, and none acts after. */
  async stopFollowing(): Promise<void> {
    clearInterval(this.timer);
    this.closed = true;
    await this.looking;
  }

  /** Not advertised any more: its goodbye is sent. */
  async stopAdvertising(): Promise<void> {
    await this.advertiser.stop();
  }

  /**
   * Stops every server and drops its connections (device connections are closed before). One still
   * there after `graceMs`, upgraded or not through its handshake, which closeAllConnections does not
   * drop, is cut off: no device decides when the hub is gone (#1249).
   */
  async closeServers(graceMs = CLOSE_GRACE_MS): Promise<void> {
    const cut = setTimeout(() => {
      for (const s of this.sockets) s.destroy();
    }, graceMs);
    await Promise.all(
      this.servers.map(
        (s) =>
          new Promise<void>((resolve) => {
            s.close(() => resolve());
            s.closeAllConnections();
          }),
      ),
    );
    clearTimeout(cut);
  }

  /** A server on `host` at the port (the first picks it for 0), in `servers`. Throws. */
  private async openServer(host: string): Promise<Server> {
    const { hub } = this.o;
    const server = createServer(
      // Only batolin's own clients connect: TLS 1.3 alone (5.11).
      { cert: pemOf(hub.der), key: hub.keyPem, minVersion: "TLSv1.3" },
      (req, res) => this.o.answer(host, req, res),
    );
    const held = (s: Socket) => {
      this.sockets.add(s);
      s.once("close", () => this.sockets.delete(s));
    };
    server.on("connection", held);
    server.on("secureConnection", held);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        // The first listen picks the port for 0; the others take the same one.
        server.listen(this.port, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
    } catch (err) {
      throw new LanHubStartError(
        `cannot listen on ${hostForUrl(host)}:${this.port}: ${(err as Error).message}`,
      );
    }
    this.servers.push(server);
    if (this.servers.length === 1) this.port = (server.address() as AddressInfo).port;
    return server;
  }

  /** What it advertises: its address, network and interface (who it answers, where it speaks). */
  private advertised(listen: Listen & { address: string }) {
    const { file } = this.o.hub;
    return {
      networkId: file.network_id,
      fingerprint: file.certificate.fingerprint,
      port: this.port,
      addresses: [listen.address],
      network: listen.network,
      interface: listen.interface,
    };
  }

  private follow(): Promise<void> {
    if (this.closed || this.looking !== null) return this.looking ?? Promise.resolve();
    this.looking = this.followOnce().finally(() => {
      this.looking = null;
    });
    return this.looking;
  }

  private async followOnce(): Promise<void> {
    const { dir, log } = this.o;
    const { servers, hosts, advertiser } = this;
    try {
      const d = followAddress(this.now, (this.o.interfaces ?? networkInterfaces)());
      if (this.closed || d.kind === "keep") return;
      if (d.kind === "network") {
        // The same address, its mask changed: who it answers follows (no server opened anew).
        this.now = d.listen;
        this.record(d.listen);
        const { address } = d.listen;
        if (this.advertising && advertisable(address)) {
          advertiser.update(this.advertised({ ...d.listen, address }));
        }
        log(`the LAN network is ${d.listen.network ?? "?"} now`);
        return;
      }
      const old = servers[1] ?? null;
      let next: Listen;
      if (d.kind === "move") {
        const address = d.listen.address as string;
        try {
          const opened = await this.openServer(address);
          if (this.closed) {
            servers.splice(servers.indexOf(opened), 1);
            opened.close();
            return;
          }
          this.o.attach?.(opened);
          // Listening on a LAN again: nothing lost any more.
          const { lost: _gone, ...moved } = d.listen;
          next = moved;
          log(`the LAN address is ${address} now (was ${this.now.address ?? "none"})`);
        } catch (err) {
          log(`cannot listen on the new LAN address ${address}: ${String(err)}`);
          return;
        }
      } else {
        // What it stopped listening on, recorded (doctor's error, 5.11).
        const lost = this.now.address ?? this.now.lost;
        next = { ...this.now, address: null, ...(lost === undefined ? {} : { lost }) };
        log(`not listening on the LAN: ${d.why}`);
      }
      if (old !== null) {
        servers.splice(servers.indexOf(old), 1);
        old.closeAllConnections();
        old.close();
      }
      hosts.splice(1, hosts.length - 1, ...(next.address === null ? [] : [next.address]));
      this.now = next;
      this.record(next);
      if (advertisable(next.address)) {
        const ad = this.advertised({ ...next, address: next.address });
        if (this.advertising) advertiser.update(ad);
        else {
          await advertiser.start(ad);
          // Closed meanwhile: what was just started goes too.
          if (this.closed) {
            await advertiser.stop();
            return;
          }
        }
        this.advertising = true;
      } else if (this.advertising) {
        await advertiser.stop();
        this.advertising = false;
      }
    } catch (err) {
      log(`following the LAN address: ${String(err)}`);
    }
  }

  private record(listen: Listen): void {
    const hub = readHub(this.o.dir);
    if (hub !== null) writeHubFile(this.o.dir, { ...hub.file, listen });
  }
}
