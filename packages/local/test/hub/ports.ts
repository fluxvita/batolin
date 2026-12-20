// Ports for a hub the tests start on a port of their own choosing (hub start --listen, hub.accept,
// a hand-over's new hub): the product needs a real port there, never 0, so the test picks one.
//
// A port taken from listen(0) is in the system's ephemeral range (Linux from 32768, macOS from
// 49152), the range every other listen(0) and every outgoing connection of the tests running
// alongside draws from: between picking it and using it, any of them may get it (EADDRINUSE). The
// ports here are below every system's ephemeral range, so only another test's explicit choice can
// collide with one, and each is checked bindable before it is given.

import { createServer } from "node:net";

/** Below the ephemeral ranges of Linux (32768–60999) and macOS (49152–65535). */
const FROM = 20_000;
const TO = 32_767;

/** Whether `address`:`port` can be listened on here now. */
export async function bindable(address: string, port: number): Promise<boolean> {
  const s = createServer();
  const ok = await new Promise<boolean>((res) => {
    s.once("error", () => res(false));
    s.listen(port, address, () => res(true));
  });
  if (ok) await new Promise((res) => s.close(res));
  return ok;
}

/** A port outside the ephemeral range that every one of `addresses` can be listened on now. */
export async function freePort(...addresses: string[]): Promise<number> {
  const on = addresses.length === 0 ? ["127.0.0.1"] : addresses;
  for (let i = 0; i < 200; i++) {
    const port = FROM + Math.floor(Math.random() * (TO - FROM + 1));
    let free = true;
    for (const address of on) {
      if (!(await bindable(address, port))) {
        free = false;
        break;
      }
    }
    if (free) return port;
  }
  throw new Error(`no port free on ${on.join(", ")} between ${FROM} and ${TO}`);
}
