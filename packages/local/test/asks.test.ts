// Whether a seat's session asks a person before it runs commands (4.14 `asks`, `mode`; decision
// 0065): by what is known of its mode, for this computer's person alone.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { declaration as antigravity } from "../src/adapters/antigravity/declaration.ts";
import { declaration as claude } from "../src/adapters/claude-code/declaration.ts";
import { declaration as codex } from "../src/adapters/codex/declaration.ts";
import { declaration as dsh } from "../src/adapters/dsh/declaration.ts";
import { declaration as opencode } from "../src/adapters/opencode/declaration.ts";
import { seatChecks } from "../src/cli/commands/doctor.ts";
import { row } from "../src/cli/commands/status.ts";
import { certificateFingerprint, writeCloudFile } from "../src/cloud/cloud-file.ts";
import { newRegistrationDir } from "../src/cloud/registrations.ts";
import { StatusReporter } from "../src/cloud/status-link.ts";
import { deviceKey } from "../src/device-key.ts";
import { asksOf } from "../src/local/asks.ts";
import { openedToOf } from "../src/local/opened-to.ts";
import { localParts } from "../src/local/process.ts";
import { argvAsks } from "../src/local/seat-defaults.ts";
import { SESSIONS_KEPT, SessionModes } from "../src/local/session-modes.ts";
import type { SeatStatus } from "../src/local/status.ts";
import type { Store } from "../src/local/store/store.ts";
import { ADMISSION_MS, writeInvite } from "../src/protocol/admission.ts";
import { type AdapterDeclaration, parseAdapter } from "../src/protocol/hello.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  STAND_IN_PID,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

assertNotRoot();

const CLAUDE = claude(null) as AdapterDeclaration;
const ASKS = { never: ["bypassPermissions"], host_decides: ["auto"] };
const start = (permission_mode: string | null, argv = ["claude"], kind = "claude-code") => ({
  ...{ kind, argv, permission_mode },
});
const live = { reported: null as string | null, skips: false, launched: true };

describe("by what is known of it", () => {
  // Fails if what a seat was declared with is believed over what its host tells of it now; if a
  // session a person opened is taken to be as declared; or if what is not known is said to ask.
  it("what the host last told first, then how batolin started it", () => {
    const of = (o: Omit<Parameters<typeof asksOf>[0], "declaration">) => {
      const { asks, mode } = asksOf({ declaration: CLAUDE, ...o });
      return [asks, mode];
    };
    const manual = start("manual");
    const never = ["never", "bypassPermissions"];
    assert.deepEqual(CLAUDE.asks, ASKS);
    assert.deepEqual(of({ start: manual, live }), ["reported", "manual"]);
    const now = { ...live, reported: "bypassPermissions" };
    assert.deepEqual(of({ start: manual, live: now }), never);
    const back = { ...live, reported: "default", skips: true };
    assert.deepEqual(of({ start: start("bypassPermissions"), live: back }), [
      "reported",
      "default",
    ]);
    assert.deepEqual(of({ start: manual, live: { ...live, skips: true } }), ["never", null]);
    const opened = { ...live, launched: false };
    assert.deepEqual(of({ start: start("bypassPermissions"), live: opened }), [null, null]);
    assert.deepEqual(of({ start: null, live: null }), [null, null]);
    assert.deepEqual(of({ start: start("bypassPermissions"), live: null }), never);
    assert.deepEqual(of({ start: start("auto"), live: null }), ["host_decides", "auto"]);
    assert.deepEqual(of({ start: start(null), live: null }), [null, null], "by the settings");
  });

  // Fails if a mode on the command line is passed over, or commands allowed there are taken for the
  // usual asking, also beside a mode that asks; or if batolin's own rule counts as such.
  it("modes and rules on the command line", () => {
    const of = (...more: string[]) => argvAsks("claude-code", ["claude", ...more]);
    const all = { mode: "bypassPermissions", allows: false };
    assert.deepEqual(of("--dangerously-skip-permissions"), all);
    assert.deepEqual(of("--permission-mode", "bypassPermissions"), all);
    assert.deepEqual(of("--permission-mode=auto"), { mode: "auto", allows: false });
    const own = ["--allowedTools", "Bash(batolin:*)"];
    for (const [allows, ...given] of [
      ...[[true, "--allowedTools", "Bash"] as const, [true, "--allowed-tools", "Bash"] as const],
      ...[[true, "--allowedTools=Bash"] as const, [true, ...own, "Bash"] as const],
      ...[[true, ...own, "--allowedTools", "Bash"] as const, [false, ...own] as const],
      ...[[false, ...own, "--model", "haiku"] as const, [false] as const],
    ])
      assert.deepEqual(of(...given), { mode: null, allows }, given.join(" "));
    const none = { mode: null, allows: false };
    assert.deepEqual(
      argvAsks("codex", ["codex", "--permission-mode", "x"]),
      none,
      "not its option",
    );

    const more = ["claude", "--permission-mode", "manual", "--allowedTools", "Bash"];
    const asks = (mode: string | null, argv: string[], l: typeof live | null = null) =>
      asksOf({ declaration: CLAUDE, start: start(mode, argv), live: l });
    assert.deepEqual(asks(null, more), { asks: null, mode: "manual" });
    assert.deepEqual(asks("manual", ["claude", "--allowedTools", "Bash"]).asks, null);
    assert.deepEqual(asks("auto", more).asks, "host_decides", "said all the same");
    const both = asks("manual", ["claude", "--dangerously-skip-permissions"]);
    assert.equal(both.asks, "never", "which of the two holds is not known");
    const said = { ...live, reported: "default" };
    assert.equal(asks(null, more, said).asks, null, "started so, whatever it reports");
    assert.equal(asks(null, more, { ...said, launched: false }).asks, "reported", "not started so");
  });

  // Fails if a host's mode without limits is missed, its default is not used where a seat writes
  // none, or a host that tells of no modes is taken to ask.
  it("each host's", () => {
    const of = (d: unknown, kind: string, mode: string | null) =>
      asksOf({
        ...{ declaration: d as AdapterDeclaration, start: start(mode, [kind], kind) },
        live: { ...live, launched: false },
      }).asks;
    for (const [d, kind, all] of [
      [codex(), "codex", "danger-full-access"],
      [dsh(), "dsh", "danger-full-access"],
      [opencode(), "opencode", "full"],
    ] as const) {
      assert.equal(of(d, kind, all), "never", kind);
      assert.equal(of(d, kind, null), "reported", kind);
    }
    assert.equal(of(antigravity(), "antigravity", null), null);
    const { asks: _a, ...silent } = codex();
    assert.equal(
      of(silent, "codex", "danger-full-access"),
      null,
      "of an adapter that tells of none",
    );
  });
});

// Fails if an adapter can say of a mode that is none, or of one both ways.
it("the declaration: modes it has, each one way", () => {
  const asks = (never: string[], host_decides: string[]) => () =>
    parseAdapter({ ...CLAUDE, asks: { never, host_decides } });
  assert.deepEqual(asks(["bypassPermissions"], [])().asks?.never, ["bypassPermissions"]);
  assert.throws(asks(["yolo"], []), /adapter\.asks\.never has "yolo"/);
  assert.throws(asks(["auto"], ["auto"]), /in never and in host_decides/);
  const { asks: _a, ...without } = CLAUDE;
  assert.equal("asks" in parseAdapter(without), false);
});

async function rig(t: TestContext, seated = true, skip = CLAUDE.skip_permission_modes) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "default"), { recursive: true, mode: 0o700 });
  const seat = {
    ...{ line: "default", name: "dev", kind: "claude-code", run: "manual" },
    start: { argv: ["claude"], cwd: sb.home, permission_mode: "manual" },
  };
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats: [seat] }), {
    mode: 0o600,
  });
  const connect = async (fields: Record<string, unknown> = {}) => {
    const c = await sb.raw();
    t.after(() => c.close());
    await c.hello(fields);
    return c;
  };
  let seq = Date.now();
  const begin = async () => {
    const local = inProcessWithStore(t, sb, (store) => ({
      ...localParts(sb.paths, store, () => {}),
      // No page in the browser of whoever runs this.
      joining: { open: async () => () => {} },
    }));
    await local.start(identity(sb.home));
    const a = await connect({
      client: { kind: "adapter", version: "1" },
      adapter: testDeclaration("claude-code", {
        ...{ permission_modes: CLAUDE.permission_modes, asks: ASKS },
        skip_permission_modes: skip,
      }),
    });
    ok(await a.request("adapter.attach"));
    const it = { session_id: "one", pid: STAND_IN_PID, host_env: { CLAUDE_CONFIG_DIR: "" } };
    const listed = { ...it, name: "default:dev", status: "idle", state: null };
    ok(await a.request("adapter.sessions", { listed: [it.host_env], sessions: [listed] }));
    return { local, a, it };
  };
  const s = { ...(await begin()) };
  const claim = async () =>
    ok(
      await s.a.request("adapter.claim", {
        ...{ ...s.it, line: "default", seat: "dev" },
        capabilities: { push: ["now"], confirms: false },
      }),
    );
  if (seated) await claim();
  const hint = { host: "claude-code", session_id: "one" };
  const says = async (permission_mode: string) => {
    const h = await connect({ client: { kind: "hook", version: "1" }, session_hint: hint });
    const r = await h.request("seat.report", {
      ...{ seq: ++seq, observed: { turn: "start", permission_mode } },
    });
    h.close();
    if (seated) ok(r);
    return r;
  };
  /** The session as its adapter lists it from now on; null: not at all. */
  const list = async (pid: number | null) => {
    const { host_env, session_id } = s.it;
    const it = { session_id, pid, host_env, name: "notes", status: "idle", state: null };
    ok(
      await s.a.request("adapter.sessions", {
        listed: [host_env],
        sessions: pid === null ? [] : [it],
      }),
    );
  };
  const status = async (as: Record<string, unknown> = {}) => {
    const c = await connect(as);
    const r = ok(await c.request("status.get", { seat: "dev" }));
    c.close();
    return r;
  };
  const restart = async () => {
    await s.local.stop();
    Object.assign(s, await begin());
  };
  return { s, sb, connect, says, status, restart, hint, claim, list };
}

/** The object of the seat in what status.get gives, whole. */
const found = (r: unknown): Record<string, unknown> => {
  const all: Record<string, unknown>[] = [];
  JSON.stringify(r, (_k, v) => {
    if (typeof v === "object" && v !== null && v.seat === "dev" && "since" in v) all.push(v);
    return v;
  });
  assert.equal(all.length, 1);
  return all[0] as Record<string, unknown>;
};

// Fails if a session a person opened is told of by its declaration, if a mode changed in it is not
// followed, or if batolin starting again goes back to the declared one.
it("as its session last said, over a restart too", async (t) => {
  const { says, status, restart } = await rig(t);
  const now = async () => {
    const o = found(await status());
    return [o["asks"], o["mode"]];
  };
  assert.deepEqual(await now(), [null, null], "it has said nothing yet");
  await says("auto");
  assert.deepEqual(await now(), ["host_decides", "auto"]);
  await says("default");
  assert.deepEqual(await now(), ["reported", "default"]);
  await says("bypassPermissions");
  assert.deepEqual(await now(), ["never", "bypassPermissions"]);
  await restart();
  assert.deepEqual(await now(), ["never", "bypassPermissions"]);
});

// Fails if a session, the seat's own or one that is none, learns which seats do not ask; or if what
// goes to the hub has it, where whoever keeps the hub could read it.
it("for this computer's person alone: no session, and nothing sent to a hub", async (t) => {
  const { s, says, status, hint } = await rig(t);
  await says("bypassPermissions");
  assert.equal(found(await status())["asks"], "never");
  assert.equal(found(await status())["push_off"], "skips_confirmation");
  const unclaimed = { session_hint: { host: "claude-code", session_id: "another" } };
  for (const as of [{ session_hint: hint }, unclaimed]) {
    const o = found(await status(as));
    const has = ["asks", "mode", "push_off", "opened_to"].filter((k) => k in o);
    assert.deepEqual(has, [], JSON.stringify(as));
  }
  const reported = await s.local.status?.reportedSeat("default", "dev");
  assert.ok(reported);
  const sent = new StatusReporter({
    ...{ lines: { of: () => null } as never, deviceId: () => null, log: () => {} },
    send: async () => ({ ok: true, result: {} }),
  }).report(reported as SeatStatus);
  for (const o of [reported, sent])
    assert.doesNotMatch(JSON.stringify(o), /asks|bypass|push_off|skips|opened_to/);
});

// Fails if somebody it is open to is missed or named by the identifier where a name is known; if the
// owner is, on a collaborator's computer; or if what cannot be told is said to be nobody.
it("whom it is open to", async (t) => {
  const sb = new Sandbox(t);
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const lines = local.store?.cloudLines;
  assert.ok(lines);
  lines.claim("https://hub.example.com", "A".repeat(43));
  lines.setJoined(["ops"]);
  const seat = (name: string, user: string) => ({
    ...{ kind: "seat" as const, name, device: null, holder: 1, user },
  });
  const [BOSS, ANN, BOB] = ["lan:boss", "lan:ann", "lan:bob"] as const;
  const open = [
    { from: { user: ANN, match: [{ prefix: "ann-" }] }, to: { match: ["dev"] }, deliver: "turn" },
    { from: { user: BOB, match: ["bob-qa"] }, to: { match: ["dev"] } },
    { from: { match: ["dev"] }, to: { user: ANN, match: ["ann-fe"] } },
  ];
  const put = (view: "owner" | "collaborator") =>
    lines.put({
      ...{ line: "ops", version: 1, retention_days: 14, rulesProblem: null, subscriptions: [] },
      rulesText: JSON.stringify({ version: 3, open }),
      names: [seat("dev", BOSS), seat("qa", BOSS), seat("ann-fe", ANN)],
      ...{ view, owner: BOSS },
      collaborators: [
        { user: ANN, name: "Ann", prefix: "ann-" },
        { user: BOB, name: "Bob", prefix: "bob-" },
      ],
    });
  const of = (name: string) => {
    const its = local.rules?.rules("ops");
    assert.ok(its);
    return openedToOf(lines.get("ops"), its, name);
  };
  lines.setSelfUser(BOSS);
  put("owner");
  assert.deepEqual(of("dev"), [
    { user: ANN, name: "Ann", deliver: "turn" },
    { user: BOB, name: "Bob", deliver: "passive" },
  ]);
  assert.deepEqual(of("qa"), []);
  assert.equal(of("nobody-knows"), null, "not known whose");
  lines.setSelfUser(ANN);
  // Joined up: the local process itself finds one that does not ask, open to them, and tells.
  local.declarations.record(CLAUDE);
  const seats = [
    {
      ...{ line: "ops", name: "dev", kind: "claude-code", run: "manual" },
      start: { argv: ["claude"], cwd: sb.home, permission_mode: "bypassPermissions" },
    },
  ];
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats }), {
    mode: 0o600,
  });
  await until(() => local.status?.seatNames("ops").includes("dev") === true);
  Object.assign(local, { cloud: { deviceId: () => "d1", stop: () => {} } });
  local.unasked?.check();
  assert.deepEqual(
    local.store?.cloudNotices.all("d1").map((n) => n.unasked),
    [
      {
        ...{ line: "ops", seat: "dev" },
        users: [
          { user: ANN, name: "Ann" },
          { user: BOB, name: "Bob" },
        ],
      },
    ],
  );
  put("collaborator");
  assert.deepEqual(of("ann-fe"), [{ user: BOSS, name: "boss", deliver: "passive" }]);
  const its = { rules: null, parties: { collaborators: [] } };
  assert.equal(openedToOf(lines.get("ops"), its, "dev"), null, "no rules now");
  assert.deepEqual(openedToOf(null, its, "dev"), [], "a line of this computer's alone");
});

// Fails if status or doctor passes over a seat that is open to somebody and does not ask; or marks
// one that is open to nobody, that its host decides for, or of which nothing is known.
it("marked in status, and doctor says it, only where both hold", () => {
  const ann = [{ user: "lan:ann", name: "Ann", deliver: "turn" }];
  const bob = { user: "lan:bob", name: "Bob", deliver: "passive" };
  const of = (asks: string | null, opened_to: object[] | null) => ({
    ...{ line: "team", seat: "dev", state: "idle", since: null, instance: null, host: null },
    ...{ asks, opened_to },
  });
  const all = of("never", [...ann, bob]);
  assert.match(row(all as never, "en").join(), /open to others, and runs commands without asking/);
  assert.match(row(all as never, "zh").join(), /放开给了别人，而且不问你就执行/);
  const [found, ...more] = seatChecks("en", [all as never]);
  assert.deepEqual([found?.level, found?.code, more], ["warning", "open_unasked", []]);
  assert.match(found?.message ?? "", /^dev runs .* open to Ann, Bob: .*explain dev --line team /);
  for (const o of [
    ...[of("never", []), of("never", null), of("host_decides", ann)],
    ...[of("reported", ann), of(null, ann)],
  ]) {
    assert.doesNotMatch(row(o as never, "en").join(), /without asking/, String(o.asks));
    assert.deepEqual(seatChecks("en", [o as never]), [], String(o.asks));
  }
});

// Fails if what a session said before it was a seat is not known when it is to become one; if it is
// believed of another process of the same conversation, or once that is closed; if the session is
// no longer refused, as an older hook expects; or if a text gets in where a mode is a word.
it("a session that is no seat: as it last said, while its process runs", async (t) => {
  const { s, says, status, claim, list } = await rig(t, false);
  const asks = () => s.local.asksOfSession("claude-code", "one");
  await list(STAND_IN_PID);
  assert.equal(asks(), null, "it has said nothing");
  assert.equal(code(await says("default")), "not_allowed");
  assert.equal(asks(), "reported");
  await says("bypassPermissions");
  assert.equal(asks(), "never");
  await says("a mode\nof two lines");
  assert.equal(asks(), "never");
  await list(null);
  assert.equal(asks(), null, "closed");
  await list(STAND_IN_PID + 1);
  assert.equal(asks(), null, "opened again");
  await says("bypassPermissions");
  s.it.pid = STAND_IN_PID + 1;
  await claim();
  const o = found(await status());
  assert.deepEqual([o["asks"], o["mode"]], ["never", "bypassPermissions"], "at once, as a seat");
});

// Fails if sessions that come and go are kept for ever, or one that still speaks is what goes.
it("no more sessions kept than there may be", () => {
  const m = new SessionModes({ listed: () => ({ pid: 1 }) });
  const of = (n: number) => ({ host: "h", sessionId: `s${n}`, hostPid: 1, hostStart: null });
  for (let n = 0; n < SESSIONS_KEPT; n++) m.note(of(n), "auto");
  m.note(of(0), "plan");
  m.note(of(SESSIONS_KEPT), "auto");
  assert.deepEqual([m.of("h", "s0"), m.of("h", "s1"), m.of("h", "s2")], ["plan", null, "auto"]);
});

/** What the page would open with, of the session that asked: as the person's own terminal has it. */
const INVITE = (() => {
  const open = { match: ["lin-desk"], to: "mick-desk", wake: true };
  return writeInvite({
    ...{ id: Buffer.alloc(16, 4).toString("base64url"), origin: "https://192.168.1.5:7443" },
    ...{ fingerprint: Buffer.alloc(32, 3).toString("base64url"), from: "lin", name: "mick" },
    ...{ line: "team", prefix: "mick-", open, expires: Date.now() + 3_600_000 },
  });
})();

// Fails if a session that is a seat already is shown as not known, by its own word or by batolin
// having found that what is pushed to it waits for a person; or if that holds after its host has
// told of a mode that asks since (#1218).
it("the page of an invitation: a session that is a seat already", async (t) => {
  const { s, connect, says, restart, hint } = await rig(t);
  const asks = async () => {
    const session = await connect({ client: { kind: "cli", version: "1" }, session_hint: hint });
    ok(await session.request("join.ask", { invite: INVITE }));
    const seen = ok(await (await connect()).request("join.answer", { invite: INVITE }));
    return (seen["session"] as { asks: unknown }).asks;
  };
  await says("default");
  assert.equal(await asks(), null);
  const { identities } = s.local.store as Store;
  const seq = identities.seat("default", "dev")?.instance?.seq as number;
  identities.setSkipsConfirmation(seq, "skip_permission_hook");
  await restart();
  assert.equal(await asks(), false, "it was found to wait");
  await says("default");
  // What asked once is shown as it was then, while that process runs.
  await restart();
  assert.equal(await asks(), null, "set to ask since");
});

// Of a host where nothing pushed waits for a person: by the mode alone.
it("the page of an invitation: a seat that says it does not ask", async (t) => {
  const { connect, says, hint } = await rig(t, true, []);
  await says("bypassPermissions");
  const session = await connect({ client: { kind: "cli", version: "1" }, session_hint: hint });
  ok(await session.request("join.ask", { invite: INVITE }));
  const seen = ok(await (await connect()).request("join.answer", { invite: INVITE }));
  assert.equal((seen["session"] as { asks: unknown }).asks, false);
});

// Fails if a session that does not ask is offered on the page as one of which that is not known; if
// one that stopped asking since its person chose it is seated all the same, or one that they were
// told of is not; or if one of which nothing is known is refused for that (5.11, 0063).
it("a session chosen to join with an invitation: looked at as it asks, and before it is seated", async (t) => {
  const { s, connect, says, list, restart, hint, sb } = await rig(t, false);
  const certificate = Buffer.from("a certificate");
  const fingerprint = certificateFingerprint(certificate);
  const expires = Date.now() + 3_600_000;
  const invite = writeInvite({
    ...{ id: Buffer.alloc(16, 1).toString("base64url"), origin: "https://192.168.1.5:7443" },
    ...{ fingerprint, from: "lin", name: "mick" },
    ...{ line: "team", prefix: "mick-", expires },
    open: { match: ["lin-desk"], to: "mick-desk", wake: true },
  });
  /** As the page has it: false, it does not ask; null, not known. That it asks is never supposed. */
  const shown = async (mode: string | null) => {
    await restart();
    await list(STAND_IN_PID);
    if (mode !== null) await says(mode);
    const session = await connect({ client: { kind: "cli", version: "1" }, session_hint: hint });
    ok(await session.request("join.ask", { invite }));
    const seen = ok(await (await connect()).request("join.answer", { invite }));
    return (seen["session"] as { asks: unknown }).asks;
  };
  assert.equal(await shown("bypassPermissions"), false);
  assert.equal(await shown("default"), null);
  assert.equal(await shown(null), null);

  const file = join(sb.home, "join-ask.json");
  const device = deviceKey(newRegistrationDir(sb.home)).thumbprint;
  /** The person said yes to that session and the hub let them in, and batolin starts. */
  const keep = async (over: object) => {
    (s.local.store as Store).cloudLines.setJoined([]);
    await s.local.stop();
    const kept = {
      ...{ version: 1, invite, state: "admitted", seat: true, session: "claude-code one" },
      ...{ asked: Date.now(), until: expires, ended: Date.now() },
      ...{ checkCode: "7KQ2M-X4T9P", deviceName: "laptop", device: "d", code: "c" },
      ...{ networkId: Buffer.alloc(16, 2).toString("base64url"), interval: 5 },
      ...{ pin: { fingerprint, certificate: certificate.toString("base64url") }, ...over },
    };
    writeFileSync(file, JSON.stringify(kept), { mode: 0o600 });
    // Registered there; the hub is out of reach.
    writeCloudFile(sb.home, {
      ...{ origin: "https://127.0.0.1:1", device_id: device, mode: "lan" },
      ...{ certificate: kept.pin.certificate, fingerprint, epoch: 1 },
      ...{ device_name: "laptop", network_id: kept.networkId },
    });
    await restart();
  };
  const letIn = async (over: object, mode: string | null, asks = false) => {
    await keep(over);
    const did: string[] = [];
    s.local.callers.seatChosen = async (line, seat, { sessionId }) => {
      did.push(`${sessionId} is ${line}:${seat}`);
      return { already: false, name: null };
    };
    await list(STAND_IN_PID);
    if (mode !== null) await says(mode);
    if (asks) {
      const session = await connect({ client: { kind: "cli", version: "1" }, session_hint: hint });
      assert.equal(ok(await session.request("join.ask", { invite }))["place"], "coming");
    }
    const store = s.local.store as Store;
    store.cloudLines.setJoined(["team"]);
    store.cloudLines.put({
      ...{ line: "team", version: 1, retention_days: 14, rulesProblem: null },
      ...{ rulesText: JSON.stringify({ version: 1 }), names: [], subscriptions: [] },
    });
    const desk = () =>
      (JSON.parse(readFileSync(file, "utf8")) as { desk?: { how: string } }).desk?.how;
    await until(() => desk() !== undefined, 20_000);
    return [desk(), did];
  };
  const seated = ["one is team:mick-desk"];
  assert.deepEqual(await letIn({}, "bypassPermissions"), ["skips", []]);
  assert.deepEqual(await letIn({ sure: true }, "bypassPermissions"), ["seated", seated]);
  assert.deepEqual(await letIn({}, "default"), ["seated", seated]);
  assert.deepEqual(await letIn({}, null), ["seated", seated], "it has said nothing");
  // Told that the line is not here yet, it is not taken to know the rest: seated once it is (#1219).
  assert.deepEqual(await letIn({}, null, true), ["seated", seated]);

  // Stopped as the day ended without it: told as batolin starts again, once.
  const ended = Date.now() - ADMISSION_MS;
  const store = () => s.local.store as Store;
  const told = () =>
    store()
      .cloudNotices.all(device)
      .map((n) => n.event);
  const before = told().filter((e) => e === "join_not_seated").length;
  await keep({ ended });
  await until(() => !existsSync(file));
  await restart();
  assert.equal(told().filter((e) => e === "join_not_seated").length, before + 1);
});
