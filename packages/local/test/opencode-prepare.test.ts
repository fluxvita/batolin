// What is looked at before a batch of an OpenCode seat (decision 0027), with a stand-in for
// OpenCode's answers. No real host is ever run.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Look } from "../src/adapters/opencode/look.ts";
import { type Ask, asking, prepare, type Seat } from "../src/adapters/opencode/prepare.ts";
import type { Rule } from "../src/adapters/opencode/rules.ts";

const FILE = "/Users/alice/.config/opencode/opencode.json";
interface Theirs {
  version?: string | null;
  config?: Record<string, unknown>;
  /** Rules of the person's agents. */
  agents?: Record<string, Rule[]>;
  /** The logins that bring settings of their own. */
  accounts?: string[] | null;
  /** Passes the rules in its environment over. */
  deaf?: boolean;
}

/** OpenCode as it answers: the person's configuration, then the one in the environment. */
function opencode(theirs: Theirs = {}) {
  const asked: string[] = [];
  const ask: Ask = async (args) => {
    asked.push(args.join(" "));
    return theirs.version === undefined ? "2.6.7\n" : theirs.version;
  };
  const look: Look = async (env) => {
    asked.push("look");
    const ours = JSON.parse(env["OPENCODE_CONFIG_CONTENT"] ?? "{}") as {
      permissions?: Rule[];
      agents?: Record<string, { permissions: Rule[] }>;
    };
    const base: Rule[] = [{ action: "*", resource: "*", effect: "allow" }];
    const given = theirs.deaf ? {} : ours;
    const names = new Set(["build", "general", ...Object.keys(theirs.agents ?? {})]);
    return {
      config: [{ path: FILE, info: theirs.config ?? {} }, { info: ours }],
      agents: [...names].map((id) => ({
        id,
        permissions: [
          ...base,
          ...(given.permissions ?? []),
          ...(theirs.agents?.[id] ?? []),
          ...(given.agents?.[id]?.permissions ?? []),
        ],
      })),
      accounts: theirs.accounts === undefined ? [] : theirs.accounts,
    };
  };
  return { with: [ask, look] as const, ask, look, asked };
}

function seat(t: TestContext, mode: Seat["mode"]): Seat {
  const cwd = mkdtempSync(join(tmpdir(), "bl-opencode-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return { exe: "opencode", cwd, env: { PATH: "/bin", HOME: "/Users/alice" }, mode };
}
const content = (env: Record<string, string>) =>
  JSON.parse(env["OPENCODE_CONFIG_CONTENT"] ?? "") as {
    permissions: Rule[];
    agents: Record<string, unknown>;
  };

// Fails if a program that is there and fails is told without its path or without what to do, or with
// words of its own, which may have secrets in them.
test("a program that does not run: which, and how to see why; not its own words", async (t) => {
  const s = seat(t, "read-only");
  const exe = join(s.cwd, "opencode");
  writeFileSync(exe, "#!/bin/sh\necho made-up-secret\necho made-up-secret >&2\nexit 1\n", {
    mode: 0o700,
  });
  const its = { ...s, exe };
  const r = await prepare(its, asking(its, t.signal), opencode().look);
  assert.equal(r, `its program ${exe} does not run: ${exe} --version in a terminal shows why`);
});

test("a seat's environment: its own, and the rules of its mode", async (t) => {
  for (const mode of ["read-only", "edit", "full"] as const) {
    const { ask, look, asked } = opencode();
    const r = await prepare(seat(t, mode), ask, look);
    assert.ok(typeof r === "object", String(r));
    assert.deepEqual([r.mode, r.notes, r.env["HOME"]], [mode, [], "/Users/alice"]);
    assert.equal(r.env["OPENCODE_CONFIG_PROJECT_DISABLE"], "1");
    assert.deepEqual(content(r.env).permissions[0], {
      ...{ action: "*", resource: "*", effect: "deny" },
    });
    assert.deepEqual(asked, ["--version", "look"]);
  }
});

test("edit: its directory is checked first; not done in time, it reads only", async (t) => {
  const s = seat(t, "edit");
  symlinkSync("/tmp", join(s.cwd, "out"));
  const r = await prepare(s, ...opencode().with);
  assert.ok(typeof r === "object");
  assert.ok(content(r.env).permissions.some((p) => p.action === "edit" && p.resource === "out/*"));
  mkdirSync(join(s.cwd, "closed"));
  chmodSync(join(s.cwd, "closed"), 0o000);
  const less = await prepare(s, ...opencode().with);
  chmodSync(join(s.cwd, "closed"), 0o700);
  assert.ok(typeof less === "object");
  assert.equal(less.mode, "read-only");
  assert.match(less.notes.join(), /^reading only: /);
  assert.ok(
    !content(less.env).permissions.some((p) => p.effect === "allow" && p.action === "edit"),
  );
});

// Fails if a directory with more to name than one variable holds is not started, with a reason that
// says nothing of it; if the agents of the person's, who each have the rules again, do not count; or
// if it may still change files.
test("edit: rules that would be too large: it reads only", async (t) => {
  const s = seat(t, "edit");
  for (let i = 0; i < 20; i++) symlinkSync("/tmp", join(s.cwd, `a-link-${i}`));
  const agents = { mine: [{ action: "*", resource: "*", effect: "allow" as const }] };
  const large = async (theirs: Theirs, most: number) => {
    const r = await prepare(s, ...opencode(theirs).with, most);
    assert.ok(typeof r === "object", String(r));
    const size = Buffer.byteLength(r.env["OPENCODE_CONFIG_CONTENT"] ?? "");
    const writes = content(r.env).permissions.some((p) => p.action === "edit");
    return { ...r, size, writes };
  };
  const alone = await large({}, 1 << 20);
  assert.deepEqual([alone.mode, alone.writes], ["edit", true]);
  for (const less of [
    await large({}, alone.size - 1),
    // Room for one agent's rules, and none for a second's.
    await large({ agents }, alone.size + 100),
  ]) {
    assert.deepEqual([less.mode, less.writes], ["read-only", false]);
    assert.match(less.notes.join(), /^reading only: .*too large$/);
    assert.ok(less.size < alone.size);
  }
  assert.equal((await large({ agents }, 1 << 20)).mode, "edit");
});

test("full: the person's MCP servers, but for those whose name does not do", async (t) => {
  const config = { mcp: { servers: { docs: {}, "a.b": {}, automation: {} } } };
  const r = await prepare(seat(t, "full"), ...opencode({ config }).with);
  assert.ok(typeof r === "object");
  const named = content(r.env).permissions.filter((p) => p.effect === "allow");
  assert.ok(named.some((p) => p.action === "docs_*"));
  assert.ok(!named.some((p) => /^(a\.b|automation)/.test(p.action)));
  assert.equal(r.notes.length, 2);
  for (const note of r.notes) assert.ok(note.includes(FILE), note);
  // In another mode they are not given, and nothing is said of them.
  const less = await prepare(seat(t, "read-only"), ...opencode({ config }).with);
  assert.deepEqual(typeof less === "object" && less.notes, []);
});

test("an agent of the person's with rules of its own gets the seat's too", async (t) => {
  const agents = { mine: [{ action: "*", resource: "*", effect: "allow" as const }] };
  const { ask, look, asked } = opencode({ agents });
  const r = await prepare(seat(t, "read-only"), ask, look);
  assert.ok(typeof r === "object", String(r));
  assert.deepEqual(Object.keys(content(r.env).agents), ["build", "mine"]);
  assert.equal(asked.filter((a) => a === "look").length, 2);
});

test("not started: why", async (t) => {
  const why = async (theirs: Theirs, mode: Seat["mode"] = "read-only") => {
    const r = await prepare(seat(t, mode), ...opencode(theirs).with);
    assert.equal(typeof r, "string", JSON.stringify(r));
    return r as string;
  };
  assert.match(
    await why({ version: null }),
    /^its program opencode does not run: opencode --version /,
  );
  assert.match(await why({ version: "opencode v3.0.0" }), /^OpenCode 3\.0\.0: /);
  const policies = [{ action: "tool.use", resource: "*", effect: "allow" }];
  for (const mode of ["read-only", "edit", "full"] as const)
    assert.ok((await why({ config: { policies } }, mode)).startsWith(`${FILE}: policies allow`));
  assert.match(
    await why({ deaf: true }),
    /^batolin's rules are not in effect for: build, general$/,
  );
  // Nor is its version asked with what the working directory has loaded.
  let first: Record<string, string> = {};
  const { ask, look } = opencode();
  const asks: Ask = async (_, env) => {
    first = env;
    return null;
  };
  await prepare(seat(t, "full"), asks, look);
  assert.equal(first["OPENCODE_CONFIG_PROJECT_DISABLE"], "1");
  assert.match(String(await prepare(seat(t, "full"), ask, async () => null)), /does not answer/);
  for (const mode of ["read-only", "edit"] as const)
    assert.match(await why({ accounts: ["opencode"] }, mode), /logged in to an OpenCode account/);
  // What it brings takes nothing from a seat that may do everything.
  const all = await prepare(seat(t, "full"), ...opencode({ accounts: ["opencode"] }).with);
  assert.ok(typeof all === "object", String(all));
  assert.match(await why({ accounts: null }), /does not list its logins$/);
});

test("asking a program: its output, or null; it is given no input, and not waited for", async (t) => {
  const { cwd } = seat(t, "full");
  const exe = join(cwd, "program");
  const script = '#!/bin/sh\n[ "$1" = no ] && exit 3\ncat\necho "$1 $MARK"; echo secret >&2\n';
  writeFileSync(exe, script, { mode: 0o755 });
  const ask = asking({ exe, cwd }, AbortSignal.timeout(20_000));
  assert.equal(await ask(["yes"], { MARK: "m", PATH: "/bin:/usr/bin" }), "yes m\n");
  assert.equal(await ask(["no"], { PATH: "/bin:/usr/bin" }), null);
  assert.equal(await asking({ exe: join(cwd, "none"), cwd }, AbortSignal.abort())(["x"], {}), null);
});
