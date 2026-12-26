// Loaded (node --import) into every process of a real dsh in these tests (real-dsh.ts), and into
// what it starts with Node.js (pnpm): no connection but to this computer. loopback.ts, which
// batolin's own processes have, leaves TCP alone. What was asked for is written down, a line each,
// in the file that BL_TEST_REFUSED names.
//
// What dsh starts that is no Node.js program is not kept from anything: nothing in these tests does.

import dns from "node:dns";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

const LOCAL = /^(?:localhost|127(?:\.\d{1,3}){3}|::1|\[::1\])$/;
const refuse = (host: string): Error => {
  const file = process.env["BL_TEST_REFUSED"];
  if (file) appendFileSync(file, `${host}\n`);
  return Object.assign(new Error(`only this computer in these tests, not ${host}`), {
    code: "ECONNREFUSED",
  });
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  // As net.connect passes them on: an array of [options, callback]; else as they were given.
  const [first, second] = (Array.isArray(args[0]) ? args[0] : args) as unknown[];
  const o = (typeof first === "object" && first !== null ? first : {}) as net.TcpNetConnectOpts;
  const path = (o as { path?: unknown }).path ?? (typeof first === "string" ? first : undefined);
  const host = o.host ?? (typeof second === "string" ? second : "localhost");
  if (path === undefined && !LOCAL.test(host)) {
    process.nextTick(() => this.destroy(refuse(host)));
    return this;
  }
  return Reflect.apply(connect, this, args) as net.Socket;
} as typeof connect;

// A name is not looked up either: that asks a server elsewhere.
const lookup = dns.lookup;
dns.lookup = ((host: string, ...rest: unknown[]) => {
  if (LOCAL.test(host)) return Reflect.apply(lookup, dns, [host, ...rest]);
  const done = rest.at(-1) as (error: Error) => void;
  process.nextTick(() => done(refuse(host)));
}) as typeof dns.lookup;
syncBuiltinESMExports();
