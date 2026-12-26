// The sandbox of a Codex seat (adapters/codex/sandbox.ts): the options batolin gives on every
// start, those a seat may not write itself, and where its Codex home and codex may be.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { runInfo } from "../src/adapters/codex/adapter.ts";
import { runBatch } from "../src/adapters/codex/batch.ts";
import { sandboxArgs, sandboxOption } from "../src/adapters/codex/sandbox.ts";
import { fakeCodex } from "./fake-codex.ts";
import { until, writeFileSync } from "./helpers.ts";

const root = (t: TestContext) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-cxsb-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
/** The directories a run marks as not trusted. */
const untrusted = (args: string[]) => {
  const value = args.find((a) => a.startsWith("projects=")) ?? "";
  return [...value.matchAll(/("(?:[^"\\]|\\.)*")=\{trust_level="untrusted"\}/g)].map(
    (m) => JSON.parse(m[1] as string) as string,
  );
};

// Fails if a part of the sandbox is left to Codex's settings files.
test("both modes with a sandbox: everything that settles it is given", () => {
  for (const mode of ["read-only", "workspace-write"]) {
    const args = sandboxArgs(mode, "/srv");
    assert.deepEqual(args.slice(0, 2), ["-s", mode]);
    for (const given of [
      "sandbox_workspace_write.network_access=false",
      "sandbox_workspace_write.writable_roots=[]",
      'approval_policy="never"',
    ]) {
      assert.equal(args[args.indexOf(given) - 1], "-c", given);
    }
    assert.ok(args.includes("--ignore-rules"));
  }
  assert.deepEqual(sandboxArgs("danger-full-access", "/srv"), ["-s", "danger-full-access"]);
});

// Fails if a seat with an endpoint of its own is run in another mode than it declares, is let reach
// anything besides that socket, or loses one of the rest; if two seats' profiles share a name, or
// one is a name a person's settings could have; or if the mode is given twice, which Codex refuses.
test("one socket let through: the same mode as a profile, and nothing more", () => {
  const socket = "/data/s/0123456789abcdef01.sock";
  for (const [mode, base] of [
    ["read-only", ":read-only"],
    ["workspace-write", ":workspace"],
  ] as const) {
    const args = sandboxArgs(mode, "/srv", socket);
    const values = args.flatMap((a, i) => (args[i - 1] === "-c" ? [a] : []));
    const name = /^default_permissions="(batolin_[0-9a-f]{24})"$/.exec(
      values.find((v) => v.startsWith("default_permissions=")) ?? "",
    )?.[1];
    assert.ok(name !== undefined, values.join("\n"));
    assert.deepEqual(
      values.filter((v) => v.startsWith("permissions.")),
      [
        `permissions.${name}={extends="${base}",network={enabled=true,unix_sockets={"${socket}"="allow"}}}`,
      ],
    );
    assert.ok(values.includes("features.network_proxy=true"));
    assert.equal(args.includes("-s"), false);
    // What is not the mode is as without one.
    const rest = sandboxArgs(mode, "/srv").slice(2);
    assert.deepEqual(args.slice(-rest.length), rest);
    const other = sandboxArgs(mode, "/srv", "/data/s/other.sock");
    assert.equal(other.includes(`default_permissions="${name}"`), false, "a name of its own");
  }
  const open = ["-s", "danger-full-access"];
  assert.deepEqual(sandboxArgs("danger-full-access", "/srv", socket), open);
});

// Fails if a batch whose endpoint is gone names it all the same, or one whose endpoint is there
// does not.
test("a batch: the endpoint let through while it is there", async (t) => {
  const f = fakeCodex(t);
  const socket = join(f.repo, "..", "own.sock");
  const o = {
    ...{ exe: f.exe, env: { PATH: "/usr/bin:/bin", CODEX_HOME: f.home }, cwd: f.repo },
    ...{ sandbox: "read-only", model: null, prompt: "go", resume: null, timeoutMs: 10_000 },
    socket,
  };
  await runBatch(o);
  writeFileSync(socket, "");
  await runBatch(o);
  const [gone, there] = f.calls().map((c) => c.argv.join(" "));
  assert.match(gone ?? "", / -s read-only /);
  assert.doesNotMatch(gone ?? "", /own\.sock|default_permissions/);
  assert.match(there ?? "", /unix_sockets=\{".*own\.sock"="allow"\}/);
  assert.doesNotMatch(there ?? "", / -s /);
});

// Fails if the repository's own .codex, in the working directory or any above it, is read.
test("the repository's .codex is not read, in any directory on the way up", (t) => {
  const dir = root(t);
  const sub = join(dir, 'a "quoted" repo', "packages", "x");
  mkdirSync(sub, { recursive: true });
  const link = join(dir, "link");
  symlinkSync(sub, link);
  for (const mode of ["read-only", "workspace-write"]) {
    const marked = untrusted(sandboxArgs(mode, sub));
    for (const d of [sub, join(sub, ".."), join(sub, "..", ".."), dir, "/"]) {
      assert.ok(marked.includes(d), `${mode} ${d}`);
    }
    // Reached by a link: by its real path, and as it is given.
    const linked = untrusted(sandboxArgs(mode, link));
    assert.ok(linked.includes(sub) && linked.includes(link) && linked.includes(dir));
  }
});

// Fails if a seat's own options may settle the sandbox: that is start.permission_mode's.
test("start.argv: what settles the sandbox is refused, in every way to write it", () => {
  for (const args of [
    ["--yolo"],
    ["--dangerously-bypass-approvals-and-sandbox"],
    ["--approve-for-me"],
    // Of Codex 0.180.0: the setting approvals_reviewer, as an option.
    ["--approvals-reviewer", "auto-review"],
    ["--approvals-reviewer=user"],
    ["--not-so-yolo"],
    ["-s", "danger-full-access"],
    ["-sdanger-full-access"],
    ["--sandbox=danger-full-access"],
    ["--add-dir", "/x"],
    ["--profile", "open"],
    ["-p", "open"],
    ["-popen"],
    ["--trust"],
    ["--worktree"],
    ["--cd", "/x"],
    ["-C", "/x"],
    ["--dangerously-bypass-hook-trust"],
    ["--enable", "network_proxy"],
    ["--enable=use_legacy_landlock"],
    ["--disable", "network_proxy"],
    ["--remote", "ws://x"],
    ["--oss", "--"],
    ["-c", 'sandbox_mode="danger-full-access"'],
    ["-c", ' sandbox_mode = "danger-full-access"'],
    ["-csandbox_mode=x"],
    ["-c=default_permissions=x"],
    ["--config", 'default_permissions="open"'],
    ["--config=sandbox_workspace_write.network_access=true"],
    ["-c", "sandbox_workspace_write={network_access=true}"],
    ["-c", "permissions.open={}"],
    ["-c", 'approval_policy="on-request"'],
    ["-c", 'approvals_reviewer="auto_review"'],
    ["-c", 'projects."/x".trust_level="trusted"'],
    ["-c", "features.network_proxy=true"],
    ["-c", "features={network_proxy=true}"],
    ["-c", "use_legacy_landlock=true"],
  ]) {
    assert.notEqual(sandboxOption(args), null, args.join(" "));
    const start = {
      argv: ["codex", ...args],
      cwd: "/w",
      permission_mode: null,
      prompt: "",
      env: {},
    };
    assert.match(String(runInfo(start)), /write start\.permission_mode \(danger-full-access for/);
  }
  for (const args of [
    [],
    ["--skip-git-repo-check"],
    ["-c", 'model_reasoning_effort="low"'],
    ["-c", "features.goals=true"],
    ["--enable", "goals"],
    ["--disable=goals"],
    ["-c", "sandbox_modest=1"],
    ["--config=tui.theme=x"],
    ["--oss", "-m", "x"],
  ]) {
    assert.equal(sandboxOption(args), null, args.join(" "));
  }
});

// Fails if what a batch started goes on after a stop that Codex itself did not heed.
test("Codex killed: the commands it started end with it", async (t) => {
  const f = fakeCodex(t, { hang: true, stubborn: true, command: true });
  const c = new AbortController();
  const running = runBatch({
    exe: f.exe,
    env: { PATH: "/usr/bin:/bin", CODEX_HOME: f.home },
    cwd: f.repo,
    sandbox: "read-only",
    model: null,
    prompt: "go",
    resume: null,
    timeoutMs: 20_000,
    killGraceMs: 300,
    signal: c.signal,
  });
  await until(() => f.command() > 0);
  const pid = f.command();
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(alive(), true);
  c.abort();
  const r = await running;
  assert.equal(r.signal, "SIGKILL");
  await until(() => !alive());
});
