// Taking part without renaming a session (4.2, 4.13 "加入"; #1233): where this version made the
// store, a session's name makes it no seat; it joins one by a name it chooses itself, on the line
// batolin takes for it. A computer that had batolin before goes on as it was.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join as path } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { declaration as claude } from "../src/adapters/claude-code/declaration.ts";
import { CloudNames } from "../src/cloud/names.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { Store } from "../src/local/store/store.ts";
import { byLine } from "./by-line.ts";
import { identity, inProcessWithStore, type RawConn, Sandbox, seatsByName } from "./helpers.ts";
import { type Frame, LATER, sessionsRig, T } from "./sessions-rig.ts";
import { code, ok } from "./world.ts";

const NEW = { newly: true };
const message = (f: Frame) => String((f["error"] as Frame)["message"]);

describe("a session's name, on a computer where batolin is new (4.2)", () => {
  // Fails if a store of an earlier version, or one marked by none, counts as new; or a new one
  // forgets that it is when it is opened again.
  it("by the store: one made now, not one there was", (t) => {
    const file = path(new Sandbox(t).home, "local.db");
    const made = Store.open(file);
    assert.equal(made.byName(), false);
    made.close();
    const again = Store.open(file);
    assert.equal(again.byName(), false);
    // As an earlier version left it: with no such mark.
    seatsByName(again);
    again.close();
    const earlier = Store.open(file);
    assert.equal(earlier.byName(), true);
    earlier.close();
  });

  // Fails if the name makes a seat; status is given something to mend for it, or a mismatch; or it
  // cannot be told from a session named otherwise. And if one that joined is not its seat again.
  it("makes no seat, and nothing is wrong with it", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const named = { ...s.sessions.a, name: "team:dev" };
    await s.list(named, { ...s.sessions.b, name: "todo:fix" });
    assert.equal(code(await s.claim("a", 200, "dev")), "not_allowed");
    assert.equal(s.held("team:dev"), null);
    assert.deepEqual(s.adapters?.unclaimedNames(), [
      { host: "claude-code", session_id: "a", name: "team:dev", reason: "not_by_name" },
    ]);
    ok(await s.join("a", "team:other"));
    await s.list(named);
    assert.equal(s.adapters?.nameMismatch("team", "other"), null);
    await s.only(s.sessions.b);
    assert.equal(s.held("team:other"), null);
    await s.list(named);
    assert.equal(s.held("team:other"), "a");
  });

  // Fails if config.json's word does not come first, either way.
  it("claim in config.json comes first", async (t) => {
    const on = await sessionsRig(t, { "claude-code": { claim: "named" } }, NEW);
    ok(await on.claim("a", 200, "dev"));
    assert.equal(on.held("team:dev"), "a");
    const off = await sessionsRig(t, { "claude-code": { claim: "launched" } });
    assert.equal(code(await off.claim("a", 200, "dev")), "not_allowed");
  });

  // Fails if a session batolin started, opened again by its person, is not its seat any more: what
  // is sent there would wait while it is open. Or if doctor has it join; if joining takes it to
  // another seat; if its name moves it; or if it, or another, is a seat it was not started for.
  it("one batolin started, opened again: the seat it was started for", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const { identities } = s.store;
    const { launch } = identities.issueLaunchCredential("team", "dev", null);
    identities.bindStarted(launch, { host: "claude-code", sessionId: "a", pid: 200 });
    const seq = identities.seat("team", "dev")?.instance?.seq as number;
    identities.endInstance(seq);
    assert.equal(s.held("team:dev"), null);

    const named = { ...s.sessions.a, name: "team:dev" };
    const other = { ...s.sessions.b, name: "team:dev" };
    await s.list(named, other);
    assert.deepEqual(
      s.adapters?.unclaimedNames().filter((n) => n.reason === "not_by_name"),
      [{ host: "claude-code", session_id: "b", name: "team:dev", reason: "not_by_name" }],
    );
    assert.equal(code(await s.claim("b", 400, "dev")), "not_allowed");
    assert.equal(code(await s.claim("a", 200, "web")), "not_allowed");
    // Not claimed yet, and told to take part: the same seat, by whatever name.
    const r = ok(await s.from("a", "session.join", { name: "shop" })) as Frame;
    assert.deepEqual([r["line"], r["seat"], r["kept"]], ["team", "dev", true]);
    await s.only(s.sessions.b);
    await s.list(named);
    ok(await s.claim("a", 200, "dev"));
    assert.equal(s.held("team:dev"), "a");
    await s.list({ ...named, name: "team:web" });
    assert.deepEqual([s.held("team:dev"), s.held("team:web")], ["a", null]);
    assert.equal(s.adapters?.nameMismatch("team", "dev"), null);
    // The seat removed: not back by the name it still has, nor by taking part with another.
    await s.list(named);
    ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
    assert.equal(code(await s.claim("a", 200, "dev")), "not_allowed");
    const anew = ok(await s.from("a", "session.join", { name: "shop" })) as Frame;
    assert.deepEqual([anew["line"], anew["seat"], anew["kept"]], ["default", "shop", undefined]);
  });

  // Fails if doctor does not say why the name did nothing, or status speaks of it.
  it("doctor says it once, status does not", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    await s.list({ ...s.sessions.a, name: "team:dev" });
    s.state.inside = null;
    const doctor = JSON.parse((await s.cli(["doctor", "--json"])).stdout) as {
      checks: { code: string; level: string; message: string }[];
    };
    const said = doctor.checks.filter((c) => c.code === "not_by_name");
    assert.deepEqual(
      said.map((c) => [c.level, c.message.includes("team:dev")]),
      [["info", true]],
    );
    assert.doesNotMatch((await s.cli(["status", "--line", "team"])).stdout, /team:dev/);
  });
});

describe("session.join with a name alone (4.13 加入, 4.14)", () => {
  // Fails if the line is not the current one, or default where there is none; or the reply does not
  // say by what it was taken, and what the session is to write.
  it("the line is taken for it", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const first = ok(await s.from("a", "session.join", { name: "shop" })) as Frame;
    assert.deepEqual(
      [first["line"], first["seat"], first["line_by"], first["to_describe"]],
      ["default", "shop", "default", ["title", "about"]],
    );
    s.store.setCurrentLine("team");
    const second = ok(await s.from("b", "session.join", { name: "docs" })) as Frame;
    assert.deepEqual([second["line"], second["line_by"]], ["team", "current"]);
    assert.deepEqual(s.records().sort(), ["a default:shop", "b team:docs"]);
    // A new line is named, also by one that is a seat.
    assert.equal(
      code(await s.from("a", "session.join", { name: "x", new_line: true })),
      "bad_request",
    );
    assert.equal(
      code(await s.from("c", "session.join", { name: "x", new_line: true })),
      "bad_request",
    );
  });

  // Fails if a name of its own choice takes a seat somebody has: open, closed, or left; or waits
  // for it. Named by the person, it does as before.
  it("a name there is already: refused, neither waited for nor taken", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    ok(await s.join("a", "default:shop"));
    const open = await s.from("b", "session.join", { name: "shop" });
    assert.equal(code(open), "taken");
    assert.match(message(open), /choose another name/);
    await s.only(s.sessions.b);
    assert.equal(s.held("default:shop"), null);
    assert.equal(code(await s.from("b", "session.join", { name: "shop" })), "taken");
    assert.deepEqual(s.records(), ["a default:shop"]);
    // Its own, which it left, it may have again.
    await s.list(s.sessions.a, s.sessions.b);
    ok(await s.from("a", "session.leave"));
    assert.equal(code(await s.from("b", "session.join", { name: "shop" })), "taken");
    ok(await s.from("a", "session.join", { name: "shop" }));
    // One declared, whose session is still to come.
    const { policy } = s.adapters as unknown as { policy: { isDeclared: unknown } };
    policy.isDeclared = (line: string, seat: string) => line === "default" && seat === "nightly";
    const declared = await s.from("b", "session.join", { name: "nightly" });
    assert.equal(code(declared), "taken");
    assert.match(message(declared), /choose another name/);
    assert.equal(s.store.identities.seat("default", "nightly"), null);
  });

  // Fails if a session is asked to write what its seat is for where that goes to a hub which is not
  // known to be this computer's own.
  it("on somebody else's hub: not asked to describe itself", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const join = () => s.from("a", "session.join", { name: "shop" });
    assert.deepEqual((ok(await join()) as Frame)["to_describe"], ["title", "about"]);
    const { cloudLines } = s.store;
    const { isJoined, ownerDeviceOn } = cloudLines;
    t.after(() => {
      Object.assign(cloudLines, { isJoined, ownerDeviceOn });
    });
    cloudLines.isJoined = () => true;
    cloudLines.ownerDeviceOn = () => "another-device";
    assert.deepEqual((ok(await join()) as Frame)["to_describe"], []);
  });

  // Fails if a seat with management rights is had by asking for it this way, or the refusal tells
  // the session how it would be given it.
  it("a name with management rights: refused as ever", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const { policy } = s.adapters as unknown as { policy: { hasAdmin: unknown } };
    const { hasAdmin } = policy;
    policy.hasAdmin = (line: string, seat: string) => line === "default" && seat === "orch";
    t.after(() => {
      policy.hasAdmin = hasAdmin;
    });
    const r = await s.from("a", "session.join", { name: "orch" });
    assert.equal(code(r), "not_allowed");
    assert.doesNotMatch(message(r), /rebind/);
    assert.equal(s.held("default:orch"), null);
  });

  // Fails if a session that is a seat by its name is moved, or goes on leaving with its name.
  it("one that is a seat by its name: stays that seat, as one that joined", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.claim("a", 200, "dev"));
    const r = ok(await s.from("a", "session.join", { name: "anything" })) as Frame;
    assert.deepEqual(
      [r["line"], r["seat"], r["kept"], r["recorded"], r["line_by"]],
      ["team", "dev", true, true, undefined],
    );
    await s.list({ ...s.sessions.a, name: "fix the login" });
    assert.equal(s.held("team:dev"), "a");
    assert.deepEqual(s.records(), ["a team:dev"]);
  });

  // Fails if a session with other people on the line is put there unasked.
  it("a line with other users on it: only when named", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const { cloudLines } = s.store;
    const { get, isJoined } = cloudLines;
    t.after(() => {
      Object.assign(cloudLines, { get, isJoined });
    });
    const line = { view: "owner", owner: "lan:ann", collaborators: [{ user: "lan:bo" }] };
    cloudLines.get = ((l: string) => (l === "default" ? line : null)) as unknown as typeof get;
    const r = await s.from("a", "session.join", { name: "shop" });
    assert.equal(code(r), "not_allowed");
    assert.match(message(r), /ask your user/);
    assert.equal(s.store.identities.seat("default", "shop"), null);
    // Taken part in, and not known yet who else does.
    cloudLines.get = (() => null) as typeof get;
    cloudLines.isJoined = () => true;
    const unknown = await s.from("a", "session.join", { name: "shop" });
    assert.equal(code(unknown), "not_allowed");
    assert.match(message(unknown), /other people take part in line default, or may: ask your user/);
  });

  // Fails if the command does not tell the session what to write and to tell its user.
  it("batolin join <name>: what it chose, what is still to be written", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const r = await s.cli(["join", "shop"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /this session is now seat shop on line default/);
    assert.match(r.stdout, /batolin seat describe --name/);
    assert.match(r.stdout, /tell your user in one sentence/);
    assert.equal((await s.cli(["join", "x", "--new-line"])).code, 2);
    const again = await s.cli(["join", "other"]);
    assert.match(again.stdout, /this session is now seat shop on line default/);
    assert.match(again.stdout, /was that seat already/);
  });
});

describe("reclaiming a declared seat started by batolin before adapter.claim (#1240)", () => {
  async function startedDeclaredRig(t: TestContext) {
    const s = await sessionsRig(t, {}, NEW);
    const policy = (
      s.adapters as unknown as {
        policy: {
          isDeclared: (line: string, seat: string) => boolean;
          hasAdmin: (line: string, seat: string) => boolean;
        };
      }
    ).policy;
    const origDeclared = policy.isDeclared;
    const origAdmin = policy.hasAdmin;
    policy.isDeclared = (line: string, seat: string) =>
      (line === "team" && (seat === "dev" || seat === "other")) || origDeclared(line, seat);
    t.after(() => {
      policy.isDeclared = origDeclared;
      policy.hasAdmin = origAdmin;
    });
    const { identities } = s.store;
    const { launch } = identities.issueLaunchCredential("team", "dev", null);
    identities.bindStarted(launch, { host: "claude-code", sessionId: "a", pid: 200 });
    const seq = identities.seat("team", "dev")?.instance?.seq as number;
    identities.endInstance(seq);
    assert.equal(s.held("team:dev"), null);
    await s.list({ ...s.sessions.a, name: "team:dev" }, s.sessions.b);
    return { s, policy };
  }

  /** Minimal rig with real config.json content and optional CloudNames override. */
  async function customConfigRig(
    t: TestContext,
    configDoc: Record<string, unknown>,
    { cloudJoined = false }: { cloudJoined?: boolean } = {},
  ) {
    const sb = new Sandbox(t);
    sb.storeAsMade = true;
    for (const line of ["default", "team"]) {
      mkdirSync(path(sb.home, "lines", line), { recursive: true, mode: 0o700 });
    }
    writeFileSync(path(sb.home, "config.json"), JSON.stringify(configDoc), { mode: 0o600 });
    const euid = process.geteuid?.() ?? 0;
    const table = [
      `200 1 ${euid} ${T} claude claude`,
      `300 200 ${euid} ${T} node node batolin`,
      `800 1 ${euid} ${T} zsh -zsh`,
      `${process.pid} 800 ${euid} ${T} node node batolin`,
    ].join("\n");
    let clock = 0;
    const snapshots = new ProcessSnapshots({
      now: () => {
        clock += 5000;
        return clock;
      },
      read: async () => table,
      readCommands: async (pids) =>
        table
          .split("\n")
          .filter((r) => pids.includes(Number.parseInt(r, 10)))
          .join("\n"),
    });
    const local = inProcessWithStore(t, sb, (store) => {
      const base = localParts(sb.paths, store, () => {});
      if (!cloudJoined) return { ...base, snapshots };
      const names = new CloudNames({
        lines: store.cloudLines,
        deviceId: () => "dev-1",
        request: async () => ({ id: "1", ok: true, result: {} }),
      });
      return {
        ...base,
        snapshots,
        cloudNames: byLine(names, store.cloudLines, () => "dev-1"),
      };
    });
    await local.start(identity(sb.home));
    const store = local.store as Store;
    const conns: RawConn[] = [];
    t.after(() => {
      for (const c of conns) c.close();
    });
    const open = async (fields: Frame) => {
      const conn = await sb.raw();
      conns.push(conn);
      assert.equal((await conn.helloReply(fields))["ok"], true);
      return conn;
    };
    const adapter = await open({
      client: { kind: "adapter", version: "1" },
      adapter: claude(null),
    });
    ok(await adapter.request("adapter.attach"));
    const env = { CLAUDE_CONFIG_DIR: "" };
    const { launch } = store.identities.issueLaunchCredential("team", "dev", null);
    store.identities.bindStarted(launch, { host: "claude-code", sessionId: "a", pid: 200 });
    const seq = store.identities.seat("team", "dev")?.instance?.seq as number;
    store.identities.endInstance(seq);
    if (cloudJoined) {
      store.cloudLines.setJoined(["team"]);
      store.cloudLines.put({
        line: "team",
        version: 1,
        retention_days: 14,
        rulesText: '{"version": 1}',
        rulesProblem: null,
        names: [],
        subscriptions: [],
      });
    }
    ok(
      await adapter.request("adapter.sessions", {
        listed: [env],
        sessions: [
          {
            session_id: "a",
            pid: 200,
            name: "team:dev",
            status: "idle",
            state: null,
            host_env: env,
          },
        ],
      }),
    );
    const join = (params: Frame) =>
      open({ pid: 300 }).then((c) => c.request("session.join", params));
    const held = () => {
      const i = store.identities.seat("team", "dev")?.instance ?? null;
      return i === null || i.ended !== null ? null : i.sessionId;
    };
    return { local, store, join, held };
  }

  it("keeps the declared seat on join <name>, CLI join, and join <line>:<seat> without creating a joins row", async (t) => {
    const { s } = await startedDeclaredRig(t);
    const r = ok(await s.from("a", "session.join", { name: "shop" })) as Frame;
    assert.deepEqual(
      [r["joined"], r["line"], r["seat"], r["kept"], r["recorded"]],
      [true, "team", "dev", true, false],
    );
    assert.equal(s.held("team:dev"), "a");
    assert.equal(s.store.identities.seat("team", "dev")?.registeredBy, "declared");
    assert.equal(s.store.identities.seat("team", "dev")?.instance?.claimedName, null);
    assert.deepEqual(s.records(), []);
    // A subsequent adapter.claim is idempotent and returns the same live instance.
    const claimed = ok(await s.claim("a", 200, "dev")) as Frame;
    assert.equal(claimed["instance"], r["instance"]);

    // Close and reopen again: explicit `join team:dev` before claim also reclaims cleanly.
    const seq2 = s.store.identities.seat("team", "dev")?.instance?.seq as number;
    s.store.identities.endInstance(seq2);
    await s.list({ ...s.sessions.a, name: "team:dev" }, s.sessions.b);
    const explicit = ok(await s.join("a", "team:dev")) as Frame;
    assert.deepEqual(
      [
        explicit["joined"],
        explicit["line"],
        explicit["seat"],
        explicit["kept"],
        explicit["recorded"],
      ],
      [true, "team", "dev", true, false],
    );
    assert.equal(s.held("team:dev"), "a");
    assert.equal(s.store.identities.seat("team", "dev")?.registeredBy, "declared");
    assert.deepEqual(s.records(), []);

    // Close and reopen again: CLI `batolin join <name>` keeps the declared seat cleanly.
    const seq3 = s.store.identities.seat("team", "dev")?.instance?.seq as number;
    s.store.identities.endInstance(seq3);
    await s.list({ ...s.sessions.a, name: "team:dev" }, s.sessions.b);
    const cliRes = await s.cli(["join", "shop"]);
    assert.equal(cliRes.code, 0, cliRes.stderr);
    assert.match(cliRes.stdout, /this session is now seat dev on line team/);
    assert.match(cliRes.stdout, /was that seat already/);
    assert.equal(s.held("team:dev"), "a");
    assert.deepEqual(s.records(), []);
  });

  it("still refuses another declared seat, fresh sessions, and spoofed session_hint callers", async (t) => {
    const { s } = await startedDeclaredRig(t);
    // Session `a` trying to join a different declared seat `team:other` is refused.
    const wrong = await s.join("a", "team:other");
    assert.equal(code(wrong), "not_allowed");
    assert.match(message(wrong), /batolin seat rebind other a --line team/);
    assert.equal(s.held("team:other"), null);

    // Brand-new session `b` cannot take declared `team:dev`.
    const freshExplicit = await s.join("b", "team:dev");
    assert.equal(code(freshExplicit), "not_allowed");
    assert.match(message(freshExplicit), /batolin seat rebind dev b --line team/);
    s.store.setCurrentLine("team");
    const freshSingle = await s.from("b", "session.join", { name: "dev" });
    assert.equal(code(freshSingle), "taken");
    assert.match(message(freshSingle), /choose another name/);
    assert.equal(s.held("team:dev"), null);

    // Spoofed `session_hint` from outside session `a` (terminal pid 800, `byProcess === false`,
    // and session `b` pid 500) is strictly refused on both single-name and explicit join.
    const spoofTerminal = { pid: 800, session_hint: { host: "claude-code", session_id: "a" } };
    const spoofConn1 = await s.conn.open(spoofTerminal);
    const spoofSingle = await spoofConn1.request("session.join", { name: "shop" });
    assert.equal(code(spoofSingle), "not_allowed");
    const spoofConn2 = await s.conn.open(spoofTerminal);
    const spoofExplicit = await spoofConn2.request("session.join", { line: "team", name: "dev" });
    assert.equal(code(spoofExplicit), "not_allowed");
    const spoofFromB = await s.conn.open({
      pid: 500,
      session_hint: { host: "claude-code", session_id: "a" },
    });
    assert.equal(
      code(await spoofFromB.request("session.join", { line: "team", name: "dev" })),
      "not_allowed",
    );
    assert.equal(s.held("team:dev"), null);
  });

  it("refuses admin declared seats, busy/pending launches, displaced sessions, and --new-session abandoned sessions", async (t) => {
    // 1. Admin declared seat: never reclaimed by a session, and no `seat rebind` hint leaked.
    {
      const { s, policy } = await startedDeclaredRig(t);
      policy.hasAdmin = (line: string, seat: string) => line === "team" && seat === "dev";
      const adminSingle = await s.from("a", "session.join", { name: "shop" });
      assert.equal(code(adminSingle), "not_allowed");
      assert.doesNotMatch(message(adminSingle), /rebind/);
      const adminExplicit = await s.join("a", "team:dev");
      assert.equal(code(adminExplicit), "not_allowed");
      assert.doesNotMatch(message(adminExplicit), /rebind/);
      assert.equal(s.held("team:dev"), null);
    }

    // 2. Pending launch on the declared seat: refused as taken without a `seat rebind` hint.
    {
      const { s } = await startedDeclaredRig(t);
      s.store.identities.issueLaunchCredential("team", "dev", null);
      const pendingSingle = await s.from("a", "session.join", { name: "shop" });
      assert.equal(code(pendingSingle), "taken");
      assert.doesNotMatch(message(pendingSingle), /rebind/);
      const pendingExplicit = await s.join("a", "team:dev");
      assert.equal(code(pendingExplicit), "taken");
      assert.doesNotMatch(message(pendingExplicit), /rebind/);
      assert.equal(s.held("team:dev"), null);
    }

    // 3. Displaced by operator `seat rebind`: cannot reclaim even after the new session exits
    // and the old session reopens under a new process start time.
    {
      const { s } = await startedDeclaredRig(t);
      ok(await s.claim("a", 200, "dev"));
      ok(
        await s.from("terminal", "seat.rebind", { seat: "dev", session_id: "b" }, { line: "team" }),
      );
      const bSeq = s.store.identities.seat("team", "dev")?.instance?.seq as number;
      s.store.identities.endInstance(bSeq);
      s.state.start = LATER;
      // Session `b` exited; only `a` is listed again.
      await s.list({ ...s.sessions.a, name: "team:dev" });
      assert.equal(code(await s.join("a", "team:dev")), "not_allowed");
      assert.equal(s.held("team:dev"), null);
    }

    // 4. Abandoned by `--new-session` / `startAfresh` (`launcher_seats.resume_failed = 'a'`):
    // neither explicit join nor single-name join may resurrect it on `team:dev`.
    {
      const { s } = await startedDeclaredRig(t);
      s.store.launcher.updateSeat("team", "dev", { resumeFailed: "a" });
      assert.equal(code(await s.join("a", "team:dev")), "not_allowed");
      assert.equal(s.held("team:dev"), null);
      const fresh = ok(await s.from("a", "session.join", { name: "shop" })) as Frame;
      assert.deepEqual(
        [fresh["line"], fresh["seat"], fresh["kept"]],
        ["default", "shop", undefined],
      );
      assert.equal(s.held("team:dev"), null);
    }

    // 5. TOCTOU across `await this.live(initial)`: guardrails re-run synchronously after await.
    {
      const { s } = await startedDeclaredRig(t);
      const adapters = s.adapters as unknown as {
        hasDeparted: (session: unknown, line: string, seat: string) => boolean;
      };
      const origHasDeparted = adapters.hasDeparted.bind(adapters);
      let flipped = false;
      adapters.hasDeparted = (session, line, seat) => {
        const res = origHasDeparted(session, line, seat);
        if (!flipped && line === "team" && seat === "dev") {
          flipped = true;
          // Flip `resumeFailed` immediately after `isStartedDeclaredTarget` passes so the check
          // after `await this.live()` must catch it synchronously before `newInstance()`.
          s.store.launcher.updateSeat("team", "dev", { resumeFailed: "a" });
        }
        return res;
      };
      t.after(() => {
        adapters.hasDeparted = origHasDeparted;
      });
      const res = await s.join("a", "team:dev");
      assert.equal(code(res), "not_allowed");
      assert.doesNotMatch(message(res), /rebind/);
      assert.equal(s.held("team:dev"), null);
    }
  });

  it("preserves prior hostEnv, hostId, and host default_capabilities when adapter has not listed the reopened session yet", async (t) => {
    const { s } = await startedDeclaredRig(t);
    const prevSeq = s.store.identities.seat("team", "dev")?.instance?.seq as number;
    const prevEnv = { CLAUDE_CONFIG_DIR: "/acct-work" };
    s.store.identities.setHost(prevSeq, { hostEnv: prevEnv, hostId: "hid-prev" });
    // Open the connection while session `a` is process-verified, then drop `a` from the adapter's
    // current session list so `listedUnclaimed` is null when `session.join` runs.
    const c = await s.conn.open({ pid: 300 });
    await s.only(s.sessions.b);
    const r = ok(await c.request("session.join", { name: "shop" })) as Frame;
    assert.deepEqual(
      [r["joined"], r["line"], r["seat"], r["kept"], r["recorded"]],
      [true, "team", "dev", true, false],
    );
    const inst = s.store.identities.seat("team", "dev")?.instance;
    assert.ok(inst !== null && inst !== undefined);
    assert.deepEqual(inst.hostEnv, prevEnv);
    assert.equal(inst.hostId, "hid-prev");
    assert.deepEqual(inst.capabilities.push, claude(null).default_capabilities.push);
    assert.ok(inst.capabilities.push.length > 0);
    assert.deepEqual(s.records(), []);
  });

  it("refuses when config.json is invalid, the account is not taken in, or the cloud name is not held", async (t) => {
    // 1. Account not allowed (explicit default_account host): refused without `seat rebind` hint.
    {
      const { s } = await startedDeclaredRig(t);
      const adapters = s.adapters as unknown as {
        accountAllowed: (session: unknown) => boolean;
      };
      const orig = adapters.accountAllowed;
      adapters.accountAllowed = () => false;
      t.after(() => {
        adapters.accountAllowed = orig;
      });
      const single = await s.from("a", "session.join", { name: "shop" });
      assert.equal(code(single), "not_allowed");
      assert.doesNotMatch(message(single), /rebind/);
      const explicit = await s.join("a", "team:dev");
      assert.equal(code(explicit), "not_allowed");
      assert.doesNotMatch(message(explicit), /rebind/);
      assert.equal(s.held("team:dev"), null);
    }

    // 2. Invalid config.json at startup: session reclaim refused without `seat rebind` hint.
    {
      const r = await customConfigRig(t, { version: 1, extra: 1 });
      const res = await r.join({ line: "team", name: "dev" });
      assert.equal(code(res), "not_allowed");
      assert.match(message(res), /config\.json/);
      assert.doesNotMatch(message(res), /rebind/);
      assert.equal(r.held(), null);
    }

    // 3. Joined cloud line where this device does not hold the declared seat name: not_registered
    // without a misleading seat rebind hint.
    {
      const r = await customConfigRig(
        t,
        {
          version: 1,
          seats: [
            {
              line: "team",
              name: "dev",
              kind: "claude-code",
              run: "manual",
              start: { argv: ["claude"], cwd: "/srv" },
            },
          ],
        },
        { cloudJoined: true },
      );
      const single = await r.join({ name: "shop" });
      assert.equal(code(single), "not_registered");
      assert.doesNotMatch(message(single), /rebind/);
      const explicit = await r.join({ line: "team", name: "dev" });
      assert.equal(code(explicit), "not_registered");
      assert.doesNotMatch(message(explicit), /rebind/);
      assert.equal(r.held(), null);
    }
  });
});
