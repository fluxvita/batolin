// Command lines are read apart from the process table, and of the few processes above a caller
// only (4.2): nobody's long one takes the table away, and one that cannot be read is taken on the
// stricter side. ps is made up here: real processes with megabytes of arguments would be read by
// every batolin on the computer, the person's own too.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { dshProcess } from "../src/adapters/dsh/plugin-channel.ts";
import { lookupChecks } from "../src/cli/commands/doctor.ts";
import { inHostSession } from "../src/cli/session-env.ts";
import { localParts, type Registry } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { PsError, runPs } from "../src/local/ps.ts";
import { lockingProcess } from "../src/local/stop.ts";
import type { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, Sandbox, testDeclaration } from "./helpers.ts";

const EUID = process.geteuid?.() ?? 0;
const T = "Wed Dec 23 10:00:00 2026";
const LATER = "Wed Dec 23 11:00:00 2026";
const tooLong = () => new PsError("too_long", "ps gave more than 8 bytes");

/** pid → its parent, ucomm and command line. */
type Rows = Record<number, [number, string, string]>;

/** batolin (300) run by a shell (250) run by `comm args` (200), under a login shell; 999 apart. */
const under = (comm: string, args: string): Rows => ({
  100: [1, "zsh", "-zsh"],
  200: [100, comm, args],
  250: [200, "zsh", "/bin/zsh -c batolin status"],
  300: [250, "node", "node /opt/bin/batolin status"],
  999: [1, "tool", "tool xxxxxxxx"],
});

/** A ps of two steps over `rows`: `commands` may stand in the way of the second. */
function psOf(
  rows: Rows,
  commands: (pids: readonly number[], text: string) => string = (_, text) => text,
) {
  const asked: number[][] = [];
  let tables = 0;
  let clock = 0;
  const lines = (pids: readonly number[], args: boolean) =>
    pids
      .map((p) => [p, rows[p]] as const)
      .flatMap(([p, r]) =>
        r === undefined ? [] : [`${p} ${r[0]} ${EUID} ${T} ${r[1]}${args ? ` ${r[2]}` : ""}`],
      )
      .join("\n");
  const snapshots = new ProcessSnapshots({
    now: () => (clock += 5_000),
    read: async () => {
      tables++;
      return lines(Object.keys(rows).map(Number), false);
    },
    readCommands: async (pids) => {
      asked.push([...pids]);
      return commands(pids, lines(pids, true));
    },
  });
  return { snapshots, asked, tables: () => tables };
}

async function serve(t: TestContext, snapshots: ProcessSnapshots, extra: Partial<Registry> = {}) {
  const sb = new Sandbox(t);
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots,
    ...extra,
  }));
  await local.start(identity(sb.home));
  const hello = async (fields: Record<string, unknown>) => {
    const conn = await sb.raw();
    t.after(() => conn.close());
    const reply = await conn.helloReply(fields);
    const said = (reply["caller"] ?? reply["error"]) as Record<string, unknown>;
    return { conn, what: said["kind"] ?? said["code"] };
  };
  return { sb, store: local.store as Store, hello };
}

/** What a caller at 300 is, to the local process and to the command line alone. */
async function both(t: TestContext, make: () => ReturnType<typeof psOf>) {
  const s = await serve(t, make().snapshots);
  const { what } = await s.hello({ pid: 300 });
  return [what, (await inHostSession(300, make().snapshots)) ? "session" : "person"];
}

describe("a computer that stalls, or whose ps fails (4.2)", () => {
  const slow = () => new PsError("timed_out", "ps did not finish within 2000 ms");
  /** The processes of a person's command at 300, after these failures; how often they were read. */
  function failing(...failures: Error[]) {
    let reads = 0;
    const row = (p: number, up: number) => `${p} ${up} ${EUID} ${T} zsh -zsh`;
    const snapshots = new ProcessSnapshots({
      read: async () => {
        reads++;
        const failure = failures.shift();
        if (failure !== undefined) throw failure;
        return `${row(100, 1)}\n${row(300, 100)}`;
      },
    });
    return { snapshots, reads: () => reads };
  }

  // Fails if one reading not done in time makes a person's command a session's, or takes an adapter
  // away; or if a failure that would only come again is asked for again.
  it("not in time once: read again; any other failure: not", async (t) => {
    const once = failing(slow());
    assert.equal((await (await serve(t, once.snapshots)).hello({ pid: 300 })).what, "operator");
    assert.equal(once.reads(), 2);
    for (const why of ["missing", "failed", "too_long"] as const) {
      const other = failing(new PsError(why, `ps: ${why}`));
      const s = await serve(t, other.snapshots);
      assert.equal((await s.hello({ pid: 300 })).what, "unclaimed", why);
      assert.equal(other.reads(), 1, why);
    }
  });

  // Fails if command lines not read in time once make a person's command a session's.
  it("a command line not in time once: read again", async (t) => {
    let late = true;
    const ps = psOf(under("fish", "fish"), (_, text) => {
      if (!late) return text;
      late = false;
      throw slow();
    });
    assert.equal((await (await serve(t, ps.snapshots)).hello({ pid: 300 })).what, "operator");
    assert.equal(ps.asked.length, 2);
  });

  // Fails if that holds only for a caller the table has already: a command run within a second of
  // another is newer than it, and the one new table it gets is then used up.
  it("the same for a caller newer than the table", async (t) => {
    const rows = under("fish", "fish");
    const [first, second] = [rows[300], rows[300]] as [Rows[number], Rows[number]];
    delete rows[300];
    rows[299] = first;
    let [clock, tables, late] = [0, 0, false];
    const text = (pids: number[], args: boolean) =>
      pids
        .flatMap((p) => {
          const r = rows[p];
          return r === undefined
            ? []
            : [`${p} ${r[0]} ${EUID} ${T} ${r[1]}${args ? ` ${r[2]}` : ""}`];
        })
        .join("\n");
    const snapshots = new ProcessSnapshots({
      now: () => clock,
      read: async () => {
        tables++;
        return text(Object.keys(rows).map(Number), false);
      },
      readCommands: async (pids) => {
        if (late) {
          late = false;
          throw slow();
        }
        return text([...pids], true);
      },
    });
    const s = await serve(t, snapshots);
    assert.equal((await s.hello({ pid: 299 })).what, "operator");
    const before = tables;
    rows[300] = second;
    clock += 500;
    late = true;
    assert.equal((await s.hello({ pid: 300 })).what, "operator");
    assert.equal(tables, before + 1, "one new table, for its being newer");
  });

  // Fails if looking for resident processes takes the one more reading a caller may need.
  it("looking for resident processes does not use it up", async () => {
    let failures = 2;
    const snapshots = new ProcessSnapshots({
      now: () => 0,
      read: async () => {
        if (failures-- > 0) throw slow();
        return `300 1 ${EUID} ${T} zsh -zsh`;
      },
    });
    assert.equal(await snapshots.full(), null);
    // Not in time once, for a caller now.
    failures = 1;
    assert.notEqual(await snapshots.fresh(), null);
  });

  // Fails if each of the readings one caller takes is asked for again: a person would wait for
  // all of them. After a while one is again.
  it("one more between them all, in five seconds", async () => {
    let [clock, reads] = [0, 0];
    const snapshots = new ProcessSnapshots({
      now: () => clock,
      read: async () => {
        reads++;
        throw slow();
      },
    });
    for (const [at, total] of [
      [0, 2],
      [2_000, 3],
      [4_999, 4],
      [5_000, 6],
    ] as const) {
      clock = at;
      assert.equal(await snapshots.fresh(), null);
      assert.equal(reads, total, `at ${at} ms`);
    }
  });

  // Fails if it is read for ever, or if the refusal does not say why, as it was at hello: the
  // processes can be read by the time the command is refused.
  it("not in time twice: refused, with why it was then", async (t) => {
    const ps = failing(slow(), slow());
    const s = await serve(t, ps.snapshots);
    const { conn, what } = await s.hello({ pid: 300 });
    assert.deepEqual([what, ps.reads()], ["unclaimed", 2]);
    assert.notEqual(await ps.snapshots.fresh(), null, "read by now");
    const r = await conn.request("seat.unregister", { seat: "nobody" });
    const { code, message } = r["error"] as { code: string; message: string };
    assert.equal(code, "not_allowed");
    assert.match(
      message,
      /could not be read when it connected \(ps did not finish within 2000 ms\)/,
    );
    const log = s.store.events().filter((e) => e.reason === "process_lookup_failed");
    assert.match(JSON.stringify(log), /did not finish within 2000 ms/);
  });

  // Fails if an adapter refused for it is not told why.
  it("an adapter of another program: told why", async (t) => {
    const s = await serve(t, failing(slow(), slow()).snapshots);
    const conn = await s.sb.raw();
    t.after(() => conn.close());
    const adapter = testDeclaration("claude-code", {});
    const r = await conn.helloReply({
      client: { kind: "adapter", version: "9.9" },
      adapter,
      pid: 300,
    });
    assert.match(JSON.stringify(r["error"]), /cannot be read to check it \(ps did not finish/);
  });

  // Fails if how ps ended is not said, or if its own output or command line is.
  it("ps that fails: its exit code", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "bl-ps-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const ps = join(dir, "ps");
    writeFileSync(ps, "#!/bin/sh\necho secret; echo secret >&2; exit 3\n", { mode: 0o755 });
    const limits = { timeout: 10_000, maxBuffer: 1 << 20 };
    await assert.rejects(runPs(["-A"], limits, [ps]), (e: PsError) => {
      assert.deepEqual([e.why, e.message], ["failed", "ps failed (exit code 3)"]);
      return true;
    });
  });
});

describe("command lines read apart from the process table (4.2)", () => {
  // Fails if the command lines of processes that are not above the caller are asked for: any of
  // them, made long enough, would then make a person's command a session's.
  it("only those above the caller are read", async (t) => {
    const ps = psOf(under("fish", "fish"));
    const s = await serve(t, ps.snapshots);
    assert.equal((await s.hello({ pid: 300 })).what, "operator");
    assert.deepEqual(ps.asked, [[250, 200, 100]]);
    assert.equal(await inHostSession(300, ps.snapshots), false);
    assert.deepEqual(ps.asked.at(-1), [250, 200, 100]);
  });

  // Fails if a host run by an interpreter, which only its command line tells, is no longer known.
  it("a session's is still told by its command line", async (t) => {
    assert.deepEqual(await both(t, () => psOf(under("node", "node /opt/bin/dsh web"))), [
      "unclaimed",
      "session",
    ]);
    assert.deepEqual(await both(t, () => psOf(under("node", "node server.js"))), [
      "operator",
      "person",
    ]);
  });

  // Fails if command lines are read only of processes whose executable is named as a host's: run
  // through a link, ps names the file it leads to; run by node with a title of its own, node.
  it("a session's whose executable has another name", async (t) => {
    for (const comm of ["2.1.356", "node"]) {
      assert.deepEqual(await both(t, () => psOf(under(comm, "claude --resume"))), [
        "unclaimed",
        "session",
      ]);
    }
  });

  // Fails if lines too long together make all of them unread, or one too long by itself is taken
  // for a person's.
  it("too long together: each by itself; one too long alone counts as a session's", async (t) => {
    const together = (pids: readonly number[], text: string) => {
      if (pids.length > 1) throw tooLong();
      return text;
    };
    const person = under("fish", "fish");
    assert.deepEqual(await both(t, () => psOf(person, together)), ["operator", "person"]);
    const one = (pids: readonly number[], text: string) => {
      if (pids.includes(200)) throw tooLong();
      return text;
    };
    assert.deepEqual(await both(t, () => psOf(person, one)), ["unclaimed", "session"]);
  });

  // Fails if ps failing or running out of time is followed by one ps for each process: on a
  // computer too busy for one, that many more.
  it("ps failed: not asked for each", async (t) => {
    const ps = psOf(under("fish", "fish"), () => {
      throw new PsError("failed", "ps failed (exit code 1)");
    });
    const s = await serve(t, ps.snapshots);
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
    assert.deepEqual(ps.asked, [
      [250, 200, 100],
      [250, 200, 100],
    ]);
  });

  // Fails if another process's command line is taken for the one in the table because it has its
  // pid by now; or if one that ended in between is not looked at once more.
  it("a pid that is another's by now is not read; once more, then a session's", async (t) => {
    const later = (text: string) =>
      text.replace(`200 100 ${EUID} ${T}`, `200 100 ${EUID} ${LATER}`);
    const person = under("fish", "fish");
    assert.deepEqual(await both(t, () => psOf(person, (_, text) => later(text))), [
      "unclaimed",
      "session",
    ]);
    const once = () => {
      let n = 0;
      return psOf(person, (_, text) => (n++ === 0 ? later(text) : text));
    };
    assert.deepEqual(await both(t, once), ["operator", "person"]);
  });

  // Fails if a valid credential is refused because a process above could not be read.
  it("one not read: a credential goes on; a marker is no seat", async (t) => {
    const ps = psOf(under("fish", "fish"), () => "");
    const s = await serve(t, ps.snapshots);
    s.store.identities.newInstance(
      "default",
      "dev",
      "operator",
      { push: [], take: [], confirms: false },
      {
        host: "claude-code",
        sessionId: "s7",
        hostPid: null,
        hostStart: null,
      },
    );
    const { credential } = s.store.identities.issueCredential("seat", "default", "dev");
    assert.equal((await s.hello({ pid: 300, credential })).what, "seat");
    const session_hint = { host: "claude-code", session_id: "s7" };
    const { conn, what } = await s.hello({ pid: 300, session_hint });
    assert.equal(what, "unclaimed");
    // Told from a session known to be one, in the refusal and in the run log (#478 needs it).
    const refused = await conn.request("rules.forget", { line: "default" });
    assert.match(JSON.stringify(refused["error"]), /a process above this one could not be read/);
    const events = s.store.events().filter((e) => e.reason === "process_lookup_failed");
    assert.equal(events.length, 2);
    assert.match(events[1]?.message ?? "", /process 250, above the caller/);
    // doctor says it, once, with the last reason.
    const checks = lookupChecks("en", events, events[1]?.ts ?? "");
    assert.equal(checks.length, 1);
    assert.equal(checks[0]?.level, "warning", "still so while doctor runs");
    assert.match(checks[0]?.message ?? "", /of 2 caller\(s\).*process 250/);
    assert.deepEqual(lookupChecks("en", [], "2026"), []);
    // Few, and over before doctor began: no warning. Many: one all the same.
    const over = (n: number) => lookupChecks("en", Array(n).fill(events[1]), "2999")[0];
    assert.equal(over(1)?.level, "info");
    assert.equal(over(2)?.level, "info");
    assert.match(over(2)?.message ?? "", /process 250.*it has recovered/);
    assert.equal(over(3)?.level, "warning");
  });

  // Fails if a command a listed session runs itself (a hook) costs a second ps. With a shell in
  // between it does: that could be another host's session, inside the listed one.
  it("a listed session right above: no command line is read", async (t) => {
    const ps = psOf(under("claude", "claude"));
    const listed = { host: "claude-code", sessionId: "s1", pid: 200, claimed: null };
    const s = await serve(t, ps.snapshots, {
      hostSessions: {
        byPid: (p) => (p === 200 ? listed : null),
        bySessionId: () => null,
      },
    });
    assert.equal((await s.hello({ pid: 250 })).what, "unclaimed");
    assert.deepEqual(ps.asked, []);
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
    assert.deepEqual(ps.asked, [[250, 200, 100]]);
  });

  // Fails if several asking at once, or again of the same table, run ps for each.
  it("read once for one table", async () => {
    const ps = psOf(under("fish", "fish"));
    const table = await ps.snapshots.fresh();
    assert.ok(table);
    assert.equal("args" in (table.get(200) ?? {}), false, "none in the table");
    const [a, b] = await Promise.all([
      ps.snapshots.commandsOf(table, [200, 100]),
      ps.snapshots.commandsOf(table, [200, 7]),
    ]);
    assert.equal(a.get(200)?.args, "fish");
    assert.deepEqual([...b.keys()], [200]);
    assert.deepEqual(ps.asked, [[200, 100]]);
  });

  // Fails if a process whose command line cannot be read is no longer known by its executable, or
  // the process holding the lock is then taken for another one.
  it("elsewhere: by the executable alone, and the lock's holder stays its holder", async (t) => {
    const unread = (rows: Rows) => psOf(rows, () => "").snapshots;
    assert.notEqual(await dshProcess(200, unread(under("dsh", "dsh web"))), null);
    assert.equal(await dshProcess(200, unread(under("fish", "fish"))), null);
    const sb = new Sandbox(t);
    writeFileSync(sb.paths.pid, `${process.pid}\n`);
    const own = (args: string): Rows => ({ [process.pid]: [1, "node", args] });
    assert.equal(await lockingProcess(sb.home, unread(own("node x"))), process.pid);
    assert.equal(await lockingProcess(sb.home, psOf(own("node x")).snapshots), null);
  });

  // Fails if the run record does not say why the processes could not be read.
  it("the record of a table not read says why", async (t) => {
    const read = () => Promise.reject(new PsError("timed_out", "ps did not finish within 2000 ms"));
    const s = await serve(t, new ProcessSnapshots({ read }));
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
    const event = s.store.events().find((e) => e.reason === "process_lookup_failed");
    assert.equal(event?.message, "ps did not finish within 2000 ms");
  });
});
