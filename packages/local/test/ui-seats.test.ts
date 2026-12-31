import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { validateConfig } from "../src/protocol/config.ts";
import { CliBackend, connectorFor } from "../src/ui/backend.ts";
import {
  handoffParams,
  queueDropParams,
  rebindParams,
  type SeatChoices,
  seatChoices,
} from "../src/ui/seats.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  until,
  writeFileSync,
} from "./helpers.ts";

assertNotRoot();

// A seat declared from the page, and taken away (4.13 "页面的接口", decision 0051): the page's
// backend against a real local process.

const start = { argv: ["claude"], cwd: "/srv/app", prompt: "p" };
const DEV = { line: "default", name: "dev", kind: "claude-code", run: "manual", start };

async function serve(t: TestContext, seats: unknown[] = [DEV]) {
  const sb = new Sandbox(t);
  const home = realpathSync(sb.home);
  mkdirSync(join(sb.home, "lines", "default"), { recursive: true, mode: 0o700 });
  const account = join(home, "work-account");
  mkdirSync(account);
  const file = join(sb.home, "config.json");
  const adapters = { "claude-code": { builtin: false, scan: [{ CLAUDE_CONFIG_DIR: account }] } };
  writeFileSync(file, JSON.stringify({ version: 1, adapters, seats }), { mode: 0o600 });
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
    mode: 0o600,
  });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const ctx = {
    env: { BATOLIN_HOME: sb.home, HOME: sb.home },
    stdin: Readable.from([]),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    signal: new AbortController().signal,
    json: true,
  } as unknown as CommandContext;
  const connect = connectorFor(ctx);
  const b = new CliBackend({ ctx, home: sb.home, connect });
  b.begin(await connect(null));
  t.after(() => b.stop());
  const ask = async (op: string, params: Record<string, unknown> = {}) =>
    (await b.request(op, params, null)) as Record<string, unknown>;
  const refused = async (op: string, params: Record<string, unknown>) =>
    ask(op, params).then(
      () => null,
      (e: { code?: string }) => e.code,
    );
  const written = () => (JSON.parse(readFileSync(file, "utf8")) as { seats?: unknown[] }).seats;
  const setup = () =>
    (local.store as Store)
      .events()
      .filter((e) => e.type === "setup")
      .map((e) => JSON.stringify(e));
  return { home, account, file, ask, refused, written, setup };
}

describe("a seat from the page (0051)", () => {
  // Fails if the page can declare what a session may not by leaving `limited` out or saying it is
  // false; can write without what a person looked at; or what is written is not what was shown.
  it("seat.add: a session's limits whatever it says, and only as it was shown", async (t) => {
    const s = await serve(t);
    const qa = { name: "qa", host: "claude-code", cwd: s.home, account: s.account };
    const seat = { ...qa, permission_mode: "manual" };
    for (const more of [
      { run: "always" },
      { argv: ["sh", "-c", "x"] },
      { env: { A: "b" } },
      { replace: true, name: "dev" },
      { permission_mode: "bypassPermissions" },
    ]) {
      for (const limited of [undefined, false]) {
        const params = { ...seat, check: true, ...more, limited };
        assert.equal(await s.refused("seat.add", params), "not_allowed", JSON.stringify(params));
      }
    }
    assert.equal(await s.refused("seat.add", { ...qa, check: true }), "bad_request", "no mode");
    assert.equal(await s.refused("seat.add", seat), "bad_request", "not looked at");
    const { declaration, sha256 } = await s.ask("seat.add", { ...seat, check: true });
    assert.deepEqual(s.written(), [DEV]);
    assert.deepEqual(s.setup(), [], "a look is no change");
    assert.equal(await s.refused("seat.add", { ...seat, prompt: "x", sha256 }), "file_changed");
    assert.deepEqual(s.written(), [DEV]);
    await until(() => s.setup().length === 2);
    assert.match(s.setup()[1] ?? "", /failed/);
    const done = await s.ask("seat.add", { ...seat, sha256 });
    assert.equal(done["changed"], true);
    assert.deepEqual(s.written(), [DEV, declaration]);
    await until(() => s.setup().length === 3);
    assert.match(s.setup()[2] ?? "", /seat add/);
  });

  // Fails if a declaration is taken out without the look, or the look does not say what goes.
  it("seat.remove: looked at first", async (t) => {
    const s = await serve(t);
    assert.equal(await s.refused("seat.remove", { name: "dev" }), "bad_request");
    const look = await s.ask("seat.remove", { name: "dev", check: true });
    assert.deepEqual([look["running"], look["queued"], look["stays"]], [null, 0, false]);
    assert.deepEqual(s.written(), [DEV]);
    await s.ask("seat.remove", { name: "dev", sha256: look["sha256"] });
    assert.equal(s.written(), undefined);
    await until(() => s.setup().length === 1);
    assert.match(s.setup()[0] ?? "", /seat rm/);
  });

  // Fails if the form is not offered the accounts taken in, whether batolin's commands are allowed
  // there, the modes a session may have, and the directories declared seats use.
  it("seat.choices: what is on this computer", async (t) => {
    const s = await serve(t);
    const allow = { permissions: { allow: ["Bash(batolin:*)"] } };
    writeFileSync(join(s.account, "settings.json"), JSON.stringify(allow));
    const got = (await s.ask("seat.choices")) as unknown as SeatChoices;
    const claude = got.hosts.find((h) => h.host === "claude-code");
    const work = claude?.accounts.find((a) => a.config_dir === s.account);
    assert.deepEqual([work?.allows_batolin, work?.profiles], [true, null]);
    assert.ok(claude?.permission_modes.includes("manual"));
    assert.deepEqual([claude?.mode_required, claude?.mode_default], [true, "manual"]);
    assert.deepEqual(got.directories, ["/srv/app"]);
  });
});

describe("seatChoices", () => {
  // Fails if dsh's profiles or the values its other seats use are not offered, batolin's own
  // profile first; if what is no profile is; or if a mode is asked for where the host has none that
  // asks.
  it("dsh: its profiles, and what other seats use", (t) => {
    const home = realpathSync(new Sandbox(t).home);
    for (const p of ["web", "batolin", ".git", "alpha"])
      mkdirSync(join(home, "profiles", p), { recursive: true });
    writeFileSync(join(home, "profiles", "notes.txt"), "");
    const dsh = (name: string, model: string) => ({
      ...{ ...DEV, name, kind: "dsh" },
      start: { ...start, argv: ["dsh"], options: { provider: "p", model } },
    });
    const seats = [dsh("a1", "m1"), dsh("a2", "m2"), dsh("a3", "m1"), DEV];
    const { config } = validateConfig(JSON.stringify({ version: 1, seats }));
    assert.ok(config !== null);
    const { hosts } = seatChoices(
      { configured_accounts: [{ host: "dsh", config_dir: home, account_label: "mine" }] },
      config,
    );
    assert.deepEqual(hosts, [
      {
        host: "dsh",
        accounts: [
          {
            config_dir: home,
            label: "mine",
            allows_batolin: null,
            profiles: ["batolin", "alpha", "web"],
          },
        ],
        permission_modes: ["read-only"],
        ...{ mode_required: false, mode_default: null },
        options: { provider: ["p"], model: ["m1", "m2"] },
      },
    ]);
  });

  // Fails if a host not taken in is offered, one whose command is to be written out, or one with a
  // single login is left without an account to choose; or more directories than the most.
  it("only what is taken in; one login; at most fifty directories", () => {
    assert.deepEqual(seatChoices({ configured_accounts: null }, null), {
      ...{ hosts: [], directories: [] },
    });
    const many = Array.from({ length: 60 }, (_, i) => ({
      ...{ ...DEV, name: `s${i}` },
      start: { ...start, cwd: `/srv/${i}` },
    }));
    const { config } = validateConfig(JSON.stringify({ version: 1, seats: many }));
    const got = seatChoices(
      {
        configured_accounts: [
          { host: "antigravity", config_dir: null },
          { host: "other", config_dir: "/x" },
        ],
      },
      config,
    );
    assert.deepEqual(
      got.hosts.map((h) => [h.host, h.accounts.length]),
      [["antigravity", 1]],
    );
    assert.equal(got.hosts[0]?.accounts[0]?.config_dir, null);
    assert.equal(got.directories.length, 50);
  });

  // Fails if Codex is missing from seatChoices, requires a mode that asks when it has none, omits
  // its declared session-safe start_options (such as `model`), leaks non-session-safe options
  // (such as `batolin_socket`), or offers a custom adapter whose start command has no default argv.
  it("codex and declared start_options: sandbox modes, no always-ask mode, and session-safe options only (#704)", () => {
    const codexSeat = {
      ...DEV,
      name: "cx1",
      kind: "codex",
      start: {
        ...start,
        argv: ["codex"],
        options: { model: "gpt-5-codex", batolin_socket: "allow" },
      },
    };
    const { config } = validateConfig(JSON.stringify({ version: 1, seats: [codexSeat] }));
    assert.ok(config !== null);
    const got = seatChoices(
      {
        configured_accounts: [
          { host: "codex", config_dir: "/home/a/.codex", account_label: "codex-main" },
          { host: "acp-custom", config_dir: null, account_label: "acp" },
        ],
        adapters: [
          {
            host: "codex",
            account_env: ["CODEX_HOME"],
            session_permission_modes: ["read-only"],
            start_options: ["model", "batolin_socket"],
          },
          {
            host: "acp-custom",
            account_env: [],
            session_permission_modes: ["read-only"],
            start_options: ["model", "internal_unsafe"],
          },
        ],
      },
      config,
    );
    assert.deepEqual(got.hosts, [
      {
        host: "codex",
        accounts: [
          {
            config_dir: "/home/a/.codex",
            label: "codex-main",
            allows_batolin: null,
            profiles: null,
          },
        ],
        permission_modes: ["read-only"],
        mode_required: false,
        mode_default: null,
        options: { model: ["gpt-5-codex"] },
      },
    ]);
  });
});

describe("doctor on the page (0054)", () => {
  // Fails if what the page shows of doctor is in the language of the terminal it was started in:
  // the page is English throughout, and would be half and half.
  it("in English, though the terminal's is Chinese", async (t) => {
    const s = await serve(t);
    const checks = (await s.ask("doctor")) as unknown as { message: string }[];
    assert.ok(checks.length > 0);
    assert.doesNotMatch(JSON.stringify(checks), /\p{Script=Han}/u);
  });
});

describe("a seat's session changed from the page (0057)", () => {
  const asked = { line: "default", seat: "dev", session_id: "s2", expect_instance: "1.3" };

  // Fails if the page can leave out what the person looked at, ask for more than that (a new seat, a
  // process), or take the page's limits off.
  it("four things, all of them, always with the limits", async (t) => {
    assert.deepEqual(rebindParams(asked), { ...asked, limited: true });
    assert.equal(rebindParams({ ...asked, expect_instance: null }).expect_instance, null);
    const { expect_instance: _, ...without } = asked;
    const more = [{ create: true }, { pid: 1 }, { limited: false }, { session_id: 3 }];
    for (const bad of [without, ...more.map((m) => ({ ...asked, ...m }))]) {
      assert.throws(() => rebindParams(bad), { code: "bad_request" }, JSON.stringify(bad));
    }
    const s = await serve(t);
    assert.equal(await s.refused("seat.rebind", { ...asked, create: true }), "bad_request");
    assert.equal(await s.refused("seat.rebind", asked), "instance_changed");
    assert.deepEqual(await s.ask("session.list"), { sessions: [], more: 0 });
    assert.deepEqual(await s.ask("seat.describe", { seat: "dev", title: "API" }), {
      title: "API",
      about: null,
    });
  });
});

describe("taking one waiting message out of a seat's queue from the page (#966)", () => {
  const idA = "01JF0000000000000000000001";
  const idB = "01JF0000000000000000000002";

  // Fails if the page can drop more than one message at a time, give a prefix or an empty list, pass
  // extra keys, or fail to drop one real waiting message through CliBackend.
  it("one full message id only, no batch or extra keys, forwarded to queue.drop", async (t) => {
    assert.deepEqual(queueDropParams({ seat: "dev", message_ids: [idA] }), {
      seat: "dev",
      message_ids: [idA],
    });
    for (const bad of [
      {},
      { seat: "dev" },
      { message_ids: [idA] },
      { seat: "", message_ids: [idA] },
      { seat: "Dev", message_ids: [idA] },
      { seat: "dev", message_ids: [] },
      { seat: "dev", message_ids: [idA, idB] },
      { seat: "dev", message_ids: ["01JF"] },
      { seat: "dev", message_ids: ["01jf0000000000000000000001"] },
      { seat: "dev", message_ids: idA },
      { seat: "dev", message_ids: [idA], all: true },
      { seat: "dev", message_ids: [idA], yes: true },
      { seat: "dev", message_ids: [idA], line: "default" },
    ] as Record<string, unknown>[]) {
      assert.throws(() => queueDropParams(bad), { code: "bad_request" }, JSON.stringify(bad));
    }

    const s = await serve(t);
    const p1 = (await s.ask("msg.publish", {
      subject: "seat.dev",
      body: "First queued task",
      deliver: "turn",
    })) as { id: string };
    const p2 = (await s.ask("msg.publish", {
      subject: "seat.dev",
      body: "Second queued task",
      deliver: "turn",
    })) as { id: string };

    // Even with two real waiting ULIDs, CliBackend refuses >1 message_ids from the page.
    assert.equal(
      await s.refused("queue.drop", { seat: "dev", message_ids: [p1.id, p2.id] }),
      "bad_request",
    );
    assert.equal(
      await s.refused("queue.drop", { seat: "dev", message_ids: [p1.id], all: true }),
      "bad_request",
    );

    const r1 = await s.ask("queue.drop", { seat: "dev", message_ids: [p1.id] });
    assert.deepEqual(r1, {
      dropped: [{ id: p1.id, sender: null, told: false }],
      kept: [],
    });

    const left = (await s.ask("queue.list", { seat: "dev" })) as unknown as {
      message: { id: string };
    }[];
    assert.deepEqual(
      left.map((x) => x.message.id),
      [p2.id],
    );

    // Asking again for the message already taken out returns `kept` (`stage: "gone"`).
    const rAgain = await s.ask("queue.drop", { seat: "dev", message_ids: [p1.id] });
    assert.deepEqual(rAgain, {
      dropped: [],
      kept: [{ id: p1.id, stage: "gone" }],
    });
  });
});

describe("seat handoff from the page (seat.brief / seat.handoff)", () => {
  const rebindAsked = {
    line: "default",
    seat: "dev",
    mode: "rebind" as const,
    session_id: "s2",
    expect_instance: "1.3",
  };
  const freshAsked = {
    line: "default",
    seat: "dev",
    mode: "fresh_start" as const,
    expect_instance: null,
  };

  it("allowlists params strictly, forces limited: true, and forwards seat.brief / seat.handoff", async (t) => {
    assert.deepEqual(handoffParams(rebindAsked), { ...rebindAsked, limited: true });
    assert.deepEqual(handoffParams({ ...rebindAsked, send_brief: false }), {
      ...rebindAsked,
      send_brief: false,
      limited: true,
    });
    assert.deepEqual(handoffParams({ ...freshAsked, brief: "Carry over open PR review" }), {
      ...freshAsked,
      brief: "Carry over open PR review",
      limited: true,
    });

    const badCases: Record<string, unknown>[] = [
      { ...rebindAsked, limited: false },
      { ...rebindAsked, create: true },
      { ...rebindAsked, pid: 1 },
      { line: "default", seat: "dev", mode: "rebind", session_id: "s2" },
      { line: "default", seat: "dev", mode: "rebind", expect_instance: null },
      { ...freshAsked, session_id: "s2" },
      { ...freshAsked, mode: "invalid" },
      { ...freshAsked, send_brief: false, brief: "contradiction" },
      { ...freshAsked, brief: "   " },
      { ...freshAsked, brief: "a".repeat(8193) },
    ];
    for (const bad of badCases) {
      assert.throws(() => handoffParams(bad), { code: "bad_request" }, JSON.stringify(bad));
    }

    const s = await serve(t);
    const brief = (await s.ask("seat.brief", { seat: "dev" })) as Record<string, unknown>;
    assert.equal(brief["seat"], "dev");
    assert.equal(brief["expect_instance"], null);
    assert.equal(typeof brief["brief"], "string");
    assert.equal(
      await s.refused("seat.handoff", { ...rebindAsked, limited: false }),
      "bad_request",
    );
    assert.equal(await s.refused("seat.handoff", rebindAsked), "instance_changed");
  });
});
