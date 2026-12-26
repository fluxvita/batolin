// doctor's check of declared Codex seats (cli/commands/doctor.ts codexRepoChecks).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { codexRepoChecks, codexSandboxChecks } from "../src/cli/commands/doctor.ts";
import { validateConfig } from "../src/protocol/config.ts";

// Fails if a seat codex exec would refuse is not told of, or one it takes (in a repository, a
// worktree, given the option) is, or another host's.
test("a Codex seat in no git repository is told of before it starts", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-codexdoc-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = (name: string) => {
    mkdirSync(join(root, name), { recursive: true });
    return join(root, name);
  };
  dir("repo/.git");
  writeFileSync(join(dir("worktree"), ".git"), "gitdir: elsewhere\n");
  const plain = dir("plain");
  // Told by where a directory really is, not by the path to it.
  symlinkSync(dir("repo/linked-to"), join(plain, "into-repo"));
  symlinkSync(plain, join(root, "repo", "out-of-repo"));
  const seat = (name: unknown, cwd: string, argv = ["codex"], kind = "codex") => ({
    line: "default",
    name,
    kind,
    run: typeof name === "string" ? "manual" : "on_message",
    start: { argv, cwd, prompt: "go" },
  });
  const { config, problems } = validateConfig(
    JSON.stringify({
      version: 1,
      seats: [
        seat("bad", plain),
        seat({ prefix: "dev" }, plain),
        seat("inside", dir("repo/src/deep")),
        seat("into", join(plain, "into-repo")),
        seat("out", join(root, "repo", "out-of-repo")),
        seat("tree", join(root, "worktree")),
        seat("told", plain, ["codex", "--skip-git-repo-check"]),
        seat("gone", join(root, "none")),
        seat("claude", plain, ["claude"], "claude-code"),
      ],
    }),
  );
  assert.ok(config, JSON.stringify(problems));
  const found = codexRepoChecks("en", config);
  assert.deepEqual(
    found.map((f) => [f.level, f.code, f.message.split(" ").slice(0, 2).join(" ")]),
    [
      ["warning", "codex_no_repository", "seat bad"],
      ["warning", "codex_no_repository", "seat out"],
      ["warning", "codex_no_repository", "seat dev…"],
    ],
  );
  assert.match(found[0]?.message ?? "", /git init.*--skip-git-repo-check/);
});

// Fails if a seat that will not start for its sandbox is not told of beforehand, or what a
// sandboxed one does without; or one without a sandbox is told so.
test("a Codex seat's sandbox: why it cannot start, and what it does without", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-codexdoc-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const d of ["repo/.git", "repo/.codex", "repo/sub", "repo/home", "plain", "home"]) {
    mkdirSync(join(root, d), { recursive: true });
  }
  writeFileSync(join(root, "repo/.codex/config.toml"), "");
  const found = (
    cwd: string,
    permission_mode: string | null,
    argv = ["codex"],
    home = join(root, "home"),
  ) =>
    codexSandboxChecks("en", [
      {
        line: "default",
        name: "dev",
        kind: "codex",
        start: { argv, cwd: join(root, cwd), permission_mode, env: { CODEX_HOME: home } },
      },
    ]);
  const codes = (f: ReturnType<typeof found>) => f.map((c) => `${c.level} ${c.code}`);
  assert.deepEqual(codes(found("plain", null, ["codex", "--yolo"])), [
    "warning codex_sandbox_option",
  ]);
  assert.deepEqual(codes(found("repo/sub", "workspace-write")), [
    "info codex_no_network",
    "info codex_project_config",
  ]);
  assert.deepEqual(codes(found("repo", null)), ["info codex_project_config"]);
  assert.deepEqual(codes(found("plain", null)), []);
  assert.deepEqual(codes(found("repo", "danger-full-access")), []);
});
