import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { doctorReport } from "../src/cli/commands/doctor.ts";
import { connectionChecks } from "../src/cli/doctor-connections.ts";
import { type Client, RequestError } from "../src/client.ts";
import {
  CONNECTION_CAPS as CAPS,
  type Counted,
  checkCap,
  countOpen,
} from "../src/local/connection-caps.ts";
import { Connections } from "../src/local/connections.ts";
import { LocalLog } from "../src/log.ts";
import {
  assertNotRoot,
  connect,
  identity,
  inProcessWithStore,
  localPids,
  Sandbox,
  testDeclaration,
  until,
} from "./helpers.ts";

assertNotRoot();

// The caps on the local process's connections (4.14 "调用方"): apart by who calls, a new one refused
// and none open cut, silent ones never keeping others out.

const line = "team";
const operator: Counted = { caller: { kind: "operator", line } };
const seat = (name: string): Counted => ({ caller: { kind: "seat", line, name, instance: "1.1" } });
const unclaimed = (sessionId: string | null, hostPid: number | null = null): Counted => ({
  caller: { kind: "unclaimed", line },
  session: { host: "h", sessionId, hostPid, hostStart: "then" } as Counted["session"] & object,
});
const times = (n: number, c: (i: number) => Counted) => Array.from({ length: n }, (_, i) => c(i));
const refused = (open: Counted[], next: Counted): string | null => {
  try {
    checkCap(open, next);
    return null;
  } catch (e) {
    assert.equal((e as { code?: string }).code, "limit_reached");
    return (e as Error).message;
  }
};

describe("the caps by class", () => {
  // Fails if sessions at their cap keep the person's commands out, or the person's theirs; or a
  // class goes past its cap, or is refused below it.
  it("the operator and the sessions apart", () => {
    const mine = times(CAPS.operator, () => operator);
    const theirs = times(CAPS.sessions, (i) => seat(`s${i % 200}`));
    assert.equal(refused([...mine.slice(1), ...theirs], operator), null);
    assert.match(refused([...mine], operator) ?? "", /outside sessions \(at most 256\)/);
    assert.equal(refused([...mine, ...theirs.slice(1)], seat("new")), null);
    assert.match(refused(theirs, seat("new")) ?? "", /all sessions' together/);
    assert.match(refused(theirs, unclaimed(null)) ?? "", /all sessions' together/);
  });

  // Fails if one seat, one unclaimed session, or one host process whose session is not known (it
  // serves many) can take the room of all the others; or if one's connections count for another.
  it("one seat's, one session's, one host process's: 32", () => {
    const cases: [Counted, Counted][] = [
      [seat("a"), seat("b")],
      [{ caller: { kind: "source", line, name: "a" } }, seat("a")],
      [unclaimed("s1", 7), unclaimed("s2", 7)],
      [unclaimed(null, 7), unclaimed(null, 8)],
    ];
    for (const [one, other] of cases) {
      const full = times(CAPS.each, () => one);
      assert.match(refused(full, one) ?? "", /at most 32/, JSON.stringify(one));
      assert.equal(refused(full.slice(1), one), null);
      assert.equal(refused(full, other), null, JSON.stringify(other));
    }
    // Not known whose: only the sessions' common cap.
    assert.equal(
      refused(
        times(CAPS.each, () => unclaimed(null)),
        unclaimed(null),
      ),
      null,
    );
  });
});

/** Whether `f` comes true within a few seconds (so that what does not fails by assertion). */
const soon = (f: () => boolean | Promise<boolean>) =>
  until(f, 5_000).then(
    () => true,
    () => false,
  );

/** An endpoint over the handlers given, and raw connections to it. */
async function endpoint(t: TestContext, o: { held?: () => boolean } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-cap-")));
  let hellos = 0;
  const net = new Connections(new LocalLog(join(dir, "log")), {
    // A hello that names itself slow is never answered.
    identify: (hello) => {
      hellos++;
      return hello.client.version === "slow"
        ? new Promise(() => {})
        : { kind: "operator", line: "default" };
    },
    ...(o.held === undefined ? {} : { held: o.held }),
    requests: new Map(),
    streams: new Map(),
  });
  await net.listen(join(dir, "s"));
  t.after(() => {
    net.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = async (hello: string | null) => {
    const socket: Socket = createConnection(join(dir, "s"));
    t.after(() => socket.destroy());
    const c = { got: "", closed: false, socket };
    socket.on("data", (d: Buffer) => {
      c.got += d.toString();
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      c.closed = true;
    });
    await new Promise<void>((r) => socket.once("connect", r));
    if (hello !== null) {
      const client = { kind: "cli", version: hello };
      socket.write(`${JSON.stringify({ op: "hello", v: 1, client })}\n`);
    }
    return c;
  };
  return { net, open, hellos: () => hellos };
}

describe("connections not answered yet", () => {
  // Fails if silent connections keep a command out, or another than the oldest silent one is
  // closed for it, or without saying why; or if more than the cap are kept.
  it("silent ones: the oldest closed for a new one, which is answered", async (t) => {
    const e = await endpoint(t);
    const silent: Awaited<ReturnType<typeof e.open>>[] = [];
    for (let i = 0; i < CAPS.waiting; i++) silent.push(await e.open(null));
    await until(() => e.net.waiting().open === CAPS.waiting);
    const command = await e.open("fine");
    assert.ok(await soon(() => command.got !== "" && silent[0]?.closed === true));
    assert.match(command.got, /"ok":true/);
    assert.match(silent[0]?.got ?? "", /limit_reached/);
    assert.deepEqual(
      silent.filter((c) => c.closed).length,
      1,
      "only the oldest, though the new one was answered at once",
    );
    assert.deepEqual(e.net.waiting(), { open: CAPS.waiting - 1, max: CAPS.waiting });
  });

  // Fails if hellos being answered are not bounded, one of them is cut for a new connection, or
  // those held for a launch (a limit of their own) take the others' room.
  it("all being answered: the new one refused; held ones not counted", async (t) => {
    const e = await endpoint(t);
    const slow: Awaited<ReturnType<typeof e.open>>[] = [];
    for (let i = 0; i < CAPS.waiting; i++) slow.push(await e.open("slow"));
    assert.ok(await soon(() => e.hellos() === CAPS.waiting));
    const next = await e.open("fine");
    assert.ok(await soon(() => next.closed));
    assert.match(next.got, /limit_reached/);
    assert.equal(slow.filter((c) => c.closed).length, 0);
    const h = await endpoint(t, { held: () => true });
    const held: Awaited<ReturnType<typeof h.open>>[] = [];
    for (let i = 0; i < CAPS.waiting; i++) held.push(await h.open("slow"));
    assert.ok(await soon(() => h.hellos() === CAPS.waiting));
    const command = await h.open("fine");
    assert.ok(await soon(() => command.got !== ""));
    assert.match(command.got, /"ok":true/);
    assert.equal(held.filter((c) => c.closed).length, 0);
  });
});

describe("the caps as the local process runs", () => {
  async function serve(t: TestContext) {
    const sb = new Sandbox(t);
    const local = inProcessWithStore(t, sb);
    await local.start(identity(sb.home));
    const open: Client[] = [];
    t.after(() => {
      for (const c of open) c.close();
    });
    const to = async (o: Parameters<typeof connect>[1]) => {
      const c = await connect(sb.home, o);
      open.push(c);
      return c;
    };
    return { sb, to };
  }
  const cli = { client: { kind: "cli", version: "0.0.0-test" } };

  // Fails if a seat past its cap is let in, is told anything but limit_reached (a client takes
  // "not running" for a reason to start another local process), or keeps the person out; if one
  // closed is still counted; or if local.status does not give the counts and the caps.
  it("a seat's 33rd refused, the person's not; local.status counts them", async (t) => {
    const s = await serve(t);
    const person = await s.to(cli);
    const { credential } = (await person.request("seat.register", { name: "dev" })) as {
      credential: string;
    };
    const seats: Client[] = [];
    for (let i = 0; i < CAPS.each; i++) seats.push(await s.to({ ...cli, credential }));
    const limit = (e: unknown) => e instanceof RequestError && e.code === "limit_reached";
    const started = localPids(s.sb.home).length;
    await assert.rejects(s.to({ ...cli, credential, autospawn: true }), limit);
    assert.equal(localPids(s.sb.home).length, started, "none started for it");
    const again = await s.to(cli);
    const counts = async () =>
      ((await again.request("local.status")) as { connections: Record<string, unknown> })
        .connections;
    assert.deepEqual(await counts(), {
      operator: { open: 2, max: 256 },
      sessions: { open: 32, max: 256 },
      adapters: { open: 0, max: 32 },
      waiting: { open: 0, max: 64 },
    });
    seats[0]?.close();
    await until(
      async () => ((await counts())["sessions"] as { open: number }).open === CAPS.each - 1,
    );
    await s.to({ ...cli, credential });
  });

  // Fails if external adapters, each naming a host of its own, are not bounded, or one refused
  // keeps its host taken.
  it("adapters: 32 over all hosts", async (t) => {
    const s = await serve(t);
    const adapter = (host: string) =>
      s.to({
        client: { kind: "adapter", version: "0.0.0-test" },
        adapter: testDeclaration(host),
        pid: null,
      });
    const all: Client[] = [];
    for (let i = 0; i < CAPS.adapters; i++) all.push(await adapter(`h${i}`));
    const limit = (e: unknown) => e instanceof RequestError && e.code === "limit_reached";
    await assert.rejects(adapter("more"), limit);
    all[0]?.close();
    let in_: Client | null = null;
    await until(async () => {
      in_ = await adapter("more").catch((e: unknown) => {
        assert.ok(limit(e), String(e));
        return null;
      });
      return in_ !== null;
    });
    assert.notEqual(in_, null);
  });
});

describe("doctor and the caps", () => {
  // Fails if a class near its cap is not said, one far from it is, or an older local process,
  // which gives no counts, is an error.
  it("near a cap: a warning; none otherwise", () => {
    const c = (open: number, max: number) => ({ open, max });
    const far = { operator: c(204, 256), sessions: c(9, 256), adapters: c(3, 32) };
    assert.deepEqual(connectionChecks({ ...far, waiting: c(0, 64) }), []);
    const near = connectionChecks({ ...far, operator: c(205, 256), waiting: c(64, 64) });
    assert.deepEqual(
      near.map((x) => [x.level, x.message.split(" connections")[0]]),
      [
        ["warning", "205 of at most 256"],
        ["warning", "64 of at most 64"],
      ],
    );
    assert.deepEqual(connectionChecks(undefined), []);
  });

  // Fails if doctor, itself refused at the operator's cap, says the local process cannot be
  // reached or ends without a finding, instead of giving just that as an error.
  it("refused itself: that is the finding", async (t) => {
    const sb = new Sandbox(t);
    const ctx = {
      env: { BATOLIN_HOME: sb.home, HOME: sb.home },
      connect: async () => {
        throw new RequestError({ code: "limit_reached", message: "too many connections: yours" });
      },
      inHostSession: async () => false,
    } as unknown as CommandContext;
    const r = await doctorReport(ctx, false).catch((e: unknown) => String(e));
    assert.ok(typeof r === "object", String(r));
    assert.equal(r.problems, true);
    assert.deepEqual(
      r.json.checks.map((c) => [c.level, c.code]),
      [["error", "connections"]],
    );
    assert.match(r.text(), /is running and refused .*too many connections: yours/);
  });
});

it("the counts by class", () => {
  // Fails if a class is counted as another.
  const adapter: Counted = { caller: { kind: "adapter", host: "h" } };
  const c = countOpen([operator, seat("a"), unclaimed("s"), adapter, adapter]);
  assert.deepEqual([c.operator.open, c.sessions.open, c.adapters.open], [1, 2, 2]);
});
