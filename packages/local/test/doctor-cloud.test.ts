import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { applyPlugin, planPluginInstall } from "../src/cli/antigravity-plugin.ts";
import type { CommandContext } from "../src/cli/command.ts";
import { EXIT } from "../src/cli/command.ts";
import { cloudChecks, doctor } from "../src/cli/commands/doctor.ts";
import { main } from "../src/cli/main.ts";
import { type Client, RequestError } from "../src/client.ts";
import { dataDirId } from "../src/data-id.ts";
import { hookEntryPath } from "../src/hook-entry.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { memoryAdoption, RulesStore } from "../src/local/rules-store.ts";
import type { CachedLine } from "../src/local/store/cloud-lines.ts";
import { VERSION } from "../src/version.ts";
import { identity, inProcessWithStore, removeTree, Sandbox, writeFileSync } from "./helpers.ts";

// batolin doctor's cloud checks (4.13 as !218, !220 give them): local.status's cloud and its
// levels, the rules files of lines on the cloud that differ from the cloud's (rules.check), and
// declared seats not registered, with their last_error.

const ORIGIN = "https://cloud.example.test";
const status = (state: string, extra: Record<string, unknown> = {}) => ({
  state,
  origin: ORIGIN,
  device_id: "A".repeat(43),
  problem: null,
  skew_ms: null,
  ...extra,
});

describe("cloudChecks", () => {
  // Fails if leaving.json being unreadable (0035: no line newly taken part in meanwhile) is not
  // an error naming the file and why, or one is given when it is readable.
  it("leaving.json unreadable: an error", () => {
    const found = cloudChecks(
      "en",
      status("connected", {
        leaving_problem: "leaving.json cannot be read: not read: EACCES",
      }) as never,
    ).map((c) => [c.level, c.code, c.message]);
    assert.equal(found.length, 1);
    assert.deepEqual(found[0]?.slice(0, 2), ["error", "cloud_leaving_unreadable"]);
    assert.match(String(found[0]?.[2]), /leaving\.json cannot be read: not read: EACCES/);
    assert.deepEqual(
      cloudChecks("en", status("connected", { leaving_problem: null }) as never),
      [],
    );
  });

  // Fails if a name from before a line was joined that could not be registered there is not a
  // warning with the line, the name, why, and when it is tried again or what to change; or if one
  // still waiting for its first answer is one.
  it("names not registered on a joined line: a warning each", () => {
    const at = "2026-01-02T03:04:05.000Z";
    const row = (
      kind: string,
      name: string,
      last_error: string | null,
      next_at: string | null,
    ) => ({
      line: "team",
      kind,
      name,
      last_error,
      next_at,
    });
    const registering = [
      row("seat", "new", null, null),
      row("seat", "dev", "internal", at),
      row("source", "ci", "not_allowed", at),
      row("source", "cron", "internal", null),
    ];
    const found = cloudChecks("en", status("connected", { registering }) as never);
    assert.deepEqual(
      found.map((c) => [c.level, c.code]),
      Array.from({ length: 3 }, () => ["warning", "name_not_registered"]),
    );
    const [dev, ci, cron] = found.map((c) => c.message) as [string, string, string];
    assert.match(dev, /seat dev on line team .*internal; it gets no Thread .*tried again at 2026-/);
    assert.match(
      ci,
      /source ci on line team .*not_allowed; .* devices \(batolin rules push team\)/,
    );
    assert.match(cron, /source cron .*can send nothing .*at the next connection/);
  });

  // Fails if a state's level is not 4.13's (unusable, revoked, reregister_required errors;
  // replaced, not_admitted warnings; the others nothing), or the hint is missing.
  it("each state's level and hint", () => {
    const level = (s: Record<string, unknown>) =>
      cloudChecks("en", s as never).map((c) => [c.level, c.message]);
    assert.deepEqual(cloudChecks("en", undefined), []);
    assert.deepEqual(level({ state: "none", origin: null, device_id: null }), []);
    for (const s of ["connected", "connecting", "offline"]) assert.deepEqual(level(status(s)), []);
    const [unusable] = level(status("unusable", { problem: "device-key.json has mode 644" }));
    assert.equal(unusable?.[0], "error");
    assert.match(String(unusable?.[1]), /mode 644/);
    // A problem reported with another state (an older local process) is an error too.
    assert.equal(
      level(status("offline", { problem: "cloud.json: not valid JSON" }))[0]?.[0],
      "error",
    );
    for (const [s, sev, hint] of [
      ["revoked", "error", /batolin device reset-key/],
      ["reregister_required", "error", /batolin device join https:\/\/cloud\.example\.test/],
      ["replaced", "warning", /batolin device connect/],
      ["not_admitted", "warning", /admission list/],
    ] as const) {
      const found = level(status(s));
      assert.equal(found.length, 1, s);
      assert.equal(found[0]?.[0], sev, s);
      assert.match(String(found[0]?.[1]), hint, s);
    }
  });

  // Fails if the clock's limits are not 30 s (a warning) and 60 s (an error), either way.
  it("the clock: over 30 s a warning, over 60 s an error, ahead or behind", () => {
    const of = (skew: number) => cloudChecks("en", status("connected", { skew_ms: skew }) as never);
    assert.deepEqual(of(30_000), []);
    assert.deepEqual(of(-30_000), []);
    assert.equal(of(30_001)[0]?.level, "warning");
    assert.match(of(30_001)[0]?.message ?? "", /30 s behind/);
    assert.equal(of(-45_000)[0]?.level, "warning");
    assert.match(of(-45_000)[0]?.message ?? "", /45 s ahead of/);
    assert.equal(of(60_000)[0]?.level, "warning");
    assert.equal(of(60_001)[0]?.level, "error");
    assert.equal(of(-90_000)[0]?.level, "error");
  });
});

/** A cache of the cloud's lines (as rules-store-cloud.test.ts makes it). */
function cache(lines: Record<string, Partial<CachedLine>>) {
  const get = (line: string): CachedLine | null =>
    line in lines
      ? {
          line,
          version: null,
          retentionDays: null,
          rulesText: null,
          goodRulesText: null,
          goodVersion: null,
          goodAt: null,
          rulesVersion: null,
          view: null,
          owner: null,
          collaborators: [],
          draftBase: null,
          draftPushed: null,
          rulesProblem: null,
          names: [],
          subscriptions: [],
          pulledAt: 1,
          ...lines[line],
        }
      : null;
  let rev = 0;
  return { isJoined: (l: string) => l in lines, get, rulesOf: get, revision: () => ++rev };
}

function rulesHome(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bldc-")));
  t.after(() => removeTree(dir));
  mkdirSync(join(dir, "lines"), { mode: 0o700 });
  return dir;
}

const CLOUD = { version: 1, seats: [{ match: [{ prefix: "w-" }], publish: { deny: ["t.x.>"] } }] };

describe("rules.check: a draft that differs from the cloud's rules", () => {
  // Fails if a rules file of a line on the cloud that differs from the cloud's rules is not a
  // warning naming the keys that differ (and only those), or one that is the same, a line not on
  // the cloud, a line with no rules file, cloud rules not pulled, or a collaborator's view get one.
  it("a warning naming the keys; none when the same, off the cloud, or with no file", (t) => {
    const dir = rulesHome(t);
    const write = (line: string, doc: unknown) =>
      writeFileSync(join(dir, "lines", line, "rules.json"), JSON.stringify(doc), { mode: 0o600 });
    write("ops", { version: 1, limits: { seat_hour: 10 } });
    write("same", CLOUD);
    write("local", { version: 1, limits: { seat_hour: 10 } });
    // On a collaborator's device the file is no draft: a view is not compared (6.2).
    write("viewed", { version: 1, limits: { seat_hour: 10 } });
    const s = new RulesStore({
      home: dir,
      adoption: memoryAdoption(),
      cloud: cache({
        ops: { goodRulesText: JSON.stringify(CLOUD) },
        same: { goodRulesText: JSON.stringify(CLOUD) },
        nofile: { goodRulesText: JSON.stringify(CLOUD) },
        unpulled: { goodRulesText: null, pulledAt: null },
        viewed: { goodRulesText: JSON.stringify(CLOUD), view: "collaborator" },
      }),
    });
    write("unpulled", { version: 1 });
    const drift = s
      .check()
      .problems.filter((p) => /differs from the cloud's rules/.test(p.message));
    assert.deepEqual(
      drift.map((p) => [p.file, p.severity, p.message.match(/ in ([^.]+)\./)?.[1]]),
      [["lines/ops/rules.json", "warning", "limits, seats"]],
    );
  });

  // Fails if a change of sources (a source's publishing rights) is not seen, added, removed or
  // changed; if the order of keys or the whitespace makes a difference; or if a draft that does
  // not check out is compared (by the last good one it keeps).
  it("sources added, removed, changed; order and whitespace not a difference; a broken draft", (t) => {
    const dir = rulesHome(t);
    const write = (line: string, text: string) =>
      writeFileSync(join(dir, "lines", line, "rules.json"), text, { mode: 0o600 });
    const gh = (subject: string) => ({ version: 1, sources: { gh: { publish: [subject] } } });
    write("changed", JSON.stringify(gh("t.a.>")));
    write("added", JSON.stringify({ version: 1 }));
    write("removed", JSON.stringify(gh("t.b.>")));
    write("reordered", `{\n  "seats": ${JSON.stringify(CLOUD.seats, null, 4)},\n  "version": 1\n}`);
    write("broken", JSON.stringify(CLOUD));
    // The same sources in another order (a Map keeps the order it was written in).
    const two = (first: string, second: string) => ({
      version: 1,
      sources: { [first]: { publish: [`t.${first}.>`] }, [second]: { publish: [`t.${second}.>`] } },
    });
    write("sourceorder", JSON.stringify(two("ci", "gh")));
    const s = new RulesStore({
      home: dir,
      adoption: memoryAdoption(),
      cloud: cache({
        changed: { goodRulesText: JSON.stringify(gh("t.b.>")) },
        added: { goodRulesText: JSON.stringify(gh("t.b.>")) },
        removed: { goodRulesText: JSON.stringify({ version: 1 }) },
        reordered: { goodRulesText: JSON.stringify(CLOUD) },
        broken: { goodRulesText: JSON.stringify({ version: 1 }) },
        sourceorder: { goodRulesText: JSON.stringify(two("gh", "ci")) },
      }),
    });
    const drift = () =>
      s
        .check()
        .problems.filter((p) => /differs from the cloud's rules/.test(p.message))
        .map((p) => [p.file, p.message.match(/ in ([^.]+)\./)?.[1]]);
    // Broken after it was good: its own errors, no difference against what it kept.
    assert.deepEqual(drift(), [
      ["lines/added/rules.json", "sources"],
      ["lines/broken/rules.json", "seats"],
      ["lines/changed/rules.json", "sources"],
      ["lines/removed/rules.json", "sources"],
    ]);
    write("broken", "{ not json");
    const after = drift();
    assert.deepEqual(after, [
      ["lines/added/rules.json", "sources"],
      ["lines/changed/rules.json", "sources"],
      ["lines/removed/rules.json", "sources"],
    ]);
    assert.ok(
      s
        .check()
        .problems.some((p) => p.file === "lines/broken/rules.json" && p.severity === "error"),
    );
  });
});

/** A context whose local process answers these requests (stand-in). */
function context(t: TestContext, answers: Record<string, unknown>) {
  const sb = new Sandbox(t);
  const out: Record<string, unknown>[] = [];
  const texts: string[] = [];
  const lines: (string | undefined)[] = [];
  const ctx: CommandContext = {
    env: { BATOLIN_HOME: sb.home },
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    signal: new AbortController().signal,
    json: false,
    language: async () => "en",
    connect: async (o: { line?: string } = {}) => {
      lines.push(o.line);
      return {
        caller: { kind: "operator", line: o.line ?? "default" },
        request: async (op: string) => {
          const none: Record<string, unknown> = {
            "log.query": { events: [], next: null },
            "notice.list": { notices: [], next: null },
            "hours.get": { closed: false, waiting_long: [], ignored: [] },
          };
          const a = answers[op] ?? none[op];
          return typeof a === "function" ? (a as (line?: string) => unknown)(o.line) : a;
        },
      } as unknown as Client;
    },
    emit: (result, text) => {
      out.push(result as Record<string, unknown>);
      texts.push(text());
    },
    readStdin: async () => "",
  };
  return { sb, ctx, out, texts, lines };
}

const BASE = {
  pid: 1,
  // The command line's own: doctor warns when they differ (4.13), as tests of that alone do.
  version: VERSION,
  protocols: [1],
  data_dir: "/x",
  started_at: "2026-12-07T00:00:00Z",
  adapters: [],
};

describe("batolin doctor: the cloud", () => {
  // Fails if a seat declared here whose name another device holds gets no word: its state object
  // is that device's, with no launcher, and its line may have no seat of this device.
  it("declared here, the name another device's: a warning", async (t) => {
    const c = context(t, {
      "local.status": {
        ...BASE,
        cloud: status("connected"),
        declared_elsewhere: [
          { line: "ops", seat: "w-1", device_name: "laptop" },
          { line: "ops", seat: "w-2", device_name: null },
        ],
      },
      "rules.check": { ok: true, problems: [] },
      "line.list": [{ line: "ops", seats: 0 }],
      "status.get": () => [],
    });
    await doctor.run(c.ctx, { values: {}, positionals: [] });
    const warns = (
      (c.out[0]?.["checks"] ?? []) as { code: string; level: string; message: string }[]
    ).filter((w) => w.code === "not_registered");
    assert.deepEqual(
      warns.map((w) => [w.level, w.message.split(":")[0]]),
      [
        [
          "warning",
          'seat w-1 on line ops is declared here, but your device "laptop" holds the name',
        ],
        ["warning", "seat w-2 on line ops is declared here, but another device holds the name"],
      ],
    );
  });

  // Fails if a declared seat not registered on the cloud is not a warning with its last_error
  // (each line's state objects, asked as that line), one with no last_error or registered is,
  // a cloud error does not exit 5, or a warning does.
  it("declared seats not registered; the exit code", async (t) => {
    const seats = (line?: string) =>
      line === "ops"
        ? [
            { line, seat: "w-1", launcher: { code: "not_registered", last_error: "name_taken" } },
            {
              line,
              seat: "w-4",
              launcher: { code: "not_registered", last_error: `x\u001b[2J\ny${"z".repeat(300)}` },
            },
            { line, seat: "w-2", launcher: { code: "not_registered", last_error: null } },
            { line, seat: "w-3", launcher: null },
          ]
        : [];
    const run = async (cloud: Record<string, unknown>) => {
      const c = context(t, {
        "local.status": { ...BASE, cloud },
        "rules.check": { ok: true, problems: [] },
        "line.list": [
          { line: "default", seats: 1 },
          { line: "ops", seats: 3 },
          { line: "empty", seats: 0 },
        ],
        "status.get": seats,
      });
      return { code: await doctor.run(c.ctx, { values: {}, positionals: [] }), ...c };
    };
    const ok = await run(status("replaced"));
    assert.equal(ok.code, EXIT.ok, "a warning does not change the exit code");
    assert.deepEqual(ok.lines, [undefined, "default", "ops"], "not the line with no seats");
    assert.ok(
      ((ok.out[0]?.["checks"] ?? []) as { code: string; level: string }[]).some(
        (c) => c.code === "cloud_replaced" && c.level === "warning",
      ),
      "--json lists the cloud's findings in checks",
    );
    const warns = ((ok.out[0]?.["checks"] ?? []) as { code: string; message: string }[]).filter(
      (w) => w.code === "not_registered",
    );
    assert.equal(warns.length, 2);
    assert.match(warns[0]?.message ?? "", /w-1 on line ops .*name_taken/);
    // What the cloud gave, shown without escapes or line breaks, and cut.
    const odd = warns[1]?.message ?? "";
    assert.equal(
      [...odd].some((c) => (c.codePointAt(0) ?? 0) < 0x20),
      false,
    );
    assert.match(odd, /x\?\[2J\?y/);
    assert.ok(odd.endsWith("…") && odd.length < 300, "cut");
    assert.match(ok.texts[0] ?? "", /cloud: replaced \(https:\/\/cloud\.example\.test\)/);
    assert.match(ok.texts[0] ?? "", /warning: another connection replaced/);
    const bad = await run(status("revoked"));
    assert.equal(bad.code, EXIT.problems);
    // A problem shown without escapes.
    const prob = await run(status("unusable", { problem: "bad\u001b]0;title\u0007" }));
    assert.match(prob.texts[0] ?? "", /cannot be used: bad\?\]0;title\?/);
    // An older local process (no cloud in local.status): not taken for not joined.
    const old = context(t, {
      "local.status": BASE,
      "rules.check": { ok: true, problems: [] },
      "line.list": [],
      "status.get": [],
    });
    assert.equal(await doctor.run(old.ctx, { values: {}, positionals: [] }), EXIT.ok);
    assert.match(old.texts[0] ?? "", /cloud: unknown \(local process too old\)/);
    // Not joined: the lines are still asked (the seat checks), but nothing is said about the
    // cloud's registrations.
    const none = await run({ state: "none", origin: null, device_id: null });
    assert.equal(none.code, EXIT.ok);
    assert.deepEqual(none.lines, [undefined, "default", "ops"]);
    assert.deepEqual(
      ((none.out[0]?.["checks"] ?? []) as { code: string }[]).filter(
        (w) => w.code === "not_registered",
      ),
      [],
    );
  });

  // Fails if a real local process with a cloud.json it cannot use does not make doctor say so
  // with the reason and exit 5 (local.status's cloud as the cloud link gives it, !220).
  it("the real local process: an unusable cloud.json is an error", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats: [] }), {
      mode: 0o600,
    });
    writeFileSync(join(sb.home, "cloud.json"), "{}", { mode: 0o600 });
    const local = inProcessWithStore(t, sb, (store) => ({
      ...localParts(sb.paths, store, () => {}),
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
    }));
    await local.start(identity(sb.home));
    const stdout = new PassThrough();
    const out: string[] = [];
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    let code = 0;
    let text = "";
    // The cloud link looks at cloud.json on its own clock: until it has, it is "none".
    for (let i = 0; i < 100; i++) {
      out.length = 0;
      code = await main(["doctor"], {
        env: { BATOLIN_HOME: sb.home },
        stdin: Readable.from([]),
        stdout,
        stderr: new PassThrough(),
      });
      await new Promise((r) => setImmediate(r));
      text = out.join("");
      if (/cloud: unusable/.test(text)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.match(text, /cloud: unusable/);
    assert.match(text, /error: cloud\.json or the device key cannot be used: .+/);
    assert.equal(code, EXIT.problems);
  });

  // Fails if the remote seats whose $sys.seat is not followed for the cap (local.status, !237)
  // are not a warning per line naming them, or change the exit code.
  it("remote seats past the follow cap: a warning per line", async (t) => {
    const c = context(t, {
      "local.status": {
        ...BASE,
        cloud: {
          ...status("connected"),
          remote_follow_dropped: [
            { line: "ops", seat: "w-7" },
            { line: "ops", seat: "w-8" },
            { line: "dev", seat: "x-1" },
          ],
        },
      },
      "rules.check": { ok: true, problems: [] },
      "line.list": [],
      "status.get": [],
    });
    assert.equal(await doctor.run(c.ctx, { values: {}, positionals: [] }), EXIT.ok);
    const warns = (
      (c.out[0]?.["checks"] ?? []) as { code: string; host: string; message: string }[]
    ).filter((w) => w.code === "remote_follow_limit");
    assert.deepEqual(
      warns.map((w) => [w.host, /w-7, w-8$/.test(w.message) || /x-1$/.test(w.message)]),
      [
        ["ops", true],
        ["dev", true],
      ],
    );
  });
});

describe("batolin doctor: the builtin adapters", () => {
  // Fails if a builtin adapter in backoff with seats of its host declared does not make doctor
  // exit with problems (4.13: an error), or one without declared seats does (a warning), or
  // the text does not show it.
  it("backoff with declared seats exits with problems; without, it does not", async (t) => {
    const builtin = {
      host: "claude-code",
      state: "backoff",
      pid: null,
      last_exit: 1,
      next_start_at: "2026-12-07T12:00:00.000Z",
    };
    const run = async (declared: string[]) => {
      const c = context(t, {
        "local.status": { ...BASE, declared_hosts: declared, builtin_adapters: [builtin] },
        "rules.check": { ok: true, problems: [] },
        "line.list": [],
        "status.get": [],
      });
      return { code: await doctor.run(c.ctx, { values: {}, positionals: [] }), ...c };
    };
    const declared = await run(["claude-code"]);
    assert.equal(declared.code, EXIT.problems);
    assert.match(declared.texts[0] ?? "", /built-in adapter: claude-code backoff/);
    assert.match(declared.texts[0] ?? "", /error: the built-in claude-code adapter is not running/);
    const none = await run([]);
    assert.equal(none.code, EXIT.ok);
    assert.match(none.texts[0] ?? "", /warning: the built-in claude-code adapter is not running/);
  });
});

describe("batolin doctor: a line that refuses to be looked at", () => {
  // Fails if it ends the check (nothing else is said, exit 1), or is not said itself; or if a seat's
  // doctor asks `default`, which is not its line (#564).
  it("said, and the rest goes on; a seat's asks its own alone", async (t) => {
    const refuses = (line?: string) => {
      if (line === "ops") throw new RequestError({ code: "not_allowed", message: "not this one" });
      return [];
    };
    const answers = {
      "local.status": BASE,
      "rules.check": { ok: true, problems: [] },
      "line.list": [
        { line: "ops", seats: 1 },
        { line: "team", seats: 1 },
      ],
      "status.get": refuses,
    };
    const r = context(t, answers);
    assert.equal(await doctor.run(r.ctx, { values: {}, positionals: [] }), EXIT.ok);
    const checks = r.out[0]?.["checks"] as { code: string; message: string }[];
    const said = checks.filter((c) => c.code === "line_not_checked").map((c) => c.message);
    assert.equal(said.length, 1);
    assert.match(said[0] ?? "", /line ops could not be looked at: .*not this one/);
    assert.deepEqual(r.lines.filter(Boolean), ["ops", "team", "default"]);
    const s = context(t, { ...answers, "line.list": [{ line: "team", seats: 1 }] });
    const connect = s.ctx.connect;
    s.ctx.connect = async (o) =>
      Object.assign(await connect(o), { caller: { kind: "seat", line: "team", name: "dev" } });
    assert.equal(await doctor.run(s.ctx, { values: {}, positionals: [] }), EXIT.ok);
    assert.deepEqual(s.lines.filter(Boolean), ["team"]);
  });
});

describe("batolin doctor: the onboarding hints", () => {
  // Fails if doctor does not run the seat checks on every line's state objects and the turn
  // check on the adapters online, or makes them more than warnings.
  it("no hook, host not trusted, turn not available: warnings", async (t) => {
    const c = context(t, {
      "local.status": {
        ...BASE,
        adapters: [
          {
            host: "claude-code",
            version: "0.0.0",
            builtin: true,
            online_since: "2026-12-08T00:00:00.000Z",
            unlisted: [],
            account_env: [],
            default_capabilities: { push: ["now"] },
          },
        ],
      },
      "rules.check": { ok: true, problems: [] },
      "line.list": [{ line: "default", seats: 2 }],
      "status.get": () => [
        {
          line: "default",
          seat: "orch",
          instance: "1.1",
          host: "claude-code",
          open: null,
          capabilities: { take: [] },
        },
        {
          line: "default",
          seat: "tester",
          launcher: { code: "host_untrusted", cwd: "/home/alice/projects/app" },
        },
      ],
    });
    const code = await doctor.run(c.ctx, { values: {}, positionals: [] });
    assert.equal(code, EXIT.ok, "warnings only");
    // The fixed hook entry (none in this data directory) is hook-entry.test.ts's.
    const kinds = ((c.out[0]?.["checks"] ?? []) as { code: string }[])
      .map((w) => w.code)
      .filter((k) => k !== "hook_entry");
    assert.deepEqual(kinds.sort(), ["host_untrusted", "no_hook", "turn_unavailable"]);
  });
});

describe("batolin doctor: a declared seat's directory not trusted yet (4.13)", () => {
  // Fails if doctor does not read config.json's seats and the account's own file, or says it
  // only once the seat has failed.
  it("a warning before it fails", async (t) => {
    const c = context(t, {
      "local.status": BASE,
      "rules.check": { ok: true, problems: [] },
      "line.list": [{ line: "default", seats: 1 }],
      "status.get": [{ line: "default", seat: "dev", launcher: null }],
    });
    const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctrust-")));
    t.after(() => removeTree(home));
    c.ctx.env["HOME"] = home;
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ projects: { [home]: { hasTrustDialogAccepted: false } } }),
    );
    const start = { argv: ["claude"], cwd: home };
    const seat = { line: "default", name: "dev", kind: "claude-code", run: "on_message", start };
    writeFileSync(join(c.sb.home, "config.json"), JSON.stringify({ version: 1, seats: [seat] }), {
      mode: 0o600,
    });
    assert.equal(await doctor.run(c.ctx, { values: {}, positionals: [] }), EXIT.ok);
    const found = ((c.out[0]?.["checks"] ?? []) as { code: string; message: string }[]).filter(
      (k) => k.code === "host_untrusted",
    );
    assert.equal(found.length, 1);
    assert.match(
      found[0]?.message ?? "",
      /^seat dev on line default cannot start yet: .*; run cd /,
    );
  });
});

describe("batolin doctor: a just-taken Antigravity seat (4.11)", () => {
  // Fails if doctor does not take batolin's plugin of this version as Antigravity's hook: a seat
  // just taken there is then not warned (no_hook) but told it has not reported yet.
  it("its plugin there: not reported yet, not no_hook", async (t) => {
    const c = context(t, {
      "local.status": { ...BASE, adapters: [] },
      "rules.check": { ok: true, problems: [] },
      "line.list": [{ line: "default", seats: 1 }],
      "status.get": () => [
        {
          line: "default",
          seat: "fe",
          instance: "1.1",
          host: "antigravity",
          open: null,
          capabilities: { take: [] },
          account: null,
        },
      ],
    });
    // A home of its own (not the real one), with this data directory's plugin of this version.
    const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-home-")));
    t.after(() => removeTree(home));
    c.ctx.env["HOME"] = home;
    const gemini = join(home, ".gemini", "config");
    mkdirSync(gemini, { recursive: true });
    const plan = planPluginInstall(
      realpathSync(gemini),
      VERSION,
      dataDirId(c.sb.home),
      hookEntryPath(c.sb.home),
    );
    applyPlugin(plan, realpathSync(gemini));
    await doctor.run(c.ctx, { values: {}, positionals: [] });
    const codes = ((c.out[0]?.["checks"] ?? []) as { code: string }[]).map((w) => w.code);
    assert.ok(codes.includes("not_reported_yet"), JSON.stringify(codes));
    assert.ok(!codes.includes("no_hook"), JSON.stringify(codes));
  });
});

describe("batolin doctor: the command line's version and the local process's (4.13)", () => {
  // Fails if doctor does not show the command line's version, or does not warn (with what to
  // do) when the local process runs another version, or warns when they are the same, or makes
  // it more than a warning.
  it("different: a warning to run local stop; the same: none", async (t) => {
    const run = async (version: string) => {
      const c = context(t, {
        "local.status": { ...BASE, version },
        "rules.check": { ok: true, problems: [] },
        "line.list": [],
        "status.get": [],
      });
      return { code: await doctor.run(c.ctx, { values: {}, positionals: [] }), ...c };
    };
    const old = await run("0.1.0-rc.0");
    assert.equal(old.code, EXIT.ok, "a warning only");
    assert.match(
      old.texts[0] ?? "",
      new RegExp(`^command line: version ${VERSION.replaceAll(".", "\\.")}$`, "m"),
    );
    assert.match(old.texts[0] ?? "", /local process: pid 1, version 0\.1\.0-rc\.0/);
    assert.match(
      old.texts[0] ?? "",
      /warning: the local process runs version 0\.1\.0-rc\.0, this command line is .*: run batolin local stop/,
    );
    const json = old.out[0] as { command_line: { version: string }; checks: { code: string }[] };
    assert.deepEqual(json.command_line, { version: VERSION });
    assert.ok(json.checks.some((w) => w.code === "version_differs"));
    const same = await run(VERSION);
    const kinds = (same.out[0] as { checks: { code: string }[] }).checks.map((w) => w.code);
    assert.ok(!kinds.includes("version_differs"), kinds.join(", "));
    assert.doesNotMatch(same.texts[0] ?? "", /local stop/);
  });
});
