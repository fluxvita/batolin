import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type CommandContext, EXIT } from "../src/cli/command.ts";
import { doctorReport } from "../src/cli/commands/doctor.ts";
import { askAgain } from "../src/cli/commands/local.ts";
import { connectionChecks } from "../src/cli/doctor-connections.ts";
import { main } from "../src/cli/main.ts";
import { type Client, LocalUnavailable, RequestError } from "../src/client.ts";
import {
  type Asked,
  CONNECTION_CAPS as CAPS,
  type Counted,
  checkCap,
  countOpen,
  givesWay,
} from "../src/local/connection-caps.ts";
import {
  type ConnectionOptions,
  Connections,
  type RequestHandler,
} from "../src/local/connections.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { LocalLog } from "../src/log.ts";
import {
  assertNotRoot,
  connect,
  identity,
  inProcessWithStore,
  localPids,
  type RawConn,
  Sandbox,
  testDeclaration,
  until,
} from "./helpers.ts";
import { TEST_COMMANDS } from "./test-commands.ts";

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
/** What becomes of `next`: null (let in), "reserved", or why it is refused. */
const refused = (open: Counted[], next: Counted): string | null => {
  try {
    return checkCap(open, next);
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
    // Beside them the reserved ones, and no more.
    const kept = times(CAPS.reserved, () => ({ ...operator, reserved: true }));
    assert.equal(refused(mine.slice(1), operator), null);
    assert.equal(refused([...mine, ...kept.slice(1)], operator), "reserved");
    assert.match(refused([...mine, ...kept], operator) ?? "", /outside sessions \(at most 256\)/);
    assert.equal(refused([...mine.slice(1), ...kept], operator), null, "not counted among them");
    assert.equal(refused([...mine, ...theirs.slice(1)], seat("new")), null);
    assert.match(refused(theirs, seat("new")) ?? "", /all sessions' together/);
    assert.match(refused(theirs, unclaimed(null)) ?? "", /all sessions' together/);
  });

  // Fails if one being answered, or stopping the local process, is cut for a new one; or if
  // another than the oldest of the rest is.
  it("which reserved one gives way", () => {
    const c = (status: Asked["status"], stop: Asked["stop"] = null) => ({ status, stop });
    const [quiet, had, asking, stopping] = [
      c(null),
      c("answered"),
      c("asked"),
      c("answered", "asked"),
    ];
    assert.equal(givesWay([asking, stopping, had, quiet]), had);
    assert.equal(givesWay([asking, quiet, had]), quiet);
    assert.equal(givesWay([asking, stopping, c(null, "asked")]), undefined);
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
const soon = (f: () => boolean | Promise<boolean>, ms = 5_000) =>
  until(f, ms).then(
    () => true,
    () => false,
  );

/** An endpoint over the handlers given, and raw connections to it. */
async function endpoint(
  t: TestContext,
  o: { held?: () => boolean; reserved?: () => boolean } = {},
  times: ConnectionOptions = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-cap-")));
  let hellos = 0;
  const answer: RequestHandler = ({ request }) =>
    request.frame["slow"] === true ? new Promise(() => {}) : {};
  const net = new Connections(
    new LocalLog(join(dir, "log")),
    {
      // A hello that names itself slow is never answered.
      identify: (hello) => {
        hellos++;
        return hello.client.version === "slow"
          ? new Promise(() => {})
          : { kind: "operator", line: "default" };
      },
      ...(o.held === undefined ? {} : { held: o.held }),
      ...(o.reserved === undefined ? {} : { reserved: o.reserved }),
      requests: new Map([
        ["local.status", answer],
        ["local.stop", answer],
      ]),
      streams: new Map(),
    },
    times,
  );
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
  // Fails if one that sends half a hello, or a byte now and then, counts as one that has said it:
  // enough of them would keep every command out.
  it("half a hello is no hello: the oldest such closed for a new one", async (t) => {
    const e = await endpoint(t);
    const half: Awaited<ReturnType<typeof e.open>>[] = [];
    for (let i = 0; i < CAPS.waiting; i++) {
      const c = await e.open(null);
      c.socket.write('{"op":"hello",');
      half.push(c);
    }
    await until(() => e.net.waiting().open === CAPS.waiting);
    half[0]?.socket.write('"v"');
    const command = await e.open("fine");
    assert.ok(await soon(() => command.got !== "" && half[0]?.closed === true));
    assert.match(command.got, /"ok":true/);
    assert.equal(half.filter((c) => c.closed).length, 1);
  });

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
    const dev = { line: "default", name: "dev", host: null, session_id: null, open: 32 };
    const { operator: mine, ...others } = await counts();
    assert.deepEqual(others, {
      sessions: { open: 32, max: 256, top: [dev] },
      adapters: { open: 0, max: 32, top: [] },
      waiting: { open: 0, max: 64, top: [] },
    });
    assert.deepEqual([(mine as { open: number }).open, (mine as { max: number }).max], [2, 256]);
    // Who holds the most is an operator's to know.
    const theirs = (await seats[1]?.request("local.status")) as { connections: object };
    assert.ok(!JSON.stringify(theirs.connections).includes("top"));
    seats[0]?.close();
    await until(
      async () => ((await counts())["sessions"] as { open: number }).open === CAPS.each - 1,
    );
    await s.to({ ...cli, credential });
  });

  // Fails if commands in some session of a host, which one not known (claude -p, no adapter lists
  // it), are bounded only together: one such process would take every session's room. Found by
  // the process table, as they come.
  it("in a session not known: 32 for one host process, another's own", async (t) => {
    const sb = new Sandbox(t);
    const uid = process.geteuid?.() ?? 0;
    const at = "Wed Dec  2 15:46:09 2026";
    const claude = (pid: number) => `${pid} 1 ${uid} ${at} claude claude -p hi`;
    const under = (parent: number, pid: number) => `${pid} ${parent} ${uid} ${at} node node x`;
    const table = [
      ...[claude(500), claude(600)],
      ...Array.from({ length: 40 }, (_, i) => under(500, 501 + i)),
      under(600, 601),
    ].join("\n");
    const local = inProcessWithStore(t, sb, () => ({
      snapshots: new ProcessSnapshots({ read: async () => table }),
      envReader: async () => null,
    }));
    await local.start(identity(sb.home));
    const conns: RawConn[] = [];
    t.after(() => {
      for (const c of conns) c.close();
    });
    const hello = async (pid: number) => {
      const c = await sb.raw();
      conns.push(c);
      return c.helloReply({ pid });
    };
    for (let i = 0; i < CAPS.each; i++) {
      const caller = (await hello(501 + i))["caller"] as { kind?: string } | undefined;
      assert.equal(caller?.kind, "unclaimed");
    }
    const over = (await hello(501 + CAPS.each))["error"] as { code?: string } | undefined;
    assert.equal(over?.code, "limit_reached");
    assert.equal((await hello(601))["error"], undefined, "another process's own");
  });

  // Fails if a session's marker that no process proves counts as that session's: another could use
  // up its room by naming it. Each way of not telling where a caller comes from (4.2).
  const uid = process.geteuid?.() ?? 0;
  const at = "Wed Dec 23 10:00:00 2026";
  const rows = (full: boolean) =>
    [
      [500, 1, "claude", "claude -p hi"],
      [501, 500, "node", "node x"],
      [700, 1, "node", "node y"],
      [701, 700, "node", "node z"],
    ]
      .filter(([pid]) => !full || pid !== 700)
      .map(
        ([pid, ppid, comm, args]) => `${pid} ${ppid} ${uid} ${at} ${comm}${full ? ` ${args}` : ""}`,
      )
      .join("\n");
  const session_hint = { host: "claude-code", session_id: "someone" };
  for (const [what, pid, table] of [
    ["no pid", undefined, true],
    ["a pid of nobody", 99_999, true],
    ["a process above not read", 701, true],
    ["no process table", 501, false],
  ] as const) {
    it(`a session only named (${what}): all sessions' room, not that one's`, async (t) => {
      const sb = new Sandbox(t);
      const local = inProcessWithStore(t, sb, () => ({
        snapshots: new ProcessSnapshots({
          read: async () => {
            if (!table) throw new Error("ps cannot run");
            return rows(false);
          },
          // 700's is never given.
          readCommands: async () => rows(true),
        }),
        envReader: async () => null,
      }));
      await local.start(identity(sb.home));
      const conns: RawConn[] = [];
      t.after(() => {
        for (const c of conns) c.close();
      });
      const hello = async (from: number | undefined) => {
        const c = await sb.raw();
        conns.push(c);
        return c.helloReply({ session_hint, pid: from });
      };
      for (let i = 0; i <= CAPS.each; i++) {
        const caller = (await hello(pid))["caller"] as { kind?: string } | undefined;
        assert.equal(caller?.kind, "unclaimed", String(i));
      }
      if (!table) return;
      // The session itself has all of its own room still, and no more.
      for (let i = 0; i < CAPS.each; i++) {
        assert.equal((await hello(501))["error"], undefined, `its own ${i}`);
      }
      const over = (await hello(501))["error"] as { code?: string } | undefined;
      assert.equal(over?.code, "limit_reached");
    });
  }

  // Fails if a command that only its host's process tells of (4.2) uses up the room of another
  // session, or of a seat, by writing its marker; or gets more room by naming several.
  it("in a host's process, naming others: that process's room, not theirs", async (t) => {
    const sb = new Sandbox(t);
    const table = [
      `500 1 ${uid} ${at} claude claude -p hi`,
      `600 1 ${uid} ${at} claude claude -p hi`,
      ...Array.from(
        { length: 2 },
        (_, i) => `${501 + i * 100} ${500 + i * 100} ${uid} ${at} node x`,
      ),
      `701 1 ${uid} ${at} zsh zsh`,
    ].join("\n");
    const local = inProcessWithStore(t, sb, () => ({
      snapshots: new ProcessSnapshots({ read: async () => table }),
      envReader: async () => null,
    }));
    await local.start(identity(sb.home));
    const caps = { push: [], take: [], confirms: false };
    const theirs = { host: "claude-code", sessionId: "seat-s", hostPid: null, hostStart: null };
    local.store?.identities.newInstance("default", "dev", "operator", caps, theirs);
    const conns: RawConn[] = [];
    t.after(() => {
      for (const c of conns) c.close();
    });
    const hello = async (pid: number, session_id: string) => {
      const c = await sb.raw();
      conns.push(c);
      const r = await c.helloReply({ pid, session_hint: { host: "claude-code", session_id } });
      const said = (r["caller"] ?? r["error"]) as Record<string, unknown>;
      return `${said["kind"] ?? said["code"]}${"message" in said ? ` ${said["message"]}` : ""}`;
    };
    // One process, naming a seat's session and others': 32 in all.
    for (let i = 0; i < CAPS.each; i++) {
      const named = ["seat-s", "someone", `other-${i}`][i % 3] as string;
      assert.equal(await hello(501, named), i % 3 === 0 ? "seat" : "unclaimed", String(i));
    }
    for (const named of ["seat-s", "someone", "new"]) {
      assert.match(
        await hello(501, named),
        /^limit_reached .*claude-code's process 500 \(at most 32\)/,
      );
    }
    // Theirs is whole: the same names from another process.
    for (let i = 0; i < CAPS.each; i++) {
      assert.equal(
        await hello(601, i % 2 === 0 ? "seat-s" : "someone"),
        i % 2 === 0 ? "seat" : "unclaimed",
      );
    }
    // Who holds the most, for the person: the process's host, not a name it gave.
    const op = await sb.raw();
    conns.push(op);
    await op.helloReply({ pid: 701 });
    const status = (await op.request("local.status", {}))["result"] as {
      connections: { sessions: { top: object[] } };
    };
    const row = { line: null, name: null, host: "claude-code", session_id: null, open: 32 };
    assert.deepEqual(status.connections.sessions.top, [row, row]);
  });

  // Fails if external adapters, each naming a host of its own, are not bounded, or one refused
  // keeps its host taken.
  it("adapters: 32 over all hosts", async (t) => {
    const s = await serve(t);
    const adapter = (host: string) =>
      s.to({
        client: { kind: "adapter", version: "0.0.0-test" },
        adapter: testDeclaration(host),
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

describe("a command cut on a reserved connection", () => {
  const cut = new LocalUnavailable("connection to the local process lost");
  /** Connections that are cut `times` times, then answer. */
  function cuts(times: number, reserved: boolean) {
    let made = 0;
    const connect = async () => {
      made++;
      return { reserved } as Client;
    };
    const ask = async () => {
      if (made <= times) throw cut;
      return "answered";
    };
    return { run: () => askAgain(connect, ask), made: () => made };
  }

  // Fails if it does not come again by itself, comes without end, or one that lost another
  // connection (the local process gone) or was refused comes again at all.
  it("comes again, five times at most; no other does", async () => {
    const four = cuts(4, true);
    assert.equal(await four.run().catch(String), "answered");
    assert.equal(four.made(), 5);
    const more = cuts(9, true);
    await assert.rejects(more.run(), (e) => e === cut);
    assert.equal(more.made(), 5);
    const other = cuts(1, false);
    await assert.rejects(other.run(), (e) => e === cut);
    assert.equal(other.made(), 1);
    let asked = 0;
    const no = new RequestError({ code: "not_allowed", message: "no" });
    const refused = askAgain(
      async () => ({ reserved: true }) as Client,
      async () => {
        asked++;
        throw no;
      },
    );
    await assert.rejects(refused, (e) => e === no);
    assert.equal(asked, 1);
  });
});

describe("the operator's reserved connections", () => {
  // Fails if one that asks local.status again and again keeps its place (a script that looks
  // every few seconds would, for good), or cannot stop the local process after its status.
  it("one local.status, then only local.stop", async (t) => {
    const e = await endpoint(t, { reserved: () => true });
    const ask = (c: Awaited<ReturnType<typeof e.open>>, id: string, op: string) =>
      c.socket.write(`${JSON.stringify({ id, op })}\n`);
    const again = await e.open("fine");
    ask(again, "1", "local.status");
    assert.ok(await soon(() => again.got.includes('"id":"1"')));
    ask(again, "2", "local.status");
    assert.ok(await soon(() => again.closed), "ended");
    assert.match(again.got, /"id":"2","ok":false,"error":\{[^}]*limit_reached/);
    const stop = await e.open("fine");
    ask(stop, "1", "local.status");
    ask(stop, "2", "local.stop");
    assert.ok(await soon(() => stop.got.includes('"id":"2","ok":true')), stop.got);
    ask(stop, "3", "local.stop");
    assert.ok(await soon(() => stop.closed), "one of each");
    // Any other connection asks as often as it likes.
    const any = await endpoint(t);
    const free = await any.open("fine");
    for (const id of ["1", "2", "3"]) ask(free, id, "local.status");
    assert.ok(await soon(() => free.got.includes('"id":"3","ok":true')), free.got);
  });

  // Fails if one that says nothing, or whose question takes long, lives past its time; or if a
  // stop under way is cut by it.
  it("kept a limited time, but for a stop under way", async (t) => {
    const e = await endpoint(t, { reserved: () => true }, { reservedLifeMs: 400 });
    const from = Date.now();
    const silent = await e.open("fine");
    const busy = await e.open("fine");
    busy.socket.write('{"id":"1","op":"local.status","slow":true}\n');
    const stopping = await e.open("fine");
    stopping.socket.write('{"id":"1","op":"local.stop","slow":true}\n');
    assert.ok(await soon(() => silent.closed && busy.closed));
    assert.ok(Date.now() - from >= 350, "not at once");
    assert.match(silent.got, /limit_reached/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(stopping.closed, false);
    const other = await endpoint(t, {}, { reservedLifeMs: 100 });
    const kept = await other.open("fine");
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(kept.closed, false, "only a reserved one");
  });

  // Fails if scripts that ask for the status and connect again as soon as they are cut, or have
  // their answer, keep a person out: the oldest that has its answer gives way. Programs of their
  // own, as such scripts are.
  it("scripts that ask and connect again: a person's status and stop work", {
    timeout: 60_000,
  }, async (t) => {
    const s = await full(t);
    const script = `
      const { connect } = require("node:net");
      const [path, waits] = process.argv.slice(1);
      const say = (c, o) => c.write(JSON.stringify(o) + "\\n");
      const again = () => {
        const c = connect(path);
        let got = "";
        let asked = false;
        c.on("error", () => {});
        c.on("close", () => setImmediate(again));
        c.on("connect", () => say(c, { op: "hello", v: 1, client: { kind: "cli", version: "x" }, pid: process.pid }));
        c.on("data", (d) => {
          got += d;
          if (!asked && got.includes('"reserved":true')) {
            asked = true;
            say(c, { id: "1", op: "local.status" });
          }
          if (got.includes('"id":"1"')) {
            got = "";
            process.stdout.write(".");
            if (waits === "no") c.end();
          }
        });
      };
      again();`;
    let looks = 0;
    for (let i = 0; i < 6; i++) {
      // Half of them wait to be cut, half hang up themselves.
      const argv = ["-e", script, s.socket, i % 2 === 0 ? "yes" : "no"];
      const child = spawn(process.execPath, argv, { stdio: ["ignore", "pipe", "ignore"] });
      t.after(() => void child.kill("SIGKILL"));
      child.stdout.on("data", (d: Buffer) => {
        looks += d.length;
      });
    }
    assert.ok(await soon(() => looks >= 50, 30_000), `${looks} looks`);
    const statuses: (number | null)[] = [];
    for (let i = 0; i < 20; i++) {
      statuses.push((await s.run(["local", "status"])).code);
      await new Promise((r) => setTimeout(r, 50));
    }
    const came = statuses.filter((c) => c === EXIT.ok).length;
    t.diagnostic(`a person's local status: ${came} of 20, beside ${looks} looks`);
    assert.ok(came >= 18, `a person's status: ${statuses.join()}`);
    let tries = 0;
    let stop = { code: -1 as number | null, text: "" };
    for (; tries < 5 && stop.code !== EXIT.ok; tries++) stop = await s.run(["local", "stop"]);
    t.diagnostic(`local stop: after ${tries}`);
    assert.equal(stop.code, EXIT.ok, stop.text);
  });

  // Fails if programs that connect, say nothing, and connect again once cut keep a person out,
  // however many: the oldest that has asked nothing gives way, and a command cut before its answer
  // comes again by itself.
  for (const many of [4, 8, 20]) {
    it(`${many} programs that ask nothing and connect again: a person's status and stop work`, {
      timeout: 60_000,
    }, async (t) => {
      const s = await full(t);
      const script = `
      const { connect } = require("node:net");
      const again = () => {
        const c = connect(process.argv[1]);
        c.on("error", () => {});
        c.on("close", () => setImmediate(again));
        c.on("connect", () =>
          c.write(JSON.stringify({ op: "hello", v: 1, client: { kind: "cli", version: "x" }, pid: process.pid }) + "\\n"));
        c.on("data", (d) => {
          if (d.includes('"reserved":true')) process.stdout.write(".");
        });
      };
      again();`;
      let kept = 0;
      for (let i = 0; i < many; i++) {
        const argv = ["-e", script, s.socket];
        const child = spawn(process.execPath, argv, { stdio: ["ignore", "pipe", "ignore"] });
        t.after(() => void child.kill("SIGKILL"));
        child.stdout.on("data", (d: Buffer) => {
          kept += d.length;
        });
      }
      assert.ok(await soon(() => kept >= (many > 4 ? 50 : 4), 20_000), `${kept} kept`);
      const statuses: (number | null)[] = [];
      for (let i = 0; i < 20; i++) statuses.push((await s.run(["local", "status"])).code);
      const came = statuses.filter((c) => c === EXIT.ok).length;
      t.diagnostic(`${many} programs: a person's local status ${came} of 20, beside ${kept}`);
      assert.ok(came >= 18, statuses.join());
      const stop = await s.run(["local", "stop"]);
      assert.equal(stop.code, EXIT.ok, stop.text);
    });
  }

  // Fails if uninstall cannot stop the local process with the operator's connections full: it
  // asks more than a reserved connection takes.
  it("all full: uninstall stops it", { timeout: 60_000 }, async (t) => {
    const s = await full(t);
    const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-caphome-")));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const r = await s.run(["uninstall", "--yes"], { HOME: home });
    assert.equal(r.code, EXIT.ok, r.text);
    assert.match(r.text, /the sessions you opened are not known: your connections are full/);
    await s.local.stopped;
  });

  /** A local process whose operator's connections are all taken; `run`, a command of a person. */
  async function full(t: TestContext) {
    const sb = new Sandbox(t);
    const local = inProcessWithStore(t, sb);
    await local.start(identity(sb.home));
    const conns: RawConn[] = [];
    t.after(() => {
      for (const c of conns) c.close();
    });
    for (let i = 0; i < CAPS.operator; i++) {
      const c = await sb.raw();
      conns.push(c);
      await c.helloReply({});
    }
    const run = async (argv: string[], more: NodeJS.ProcessEnv = {}) => {
      const env = { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin", ...more };
      const [out, err] = [new PassThrough(), new PassThrough()];
      let text = "";
      for (const x of [out, err]) {
        x.on("data", (d: Buffer) => {
          text += d.toString();
        });
      }
      const io = { env, stdin: Readable.from([]), stdout: out, stderr: err };
      const ended = await main(argv, io, TEST_COMMANDS);
      await new Promise((r) => setImmediate(r));
      return { code: ended, text };
    };
    return { local, run, socket: sb.paths.socket };
  }

  // Fails if, the operator's all taken, a person cannot see how the local process stands or stop
  // it; if a reserved connection may do anything else, is kept by one that asks nothing, or is
  // cut while it asks; if what is refused does not name the processes that hold the most; or if
  // commands do not end with what it says.
  it("all full, the reserved ones held too: local stop works", {
    timeout: 60_000,
  }, async (t) => {
    const sb = new Sandbox(t);
    const table = `${process.pid} 1 ${process.geteuid?.() ?? 0} Wed Dec  2 15:46:09 2026 sc\u202eript sh x`;
    const local = inProcessWithStore(t, sb, () => ({
      snapshots: new ProcessSnapshots({ read: async () => table }),
      envReader: async () => null,
    }));
    await local.start(identity(sb.home));
    const conns: RawConn[] = [];
    t.after(() => {
      for (const c of conns) c.close();
    });
    const open = async () => {
      const c = await sb.raw();
      conns.push(c);
      return { c, hello: await c.helloReply({ pid: process.pid }) };
    };
    for (let i = 0; i < CAPS.operator; i++) {
      const { hello } = await open();
      assert.equal(hello["reserved"], undefined);
    }
    const said = /at most 256\); process \d+ \(sc\?ript\) has 256$/;
    const code = (f: Record<string, unknown>) =>
      (f["error"] ?? {}) as { code?: string; message?: string };
    // One: the status, then anything else, which ends it.
    const one = await open();
    assert.equal(one.hello["reserved"], true);
    const status = (await one.c.request("local.status"))["result"] as {
      connections: { operator: { open: number; top: unknown[] } };
    };
    assert.deepEqual(status.connections.operator, {
      open: 256,
      max: 256,
      top: [{ pid: process.pid, command: "sc?ript", open: 256 }],
    });
    const other = code(await one.c.request("line.list"));
    assert.equal(other.code, "limit_reached");
    assert.match(other.message ?? "", said);
    assert.ok(await soon(() => one.c.closed), "ended by it");
    // All of them taken: the oldest gives way, whether it asked nothing or has its answer.
    const held: Awaited<ReturnType<typeof open>>[] = [];
    for (let i = 0; i < CAPS.reserved; i++) held.push(await open());
    assert.ok(held.every((h) => h.hello["reserved"] === true));
    await held[1]?.c.request("local.status");
    for (const n of [0, 1, 2]) {
      assert.equal((await open()).hello["reserved"], true);
      assert.ok(await soon(() => held[n]?.c.closed === true), `${n}`);
      assert.deepEqual(
        held.map((h) => h.c.closed),
        [0, 1, 2, 3].map((i) => i <= n),
      );
    }
    const env = { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" };
    const run = async (argv: string[]) => {
      const [out, err] = [new PassThrough(), new PassThrough()];
      let text = "";
      for (const x of [out, err]) x.on("data", (d: Buffer) => (text += d.toString()));
      const ended = await main(argv, { env, stdin: Readable.from([]), stdout: out, stderr: err });
      await new Promise((r) => setImmediate(r));
      return { code: ended, text };
    };
    const now = await run(["local", "status"]);
    assert.equal(now.code, EXIT.ok, now.text);
    // Another command says why it cannot; doctor finds just that, with the status.
    const lines = await run(["line", "ls"]);
    assert.equal(lines.code, EXIT.error);
    assert.match(lines.text, /too many connections/);
    const found = await run(["doctor", "--json"]);
    const json = JSON.parse(found.text) as {
      local: { pid: number } | null;
      rules: unknown;
      checks: { level: string; code: string; message: string }[];
    };
    assert.deepEqual([json.local?.pid, json.rules], [process.pid, null]);
    assert.deepEqual(
      json.checks.map((x) => [x.level, x.code]),
      [["error", "connections"]],
    );
    assert.match(json.checks[0]?.message ?? "", /process \d+ \(sc\?ript\) has 256/);
    const stop = await run(["local", "stop"]);
    assert.equal(stop.code, EXIT.ok, stop.text);
  });
});

describe("doctor and the caps", () => {
  // Fails if a class near its cap is not said, one far from it is, or an older local process,
  // which gives no counts, is an error.
  it("near a cap: a warning; none otherwise", () => {
    const c = (open: number, max: number) => ({ open, max });
    const far = { operator: c(204, 256), sessions: c(9, 256), adapters: c(3, 32) };
    assert.deepEqual(connectionChecks("en", { ...far, waiting: c(0, 64) }), []);
    const near = connectionChecks("en", { ...far, operator: c(205, 256), waiting: c(64, 64) });
    assert.deepEqual(
      near.map((x) => [x.level, x.message.split(" connections")[0]]),
      [
        ["warning", "205 of at most 256"],
        ["warning", "64 of at most 64"],
      ],
    );
    assert.deepEqual(connectionChecks("en", undefined), []);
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
    const r = await doctorReport("en", ctx, false).catch((e: unknown) => String(e));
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
