import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { fileParts, openFileStores } from "../src/local/process.ts";
import { storeFaults } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, type RawConn, Sandbox, writeFileSync } from "./helpers.ts";
import { code, ok } from "./world.ts";

// line.remove (4.14, decision 0047) through a local process: the line gone from this device, and
// every other line as it was, also when the process is stopped half way.

const declared = (name: string, line: string) => ({
  name,
  line,
  kind: "claude-code",
  run: "manual",
  start: { argv: ["claude"], cwd: "/tmp" },
});

/** A data directory with lines `old` and `other`, each with two seats and a message waiting. */
async function setUp(t: TestContext) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const config = { version: 1, seats: [declared("bot", "old"), declared("bot", "other")] };
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const start = async () => {
    const local = inProcessWithStore(t, sb, (store) =>
      fileParts(openFileStores(sb.home, store, () => {})),
    );
    await local.start(identity(sb.home));
    const { store } = local;
    assert.ok(store);
    const open = async (fields: Record<string, unknown> = {}) => {
      const conn = await sb.raw();
      conns.push(conn);
      ok({ ...(await conn.helloReply(fields)), result: {} });
      return conn;
    };
    return { local, store, open };
  };
  const p = await start();
  const seats: Record<string, RawConn> = {};
  for (const line of ["old", "other"]) {
    const op = await p.open({ line });
    for (const name of ["dev", "qa"]) {
      const { credential } = ok(await op.request("seat.register", { name }));
      seats[`${line}:${name}`] = await p.open({ credential });
    }
    const qa = seats[`${line}:qa`] as RawConn;
    ok(await qa.request("msg.publish", { subject: "seat.dev", body: `text of ${line}` }));
  }
  const op = await p.open();
  ok(await op.request("line.use", { line: "old" }));
  /** Everything of `line` a person could find, on disk and in the store given. */
  const of = (store: typeof p.store, line: string) => ({
    seats: store.identities.seatsOf(line),
    waiting: store.messaging.unfinishedOn(line),
    text: store.history(line, "seat.dev", 10).map((m) => m.body),
    rules: existsSync(join(sb.home, "lines", line, "rules.json")),
    declared: (
      JSON.parse(readFileSync(join(sb.home, "config.json"), "utf8")) as typeof config
    ).seats.filter((s) => s.line === line).length,
  });
  return { sb, ...p, op, seats, of, start };
}

const GONE = { seats: [], waiting: 0, text: [], rules: false, declared: 0 };

describe("line.remove", () => {
  // Fails if check changes anything or does not say what is there.
  it("check: what would go, nothing done", async (t) => {
    const w = await setUp(t);
    const before = w.of(w.store, "old");
    const r = ok(await w.op.request("line.remove", { line: "old", check: true }));
    assert.deepEqual(
      { ...r, seats: (r["seats"] as { seat: string }[]).map((s) => s.seat) },
      {
        line: "old",
        joined: false,
        view: null,
        current: true,
        seats: ["bot", "dev", "qa"],
        sources: [],
        queued: 1,
        declared: 1,
        rules_file: join(w.sb.home, "lines", "old", "rules.json"),
      },
    );
    assert.deepEqual(w.of(w.store, "old"), before);
    assert.equal(w.store.lineRemovals.get("old"), null);
  });

  // Fails if anything of it stays (or comes back a moment later: its default rules file), a
  // connection goes on as its seat, another line is touched, or the run log tells of it twice.
  it("gone, its seats' connections told, the other line whole", async (t) => {
    const w = await setUp(t);
    const other = w.of(w.store, "other");
    assert.deepEqual([other.waiting, other.text, other.declared], [1, ["text of other"], 1]);
    const r = ok(await w.op.request("line.remove", { line: "old", use: "other" }));
    const { moved_to, ...rest } = r;
    assert.deepEqual(rest, {
      line: "old",
      seats: ["dev", "qa"],
      sources: [],
      dropped: 1,
      current: "other",
    });
    assert.ok(existsSync(join(moved_to as string, "rules.json")));
    const dev = w.seats["old:dev"] as RawConn;
    assert.equal(code(await dev.next((f) => f["id"] === null, 3000)), "caller_changed");
    ok(await (w.seats["other:dev"] as RawConn).request("sub.add", { subject: "t.x.y" }));
    // A new seat elsewhere: the lines there are looked at again, for the run log and the rules.
    const elsewhere = await w.open({ line: "third" });
    ok(await elsewhere.request("seat.register", { name: "dev" }));
    assert.deepEqual(w.of(w.store, "old"), GONE);
    assert.ok(!existsSync(join(w.sb.home, "lines", "old")), "not made again");
    assert.deepEqual(w.of(w.store, "other"), other);
    const told = w.store
      .events()
      .filter((e) => e.type === "line" && e.line === "old" && e.action === "removed");
    assert.equal(told.length, 1);
    assert.equal(code(await w.op.request("line.remove", { line: "old" })), "not_found");
  });

  // Fails if a process stopped in the middle of the removal does not finish it when it is started
  // again, without being asked, or takes anything of the other line.
  it("stopped half way: the next process finishes it by itself", async (t) => {
    const w = await setUp(t);
    const other = w.of(w.store, "other");
    storeFaults.midClear = () => {
      throw new Error("stopped here");
    };
    t.after(() => {
      storeFaults.midClear = null;
    });
    const r = await w.op.request("line.remove", { line: "old", use: "other" });
    assert.equal(r["ok"], false);
    assert.equal(w.store.lineRemovals.get("old")?.step, "let_go");
    w.local.stop();
    storeFaults.midClear = null;
    const again = await w.start();
    const until = Date.now() + 5000;
    while (again.store.lineRemovals.get("old") !== null && Date.now() < until) {
      await new Promise((res) => setTimeout(res, 10));
    }
    assert.deepEqual(w.of(again.store, "old"), GONE);
    assert.equal(again.store.currentLine(), "other");
    assert.deepEqual(w.of(again.store, "other"), other);
  });

  // Fails if any of these begins a removal, or answers otherwise.
  it("refused, nothing begun", async (t) => {
    const w = await setUp(t);
    const refused = async (params: Record<string, unknown>, conn = w.op) => {
      const c = code(await conn.request("line.remove", params));
      assert.deepEqual(w.store.lineRemovals.underWay(), [], JSON.stringify(params));
      return c;
    };
    assert.equal(await refused({ line: "default" }), "bad_request");
    assert.equal(await refused({ line: "none" }), "not_found");
    assert.equal(await refused({ line: "old" }), "bad_request", "current, no use");
    assert.equal(await refused({ line: "old", use: "old" }), "bad_request");
    assert.equal(await refused({ line: "old", use: "none" }), "bad_request");
    const dev = w.seats["other:dev"] as RawConn;
    assert.equal(await refused({ line: "other" }, dev), "not_allowed", "a seat");
    w.store.cloudLines.setJoined(["other"]);
    assert.equal(await refused({ line: "other" }), "not_allowed", "shared");
    writeFileSync(join(w.sb.home, "config.json"), "{ broken", { mode: 0o600 });
    assert.equal(await refused({ line: "old", use: "default" }), "bad_request", "config.json");
    assert.equal(readFileSync(join(w.sb.home, "config.json"), "utf8"), "{ broken");
  });

  // Fails if the check lets through what the removal itself refuses: a shared line's command goes
  // by it before the hub removes its half, which cannot be taken back. Or if it refuses a current
  // line for want of a use: the command shows the list first, then asks for one.
  it("check: refuses what the removal would", async (t) => {
    const w = await setUp(t);
    const check = async (params: Record<string, unknown>) =>
      w.op.request("line.remove", { check: true, ...params });
    assert.equal(ok(await check({ line: "old" }))["current"], true);
    ok(await check({ line: "old", use: "other" }));
    ok(await check({ line: "old", use: "default" }));
    assert.equal(code(await check({ line: "old", use: "none" })), "bad_request");
    assert.equal(code(await check({ line: "old", use: "old" })), "bad_request");
    writeFileSync(join(w.sb.home, "config.json"), "{ broken", { mode: 0o600 });
    assert.equal(code(await check({ line: "old", use: "other" })), "bad_request");
    assert.equal(code(await check({ line: "other" })), "bad_request");
    assert.deepEqual(w.store.lineRemovals.underWay(), []);
  });

  // Fails if one waiting for config.json to be mended does not go on once it is.
  it("config.json broken meanwhile: goes on once mended", async (t) => {
    const w = await setUp(t);
    const path = join(w.sb.home, "config.json");
    const good = readFileSync(path, "utf8");
    storeFaults.midClear = () => writeFileSync(path, "{ broken", { mode: 0o600 });
    t.after(() => {
      storeFaults.midClear = null;
    });
    const r = await w.op.request("line.remove", { line: "old", use: "other" });
    assert.equal(r["ok"], false, JSON.stringify(r));
    assert.equal(w.store.lineRemovals.get("old")?.step, "cleared");
    writeFileSync(path, good, { mode: 0o600 });
    const until = Date.now() + 5000;
    while (w.store.lineRemovals.get("old") !== null && Date.now() < until) {
      ok(await w.op.request("local.status"));
      await new Promise((res) => setTimeout(res, 20));
    }
    assert.deepEqual(w.of(w.store, "old"), GONE);
  });

  // Fails if a session is shown the lines that end here (what the user does on their other
  // computers is not its business), or may keep or remove one; or if keep takes one that does not
  // end.
  it("lines that end here: a person's to see and to keep", async (t) => {
    const w = await setUp(t);
    const e = { line: "other", by: "box", at: 1, learned_at: 2, clears_at: Date.now() + 1e9 };
    assert.equal(w.store.lineRemovals.ending(e), true);
    const dev = w.seats["other:dev"] as RawConn;
    assert.equal("ending_lines" in ok(await dev.request("local.status")), false);
    assert.deepEqual(ok(await w.op.request("local.status"))["ending_lines"], [e]);
    assert.equal(code(await dev.request("line.keep", { line: "other" })), "not_allowed");
    assert.equal(code(await w.op.request("line.keep", { line: "old" })), "not_found");
    ok(await w.op.request("line.keep", { line: "other" }));
    assert.deepEqual(ok(await w.op.request("local.status"))["ending_lines"], []);
    assert.equal(w.of(w.store, "other").waiting, 1, "as it was");
  });
});
