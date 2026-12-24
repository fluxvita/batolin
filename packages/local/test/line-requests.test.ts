import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  chmodSync as fsChmod,
  writeFileSync as fsWrite,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { DEFAULT_RULES, INITIAL_LIMITS, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { EXIT } from "../src/cli/command.ts";
import { main } from "../src/cli/main.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { defaultRulesText, rulesFileOf } from "../src/local/line-files.ts";
import { lineRequestHandlers, rulesDocument } from "../src/local/line-requests.ts";
import { memoryAdoption, nearName, RulesStore } from "../src/local/rules-store.ts";
import { assertNotRoot, Sandbox, writeFileSync } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

// line.init and rules.show (4.14, 4.13, 4.15; 0020), and doctor's warnings on the layout
// (rules.check).

const session = { host: null, sessionId: null, hostPid: null, hostStart: null };

/** The limits a document below version 4 writes out: all but a person's (0042). */
const { person_seat_hour: _person, ...WRITTEN } = INITIAL_LIMITS;

describe("rulesDocument", () => {
  // Fails if the defaults do not come out as the version and every limit at its initial value,
  // with each limit reported filled in and each key only absence can say reported unwritten.
  it("the defaults: limits filled in, the absent keys listed", () => {
    const r = rulesDocument(DEFAULT_RULES);
    assert.deepEqual(r.rules, { version: 1, limits: WRITTEN });
    assert.deepEqual(
      r.defaulted.filter((d) => d.written).map((d) => d.path),
      Object.keys(WRITTEN).map((k) => `/limits/${k}`),
    );
    assert.deepEqual(
      r.defaulted.filter((d) => !d.written).map((d) => d.path),
      [
        "/limits/person_seat_hour",
        ...["/names", "/sources", "/star", "/seats", "/subscriptions", "/manage", "/devices"],
      ],
    );
  });

  // Fails if rules of version 4 leave a person's limit out, or say it cannot be written.
  it("version 4: a person's limit written out with the others", () => {
    const r = rulesDocument({ ...DEFAULT_RULES, version: 4 });
    assert.deepEqual(r.rules, { version: 4, limits: INITIAL_LIMITS });
    const its = r.defaulted.find((d) => d.path === "/limits/person_seat_hour");
    assert.deepEqual(its, { path: "/limits/person_seat_hour", written: true });
  });

  // Fails if a document with every kind of key does not read back as the same rules (only the
  // limits filled in), or a key written is reported defaulted.
  it("reads back as the same rules", () => {
    const doc = {
      version: 1,
      names: ["dev", { prefix: "w-" }],
      sources: { gh: { publish: ["t.gh.>"] } },
      star: { hub: "dev" },
      seats: [
        {
          match: [{ prefix: "w-" }],
          publish: { allow: ["t.x.>"], deny: ["t.x.y"] },
          subscribe: { deny: ["t.z.>"] },
          caps: { "t.x.>": "passive" },
          limits: { seat_hour: 5 },
        },
      ],
      subscriptions: [{ seat: "dev", subject: "t.gh.>", fallback: true }],
      limits: { seat_hour: 20 },
    };
    const parsed = validateRules(JSON.stringify(doc), "ops", "x");
    assert.ok(parsed.rules, JSON.stringify(parsed.problems));
    const out = rulesDocument(parsed.rules);
    const again = validateRules(JSON.stringify(out.rules), "ops", "x");
    assert.deepEqual(again.rules, {
      ...parsed.rules,
      limits: { ...WRITTEN, seat_hour: 20 },
    });
    assert.ok(
      !out.defaulted.some((d) => ["/names", "/sources", "/star", "/seats"].includes(d.path)),
    );
    assert.ok(out.defaulted.some((d) => d.path === "/limits/line_day" && d.written));
    assert.ok(!out.defaulted.some((d) => d.path === "/limits/seat_hour"));
  });
});

describe("rules.show", () => {
  // Fails if a line's rules are not given with their source (file, stale, invalid, cloud), a
  // seat may look at another line, a line that does not exist is not unknown_name, or a
  // directory alone does not make a line.
  it("the source; the line's scope; unknown_name", async (t) => {
    const w = await world(t, { version: 1, limits: { seat_hour: 7 } });
    const op = await w.open();
    const r = ok(await op.request("rules.show", {}));
    assert.equal(r["source"], "file");
    assert.equal((r["rules"] as { limits: Record<string, number> }).limits["seat_hour"], 7);
    const bot = await w.seat("bot");
    assert.equal(code(await bot.request("rules.show", { line: "ops" })), "bad_request");
    assert.equal(ok(await bot.request("rules.show", {}))["line"], "default");
    assert.equal(code(await op.request("rules.show", { line: "nowhere" })), "unknown_name");
    mkdirSync(join(w.sb.home, "lines", "empty"), { mode: 0o700 });
    assert.equal(
      ok(await op.request("rules.show", { line: "empty" }))["source"],
      "default",
      "no file",
    );
    w.writeRules({ version: 1, nope: 1 });
    const stale = ok(await op.request("rules.show", {}));
    assert.equal(stale["source"], "stale");
    assert.equal((stale["rules"] as { limits: Record<string, number> }).limits["seat_hour"], 7);
    w.store.cloudLines.setJoined(["net"]);
    const pending = ok(await op.request("rules.show", { line: "net" }));
    assert.deepEqual(
      [pending["source"], pending["rules"], pending["defaulted"]],
      ["invalid", null, []],
    );
    w.store.cloudLines.put({
      line: "net",
      version: 1,
      retention_days: 14,
      rulesText: JSON.stringify({ version: 1, names: ["a"] }),
      rulesProblem: null,
      names: [],
      subscriptions: [],
    });
    const cloud = ok(await op.request("rules.show", { line: "net" }));
    assert.deepEqual(
      [cloud["source"], (cloud["rules"] as { names: unknown }).names],
      ["cloud", ["a"]],
    );
  });
});

describe("line.init", () => {
  // Fails if a new line does not get its default rules file (created, the path), one with a file
  // or whose adopted file is gone is written (exists, adopted_missing), a line on the cloud or a
  // session is let do it, a bad name is not bad_request, or line.list leaves the new line out.
  it("created; exists; adopted_missing; refusals; listed", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const path = join(w.sb.home, rulesFileOf("ops"));
    assert.deepEqual(ok(await op.request("line.init", { line: "ops" })), {
      path,
      created: true,
      reason: null,
    });
    assert.equal(readFileSync(path, "utf8"), defaultRulesText());
    const lines = ok(await op.request("line.list", {})) as unknown as { line: string }[];
    assert.ok(
      lines.some((l) => l.line === "ops"),
      "a line by its directory",
    );
    assert.deepEqual(ok(await op.request("line.init", { line: "ops" })), {
      path,
      created: false,
      reason: "exists",
    });
    unlinkSync(path);
    assert.deepEqual(ok(await op.request("line.init", { line: "ops" })), {
      path,
      created: false,
      reason: "adopted_missing",
    });
    w.store.cloudLines.setJoined(["net"]);
    const onCloud = await op.request("line.init", { line: "net" });
    assert.equal(code(onCloud), "not_allowed");
    assert.match(
      String((onCloud["error"] as Record<string, unknown>)["message"]),
      /control plane's \(batolin rules pull\)/,
      "says where its rules are",
    );
    assert.equal(code(await op.request("line.init", { line: "Bad Name" })), "bad_request");
    // A session does not have the file written for it (4.13): none is there after.
    const bot = await w.seat("bot");
    assert.equal(code(await bot.request("line.init", { line: "qa" })), "not_allowed");
    assert.equal(existsSync(join(w.sb.home, rulesFileOf("qa"))), false);
  });
});

describe("doctor's warnings on the layout (rules.check)", () => {
  function store(t: TestContext, inUse: string[]) {
    const home = new Sandbox(t).home;
    mkdirSync(join(home, "lines"), { mode: 0o700 });
    const s = new RulesStore({ home, adoption: memoryAdoption(), linesInUse: () => inUse });
    return { home, s };
  }
  const warnings = (s: RulesStore) =>
    s
      .check()
      .problems.filter((p) => p.severity === "warning")
      .map((p) => `${p.file}: ${p.message}`);

  // Fails if a line with seats but no rules file, a rules-only line one edit from or a prefix of
  // a line with seats, or an old rules/ directory is not pointed out; or a line far from any is.
  it("no file for a line with seats; a name close to one; the old rules/ directory", (t) => {
    const { home, s } = store(t, ["deploy", "review"]);
    writeFileSync(join(home, rulesFileOf("review")), '{"version": 1}');
    writeFileSync(join(home, rulesFileOf("deplyo")), '{"version": 1}');
    writeFileSync(join(home, rulesFileOf("dep")), '{"version": 1}');
    writeFileSync(join(home, rulesFileOf("ops")), '{"version": 1}');
    mkdirSync(join(home, "rules"), { mode: 0o700 });
    const w = warnings(s);
    assert.ok(
      w.some((x) =>
        x.startsWith("lines/deploy/rules.json: line deploy has seats or sources but no rules file"),
      ),
    );
    assert.ok(!w.some((x) => x.includes("lines/deplyo/")), "two edits away (a swap)");
    assert.ok(
      w.some((x) => x.startsWith("lines/dep/rules.json:") && x.includes("close to line deploy")),
    );
    assert.ok(!w.some((x) => x.includes("lines/ops/")), "far from any");
    assert.ok(w.some((x) => x.startsWith("rules/: no longer read")));
  });

  // Fails if the names one edit apart (a letter changed, added, dropped) or a 3+ character
  // prefix are not taken as close, or two names far apart, or a 2-character prefix, are.
  it("nearName", () => {
    assert.ok(nearName("reveiw", "review") === false);
    assert.ok(nearName("revew", "review"));
    assert.ok(nearName("reviews", "review"));
    assert.ok(nearName("raview", "review"));
    assert.ok(nearName("rev", "review"));
    assert.ok(!nearName("re", "review"));
    assert.ok(!nearName("ops", "dev"));
    assert.ok(!nearName("dev", "dev"));
  });
});

describe("the commands", () => {
  async function cli(argv: string[], env: NodeJS.ProcessEnv) {
    const out: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    const stderr = new PassThrough();
    const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr });
    await new Promise((r) => setImmediate(r));
    return { code, stdout: out.join("") };
  }

  // Fails if line init does not say where the file is, or rules show does not print the rules
  // and say what each default only absence can say means.
  it("line init and rules show", async (t) => {
    const w = await world(t);
    const env = { BATOLIN_HOME: w.sb.home } as NodeJS.ProcessEnv;
    const init = await cli(["line", "init", "ops"], env);
    assert.equal(init.code, EXIT.ok);
    assert.match(init.stdout, /made line ops: its default rules are in .*lines\/ops\/rules\.json/);
    const show = await cli(["rules", "show", "ops"], env);
    assert.equal(show.code, EXIT.ok);
    assert.match(show.stdout, /^line ops, from lines\/ops\/rules\.json:\n\{/);
    assert.match(
      show.stdout,
      /\/names: names is not set: any seat name may register or be claimed/,
    );
    // A line whose directory has no rules file, never adopted: the defaults (source default).
    mkdirSync(join(w.sb.home, "lines", "fresh"), { mode: 0o700 });
    const none = await cli(["rules", "show", "fresh"], env);
    assert.match(
      none.stdout,
      /^line fresh, from the defaults \(there is no lines\/fresh\/rules\.json\):/,
    );
    assert.doesNotMatch(show.stdout, /initial values filled in/, "the default file writes them");
    w.store.identities.newInstance("qa", "dev", "operator", DEFAULT_SEAT_CAPABILITIES, session);
    fsWrite(join(w.sb.home, rulesFileOf("qa")), '{"version": 1}');
    const filled = await cli(["rules", "show", "qa"], env);
    assert.match(filled.stdout, /initial values filled in: \/limits\/seat_hour/);
  });
});

describe("the reason a default file could not be written (doctor)", () => {
  // Fails if the warning on a line with seats but no rules file does not say why its default
  // file could not be written, when that is known.
  it("said in the warning", async (t) => {
    const w = await world(t);
    const lines = join(w.sb.home, "lines");
    fsChmod(lines, 0o500);
    try {
      w.store.identities.newInstance("ops", "a", "operator", DEFAULT_SEAT_CAPABILITIES, session);
    } finally {
      fsChmod(lines, 0o700);
    }
    const op = await w.open();
    const check = JSON.stringify(await op.request("rules.check"));
    assert.match(
      check,
      /line ops has seats or sources but no rules file, and its default file could not be written: no permission/,
    );
  });
});

describe("after review", () => {
  // Fails if a line on the cloud gets the layout warnings (its rules are the control plane's: a
  // rules file there is only a draft, and a missing one is no problem).
  it("no layout warnings for a line on the cloud", (t) => {
    const home = new Sandbox(t).home;
    mkdirSync(join(home, "lines"), { mode: 0o700 });
    writeFileSync(join(home, rulesFileOf("deplo")), '{"version": 1}');
    const s = new RulesStore({
      home,
      adoption: memoryAdoption(),
      linesInUse: () => ["deploy", "net"],
      cloud: {
        isJoined: (line) => line === "net" || line === "deplo",
        rulesOf: () => null,
        revision: () => 0,
      },
    });
    const w = s
      .check()
      .problems.filter((p) => p.severity === "warning")
      .map((p) => `${p.file}: ${p.message}`);
    assert.ok(!w.some((x) => x.includes("line net has seats")), "net is on the cloud");
    assert.ok(!w.some((x) => x.includes("close to line deploy")), "deplo is on the cloud");
    assert.ok(
      w.some((x) => x.includes("line deploy has seats")),
      "deploy is not",
    );
  });

  // Fails if anyone but the operator may run line.init, or a source may read rules.show.
  it("line.init is the operator's; rules.show not a source's", async (t) => {
    const w = await world(t);
    const handlers = new Map(
      lineRequestHandlers({
        home: w.sb.home,
        view: (line) => (w.local.rules as RulesStore).view(line),
        defaults: null,
        isJoined: () => false,
        lineExists: () => true,
      }),
    );
    const call = (op: string, caller: Record<string, unknown>) => () =>
      (handlers.get(op) as (ctx: unknown) => unknown)({
        caller,
        request: { id: "1", op, frame: { line: "default" } },
      });
    for (const caller of [
      { kind: "source", line: "default", name: "gh" },
      { kind: "adapter", host: "claude-code" },
      { kind: "unclaimed", line: "default" },
      { kind: "seat", line: "default", name: "dev", instance: "1.1" },
    ]) {
      assert.throws(call("line.init", caller), /line\.init is for operators/);
    }
    assert.throws(
      call("rules.show", { kind: "source", line: "default", name: "gh" }),
      /cannot read rules/,
    );
  });
});

describe("the current line in the commands (4.13)", () => {
  async function cli(argv: string[], env: NodeJS.ProcessEnv) {
    const out: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    const code = await main(argv, {
      env,
      stdin: Readable.from([]),
      stdout,
      stderr: new PassThrough(),
    });
    await new Promise((r) => setImmediate(r));
    return { code, stdout: out.join("") };
  }

  // Fails if line use does not make the commands without a line act on it, their first line does
  // not name it, or doctor does not warn while the current line does not exist (and stops once
  // it does).
  it("line use; the line named first; doctor while it does not exist", async (t) => {
    const w = await world(t);
    const env = { BATOLIN_HOME: w.sb.home } as NodeJS.ProcessEnv;
    assert.equal((await cli(["line", "use", "proj"], env)).code, EXIT.ok);
    const status = await cli(["status"], env);
    assert.match(status.stdout, /^line proj\nno seats or sources\n$/);
    // --follow on the current line: the line it waits on is that one, not default.
    const stop = new AbortController();
    const out: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    const following = main(["status", "--follow"], {
      env,
      stdin: Readable.from([]),
      stdout,
      stderr: new PassThrough(),
      signal: stop.signal,
    });
    for (let i = 0; i < 200 && !out.join("").includes("waiting"); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    stop.abort();
    await following;
    assert.equal(out.join(""), "line proj\nwaiting for seats or sources on line proj\n");
    const gone = await cli(["doctor"], env);
    assert.match(
      gone.stdout,
      /line proj has nothing yet: it appears when a seat names it, or with batolin line init/,
    );
    await cli(["line", "init", "proj"], env);
    const there = await cli(["doctor"], env);
    assert.doesNotMatch(there.stdout, /line proj has nothing yet/);
    assert.match(
      (await cli(["rules", "show"], env)).stdout,
      /^line proj, from lines\/proj\/rules\.json:/,
    );
  });
});

describe("rules.read and rules.write (4.14, 4.13)", () => {
  const hash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

  // Fails if the file is not read with its text, SHA-256 and state (valid, invalid, absent: text
  // and hash null), a line that does not exist is not unknown_name, or anyone but an operator may
  // read it.
  it("read: text, hash, state", async (t) => {
    const w = await world(t, { version: 1, limits: { seat_hour: 7 } });
    const op = await w.open();
    const path = join(w.sb.home, rulesFileOf("default"));
    const text = readFileSync(path, "utf8");
    assert.deepEqual(ok(await op.request("rules.read", { line: "default" })), {
      path,
      text,
      hash: hash(text),
      state: "valid",
    });
    w.writeRules({ version: 1, nope: 1 });
    const bad = ok(await op.request("rules.read", { line: "default" }));
    assert.equal(bad["state"], "invalid");
    assert.match(String(bad["text"]), /nope/);
    mkdirSync(join(w.sb.home, "lines", "empty"), { mode: 0o700 });
    assert.deepEqual(ok(await op.request("rules.read", { line: "empty" })), {
      path: join(w.sb.home, rulesFileOf("empty")),
      text: null,
      hash: null,
      state: "absent",
    });
    assert.equal(code(await op.request("rules.read", { line: "nowhere" })), "unknown_name");
    const bot = await w.seat("bot");
    assert.equal(code(await bot.request("rules.read", { line: "default" })), "not_allowed");
  });

  // Fails if a write of valid rules on the file that was read is not written and adopted at once,
  // its warnings not returned; one that does not pass, or onto a file changed since (an editor),
  // is written anyway; or a line not here is not made from no file only.
  it("write: checked, then only over the file that was read; adopted at once", async (t) => {
    const w = await world(t, { version: 1 });
    const op = await w.open();
    const path = join(w.sb.home, rulesFileOf("default"));
    const before = readFileSync(path, "utf8");
    const next = `${JSON.stringify({ version: 1, limits: { seat_hour: 9 } }, null, 2)}\n`;
    const r = ok(
      await op.request("rules.write", { line: "default", text: next, base_hash: hash(before) }),
    );
    assert.equal(r["hash"], hash(next));
    assert.equal(readFileSync(path, "utf8"), next);
    const shown = ok(await op.request("rules.show", {}));
    assert.equal((shown["rules"] as { limits: Record<string, number> }).limits["seat_hour"], 9);
    // Not valid: refused with its problems, nothing written.
    const invalid = await op.request("rules.write", {
      line: "default",
      text: '{"version": 1, "nope": 1}',
      base_hash: hash(next),
    });
    assert.equal(code(invalid), "bad_request");
    assert.ok(
      Array.isArray((invalid["error"] as Record<string, unknown>)["problems"]),
      JSON.stringify(invalid),
    );
    assert.equal(readFileSync(path, "utf8"), next);
    // Changed by an editor since it was read: file_changed, nothing written.
    fsWrite(path, '{"version": 1}\n');
    const stale = await op.request("rules.write", {
      line: "default",
      text: next,
      base_hash: hash(next),
    });
    assert.equal(code(stale), "file_changed");
    assert.equal(readFileSync(path, "utf8"), '{"version": 1}\n');
    // A line not here yet: made, from no file (base_hash null) only.
    const made = ok(
      await op.request("rules.write", { line: "fresh", text: next, base_hash: null }),
    );
    assert.equal(made["hash"], hash(next));
    assert.equal(readFileSync(join(w.sb.home, rulesFileOf("fresh")), "utf8"), next);
    assert.equal(
      code(await op.request("rules.write", { line: "other", text: next, base_hash: hash(next) })),
      "unknown_name",
    );
  });

  // Fails if a text over 256 KiB, a malformed base_hash, a rules file that is a symbolic link, or
  // anyone but an operator is taken.
  it("write: refusals", async (t) => {
    const w = await world(t, { version: 1 });
    const op = await w.open();
    const path = join(w.sb.home, rulesFileOf("default"));
    const base = hash(readFileSync(path, "utf8"));
    // Valid rules, only too long: refused for its size alone.
    const big = JSON.stringify({ version: 1, $comment: "a".repeat(256 * 1024) });
    assert.equal(
      code(await op.request("rules.write", { line: "default", text: big, base_hash: base })),
      "bad_request",
    );
    assert.equal(
      code(await op.request("rules.write", { line: "default", text: "{}", base_hash: "abc" })),
      "bad_request",
    );
    const bot = await w.seat("bot");
    assert.equal(
      code(
        await bot.request("rules.write", {
          line: "default",
          text: '{"version": 1}',
          base_hash: base,
        }),
      ),
      "not_allowed",
    );
    unlinkSync(path);
    const elsewhere = join(w.sb.home, "elsewhere.json");
    fsWrite(elsewhere, '{"version": 1}\n');
    symlinkSync(elsewhere, path);
    assert.equal(code(await op.request("rules.read", { line: "default" })), "bad_request");
    assert.equal(
      code(
        await op.request("rules.write", {
          line: "default",
          text: '{"version": 1}',
          base_hash: hash('{"version": 1}\n'),
        }),
      ),
      "bad_request",
    );
    assert.equal(readFileSync(elsewhere, "utf8"), '{"version": 1}\n', "not written through it");
  });
});
