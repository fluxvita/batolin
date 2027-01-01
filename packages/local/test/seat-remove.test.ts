import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext, test } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { whatGoes } from "../src/cli/commands/seat-rm.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import type { SeatNow } from "../src/local/accounts.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  STAND_IN_PID,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

assertNotRoot();

// batolin seat rm and seat.remove (4.13 "去掉一个声明", 4.14; decision 0051): one declaration taken
// out of config.json, only as it was looked at; what becomes of the seat is undeclared.test.ts's.

const start = { argv: ["claude"], cwd: "/srv/app", prompt: "p" };
const DEV = { line: "default", name: "dev", kind: "claude-code", run: "manual", start };
const QA = { ...DEV, name: "qa" };
const WILD = { ...DEV, name: { prefix: "work" }, run: "on_message" };

async function serve(t: TestContext, config: Record<string, unknown>) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "default"), { recursive: true, mode: 0o700 });
  const file = join(sb.home, "config.json");
  writeFileSync(file, JSON.stringify({ version: 1, ...config }), { mode: 0o600 });
  writeFileSync(
    join(sb.home, "lines/default/rules.json"),
    JSON.stringify({ version: 1, star: { hub: "dev" } }),
    { mode: 0o600 },
  );
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Record<string, unknown> = {}) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  /** `asked`: in a terminal, what is done, then typed, once it asks. */
  const cli = async (argv: string[], session = false, asked?: () => string) => {
    const got = { out: "", err: "" };
    const [stdout, stderr] = [new PassThrough(), new PassThrough()];
    stdout.on("data", (d: Buffer) => {
      got.out += d.toString();
    });
    stderr.on("data", (d: Buffer) => {
      got.err += d.toString();
    });
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: "/usr/bin:/bin" };
    const stdin = asked === undefined ? Readable.from([]) : new PassThrough();
    if (asked !== undefined) {
      for (const s of [stdin, stdout, stderr]) Object.assign(s, { isTTY: true });
      stderr.on("data", (d: Buffer) => {
        if (/\[y\/N\] $/.test(d.toString())) (stdin as PassThrough).write(asked());
      });
    }
    const io = { env, stdin, stdout, stderr };
    const exit = await main(argv, { ...io, inHostSession: async () => session }, COMMANDS);
    await new Promise((r) => setImmediate(r));
    return { code: exit, ...got };
  };
  const seats = () => (JSON.parse(readFileSync(file, "utf8")) as { seats?: unknown[] }).seats;
  return { sb, file, open, cli, seats, store: local.store as Store };
}

describe("seat.remove (4.14, 0051)", () => {
  // Fails if anything but the declaration named goes, the check writes, the old file is not kept,
  // or it is written when config.json is another than the one looked at.
  it("this declaration only, as it was looked at", async (t) => {
    const s = await serve(t, { seats: [DEV, QA, WILD], $comment: "mine" });
    const op = await s.open();
    const before = readFileSync(s.file, "utf8");
    const rm = (more: object) => op.request("seat.remove", { name: "dev", ...more });
    const looked = ok(await rm({ check: true }));
    const { sha256, ...rest } = looked;
    const nothing = { running: null, queued: 0, stays: false, session: null, drops_at: null };
    assert.deepEqual(rest, { changed: false, backup: null, ...nothing });
    assert.equal(readFileSync(s.file, "utf8"), before);
    writeFileSync(s.file, `${before}\n`, { mode: 0o600 });
    assert.equal(code(await rm({ sha256 })), "file_changed");
    const again = ok(await rm({ check: true }));
    const done = ok(await rm({ sha256: again["sha256"] }));
    assert.equal(done["changed"], true);
    assert.deepEqual(s.seats(), [QA, WILD]);
    assert.equal(
      (JSON.parse(readFileSync(s.file, "utf8")) as Record<string, unknown>)["$comment"],
      "mine",
    );
    assert.equal(readFileSync(String(done["backup"]), "utf8"), `${before}\n`);
    assert.equal(statSync(s.file).mode & 0o777, 0o600);
    // Gone by now: said as changed to who had looked at it.
    assert.equal(code(await rm({ sha256: again["sha256"] })), "file_changed");
    assert.equal(code(await rm({})), "not_found");
    ok(await op.request("seat.remove", { name: "qa" }), "without a look, as asked");
    assert.deepEqual(s.seats(), [WILD]);
  });

  // Fails if the name and description of a seat never started, which has no record, stay for the
  // next seat of that name (0057).
  it("never started: its name and description go too", async (t) => {
    const s = await serve(t, { seats: [QA] });
    const op = await s.open();
    ok(await op.request("seat.describe", { seat: "qa", title: "Old", about: "Old work." }));
    assert.equal(s.store.identities.seat("default", "qa"), null, "no record of it");
    ok(await op.request("seat.remove", { name: "qa" }));
    await until(async () => code(await op.request("seat.describe", { seat: "qa" })) !== undefined);
    ok(await op.request("seat.register", { name: "qa" }));
    const now = ok(await op.request("seat.describe", { seat: "qa" }));
    assert.deepEqual(now, { title: null, about: null });
  });

  // Fails if a name a wildcard seat makes, or one that is only registered, is taken for declared; or
  // anyone but an operator may.
  it("not a wildcard's, not a registered one, not by a session", async (t) => {
    const s = await serve(t, { seats: [DEV, WILD] });
    const op = await s.open();
    const wild = await op.request("seat.remove", { name: "work1" });
    assert.equal(code(wild), "not_found");
    assert.match(JSON.stringify(wild), /wildcard seat work\*/);
    ok(await op.request("seat.register", { name: "reg" }));
    assert.equal(code(await op.request("seat.remove", { name: "reg" })), "not_found");
    const session = await s.open({ session_hint: { host: "claude-code", session_id: "u1" } });
    assert.equal(code(await session.request("seat.remove", { name: "dev" })), "not_allowed");
    assert.deepEqual(s.seats(), [DEV, WILD]);
  });

  // Fails if a person's session that has the seat, whether it comes back by its name, or what waits
  // is not said.
  it("what there is of the seat: a person's session, its messages", async (t) => {
    const s = await serve(t, { seats: [{ ...DEV, run: "on_message" }] });
    const op = await s.open();
    ok(await op.request("seat.register", { name: "orch" }));
    const { credential } = s.store.identities.issueCredential("seat", "default", "orch");
    const orch = await s.open({ credential });
    ok(await op.request("seat.stop", { seat: "dev" }));
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "one" }));
    const look = async () => ok(await op.request("seat.remove", { name: "dev", check: true }));
    assert.equal((await look())["queued"], 1);
    const a = await s.open({
      client: { kind: "adapter", version: "9.9" },
      adapter: testDeclaration("claude-code"),
    });
    ok(await a.request("adapter.attach"));
    const env = { CLAUDE_CONFIG_DIR: "" };
    const lists = async (name: string) => {
      const its = { session_id: "s1", pid: STAND_IN_PID, name, status: "busy", state: "working" };
      const sessions = [{ ...its, host_env: env }];
      ok(await a.request("adapter.sessions", { sessions, listed: [env] }));
    };
    const { identities } = s.store;
    // Given the seat by an operator (seat rebind), whatever it is named.
    const caps = { push: [], take: [], confirms: false };
    const session = {
      host: "claude-code",
      sessionId: "s1",
      hostPid: STAND_IN_PID,
      hostStart: null,
    };
    const i = identities.newInstance("default", "dev", "declared", caps, session);
    identities.setHost(i.seq, { hostEnv: env });
    for (const name of ["notes", "default:dev"]) {
      await lists(name);
      const its = await look();
      assert.deepEqual(its["session"], { name, comes_back: name === "default:dev" });
      assert.equal(its["running"], null, "not batolin's");
    }
  });
});

describe("batolin seat rm (4.13)", () => {
  // Fails if it takes the declaration out off a terminal without --yes, or in a session at all; does
  // not say that other parts of the configuration name the seat; or leaves no record of the change.
  it("said, then done with --yes; not in a session", async (t) => {
    const s = await serve(t, { seats: [DEV, QA], ui: { primary: ["default:dev"] } });
    const no = await s.cli(["seat", "rm", "dev"]);
    assert.equal(no.code, EXIT.usage);
    assert.match(no.err, /take out the declared seat default:dev\n/);
    assert.match(no.err, /star, in its rules/);
    assert.match(no.err, /ui\.primary in config\.json/);
    const session = await s.cli(["seat", "rm", "dev", "--yes"], true);
    assert.notEqual(session.code, EXIT.ok);
    assert.deepEqual(s.seats(), [DEV, QA]);
    const yes = await s.cli(["seat", "rm", "default:dev", "--yes", "--json"]);
    assert.equal(yes.code, EXIT.ok, yes.err);
    assert.deepEqual(JSON.parse(yes.out), {
      ...{ seat: "default:dev", backup: join(s.sb.home, "config.json.bak") },
      ...{ running: null, queued: 0 },
    });
    assert.deepEqual(s.seats(), [QA]);
    const setup = () => s.store.events().filter((e) => e.type === "setup");
    await until(() => setup().length > 0);
    assert.match(JSON.stringify(setup().at(-1)), /seat rm/);
    const gone = await s.cli(["seat", "rm", "dev", "--yes"]);
    assert.notEqual(gone.code, EXIT.ok);
    assert.match(gone.err, /default:dev is not declared/);
  });
});

// Fails if in a terminal it is not asked, Enter alone is a yes, or what changed while the person
// read is written over.
test("batolin seat rm in a terminal: asked, and only as it was then", async (t) => {
  const s = await serve(t, { seats: [DEV, QA] });
  const no = await s.cli(["seat", "rm", "dev"], false, () => "\n");
  assert.equal(no.code, EXIT.ok);
  assert.match(no.err, /Take default:dev out\? \[y\/N\] batolin: nothing changed\n$/);
  assert.deepEqual(s.seats(), [DEV, QA]);
  const theirs = { ...DEV, run: "always" };
  const raced = await s.cli(["seat", "rm", "dev"], false, () => {
    writeFileSync(s.file, JSON.stringify({ version: 1, seats: [theirs, QA] }), { mode: 0o600 });
    return "y\n";
  });
  assert.notEqual(raced.code, EXIT.ok);
  assert.match(raced.err, /config\.json is not as it was/);
  assert.deepEqual(s.seats(), [theirs, QA]);
  assert.equal((await s.cli(["seat", "rm", "dev"], false, () => "y\n")).code, EXIT.ok);
  assert.deepEqual(s.seats(), [QA]);
});

// Fails if a person is not told what goes with the seat, or is told of what does not.
test("whatGoes: what becomes of the seat", () => {
  const none: SeatNow = {
    ...{ running: null, queued: 0, stays: false, session: null, drops_at: null },
  };
  const said = (now: Partial<SeatNow>) => whatGoes("team", "dev", { ...none, ...now }).join("\n");
  assert.equal(said({}), "new messages to it are refused at once");
  assert.match(said({ running: "working" }), /\(working\) ends its turn, then stops/);
  const blocked = said({ running: "blocked", queued: 2 });
  assert.match(blocked, /waits for an answer.*first: batolin seat stop dev --line team/);
  assert.match(
    blocked,
    /^2 messages not delivered are dropped\. Senders on this computer are told, those on/,
  );
  assert.match(
    said({ queued: 1 }),
    /^1 message not delivered is dropped\. A sender on this computer is told, one on/,
  );
  const back = said({ session: { name: "team:dev", comes_back: true } });
  assert.match(back, /session team:dev goes on, and is the seat until it is idle/);
  assert.match(
    back,
    /named team:dev comes back as that seat, one that is not declared; rename it, or run batolin leave in it/,
  );
  assert.doesNotMatch(said({ session: { name: "notes", comes_back: false } }), /comes back/);
  assert.match(said({ session: { name: null, comes_back: false } }), /the session that is it now/);
  const stays = said({ stays: true, queued: 3 });
  assert.match(stays, /^it stays a seat/);
  assert.doesNotMatch(stays, /ends its turn/);
  assert.match(said({ stays: true, running: "working" }), /\(working\) ends its turn, then stops/);
  assert.doesNotMatch(stays, /refused|dropped/);
});
