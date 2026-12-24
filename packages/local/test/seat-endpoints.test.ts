// The sockets of sandboxed seats (4.14, decision 0044; local/seat-endpoints.ts).

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { SeatEndpoints } from "../src/local/seat-endpoints.ts";
import { until, writeFileSync } from "./helpers.ts";

function rig(t: TestContext, more: { pathMax?: number } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-se-")));
  const seen: { socket: Socket; launch: string }[] = [];
  const logs: string[] = [];
  const e = new SeatEndpoints({
    home,
    accept: (socket, launch) => {
      socket.on("error", () => {});
      seen.push({ socket, launch });
    },
    log: (line) => logs.push(line),
    ...more,
  });
  t.after(() => {
    e.stopAll();
    rmSync(home, { recursive: true, force: true });
  });
  const start = (launch: string) => {
    const r = e.start(launch);
    assert.ok("path" in r, JSON.stringify(r));
    return r.path;
  };
  const dial = (path: string) => {
    const s = connect(path);
    let state = "connecting";
    s.on("connect", () => (state = "open"));
    s.on("error", (err) => (state = (err as NodeJS.ErrnoException).code ?? "error"));
    s.on("close", () => (state = state === "open" ? "closed" : state));
    s.resume();
    t.after(() => s.destroy());
    return { socket: s, state: () => state };
  };
  return { home, e, seen, logs, start, dial };
}

// Fails if a connection is taken for another launch's, two launches share a socket, or anybody but
// the owner may come near one.
test("one for each launch, which says whose a connection is", async (t) => {
  const r = rig(t);
  const [a, b] = [r.start("L1"), r.start("L2")];
  assert.notEqual(a, b);
  assert.equal(dirname(a), join(r.home, "s"));
  assert.match(basename(a), /^[0-9a-f]{18}\.sock$/);
  assert.equal(statSync(join(r.home, "s")).mode & 0o777, 0o700);
  assert.equal(statSync(a).mode & 0o777, 0o600);
  assert.equal(r.e.path("L1"), a);
  r.dial(b);
  await until(() => r.seen.length === 1);
  r.dial(a);
  await until(() => r.seen.length === 2);
  assert.deepEqual(
    r.seen.map((s) => s.launch),
    ["L2", "L1"],
  );
});

// Fails if a closed one can still be reached, a connection on it goes on, or another's ends.
test("closed: the file gone, its connections ended, others as they were", async (t) => {
  const r = rig(t);
  const [a, b] = [r.start("L1"), r.start("L2")];
  const [on, other] = [r.dial(a), r.dial(b)];
  await until(() => r.seen.length === 2);
  r.e.stop("L1");
  assert.equal(r.e.path("L1"), null);
  await until(() => on.state() === "closed" && !existsSync(a));
  assert.equal(other.state(), "open");
  const late = r.dial(a);
  await until(() => late.state() === "ENOENT");
  r.e.stop("L1");
  // Opened again for the same launch: a new one, the one before gone.
  const again = r.start("L2");
  assert.notEqual(again, b);
  await until(() => other.state() === "closed" && !existsSync(b));
});

// Fails if sockets an earlier process left stay, or anything else in there is removed.
test("what an earlier process left is removed", async (t) => {
  const r = rig(t);
  mkdirSync(join(r.home, "s"), { mode: 0o700 });
  const left = join(r.home, "s", "left.sock");
  const server = createServer();
  await new Promise<void>((done) => server.listen(left, done));
  t.after(() => server.close());
  writeFileSync(join(r.home, "s", "note.sock"), "not a socket");
  r.e.clean();
  assert.deepEqual(readdirSync(join(r.home, "s")), ["note.sock"]);
  assert.deepEqual(r.logs, []);
});

// Fails if a path the system would cut short is used, or a directory that is a link elsewhere, or
// open to others.
test("none where the path is too long, or its directory is not one of ours", (t) => {
  const long = rig(t, { pathMax: 20 });
  assert.deepEqual(long.e.start("L1"), { blocked: "socket_path" });
  assert.equal(long.e.path("L1"), null);
  const r = rig(t);
  mkdirSync(join(r.home, "elsewhere"));
  symlinkSync(join(r.home, "elsewhere"), join(r.home, "s"));
  const refused = (x: ReturnType<typeof rig>, cause: RegExp) => {
    const got = x.e.start("L1");
    assert.ok("cause" in got, JSON.stringify(got));
    assert.equal(got.blocked, "socket_failed");
    assert.match(got.cause, cause);
  };
  refused(r, /is not a directory of this user/);
  assert.deepEqual(readdirSync(join(r.home, "elsewhere")), []);
  // Left as it is found, and used once it is right.
  const open = rig(t);
  mkdirSync(join(open.home, "s"));
  chmodSync(join(open.home, "s"), 0o755);
  refused(open, /has mode 755, not 700/);
  assert.equal(statSync(join(open.home, "s")).mode & 0o777, 0o755);
  chmodSync(join(open.home, "s"), 0o700);
  open.start("L1");
});
