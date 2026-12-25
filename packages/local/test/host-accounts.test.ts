// The account variables of running host processes (4.13 step 2): only this user's processes of a
// host, only its account variables kept. An injected table and reader; no real process is read.

import assert from "node:assert/strict";
import { test } from "node:test";
import { accountEnvOf, runningAccounts } from "../src/cli/host-accounts.ts";

// Fails if anything but a host's account variables is returned (a key, here), a node process
// running something other than dsh counts as dsh (dsh's include_args), an excluded process (the
// Claude Code daemon's own helpers) counts, or one account is returned twice.
test("runningAccounts: hosts' processes; account variables only; each once", async () => {
  const row = (exe: string, args: string) => ({ ppid: 1, uid: 501, start: null, exe, args });
  const table = new Map([
    [1, row("claude", "claude")],
    [2, row("claude", "claude --resume x")],
    [3, row("node", "node /srv/app/server.js")],
    [4, row("node", "node /n/node_modules/@deepseek-ai/dsh/lib/bin.js")],
    [5, row("claude", "claude bg-pty-host")],
    [6, row("codex", "/c/bin/codex resume")],
    [7, row("codex", "/c/bin/codex app-server --listen unix://")],
  ]);
  const envs: Record<number, Record<string, string>> = {
    1: { CLAUDE_CONFIG_DIR: "/a", OPENAI_API_KEY: "sk-x", HOME: "/h" },
    2: { CLAUDE_CONFIG_DIR: "/a" },
    3: { DSH_HOME: "/not-dsh" },
    4: { DSH_HOME: "/d", DEEPSEEK_API_KEY: "sk-y" },
    5: { CLAUDE_CONFIG_DIR: "/helper" },
    6: { CODEX_HOME: "/x", OPENAI_API_KEY: "sk-z" },
    7: { CODEX_HOME: "/daemon" },
  };
  const got = await runningAccounts(table, 501, async (pid) =>
    envs[pid] === undefined ? null : { env: envs[pid], certain: true },
  );
  assert.deepEqual(got, [
    { host: "claude-code", env: { CLAUDE_CONFIG_DIR: "/a" }, certain: true },
    { host: "dsh", env: { DSH_HOME: "/d" }, certain: true },
    { host: "codex", env: { CODEX_HOME: "/x" }, certain: true },
  ]);
  // A relative value is no account directory: left out (a process's cwd would decide it).
  assert.deepEqual(accountEnvOf({ CLAUDE_CONFIG_DIR: "work" }, ["CLAUDE_CONFIG_DIR"]), null);
  assert.deepEqual(await runningAccounts(null, 501, async () => null), []);
  assert.deepEqual(accountEnvOf({ DSH_HOME: "", X: "1" }, ["DSH_HOME"]), null);
});
