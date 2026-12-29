// Whether a seat's session asks a person before it runs commands (4.14 `asks`, `mode`; decision
// 0065): by what is known of its mode, for this computer's person alone.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { declaration as antigravity } from "../src/adapters/antigravity/declaration.ts";
import { declaration as claude } from "../src/adapters/claude-code/declaration.ts";
import { declaration as codex } from "../src/adapters/codex/declaration.ts";
import { declaration as dsh } from "../src/adapters/dsh/declaration.ts";
import { declaration as opencode } from "../src/adapters/opencode/declaration.ts";
import { StatusReporter } from "../src/cloud/status-link.ts";
import { asksOf } from "../src/local/asks.ts";
import { localParts } from "../src/local/process.ts";
import { argvMode, defaultArgv } from "../src/local/seat-defaults.ts";
import type { SeatStatus } from "../src/local/status.ts";
import { type AdapterDeclaration, parseAdapter } from "../src/protocol/hello.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  STAND_IN_PID,
  testDeclaration,
  writeFileSync,
} from "./helpers.ts";
import { ok } from "./world.ts";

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
  // usual asking; or if batolin's own way of starting a seat is not known for what it is.
  it("modes and rules on the command line", () => {
    const of = (...more: string[]) => argvMode("claude-code", ["claude", ...more]);
    const all = { mode: "bypassPermissions" };
    assert.deepEqual(of("--dangerously-skip-permissions"), all);
    assert.deepEqual(of("--permission-mode", "bypassPermissions"), all);
    assert.deepEqual(of("--permission-mode=auto"), { mode: "auto" });
    for (const o of ["--allowedTools", "--allowed-tools"]) assert.equal(of(o, "Bash"), "unknown");
    assert.equal(of("--allowedTools=Bash"), "unknown");
    assert.equal(argvMode("claude-code", defaultArgv("claude-code") ?? []), null);
    assert.equal(of("--allowedTools", "Bash(batolin:*)", "Bash"), "unknown", "and more");
    const own = ["--allowedTools", "Bash(batolin:*)"];
    assert.equal(of(...own, "--model", "haiku"), null);
    assert.equal(of(...own, "--allowedTools", "Bash"), "unknown");
    assert.equal(argvMode("codex", ["codex", "--permission-mode", "x"]), null, "not its option");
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

async function rig(t: TestContext) {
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
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const a = await connect({
      client: { kind: "adapter", version: "1" },
      adapter: testDeclaration("claude-code", {
        ...{ permission_modes: CLAUDE.permission_modes, asks: ASKS },
        skip_permission_modes: CLAUDE.skip_permission_modes,
      }),
    });
    ok(await a.request("adapter.attach"));
    const it = { session_id: "one", pid: STAND_IN_PID, host_env: { CLAUDE_CONFIG_DIR: "" } };
    const listed = { ...it, name: "default:dev", status: "idle", state: null };
    ok(await a.request("adapter.sessions", { listed: [it.host_env], sessions: [listed] }));
    return { local, a, it };
  };
  const s = { ...(await begin()) };
  const claimed = await s.a.request("adapter.claim", {
    ...{ ...s.it, line: "default", seat: "dev" },
    capabilities: { push: ["now"], confirms: false },
  });
  ok(claimed);
  const hint = { host: "claude-code", session_id: "one" };
  const says = async (permission_mode: string) => {
    const h = await connect({ client: { kind: "hook", version: "1" }, session_hint: hint });
    ok(
      await h.request("seat.report", { seq: ++seq, observed: { turn: "start", permission_mode } }),
    );
    h.close();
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
  return { s, says, status, restart, hint };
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
  const unclaimed = { session_hint: { host: "claude-code", session_id: "another" } };
  for (const as of [{ session_hint: hint }, unclaimed]) {
    const o = found(await status(as));
    assert.deepEqual(["asks" in o, "mode" in o], [false, false], JSON.stringify(as));
  }
  const reported = await s.local.status?.reportedSeat("default", "dev");
  assert.ok(reported);
  const sent = new StatusReporter({
    ...{ lines: { of: () => null } as never, deviceId: () => null, log: () => {} },
    send: async () => ({ ok: true, result: {} }),
  }).report(reported as SeatStatus);
  for (const o of [reported, sent]) assert.doesNotMatch(JSON.stringify(o), /asks|bypass/);
});
