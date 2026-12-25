import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, constants, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { AdapterDeclarations } from "../src/local/adapter-declarations.ts";
import { DEFAULT_POLICY } from "../src/local/policy.ts";
import {
  looksLikeHostProcess,
  ProcessSnapshots,
  parseProcessTable,
} from "../src/local/proctree.ts";
import type { Store } from "../src/local/store/store.ts";
import { assertNotRoot, type RawConn, testDeclaration, until } from "./helpers.ts";
import { code, GH, ok, world } from "./world.ts";

assertNotRoot();

// line.list (4.14: the lines of this device and their counts) and seat.rebind (4.2, 4.14: an
// operator gives a seat to another host session on this device).

const raw = (store: Store) => (store as unknown as { db: DatabaseSync }).db;

describe("line.list (4.14)", () => {
  // Fails if an operator does not see every line with a seat or a source, a seat sees another
  // line than its own, or a count is not what 4.14 says.
  it("the lines and their counts", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    await w.seat("dev");
    w.store.identities.issueCredential("source", "default", "gh");
    w.store.identities.newInstance(
      "other",
      "x",
      "operator",
      { push: [], take: [], confirms: false },
      {
        host: null,
        sessionId: null,
        hostPid: null,
        hostStart: null,
      },
    );
    w.store.identities.issueCredential("source", "third", "feed");
    ok(await bot.request("seat.report", { seq: 1, state: "blocked" }));
    for (const body of ["a", "b"]) {
      ok(await orch.request("msg.publish", { subject: "seat.bot", body }));
    }
    w.store.appendEvent({
      ts: new Date().toISOString(),
      type: "limited",
      line: "default",
      seat: "bot",
    });
    // An hour ago and more: not counted.
    w.store.appendEvent({
      ts: new Date(Date.now() - 61 * 60 * 1000).toISOString(),
      type: "accepted",
      line: "default",
    });
    const all = ok(await op.request("line.list")) as unknown as Record<string, unknown>[];
    assert.deepEqual(
      all.map((l) => l["line"]),
      ["default", "other", "third"],
    );
    const d = all[0] as Record<string, unknown>;
    await until(async () => {
      const again = ok(await op.request("line.list")) as unknown as Record<string, unknown>[];
      return again[0]?.["blocked"] === 1;
    });
    assert.deepEqual(
      { ...d, blocked: 1 },
      {
        line: "default",
        local: true,
        joined: false,
        seats: 3,
        sources: 1,
        messages_hour: 2,
        limited_hour: 1,
        blocked: 1,
        failed: 0,
        rules: { state: "ok", since: (d["rules"] as Record<string, unknown>)["since"] },
        title: null,
        about: null,
        pending: false,
      },
    );
    const own = ok(await orch.request("line.list")) as unknown as Record<string, unknown>[];
    assert.deepEqual(
      own.map((l) => l["line"]),
      ["default"],
    );
  });
});

/**
 * A process that looks like a Claude Code session: node, run under the name `claude`. A copy, not a
 * symbolic link: macOS names a process after the file one points to; nor a hard link, which would
 * be the person's own Node.js, open to whatever a test does to it.
 */
function fakeClaude(t: TestContext, dir: string): ChildProcess {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const claude = join(bin, "claude");
  copyFileSync(process.execPath, claude, constants.COPYFILE_FICLONE);
  chmodSync(claude, 0o700);
  const child = spawn(claude, ["-e", "setInterval(() => {}, 1e6)"], { stdio: "ignore" });
  t.after(() => child.kill());
  return child;
}

/** The host session process of the tests that need no real one (its pid, in sessionTable). */
const SESSION_PID = 4243;

/**
 * A process table with one host session process of this user, SESSION_PID: `claude`, as ps
 * prints it on either platform. The rebind tests that are about what a rebind does, not about
 * reading the real table, use it.
 */
function sessionTable(): ProcessSnapshots {
  const uid = process.geteuid?.() ?? 0;
  const text = `${SESSION_PID} 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/bin/claude --bg`;
  return new ProcessSnapshots({ read: async () => text });
}

async function rebindWorld(t: TestContext, declared: string[] = [], snapshots?: ProcessSnapshots) {
  const declarations = new AdapterDeclarations();
  declarations.record(
    testDeclaration("claude-code", {
      host_process: { exe: ["claude"], exclude_args: ["daemon run"], resident_args: [] },
    }),
  );
  const w = await world(
    t,
    { version: 1, sources: GH },
    {
      declarations,
      ...(snapshots === undefined ? {} : { snapshots }),
      policy: {
        ...DEFAULT_POLICY,
        isDeclared: (_l, n) => declared.includes(n),
        sourceListed: (_l, n) => n === "gh",
      },
    },
  );
  return w;
}

describe("seat.rebind (4.2, 4.14)", () => {
  // Fails if anyone but an operator may rebind, a source's name or an unknown seat is not
  // refused, a session id (none listed yet) is not not_found, or a process that is no host
  // session process is accepted.
  it("who, which seat, which session", async (t) => {
    const w = await rebindWorld(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const rebind = (params: Record<string, unknown>) => op.request("seat.rebind", params);
    assert.equal(code(await bot.request("seat.rebind", { seat: "bot", pid: 1 })), "not_allowed");
    assert.equal(code(await rebind({ seat: "gh", pid: process.pid })), "not_allowed");
    assert.equal(code(await rebind({ seat: "nobody", pid: process.pid })), "not_found");
    assert.equal(code(await rebind({ seat: "bot", session_id: "s1" })), "not_found");
    assert.equal(code(await rebind({ seat: "bot" })), "bad_request");
    assert.equal(code(await rebind({ seat: "bot", pid: 1, session_id: "s1" })), "bad_request");
    assert.equal(code(await rebind({ seat: "bot", pid: -3 })), "bad_request");
    // This test's own process is node, not claude.
    assert.equal(code(await rebind({ seat: "bot", pid: process.pid })), "bad_request");
  });

  // Fails if the seat does not get a new instance recording the session's process, its
  // credentials are not revoked (their connections told caller_changed), a credential is
  // issued, or the run log has no claimed entry with reason rebind.
  it("to a host session process: a new instance, credentials revoked", async (t) => {
    const w = await rebindWorld(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const before = w.store.identities.seat("default", "bot")?.instance?.instance;
    const claude = fakeClaude(t, w.sb.home);
    let result: Record<string, unknown> = {};
    await until(async () => {
      const r = await op.request("seat.rebind", { seat: "bot", pid: claude.pid });
      result = r;
      return r["ok"] === true;
    }, 5000);
    assert.deepEqual(result["result"], {}, "no credential");
    const instance = w.store.identities.seat("default", "bot")?.instance;
    assert.notEqual(instance?.instance, before);
    assert.equal(instance?.hostPid, claude.pid);
    assert.equal(instance?.host, "claude-code");
    assert.ok(instance?.hostStart);
    const changed = await bot.next((f) => f["id"] === null);
    assert.equal((changed["error"] as Record<string, unknown>)["code"], "caller_changed");
    const open = raw(w.store)
      .prepare(
        "SELECT count(*) AS n FROM credentials WHERE kind = 'seat' AND name = 'bot' AND revoked IS NULL",
      )
      .get() as { n: number };
    assert.equal(open.n, 0);
    assert.ok(
      w.store
        .events()
        .some((e) => e.type === "claimed" && e.seat === "bot" && e.reason === "rebind"),
    );
  });

  // Fails if a process of another user, or one gone, is taken for a host session process.
  it("a process of this user only", async (t) => {
    const uid = process.geteuid?.() ?? 0;
    const table = [
      `4242 1 ${uid + 1} Wed Dec  2 11:03:10 2026 claude /opt/bin/claude --bg`,
      `4243 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/bin/claude --bg`,
    ].join("\n");
    const w = await rebindWorld(t, [], new ProcessSnapshots({ read: async () => table }));
    const op = await w.open();
    await w.seat("bot");
    assert.equal(code(await op.request("seat.rebind", { seat: "bot", pid: 4242 })), "bad_request");
    assert.equal(code(await op.request("seat.rebind", { seat: "bot", pid: 4244 })), "bad_request");
    ok(await op.request("seat.rebind", { seat: "bot", pid: 4243 }));
  });

  // Fails if a declared seat may not be rebound (the operator may give it a session; 4.2).
  it("a declared seat", async (t) => {
    const w = await rebindWorld(t, ["lead"], sessionTable());
    const op = await w.open();
    await until(
      async () =>
        (await op.request("seat.rebind", { seat: "lead", pid: SESSION_PID }))["ok"] === true,
      5000,
    );
    assert.equal(w.store.identities.seat("default", "lead")?.registeredBy, "declared");
  });
});

/** Rebinds `seat` to `pid` (retried while ps has not seen the process yet). */
async function rebind(op: RawConn, seat: string, pid: number): Promise<Record<string, unknown>> {
  let r: Record<string, unknown> = {};
  await until(async () => {
    r = await op.request("seat.rebind", { seat, pid });
    return code(r) !== "bad_request";
  }, 5000);
  return r;
}

describe("seat.rebind: what the old holder keeps (4.14)", () => {
  // Fails if a take or a wait under way on the old holder's connection outlives the rebind: the
  // take would get the next message, which is the new holder's.
  it("a waiting take and wait end; the next message stays for the new holder", async (t) => {
    const w = await rebindWorld(t, [], sessionTable());
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    // A second connection of bot (one request in flight per test connection: the test client
    // wakes one waiter at a time).
    const credential = w.store.identities.issueCredential("seat", "default", "bot").credential;
    const taker = await w.open({ credential });
    const waiter = await w.open({ credential });
    bot.close();
    const take = taker.request("inbox.take", { at: "idle", wait_ms: 20_000 });
    const wait = waiter.request("seat.wait", { seat: "orch", until: ["failed"] });
    await new Promise((r) => setTimeout(r, 50));
    ok(await rebind(op, "bot", SESSION_PID));
    // Both end now, before anything is sent: not after their 20 s (the client gives up at 5 s).
    const taken = await take;
    const id = ok(
      await orch.request("msg.publish", { subject: "seat.bot", body: "for the new one" }),
    )["id"] as string;
    if (taken["ok"] === true) {
      assert.deepEqual((taken["result"] as Record<string, unknown>)["batches"], []);
    } else {
      assert.equal(code(taken), "caller_changed");
    }
    assert.equal(code(await wait), "caller_changed");
    assert.equal(w.store.messaging.delivery(id, "bot")?.stage, "queued");
  });

  // Fails if a take hands messages to a connection that is no longer the seat's current
  // instance, though nothing retired it (woken by a new message, or started afterwards).
  it("a connection of an earlier instance takes nothing", async (t) => {
    const w = await rebindWorld(t);
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    const take = bot.request("inbox.take", { at: "idle", wait_ms: 3000 });
    await new Promise((r) => setTimeout(r, 50));
    // The seat gets another instance, and its earlier connection is not told.
    w.store.identities.newInstance(
      "default",
      "bot",
      "operator",
      { push: [], take: ["now", "turn", "passive"], confirms: false },
      { host: null, sessionId: null, hostPid: null, hostStart: null },
    );
    const id = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))[
      "id"
    ] as string;
    assert.deepEqual(ok(await take)["batches"], [], "woken by the message");
    assert.deepEqual(
      ok(await bot.request("inbox.take", { at: "turn_start" }))["batches"],
      [],
      "a take started afterwards",
    );
    assert.equal(w.store.messaging.delivery(id, "bot")?.stage, "queued");
  });

  // Fails if a take waiting on a connection whose credential a re-registration revoked outlives
  // it (the same way out as a rebind).
  it("seat.register replacing a credential ends a waiting take", async (t) => {
    const w = await rebindWorld(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    const take = bot.request("inbox.take", { at: "idle", wait_ms: 20_000 });
    await new Promise((r) => setTimeout(r, 50));
    ok(await op.request("seat.register", { name: "bot" }));
    const id = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))[
      "id"
    ] as string;
    const taken = await take;
    if (taken["ok"] === true) {
      assert.deepEqual((taken["result"] as Record<string, unknown>)["batches"], []);
    }
    assert.equal(w.store.messaging.delivery(id, "bot")?.stage, "queued");
  });

  // Fails if a connection opened from inside the session now given to the seat keeps what it
  // was identified as (an operator; another seat's credential): it must be identified again.
  it("connections from inside the session are identified again", async (t) => {
    const w = await rebindWorld(t, [], sessionTable());
    const op = await w.open();
    await w.seat("bot");
    w.store.identities.newInstance(
      "default",
      "other",
      "operator",
      { push: [], take: ["passive"], confirms: false },
      { host: null, sessionId: null, hostPid: null, hostStart: null },
    );
    const pid = SESSION_PID;
    const inside = await w.open({ pid });
    const { credential } = w.store.identities.issueCredential("seat", "default", "other");
    const otherInside = await w.open({ pid, credential });
    const adapterInside = await w.open({
      pid,
      client: { kind: "adapter" },
      adapter: testDeclaration("other-host"),
    });
    ok(await rebind(op, "bot", pid));
    for (const c of [inside, otherInside]) {
      const changed = await c.next((f) => f["id"] === null);
      assert.equal((changed["error"] as Record<string, unknown>)["code"], "caller_changed");
    }
    // An adapter is not a caller inside a session: its connection stays.
    assert.equal(code(await adapterInside.request("adapter.whatever")), "unknown_op");
    assert.equal(adapterInside.pendingFrames(), 0, "no caller_changed for the adapter");
    const again = await w.sb.raw();
    t.after(() => again.close());
    assert.equal(
      code(await again.helloReply({ pid, credential })),
      "bad_credential",
      "another seat's credential inside bot's session",
    );
  });

  // Fails if a connection from inside the session keeps what it was identified as because its
  // process was reparented (to pid 1) before the rebind: what its hello walked counts.
  it("a connection inside the session when it said hello, reparented since", async (t) => {
    const uid = process.geteuid?.() ?? 0;
    const session = `${SESSION_PID} 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/bin/claude --bg`;
    let helper = `4300 ${SESSION_PID} ${uid} Wed Dec  2 11:04:00 2026 node node helper.js`;
    let clock = 0;
    const snapshots = new ProcessSnapshots({
      now: () => (clock += 10_000),
      read: async () => `${session}\n${helper}`,
    });
    const w = await rebindWorld(t, [], snapshots);
    const op = await w.open();
    await w.seat("bot");
    const inside = await w.open({ pid: 4300 });
    // Its parent, the session, gave it away: it is pid 1's now.
    helper = `4300 1 ${uid} Wed Dec  2 11:04:00 2026 node node helper.js`;
    ok(await rebind(op, "bot", SESSION_PID));
    const changed = await inside.next((f) => f["id"] === null);
    assert.equal((changed["error"] as Record<string, unknown>)["code"], "caller_changed");
  });

  // Fails if what the seat had before the process table was read is what the rebind goes by:
  // it may have been given the same session meanwhile, and then there is nothing to do.
  it("the seat read again after the process table", async (t) => {
    const uid = process.geteuid?.() ?? 0;
    const text = `${SESSION_PID} 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/bin/claude --bg`;
    let during: () => void = () => {};
    const snapshots = new ProcessSnapshots({
      read: async () => {
        during();
        return text;
      },
    });
    const w = await rebindWorld(t, [], snapshots);
    const op = await w.open();
    await w.seat("bot");
    during = () => {
      during = () => {};
      // While ps runs, the seat gets this very session (as an adapter's started would).
      w.store.identities.newInstance(
        "default",
        "bot",
        "declared",
        { push: [], take: [], confirms: false },
        {
          host: "claude-code",
          sessionId: null,
          hostPid: SESSION_PID,
          hostStart: Date.UTC(2026, 11, 2, 11, 3, 10),
        },
      );
    };
    const given = () => w.store.identities.seat("default", "bot")?.instance?.instance;
    ok(await op.request("seat.rebind", { seat: "bot", pid: SESSION_PID }));
    const after = given();
    assert.equal(
      w.store.events().filter((e) => e.type === "claimed" && e.reason === "rebind").length,
      0,
      "nothing to do: the seat has that session already",
    );
    assert.ok(after);
  });

  // Fails if a session that is already another seat's current instance can be given to a second
  // seat (which of the two it is would then be left to chance).
  it("a session already another seat's: taken, neither changed", async (t) => {
    const w = await rebindWorld(t, [], sessionTable());
    const op = await w.open();
    await w.seat("bot");
    await w.seat("other");
    ok(await rebind(op, "bot", SESSION_PID));
    const before = w.store.identities.seat("default", "other")?.instance?.instance;
    assert.equal(code(await rebind(op, "other", SESSION_PID)), "taken");
    assert.equal(w.store.identities.seat("default", "other")?.instance?.instance, before);
    assert.equal(w.store.identities.seat("default", "bot")?.instance?.hostPid, SESSION_PID);
    ok(await rebind(op, "bot", SESSION_PID), "its own seat again");
  });

  // Fails if a hello identified by pid is kept as what it read before identities changed (a
  // rebind or a registration meanwhile): it would be a seat's earlier instance nothing retires.
  it("a hello is identified again when identities changed meanwhile", async (t) => {
    const w = await rebindWorld(t, [], sessionTable());
    const op = await w.open();
    await w.seat("bot");
    const pid = SESSION_PID;
    ok(await rebind(op, "bot", pid));
    const recorded = w.store.identities.seat("default", "bot")?.instance;
    const ids = w.store.identities;
    const read = ids.seatByRecordedPid.bind(ids);
    let changed = false;
    ids.seatByRecordedPid = (p: number, start: number | null) => {
      const r = read(p, start);
      if (!changed && r !== null) {
        changed = true;
        // Right after the read: the seat gets another instance of the same session.
        ids.newInstance(
          "default",
          "bot",
          "session",
          { push: [], take: ["passive"], confirms: false },
          {
            host: "claude-code",
            sessionId: null,
            hostPid: pid,
            hostStart: recorded?.hostStart ?? null,
          },
        );
      }
      return r;
    };
    const reply = await (await w.sb.raw()).helloReply({ pid });
    const current = w.store.identities.seat("default", "bot")?.instance?.instance;
    assert.notEqual(current, recorded?.instance);
    assert.equal((reply["caller"] as Record<string, unknown>)["instance"], current);
  });
});

describe("the process table's command lines (4.2)", () => {
  // Fails if the executable's name or the command line is lost or mixed into the start time.
  it("start time, executable name, then the command line", () => {
    const t = parseProcessTable(
      "  263   1   501 Wed  2 Dec 11:03:10 2026 claude /Applications/Foo App/claude --resume  abc\n",
    );
    assert.deepEqual(t.get(263), {
      ppid: 1,
      uid: 501,
      start: Date.UTC(2026, 11, 2, 11, 3, 10),
      exe: "claude",
      args: "/Applications/Foo App/claude --resume abc",
    });
  });

  // Fails if a process is taken for a host session process by anything but its executable's
  // name, or one with an excluded argument (the host's own resident process) is taken.
  it("a host session process by its declared host_process", () => {
    const hp = { exe: ["claude"], exclude_args: ["daemon  run"] };
    assert.equal(looksLikeHostProcess("claude", "/opt/bin/claude --bg", hp), true);
    // A directory with a space: the name comes from ps, not from the command line.
    assert.equal(looksLikeHostProcess("claude", "/Applications/Foo App/claude", hp), true);
    // The exclusion compared with whitespace normalised (declared with two spaces).
    assert.equal(looksLikeHostProcess("claude", "/opt/bin/claude daemon run --x", hp), false);
    assert.equal(looksLikeHostProcess("claude", "/opt/bin/claude  daemon   run", hp), false);
    assert.equal(looksLikeHostProcess("node", "/opt/bin/node claude", hp), false);
    // A node script that renamed itself: macOS keeps node as its name, its command line says so.
    assert.equal(looksLikeHostProcess("node", "claude", hp), true);
    assert.equal(looksLikeHostProcess("", "", hp), false);
    // A name ps cut to 15 characters matches the declared name it begins.
    const long = { exe: ["a-very-long-host-name"], exclude_args: [] };
    assert.equal(looksLikeHostProcess("a-very-long-hos", "x", long), true);
    assert.equal(looksLikeHostProcess("a-very", "x", long), false);
  });
});
