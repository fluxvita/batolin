// A fake `codex` for tests, put on a PATH of its own: `codex exec` as the source of Codex 0.179.0
// reads (research/codex-probes §8), not as measured. It takes the options where exec takes them
// (-C and -s not after `resume`), reads its prompt from stdin, prints exec's JSON events, and
// keeps its sessions in $CODEX_HOME/fake-sessions. Real Codex is never run.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { writeFileSync } from "./helpers.ts";

export interface Scenario {
  /** Not logged in: refused before the session starts. */
  loggedOut?: boolean;
  /** The first turn fails with this message, after an `error` event of a retry. */
  turnError?: string;
  /** An `error` event comes, and the turn completes all the same. */
  retried?: boolean;
  /** A session with a goal set: this many turns more in the same process, this far apart. */
  goalTurns?: number;
  /** The turn never ends; SIGTERM interrupts it (exit 1, no event). */
  hang?: boolean;
  /** Does not heed SIGTERM. */
  stubborn?: boolean;
  /** `exec resume` answers with another session's id. */
  copies?: boolean;
  /** Opens the session and is gone before its turn begins. */
  noTurn?: boolean;
  /** Starts a command in a process group of its own, as Codex does, that heeds no SIGTERM. */
  command?: boolean;
  /** Leaves a process running that holds stdout open. */
  leavesChild?: boolean;
}

export interface Call {
  argv: string[];
  stdin: string;
  cwd: string;
  seat: string | null;
  home: string | null;
  session: string | null;
}

const PROGRAM = `
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const dir = __dirname;
const s = JSON.parse(fs.readFileSync(path.join(dir, "scenario.json"), "utf8"));
const argv = process.argv.slice(2);
const usage = (m) => { process.stderr.write("error: " + m + "\\n\\nUsage: codex exec\\n"); process.exit(2); };
const die = (m) => { process.stderr.write(m + "\\n"); process.exit(1); };
if (argv[0] !== "exec") usage("unrecognized subcommand");
const o = { words: [] };
let resume = false;
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--json") o.json = true;
  else if (a === "--skip-git-repo-check") o.skipGit = true;
  else if (a.startsWith("--model=")) o.model = a.slice(8);
  else if ((a === "-C" || a === "-s") && !resume) o[a] = argv[++i];
  else if (a === "-c") i++;
  else if (a === "--ignore-rules") o.ignoreRules = true;
  else if (a === "resume" && !resume && o.words.length === 0) resume = true;
  else if (a !== "-" && a.startsWith("-")) usage("unexpected argument '" + a + "' found");
  else o.words.push(a);
}
if (o.words.length > (resume ? 2 : 1)) usage("unexpected argument");
if (o["-s"] && !["read-only", "workspace-write", "danger-full-access"].includes(o["-s"])) usage("invalid value");
const id = resume ? o.words[0] : null;
if (o.words[resume ? 1 : 0] !== "-") die("the prompt was not asked for on stdin");
if (!o.json) die("not asked for JSON");
const stdin = fs.readFileSync(0, "utf8");
const cwd = o["-C"] ?? process.cwd();
const home = process.env.CODEX_HOME || path.join(process.env.HOME, ".codex");
const sessions = path.join(home, "fake-sessions");
const record = (session) => fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({
  argv, stdin, cwd: process.cwd(), seat: process.env.BATOLIN_SEAT ?? null,
  home: process.env.CODEX_HOME ?? null, session,
}) + "\\n");
const refuse = (m) => { record(null); die(m); };
if (stdin.trim() === "") refuse("No prompt provided via stdin.");
let at = cwd;
while (!fs.existsSync(path.join(at, ".git")) && path.dirname(at) !== at) at = path.dirname(at);
if (!o.skipGit && !fs.existsSync(path.join(at, ".git")))
  refuse("Not inside a trusted directory and --skip-git-repo-check was not specified.");
if (s.loggedOut) refuse("Error: Not logged in. Run \`codex login\` or set CODEX_API_KEY.");
if (resume && !fs.existsSync(path.join(sessions, id)))
  refuse("Error: thread/resume: no rollout found for thread id " + id);
const thread = resume && !s.copies ? id : randomUUID();
fs.mkdirSync(sessions, { recursive: true });
fs.writeFileSync(path.join(sessions, thread), "");
record(thread);
const emit = (e) => process.stdout.write(JSON.stringify(e) + "\\n");
const usageOf = { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 };
process.on("SIGTERM", () => { if (!s.stubborn) process.exit(1); });
emit({ type: "thread.started", thread_id: thread });
if (s.noTurn) process.exit(1);
emit({ type: "turn.started" });
if (s.command) {
  const c = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setTimeout(() => {}, 20000)"], { stdio: "ignore", detached: true });
  fs.writeFileSync(path.join(dir, "command.pid"), String(c.pid));
}
// Never outlives a test run that was cut short: no test waits this long.
if (s.hang) setTimeout(() => process.exit(3), 60000);
else {
  if (s.leavesChild) {
    const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: ["ignore", "inherit", "inherit"], detached: true });
    fs.writeFileSync(path.join(dir, "child.pid"), String(c.pid));
    c.unref();
  }
  if (s.turnError || s.retried) emit({ type: "error", message: "stream disconnected before completion: retrying" });
  if (s.turnError) {
    emit({ type: "turn.failed", error: { message: s.turnError } });
    process.exitCode = 1;
  } else {
    let left = s.goalTurns ?? 0;
    const turn = () => {
      emit({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "done" } });
      emit({ type: "turn.completed", usage: usageOf });
      if (left-- > 0) setTimeout(() => { emit({ type: "turn.started" }); turn(); }, 60);
      else if (s.leavesChild) process.exit(0);
    };
    turn();
  }
}
`;

/** The fake, its directory as a PATH entry, a git repository to run in, and a CODEX_HOME. */
export function fakeCodex(t: TestContext, scenario: Scenario = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-codexfake-")));
  const [bin, repo, plain, home] = ["bin", "repo", "plain", "codex-home"].map((n) =>
    join(root, n),
  ) as [string, string, string, string];
  for (const d of [bin, repo, plain, home, join(repo, ".git")]) mkdirSync(d);
  const exe = join(bin, "codex");
  writeFileSync(exe, `#!${process.execPath}\n${PROGRAM}`);
  chmodSync(exe, 0o755);
  const set = (s: Scenario) => writeFileSync(join(bin, "scenario.json"), JSON.stringify(s));
  set(scenario);
  t.after(() => {
    for (const pid of [join(bin, "child.pid"), join(bin, "command.pid")].filter(existsSync)) {
      try {
        process.kill(Number(readFileSync(pid, "utf8")), "SIGKILL");
      } catch {
        // Gone already.
      }
    }
    rmSync(root, { recursive: true, force: true });
  });
  const calls = (): Call[] => {
    const file = join(bin, "calls.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Call);
  };
  /** The pid of the command it started (`command`); 0 before. */
  const command = (): number => {
    const file = join(bin, "command.pid");
    return existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
  };
  return { exe, bin, repo, plain, home, set, calls, command };
}
