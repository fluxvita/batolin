// setup.ask and setup.answer in the local process (4.13 "装好以后的一页", 4.14): who may ask what, and
// what is written to config.json. Each test says what makes it fail.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { accountRequests } from "../src/local/accounts.ts";
import { configuredAccounts } from "../src/local/admin.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { localParts } from "../src/local/process.ts";
import type { SetupReply, SetupView } from "../src/local/setup-asks.ts";
import { SetupParts } from "../src/local/setup-parts.ts";
import { checkPasskey, keepPasskey, SETUP_PASSKEY } from "../src/local/setup-passkey.ts";
import { type RunEvent, Store } from "../src/local/store/store.ts";
import { authenticator } from "./authenticator.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

interface World {
  host?: string;
  env?: (home: string) => Record<string, string> | null;
  trust?: object;
  seats?: (cwd: string) => unknown[];
  scan?: (home: string) => Record<string, string>[];
}

/** The parts with the real writer of config.json, no process started. */
function rig(t: TestContext, o: World = {}) {
  const sb = new Sandbox(t, { config: true });
  const cwd = join(sb.home, "work");
  const other = join(sb.home, "other-claude");
  for (const d of [cwd, other]) mkdirSync(d);
  const config = {
    ...{ version: 1, seats: o.seats?.(cwd) ?? [] },
    adapters: { "claude-code": { scan: o.scan?.(other) ?? [] } },
  };
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  const trust = o.trust ?? { projects: { [cwd]: { hasTrustDialogAccepted: true } } };
  writeFileSync(join(other, ".claude.json"), JSON.stringify(trust));
  const store = Store.open(sb.paths.store, { fullfsync: false });
  t.after(() => store.close());
  const p = localParts(sb.paths, store, () => {});
  const { helper } = accountRequests({
    ...{ home: sb.home, config: p.config },
    adoption: (p.rules as NonNullable<typeof p.rules>).adoption,
    accountEnv: () => undefined,
    configured: () => configuredAccounts(p.config.view().config),
  });
  const opened: string[] = [];
  const events: RunEvent[] = [];
  const env = o.env ?? (() => ({ CLAUDE_CONFIG_DIR: other }));
  const parts = new SetupParts({
    home: sb.home,
    config: () => p.config.view().config,
    ...{ currentLine: () => "default", others: () => false, declare: helper },
    append: (e) => void events.push(e),
    sessionOf: () => ({
      ...{ host: o.host ?? "claude-code", sessionId: "s1", hostPid: null, hostStart: null },
    }),
    openSessions: async () => [
      {
        ...{ host: "claude-code", session_id: "s1", session_name: "work", account_label: null },
        ...{ cwd, busy: null, seat: null, why_not: null },
      },
    ],
    envOf: () => env(other),
    log: () => {},
    open: async (url) => {
      opened.push(url);
      return () => {};
    },
  });
  t.after(() => parts.stop());
  const call = async (op: string, caller: object, params: object = {}) => {
    const handler = new Map(parts.handlers()).get(op) as (ctx: RequestContext) => unknown;
    const frame = { id: "1", op, ...params };
    return handler({ caller, request: { frame } } as unknown as RequestContext);
  };
  const session = { kind: "unclaimed" };
  return {
    ...{ cwd, other, opened, events },
    ask: async (params: object = {}, caller: object = session) =>
      (await call("setup.ask", caller, params)) as SetupReply,
    forget: (params: object = {}, caller: object = { kind: "operator" }) =>
      call("setup.passkey.remove", caller, params),
    home: sb.home,
    answer: async (params: object = {}, caller: object = { kind: "operator" }) =>
      (await call("setup.answer", caller, params)) as SetupView,
    seats: () => JSON.parse(readFileSync(join(sb.home, "config.json"), "utf8")).seats as unknown[],
  };
}
const taken = { scan: (dir: string) => [{ CLAUDE_CONFIG_DIR: dir }] };

describe("a helper, from the session's request to config.json", () => {
  // Fails if the helper is given another account, line or directory than the session's own, asks less
  // than a person before a command of another program, or cannot answer without being asked.
  it("what is written once the person agreed", async (t) => {
    const r = rig(t, taken);
    const said = await r.ask();
    assert.deepEqual([said.state, said.line, said.cwd], ["asked", "default", r.cwd]);
    assert.deepEqual(r.seats(), []);
    const { requests } = (await r.answer()) as unknown as { requests: { request: string }[] };
    const request = requests[0]?.request;
    const { shown, trusted, account, allow } = await r.answer({ request });
    assert.equal(allow, "asked");
    assert.deepEqual([trusted, account], [true, r.other]);
    assert.equal((await r.answer({ request, answer: true, shown })).helper, "done");
    assert.deepEqual(r.seats(), [
      {
        ...{ line: "default", name: "helper", kind: "claude-code", run: "on_message" },
        start: {
          ...{ argv: ["claude", "--allowedTools", "Bash(batolin:*)"], cwd: r.cwd },
          permission_mode: "manual",
          prompt: "You are the helper seat. Run batolin guide, then do what the messages ask.",
          env: { CLAUDE_CONFIG_DIR: r.other },
        },
      },
    ]);
    assert.deepEqual(r.events[0]?.asked_by, { session_id: "s1" });
  });

  // Fails if a seat's helper goes on another line than the seat's own.
  it("of a seat: on its line, and recorded as asked for by it", async (t) => {
    const r = rig(t, taken);
    const seat = { kind: "seat", line: "team", name: "dev" };
    assert.equal((await r.ask({ name: "second" }, seat)).line, "team");
  });

  // Fails if a page is opened for a session whose account is not taken in or not known, for another
  // host's, in a directory that is not trusted, for a person, or for a name or a field it may not give.
  it("refused, and no page", async (t) => {
    const refused = async (o: World, params: object, want: string, caller?: object) => {
      const r = rig(t, o);
      await assert.rejects(r.ask(params, caller), { code: want }, JSON.stringify(params));
      assert.deepEqual(r.opened, []);
    };
    await refused({}, {}, "not_allowed");
    await refused({ ...taken, env: () => null }, {}, "not_allowed");
    await refused({ ...taken, host: "codex" }, {}, "not_allowed");
    const elsewhere = { projects: { "/elsewhere": { hasTrustDialogAccepted: true } } };
    await refused({ ...taken, trust: elsewhere }, {}, "not_allowed");
    await refused(taken, {}, "not_allowed", { kind: "operator" });
    await refused(taken, { name: "Not A Name" }, "bad_request");
    for (const field of ["line", "account", "prompt", "argv", "permission_mode", "run", "host"])
      await refused(taken, { [field]: "x" }, "bad_request");
  });

  // Fails if they are asked again though a seat of that account starts on a message there, under any
  // name; or not asked because of one of another line, account or way to run.
  it("one there already", async (t) => {
    const seat = (o: object, dir: string | null = null) => ({
      ...{ line: "default", name: "aide", kind: "claude-code", run: "on_message" },
      start: {
        ...{ argv: ["claude"], cwd: "/tmp", prompt: "p" },
        ...(dir === null ? {} : { env: { CLAUDE_CONFIG_DIR: dir } }),
      },
      ...o,
    });
    const at = (cwd: string) => join(cwd, "..", "other-claude");
    const there = rig(t, { ...taken, seats: (c) => [seat({}, at(c))] });
    const said = await there.ask();
    assert.deepEqual([said.state, said.helper, said.allow], ["asked", "there", "asked"]);
    for (const one of [seat({}), seat({ line: "team" }), seat({ run: "manual" })])
      assert.equal((await rig(t, { ...taken, seats: () => [one] }).ask()).helper, "asked");
  });
});

// Fails if a session can have the registered passkey forgotten, looking at it forgets it, or one that
// cannot be read stays.
it("the passkey is forgotten by the person alone", async (t) => {
  const r = rig(t, taken);
  const path = join(r.home, SETUP_PASSKEY);
  assert.deepEqual(await r.forget(), { made: null });
  const a = authenticator();
  const o = { challenge: "c", origin: "http://localhost:1", known: null };
  keepPasskey(
    r.home,
    checkPasskey(a.make(o.challenge, o.origin), o, () => 5000),
  );
  for (const caller of [{ kind: "unclaimed" }, { kind: "seat", line: "default", name: "dev" }])
    await assert.rejects(r.forget({}, caller), { code: "not_allowed" });
  assert.deepEqual(await r.forget({ check: true }), { made: 5 });
  assert.ok(existsSync(path));
  assert.deepEqual(await r.forget(), { made: 5 });
  assert.ok(!existsSync(path));
  assert.deepEqual(
    r.events.map((e) => [e.command, e.files]),
    [["setup passkey rm", [path]]],
  );
  writeFileSync(path, "{", { mode: 0o600 });
  assert.deepEqual(await r.forget(), { made: 0 });
  assert.ok(!existsSync(path));
});

// Fails if the command that runs batolin's commands unasked can be had by any request of a session's
// or of the page's, whatever they add to it: the page after setup is the only way to it.
it("no request brings that command in", async (t) => {
  const w = await world(t);
  const session = await w.open({ session_hint: { host: "claude-code", session_id: "s1" } });
  const op = await w.open();
  const argv = ["claude", "--allowedTools", "Bash(batolin:*)"];
  const seat = { line: "default", name: "x", host: "claude-code", cwd: "/tmp" };
  const tries: object[] = [{ argv }, ...["who", "helper", "page"].map((k) => ({ [k]: "helper" }))];
  for (const more of tries) {
    for (const check of [true, false]) {
      const asked = await session.request("seat.add", { ...seat, ...more, check });
      assert.match(String(code(asked)), /^(not_allowed|bad_request)$/, JSON.stringify(more));
      const given = { ...seat, ...more, check, limited: true, permission_mode: "manual" };
      const page = await op.request("seat.add", { ...given, sha256: "0".repeat(64) });
      assert.match(String(code(page)), /^(not_allowed|bad_request)$/, JSON.stringify(more));
    }
  }
  const plain = ok(
    await op.request("seat.add", {
      ...seat,
      limited: true,
      check: true,
      permission_mode: "manual",
    }),
  );
  assert.deepEqual((plain["declaration"] as { start: { argv: unknown } }).start.argv, ["claude"]);
  for (const c of [session, op]) {
    assert.equal(
      code(await c.request("setup.record", { command: "setup ask", files: [] })),
      "bad_request",
    );
  }
  assert.equal(code(await session.request("setup.answer", {})), "not_allowed");
});
