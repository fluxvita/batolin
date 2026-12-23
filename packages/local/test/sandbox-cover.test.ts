// A seat whose sandbox could write batolin's own is not started (4.8; local/sandbox-cover.ts).

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { coveringChecks } from "../src/cli/commands/doctor.ts";
import { ownPaths, sandboxCovers } from "../src/local/sandbox-cover.ts";
import { builtinSeatFacts } from "../src/local/seat-session.ts";
import { validateConfig } from "../src/protocol/config.ts";
import { Sandbox, testDeclaration, writeFileSync } from "./helpers.ts";

const FACTS = { sandbox_write_modes: ["write"], default_permission_mode: "write" };

function place(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-cover-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (...p: string[]) => join(root, ...p);
  for (const d of ["home/.batolin/probe", "home/work", "opt/node", "opt/batolin/src"]) {
    mkdirSync(at(d), { recursive: true });
  }
  writeFileSync(at("opt/node/node"), "");
  const own = [
    { what: "batolin's data directory", path: at("home/.batolin") },
    { what: "batolin's program", path: at("opt/batolin") },
    { what: "the Node.js that runs batolin", path: at("opt/node/node") },
  ];
  const covers = (cwd: string, mode: string | null = "write", facts: object = FACTS) =>
    sandboxCovers(facts, mode, cwd, own);
  return { at, own, covers };
}

describe("whether a sandbox could write batolin's own", () => {
  // Fails if a working directory that holds one of batolin's, or is in one, passes; or one beside
  // them, or named like one, does not.
  it("both ways, for the data directory, the program and Node.js", (t) => {
    const p = place(t);
    for (const [cwd, what] of [
      ["home", "data directory"],
      ["home/.batolin", "data directory"],
      ["home/.batolin/probe", "data directory"],
      ["opt/batolin", "program"],
      ["opt/batolin/src", "program"],
      ["opt/node", "Node.js"],
      [".", "data directory"],
    ] as const) {
      const why = p.covers(p.at(cwd)) ?? "";
      assert.ok(why.includes(what), `${cwd}: ${why}`);
      assert.match(why, /^give it another working directory/, "the remedy first");
    }
    mkdirSync(p.at("home/.batolin-notes"));
    for (const cwd of ["home/work", "home/.batolin-notes"]) assert.equal(p.covers(p.at(cwd)), null);
    // Not there: the host says so; below the data directory it is refused all the same.
    assert.equal(p.covers(p.at("home/gone")), null);
    assert.notEqual(p.covers(p.at("home/.batolin/gone")), null);
  });

  // Fails if another way to write the same directory passes: a link, or, where the file system
  // takes it, other capitals.
  it("the directory itself counts, however it is written", (t) => {
    const p = place(t);
    symlinkSync(p.at("home"), p.at("elsewhere"));
    assert.notEqual(p.covers(p.at("elsewhere")), null);
    assert.equal(p.covers(p.at("elsewhere/work")), null);
    const capitals = p.at("HOME");
    if (existsSync(capitals)) {
      assert.notEqual(p.covers(capitals), null);
      assert.notEqual(p.covers(p.at("home/.BATOLIN/probe")), null);
    }
  });

  // Fails if a mode that promises no sandbox, or writes nothing, is refused; or the host's own
  // default is not what counts when none is written.
  it("only modes that are a sandbox which writes; the host's own when none is written", (t) => {
    const p = place(t);
    assert.equal(p.covers(p.at("home"), "read"), null);
    assert.notEqual(p.covers(p.at("home"), null), null);
    assert.equal(p.covers(p.at("home"), null, { sandbox_write_modes: ["write"] }), null);
    assert.equal(p.covers(p.at("home"), "write", {}), null);
  });

  // Fails if what this process runs is not among batolin's own.
  it("batolin's own: the data directory, this program with what it needs, this Node.js", () => {
    const own = ownPaths("/data").map((o) => o.path.replace(/\/$/, ""));
    const here = dirname(dirname(fileURLToPath(import.meta.url)));
    assert.ok(own.includes("/data") && own.includes(here) && own.includes(process.execPath));
    const protocol = join(dirname(here), "protocol");
    assert.ok(own.map((o) => (existsSync(o) ? realpathSync(o) : o)).includes(protocol));
  });
});

describe("batolin's own hosts", () => {
  // Fails if dsh, which writes its workspace when no preset is named, is not judged by that.
  it("dsh in its workspace-write, named or not; Claude Code has no sandbox of its own", (t) => {
    const p = place(t);
    const judge = (host: string, mode: string | null) =>
      sandboxCovers(builtinSeatFacts(host), mode, p.at("home"), p.own) !== null;
    assert.deepEqual(
      ["workspace-write", null, "read-only", "danger-full-access"].map((m) => judge("dsh", m)),
      [true, true, false, false],
    );
    for (const m of [null, "plan", "acceptEdits"]) assert.equal(judge("claude-code", m), false);
  });

  // Fails if the declaration's fields are dropped, or ones naming an unknown mode are taken.
  it("the declaration's two fields", async (t) => {
    const sb = new Sandbox(t);
    const { inProcessWithStore, identity } = await import("./helpers.ts");
    const { localParts } = await import("../src/local/process.ts");
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const say = async (over: Record<string, unknown>) => {
      const conn = await sb.raw();
      t.after(() => conn.close());
      const base = { ...testDeclaration("x"), permission_modes: ["look", "write"] };
      const client = { kind: "adapter", version: "0" };
      return conn.helloReply({ client, adapter: { ...base, ...over } });
    };
    for (const over of [
      { sandbox_write_modes: ["peek"] },
      { sandbox_write_modes: "write" },
      { default_permission_mode: "peek" },
      { default_permission_mode: 1 },
    ]) {
      const r = await say(over);
      assert.equal((r["error"] as { code: string })?.code, "bad_request", JSON.stringify(over));
    }
    assert.equal((await say(FACTS))["ok"], true);
    const d = local.declarations.get("x");
    assert.deepEqual([d?.sandbox_write_modes, d?.default_permission_mode], [["write"], "write"]);
  });

  // Fails if doctor leaves out a declared seat, or a wildcard one, before either is tried.
  it("doctor: declared seats and wildcard ones", (t) => {
    const p = place(t);
    const seat = (name: unknown, cwd: string, mode?: string, kind = "dsh") => ({
      line: "default",
      name,
      kind,
      run: "on_message",
      start: {
        argv: [kind],
        cwd,
        prompt: "p",
        ...(mode === undefined ? {} : { permission_mode: mode }),
      },
    });
    const { config, problems } = validateConfig(
      JSON.stringify({
        version: 1,
        seats: [
          seat("bad", p.at("home")),
          seat({ prefix: "wk-" }, p.at("home")),
          seat("fine", p.at("home/work")),
          seat("reads", p.at("home"), "read-only"),
          seat("claude", p.at("home"), undefined, "claude-code"),
        ],
      }),
    );
    assert.ok(config, JSON.stringify(problems));
    const found = coveringChecks(config, p.own);
    assert.deepEqual(
      found.map((c) => [c.level, c.code, c["seat"]]),
      [
        ["warning", "sandbox_covers_batolin", "bad"],
        ["warning", "sandbox_covers_batolin", "wk-…"],
      ],
    );
    assert.match(found[0]?.message ?? "", /^seat bad on line default is not started: give it/);
  });
});
