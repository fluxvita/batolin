// Ports for a hub the tests start on a port of their own choosing (hub start --listen, hub.accept,
// a hand-over's new hub): the product needs a real port there, never 0, so the test picks one.
//
// A port taken from listen(0) is in the system's ephemeral range (Linux from 32768, macOS from
// 49152), the range every other listen(0) and every outgoing connection of the tests running
// alongside draws from: between picking it and using it, any of them may get it (EADDRINUSE). The
// ports here are below every system's ephemeral range, so only another test's explicit choice can
// collide with one, and each is checked bindable before it is given.
//
// The test listens on it only seconds later, and another test, of this run or of one beside it,
// could be given the same meanwhile. So each is claimed: an empty file `<port>.<pid>` in a directory
// all of this user's runs share, there as long as that process. It is put down first and the
// others' looked at then: of two that claim one port at once, at least one sees the other and
// takes another. A file has one owner, so that removing one whose process is gone takes no one
// else's away.

import { closeSync, mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Below the ephemeral ranges of Linux (32768–60999) and macOS (49152–65535). */
const FROM = 20_000;
const TO = 32_767;

const CLAIMS = join(tmpdir(), `bl-ports-${process.getuid?.() ?? "0"}`);
const mine = new Set<string>();

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Claims `port` for this process (`pid`, `dir`: tests of this); false when it is claimed. */
export function claimPort(port: number, pid = process.pid, dir = CLAIMS): boolean {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const own = `${port}.${pid}`;
  try {
    closeSync(openSync(join(dir, own), "wx", 0o600));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  let free = true;
  for (const name of readdirSync(dir)) {
    const [, of, by] = /^(\d+)\.(\d+)$/.exec(name) ?? [];
    if (name === own || by === undefined) continue;
    if (!running(Number(by))) rmSync(join(dir, name), { force: true });
    else if (Number(of) === port) free = false;
  }
  if (!free) rmSync(join(dir, own), { force: true });
  else if (dir === CLAIMS) mine.add(join(dir, own));
  return free;
}

process.on("exit", () => {
  for (const file of mine) rmSync(file, { force: true });
});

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

/**
 * A port outside the ephemeral range that every one of `addresses` can be listened on now, and that
 * no other test is given while this process runs.
 */
export async function freePort(...addresses: string[]): Promise<number> {
  const on = addresses.length === 0 ? ["127.0.0.1"] : addresses;
  for (let i = 0; i < 200; i++) {
    const port = FROM + Math.floor(Math.random() * (TO - FROM + 1));
    let free = claimPort(port);
    for (const address of free ? on : []) {
      if (!(await bindable(address, port))) {
        free = false;
        break;
      }
    }
    if (free) return port;
  }
  throw new Error(`no port free on ${on.join(", ")} between ${FROM} and ${TO}`);
}
