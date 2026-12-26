// A seat whose sandbox could write batolin's own is not started (4.8; local/sandbox-cover.ts).

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { AdapterDeclaration } from "../src/adapters/claude-code/types.ts";
import { declaration } from "../src/adapters/dsh/declaration.ts";
import { coveringChecks } from "../src/cli/commands/doctor.ts";
import { BUILTIN_HOSTS } from "../src/local/builtin-adapters.ts";
import { guardedBy, ownPaths, sandboxCovers } from "../src/local/sandbox-cover.ts";
import { builtinSeatFacts, sandboxFacts } from "../src/local/seat-session.ts";
import { validateConfig } from "../src/protocol/config.ts";
import { Sandbox, testDeclaration, writeFileSync } from "./helpers.ts";

const FACTS = { sandbox_write_modes: ["write"], default_permission_mode: "write" };

function place(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-cover-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (...p: string[]) => join(root, ...p);
  for (const d of ["tmp", "home/.batolin/probe", "home/work", "opt/node", "opt/batolin/src"]) {
    mkdirSync(at(d), { recursive: true });
  }
  writeFileSync(at("opt/node/node"), "");
  const own = [
    { what: "batolin's data directory", path: at("home/.batolin") },
    { what: "batolin's program", path: at("opt/batolin") },
    { what: "the Node.js that runs batolin", path: at("opt/node/node") },
  ];
  const guarded = {
    own,
    env: { TMPDIR: at("tmp"), PATH: "/nowhere" },
    hostExe: () => null,
    tmp: at("tmp"),
  };
  const covers = (cwd: string, permission_mode: string | null = "write", facts: object = FACTS) =>
    sandboxCovers("x", facts, { argv: ["x"], cwd, permission_mode }, guarded);
  return { at, own, guarded, covers };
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
      // Nobody is told to do without the sandbox.
      assert.match(why, /, or a read-only mode if it changes no files: from /);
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

  // Fails if one of batolin's in a temporary directory passes, which such a sandbox writes
  // wherever the seat works; or a temporary directory below one of batolin's is taken for that.
  it("the temporary directories of the instance", (t) => {
    const p = place(t);
    const from = (start: object, env: Record<string, string> = {}) =>
      sandboxCovers(
        "x",
        FACTS,
        { argv: ["x"], cwd: p.at("home/work"), permission_mode: null, ...start },
        { ...p.guarded, env: { ...p.guarded.env, ...env } },
      );
    assert.equal(from({}), null);
    assert.match(from({}, { TMPDIR: p.at("home") }) ?? "", /data directory/);
    assert.equal(from({ env: { TMPDIR: p.at("tmp") } }, { TMPDIR: p.at("home") }), null);
    assert.match(from({ env: { TMP: p.at("opt/batolin") } }) ?? "", /program/);
    // Of the local process's own only what the seat is handed.
    assert.equal(from({}, { TEMP: p.at("home") }), null);
    assert.match(from({ env_pass: ["TEMP"] }, { TEMP: p.at("home") }) ?? "", /data directory/);
    assert.equal(from({ env: { TMPDIR: p.at("home/.batolin/probe") } }), null);
  });

  // Fails if a seat that can write the whole home directory is started, batolin's own all being
  // elsewhere: the person's, or the one it is given; or one that works in a project there is not.
  it("the home directory", (t) => {
    const p = place(t);
    for (const d of ["me/project", "other"]) mkdirSync(p.at(d), { recursive: true });
    const guarded = { ...p.guarded, env: { ...p.guarded.env, HOME: p.at("me") } };
    const from = (cwd: string, env: Record<string, string> = {}) =>
      sandboxCovers(
        "x",
        FACTS,
        { argv: ["x"], cwd: p.at(cwd), permission_mode: null, env },
        guarded,
      );
    assert.equal(from("me/project"), null);
    assert.equal(from("other"), null);
    assert.match(from("me") ?? "", /could write your home directory, .*\/me$/);
    assert.match(from("other", { HOME: p.at("other") }) ?? "", /home directory, .*\/other$/);
    assert.match(from("me", { HOME: p.at("other") }) ?? "", /home directory, .*\/me$/);
  });

  // Fails if a seat runs its host from where it can write, however the host is named: by a path,
  // as recorded, or on PATH; or one elsewhere is refused.
  it("the host's own program", (t) => {
    const p = place(t);
    for (const d of ["home/work/bin", "tools"]) {
      mkdirSync(p.at(d), { recursive: true });
      writeFileSync(p.at(d, "x"), "");
    }
    symlinkSync(p.at("home/work/bin/x"), p.at("tools/linked"));
    const from = (argv0: string, recorded: string | null = null, PATH = "/nowhere") =>
      sandboxCovers(
        "x",
        FACTS,
        { argv: [argv0], cwd: p.at("home/work"), permission_mode: null },
        { ...p.guarded, env: { PATH }, hostExe: () => recorded },
      );
    const inWork = p.at("home/work/bin/x");
    for (const why of [
      from(inWork),
      from("./bin/x"),
      from(p.at("tools/linked")),
      from("x", inWork),
      from("linked", null, p.at("tools")),
    ]) {
      assert.match(why ?? "", /could write the x it runs, /);
    }
    assert.equal(from(p.at("tools/x")), null);
    assert.equal(from("x", p.at("tools/x")), null);
    // Its PATH does not hold the one it can write.
    assert.equal(from("x", null, `${p.at("home/work/bin")}:${p.at("tools")}`), null);
    assert.equal(from("other", inWork), null, "not what is recorded");
    assert.equal(from("x"), null, "not found: the host's adapter says so");
  });

  // Fails if the Node.js beside the host passes, a link into the working directory.
  it("the Node.js beside the host's program", (t) => {
    const p = place(t);
    for (const d of ["home/work/bin", "tools", "plain"]) mkdirSync(p.at(d), { recursive: true });
    for (const f of ["home/work/bin/node", "tools/x", "plain/x", "plain/node"]) {
      writeFileSync(p.at(f), "");
    }
    symlinkSync(p.at("home/work/bin/node"), p.at("tools/node"));
    const from = (argv0: string) =>
      sandboxCovers(
        "x",
        FACTS,
        { argv: [argv0], cwd: p.at("home/work"), permission_mode: null },
        p.guarded,
      );
    assert.match(from(p.at("tools/x")) ?? "", /could write the Node\.js beside the x it runs, /);
    assert.equal(from(p.at("plain/x")), null);
  });

  // Fails if a seat can write what its host loads outside the sandbox: its account directory, the
  // one it names or the host's own, or a file of it kept in the working directory; or one with it
  // elsewhere, or that works in a worktree the host keeps there, is refused.
  it("its account directory", (t) => {
    const p = place(t);
    for (const d of ["home/.dsh/profiles", "home/.dsh/worktrees/a", "home/work/acc", "acc"]) {
      mkdirSync(p.at(d), { recursive: true });
    }
    const guarded = {
      ...guardedBy(p.at("home/.batolin"), { HOME: p.at("home"), PATH: "/nowhere" }),
      ...{ own: p.own, hostExe: () => null, tmp: p.at("tmp") },
    };
    const from = (cwd: string, start: object = {}) =>
      sandboxCovers(
        "dsh",
        builtinSeatFacts("dsh"),
        { argv: ["dsh"], cwd: p.at(cwd), permission_mode: null, ...start },
        guarded,
      );
    const named = (dir: string) => ({ env: { DSH_HOME: p.at(dir) } });
    const why = /could write its account directory, /;
    assert.equal(from("home/work"), null);
    assert.equal(from("home/.dsh/worktrees/a"), null);
    assert.equal(from("home/work", named("acc")), null);
    assert.match(from("home/.dsh") ?? "", why);
    assert.match(from("home/.dsh/profiles") ?? "", why);
    assert.match(from("home/work", named("home/work/acc")) ?? "", why);
    assert.match(from("acc", named("acc")) ?? "", why);
    // By a link in the working directory, which the session can turn elsewhere.
    symlinkSync(p.at("acc"), p.at("home/work/link"));
    assert.match(from("home/work", named("home/work/link")) ?? "", why);
    // What is in it by a link, also to what is not there yet.
    symlinkSync(p.at("home/work/plugins"), p.at("acc/plugins"));
    const linked = from("home/work", named("acc")) ?? "";
    assert.match(linked, /could write what its account directory has by a link, .*acc\/plugins$/);
    // Also for one that works in a worktree the host keeps there.
    mkdirSync(p.at("acc/worktrees/b"), { recursive: true });
    assert.equal(from("acc/worktrees/b", named("acc")), null);
    symlinkSync(p.at("acc/worktrees/b/x"), p.at("acc/config"));
    assert.match(from("acc/worktrees/b", named("acc")) ?? "", /has by a link, .*acc\/config$/);
    // Written as if in there, or a link in a worktree, which its session can make: neither is.
    mkdirSync(p.at("home/.dsh/profiles/web"));
    symlinkSync(p.at("home/.dsh/profiles/web"), p.at("home/.dsh/worktrees/a/sub"));
    const written = `${p.at("home/.dsh/worktrees")}/../profiles/web`;
    assert.match(from("home/work", { cwd: written }) ?? "", why);
    assert.match(from("home/.dsh/worktrees/a/sub") ?? "", why);
    assert.match(from("home/.dsh/worktrees") ?? "", why, "all of them");
    // A relative one is from its working directory.
    assert.match(from("home/work", { env: { DSH_HOME: "acc" } }) ?? "", why);
    // Handed on from the local process's environment.
    const passed = { ...guarded, env: { ...guarded.env, DSH_HOME: p.at("home/work/acc") } };
    const start = { argv: ["dsh"], cwd: p.at("home/work"), permission_mode: null };
    const judge = (more: object) =>
      sandboxCovers("dsh", builtinSeatFacts("dsh"), { ...start, ...more }, passed);
    assert.match(judge({ env_pass: ["DSH_HOME"] }) ?? "", why);
    assert.equal(judge({}), null);
  });

  // Fails if a seat that works among the modules this process runs is started, by its declared
  // place in a checkout or below it, or one that holds them; or one beside them is not.
  it("batolin's own: the data directory, its modules, this Node.js", () => {
    const own = ownPaths("/data");
    assert.ok(own.some((o) => o.path === "/data") && own.some((o) => o.path === process.execPath));
    const here = dirname(dirname(fileURLToPath(import.meta.url)));
    const protocol = join(dirname(here), "protocol");
    // Not the same path, there being nothing at either.
    const elsewhere = {
      ...{ env: { TMPDIR: "/none/a", HOME: "/none/b" }, tmp: "/none/a" },
      hostExe: () => null,
    };
    const from = (cwd: string) =>
      sandboxCovers(
        "x",
        FACTS,
        { argv: ["x"], cwd, permission_mode: null },
        { ...elsewhere, own: own.filter((o) => o.path !== process.execPath) },
      );
    // Also where the link to the package it is made with is, which such a seat could turn.
    const inIt = [here, join(here, "src"), join(here, "src/local"), join(protocol, "src")];
    const links = [join(here, "node_modules"), join(here, "node_modules/@fluxvita")];
    for (const cwd of [...inIt, ...links]) {
      assert.match(from(cwd) ?? "", /could write batolin's program, /, cwd);
    }
    for (const cwd of [join(here, "test"), join(protocol, "test"), join(here, "../../docs")]) {
      assert.equal(from(cwd), null, cwd);
    }
  });
});

describe("batolin's own hosts", () => {
  // Fails if dsh, which writes its workspace when no preset is named, is not judged by that.
  it("dsh in its workspace-write, named or not; Claude Code has no sandbox of its own", (t) => {
    const p = place(t);
    const judge = (host: string, mode: string | null) =>
      sandboxCovers(
        host,
        builtinSeatFacts(host),
        { argv: [host], cwd: p.at("home"), permission_mode: mode },
        p.guarded,
      ) !== null;
    assert.deepEqual(
      ["workspace-write", null, "read-only", "danger-full-access"].map((m) => judge("dsh", m)),
      [true, true, false, false],
    );
    for (const m of [null, "plan", "acceptEdits"]) assert.equal(judge("claude-code", m), false);
  });

  // Fails if a Codex seat that may write its working directory is started with its own CODEX_HOME,
  // named or the host's, or its codex in there; or a read-only one, its own default, is judged.
  it("Codex in its workspace-write: its CODEX_HOME and codex", (t) => {
    const p = place(t);
    for (const d of ["home/.codex", "home/work/acc", "home/work/bin"]) {
      mkdirSync(p.at(d), { recursive: true });
    }
    writeFileSync(p.at("home/work/bin/codex"), "");
    const guarded = {
      ...guardedBy(p.at("home/.batolin"), { HOME: p.at("home"), PATH: "/nowhere" }),
      ...{ own: p.own, hostExe: () => null, tmp: p.at("tmp") },
    };
    const from = (cwd: string, mode: string | null, env = {}, argv = ["codex"]) =>
      sandboxCovers(
        "codex",
        sandboxFacts("codex", undefined),
        { argv, cwd: p.at(cwd), permission_mode: mode, env },
        guarded,
      );
    const inWork = { CODEX_HOME: p.at("home/work/acc") };
    assert.equal(from("home/work", "workspace-write"), null);
    assert.match(from("home/work", "workspace-write", inWork) ?? "", /its account directory, /);
    assert.match(from("home/.codex", "workspace-write") ?? "", /its account directory, /);
    const itself = [p.at("home/work/bin/codex")];
    assert.match(from("home/work", "workspace-write", {}, itself) ?? "", /the codex it runs, /);
    for (const mode of [null, "read-only", "danger-full-access"]) {
      assert.equal(from("home/work", mode, inWork), null, String(mode));
    }
  });

  // Fails if a mode of a host of batolin's own is in none of these: one that keeps a session to its
  // working directory, by a sandbox or by rules, and is not declared so would not be judged at all.
  it("every mode is said to be one or another", () => {
    // Those that keep a session to nothing: a person is asked, or chose that nobody is.
    const free: Record<string, string[]> = {
      "claude-code": ["acceptEdits", "auto", "bypassPermissions", "dontAsk", "manual"],
      dsh: ["danger-full-access"],
      codex: ["danger-full-access"],
      opencode: ["full"],
    };
    for (const host of BUILTIN_HOSTS) {
      const d = builtinSeatFacts(host) as Partial<AdapterDeclaration>;
      const kept = [
        ...(d.read_only_permission_modes ?? []),
        ...(d.sandbox_write_modes ?? []),
        ...(d.guarded_write_modes ?? []),
      ];
      const all = [...kept, ...(free[host] ?? [])].sort();
      assert.deepEqual(all, [...(d.permission_modes ?? [])].sort(), host);
    }
  });

  // Fails if an OpenCode seat that changes files works where batolin's own files are, or what OpenCode
  // loads outside its rules; is told of a sandbox it has not; or is kept from a temporary directory,
  // which its rules do not let it write; or if one that only reads, or in full mode, is judged.
  it("OpenCode in edit: batolin's own and OpenCode's, by its rules", (t) => {
    const p = place(t);
    for (const d of ["home/.config/opencode", "home/work/data", "tmp/work"]) {
      mkdirSync(p.at(d), { recursive: true });
    }
    const guarded = {
      ...guardedBy(p.at("home/.batolin"), { HOME: p.at("home"), PATH: "/nowhere" }),
      ...{ own: p.own, hostExe: () => null, tmp: p.at("tmp") },
    };
    const from = (cwd: string, mode: string | null = "edit", env = {}, o = guarded) =>
      sandboxCovers(
        "opencode",
        sandboxFacts("opencode", undefined),
        { argv: ["opencode"], cwd: p.at(cwd), permission_mode: mode, env },
        o,
      );
    assert.equal(from("home/work"), null);
    assert.equal(from("tmp/work"), null);
    for (const [cwd, what] of [
      ["home/.batolin", /its mode \(edit\) could write batolin's data directory, /],
      ["opt/batolin/src", /batolin's program, /],
      ["home/.config", /its account directory, .*opencode$/],
      ["home/.config/opencode", /its account directory, /],
    ] as const) {
      assert.match(from(cwd) ?? "", what);
      assert.doesNotMatch(from(cwd) ?? "", /sandbox/);
      for (const mode of [null, "read-only", "full"]) assert.equal(from(cwd, mode), null, cwd);
    }
    const env = { XDG_DATA_HOME: p.at("home/work/data") };
    assert.match(from("home/work", "edit", env) ?? "", /its account directory, /);
    // The data directory in a temporary one: its rules do not reach there.
    const own = [{ what: "batolin's data directory", path: p.at("tmp/data") }];
    assert.equal(from("home/work", "edit", {}, { ...guarded, own }), null);
  });

  // Fails if a mode in dsh's own variable decides (whether it does anything is the profile's), or
  // the person is not told where to write it; or is with nothing there, or a mode written.
  it("a mode in the host's own variable: not read, but said", (t) => {
    const p = place(t);
    const judge = (
      env: Record<string, string>,
      permission_mode: string | null = null,
      env_pass: string[] = [],
    ) =>
      sandboxCovers(
        "dsh",
        builtinSeatFacts("dsh"),
        { argv: ["dsh"], cwd: p.at("home"), permission_mode, env, env_pass },
        p.guarded,
      ) ?? "";
    const hint =
      /takes this seat as workspace-write\. If .* write that mode as start\.permission_mode$/;
    assert.match(judge({ DSH_PERMISSION_MODE: "read-only" }), hint);
    assert.match(judge({}, null, ["DSH_PERMISSION_MODE"]), hint, "handed on: whatever its value");
    for (const none of [
      judge({}),
      judge({ DSH_PERMISSION_MODE: "read-only" }, "workspace-write"),
    ]) {
      assert.match(none, /could write/);
      assert.doesNotMatch(none, hint);
    }
  });

  // Fails if a declaration that says less than batolin knows of the host, an external adapter's or
  // an older one, loosens the rule; or another host's is not taken as it is.
  it("a declaration that says less does not loosen it", () => {
    const strict = {
      ...{ sandbox_write_modes: ["workspace-write"], guarded_write_modes: [] },
      default_permission_mode: "workspace-write",
    };
    const loose = { sandbox_write_modes: [], default_permission_mode: "read-only" };
    for (const declared of [undefined, {}, loose]) {
      assert.deepEqual(sandboxFacts("dsh", declared), strict);
    }
    assert.deepEqual(sandboxFacts("x", FACTS), { ...FACTS, guarded_write_modes: [] });
    const none = { sandbox_write_modes: [], guarded_write_modes: [] };
    assert.deepEqual(sandboxFacts("x", undefined), none);
    const less = { guarded_write_modes: [] };
    assert.deepEqual(sandboxFacts("opencode", less).guarded_write_modes, ["edit"]);
  });

  // Fails if the declaration's fields are dropped, or ones naming an unknown mode are taken.
  it("the declaration's fields", async (t) => {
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
      { guarded_write_modes: ["peek"] },
      { seat_socket_for: "session" },
      { default_permission_mode: "peek" },
      { default_permission_mode: 1 },
    ]) {
      const r = await say(over);
      assert.equal((r["error"] as { code: string })?.code, "bad_request", JSON.stringify(over));
    }
    const more = { guarded_write_modes: ["look"], seat_socket_for: "tool" };
    assert.equal((await say({ ...FACTS, ...more }))["ok"], true);
    const d = local.declarations.get("x");
    assert.deepEqual([d?.sandbox_write_modes, d?.default_permission_mode], [["write"], "write"]);
    assert.deepEqual([d?.guarded_write_modes, d?.seat_socket_for], [["look"], "tool"]);
  });

  // Fails if the local process does not judge the seats it starts by this.
  it("the local process: such a seat's state says why, another's does not", async (t) => {
    const sb = new Sandbox(t);
    const { inProcessWithStore, identity } = await import("./helpers.ts");
    const { localParts } = await import("../src/local/process.ts");
    const seat = (name: string, permission_mode: string) => ({
      ...{ line: "default", name, kind: "dsh", run: "always" },
      start: { argv: ["dsh"], cwd: sb.home, prompt: "p", permission_mode },
    });
    writeFileSync(
      join(sb.home, "config.json"),
      JSON.stringify({
        version: 1,
        // Its account taken in, which is looked at first.
        adapters: { dsh: { env: {} } },
        seats: [seat("bad", "workspace-write"), seat("reads", "read-only")],
      }),
      { mode: 0o600 },
    );
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const adapter = await sb.raw();
    t.after(() => adapter.close());
    const said = await adapter.helloReply({
      client: { kind: "adapter", version: "0" },
      adapter: declaration(),
    });
    assert.equal(said["ok"], true, JSON.stringify(said));
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.helloReply({});
    const reply = await conn.request("status.get", {});
    const states = reply["result"] as {
      seat: string;
      launcher: { reason?: string; message?: string } | null;
    }[];
    const of = (name: string) => states.find((x) => x.seat === name)?.launcher;
    assert.equal(of("bad")?.reason, "sandbox_covers_batolin", JSON.stringify(reply));
    assert.match(of("bad")?.message ?? "", /^give it another working directory/);
    assert.notEqual(of("reads")?.reason, "sandbox_covers_batolin");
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
    const found = coveringChecks("en", config, p.guarded);
    assert.deepEqual(
      found.map((c) => [c.level, c.code, c["seat"]]),
      [
        ["error", "sandbox_covers_batolin", "bad"],
        ["error", "sandbox_covers_batolin", "wk-…"],
      ],
    );
    assert.match(found[0]?.message ?? "", /^seat bad on line default is not started: give it/);
  });
});
