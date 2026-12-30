// A command inside a host's session is never an operator (4.2), told by the processes above it.
// Command lines are written as ps showed them for the real programs (the names of people and
// projects made up): npm's link, not the file it leads to; paths with spaces. The other half is
// as important: a person in their own terminal stays an operator.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext, test } from "node:test";
import { declaration as antigravity } from "../src/adapters/antigravity/declaration.ts";
import { declaration as claude } from "../src/adapters/claude-code/declaration.ts";
import type { AdapterDeclaration } from "../src/adapters/claude-code/types.ts";
import { declaration as dsh } from "../src/adapters/dsh/declaration.ts";
import { main } from "../src/cli/main.ts";
import { inHostSession } from "../src/cli/session-env.ts";
import { BUILTIN_HOSTS } from "../src/local/builtin-adapters.ts";
import { BUILTIN_HOST_PROCESS, hostByFeatures, insideHost } from "../src/local/host-process.ts";
import { localParts, type Registry } from "../src/local/process.ts";
import { parseLstart } from "../src/local/process-start.ts";
import {
  commandLine,
  type HostProcess,
  isResident,
  looksLikeHostProcess,
  ProcessSnapshots,
  parseProcessTable,
  runsManySessions,
} from "../src/local/proctree.ts";
import { runPs } from "../src/local/ps.ts";
import type { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, Sandbox, STAND_IN_PID, testDeclaration } from "./helpers.ts";

const EUID = process.geteuid?.() ?? 0;
const T = "Wed Dec 23 10:00:00 2026";
const LATER = "Wed Dec 23 11:00:00 2026";
const NODE = "/Users/alice/.local/share/fnm/node-versions/v26.13.1/installation/bin/node";
const NPM = "/Users/alice/.local/share/fnm/node-versions/v26.13.1/installation";
const CLI = `${NPM}/bin/batolin`;
const TUI =
  "/Users/alice/.dsh/profiles/dsh-tui/node_modules/@deepseek-harness-tui/dsh-tui/lib/bundle/dsh-adapter/host-entry.js";

const row = (pid: number, ppid: number, comm: string, args: string, start = T, uid = EUID) =>
  `${pid} ${ppid} ${uid} ${start} ${comm} ${args}`;

/** batolin (300) run by a shell (250) run by `comm args` (200), under a login shell. */
const under = (comm: string, args: string, own = `${NODE} ${CLI} status`) =>
  [
    row(100, 1, "zsh", "-zsh"),
    row(200, 100, comm, args),
    row(250, 200, "zsh", "/bin/zsh -c batolin status"),
    row(300, 250, "node", own),
  ].join("\n");

/** Process shapes under which a command is a session's: what, whose, ucomm, args. */
const SESSIONS: [string, string, string, string][] = [
  ["dsh web by npm's link", "dsh", "node", `${NODE} ${NPM}/bin/dsh web`],
  ["dsh by its file", "dsh", "node", `${NODE} ${NPM}/lib/node_modules/@deepseek-ai/dsh/lib/bin.js`],
  [
    "node with options first",
    "dsh",
    "node",
    `node --no-warnings --max-old-space-size=4096 ${NPM}/bin/dsh`,
  ],
  ["dsh run by bun", "dsh", "bun", `/opt/homebrew/bin/bun ${NPM}/bin/dsh web`],
  ["dsh run by deno", "dsh", "deno", `deno run -A --unstable ${NPM}/bin/dsh web`],
  ["dsh by npx", "dsh", "node", `${NODE} /Users/alice/.npm/_npx/1a2b/node_modules/.bin/dsh web`],
  ["dsh of a project", "dsh", "node", "node /Users/alice/app/node_modules/.bin/dsh web"],
  ["dsh from its directory", "dsh", "node", "node ./dsh web"],
  ["dsh by its bare name", "dsh", "node", "node dsh web"],
  ["dsh from npm by deno", "dsh", "deno", "deno run -A npm:@deepseek-ai/dsh web"],
  ["dsh itself", "dsh", "dsh", "dsh --profile web"],
  ["dsh-tui's own process", "dsh", "node", `${NODE} ${TUI}`],
  ["dsh-tui's command", "dsh", "node", `${NODE} ${NPM}/bin/dsh-tui`],
  ["codex", "codex", "codex", "codex exec --json -"],
  ["codex by npm on an older Node", "codex", "node", `${NODE} ${NPM}/bin/codex`],
  // The TUI hands its sessions to the app server: their commands are its children.
  [
    "codex's app server",
    "codex",
    "codex",
    "/Users/alice/.codex/packages/app-server-daemon/current/bin/codex app-server --listen unix://",
  ],
  ["opencode", "opencode", "opencode", "/Users/alice/.opencode/bin/opencode"],
  ["opencode for a seat's batch", "opencode", "opencode", "opencode acp"],
  ["opencode by npm", "opencode", "node", `${NODE} ${NPM}/bin/opencode`],
  // It runs the sessions of others: their commands are its children.
  ["opencode's server", "opencode", "opencode", "opencode serve --port 0"],
  // npm's @opencode/cli: its program is named so on macOS and Linux too, and each process of it has
  // a server below it, where the sessions' commands run.
  ["opencode of @opencode/cli", "opencode", "opencode.exe", `${NPM}/bin/opencode acp`],
  ["its other name", "opencode", "opencode.exe", "opencode2"],
  // Linux names a process by the link it was started by.
  ["its other name on Linux", "opencode", "opencode2", "/usr/bin/opencode2 acp"],
  [
    "its server",
    "opencode",
    "opencode.exe",
    `${NPM}/lib/node_modules/@opencode/cli/bin/opencode.exe serve --stdio --port 0`,
  ],
  ["agy", "antigravity", "agy", "/Users/alice/.local/bin/agy --conversation 26075eb0"],
  [
    "Antigravity's app",
    "antigravity",
    "language_server",
    "/Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone --subclient_type hub",
  ],
  ["a claude no adapter lists", "claude-code", "claude", "claude -p"],
  ["a claude of npm's", "claude-code", "claude.exe", "/n/claude-code/bin/claude.exe -p"],
  [
    "a claude of its installer's",
    "claude-code",
    "2.1.358",
    "/Users/alice/.local/share/claude/versions/2.1.358 --session-id 1",
  ],
  // The words of a host's background process, anywhere but in their place, are a prompt's.
  ["a claude told of the daemon", "claude-code", "claude", "claude -p why does daemon run fail"],
  ["a claude with an option first", "claude-code", "claude", "claude --debug daemon run"],
  ["a claude told of bg-pty-host", "claude-code", "claude", "claude --resume x bg-pty-host"],
  ["agy told of --standalone", "antigravity", "agy", "agy -p what does --standalone do"],
];

/** Shapes under which it is a person's: they must go on using batolin. */
const PEOPLE: [string, string, string][] = [
  ["a terminal", "login", "login -pf alice"],
  [
    "an editor's terminal",
    "Code Helper",
    "/Applications/Code.app/Contents/MacOS/Code Helper --type=ptyHost",
  ],
  ["an npm script", "node", "npm run deploy"],
  // npm shows a line of its own making; the command it runs is a process below it.
  ["an npm script that runs dsh", "node", `npm run web -- ${NODE} ${NPM}/bin/dsh`],
  ["npx's own process", "node", "npm exec dsh web"],
  ["npm by its file", "node", `${NODE} ${NPM}/lib/node_modules/npm/bin/npm-cli.js run deploy`],
  ["npx naming dsh", "node", `${NODE} ${NPM}/bin/npx @deepseek-ai/dsh/lib/bin.js`],
  [
    "pnpm naming dsh's path",
    "node",
    `node ${NPM}/bin/pnpm exec batolin start --exe dsh=${NPM}/bin/dsh`,
  ],
  ["a node program", "node", `${NODE} /Users/alice/app/server.js`],
  ["a program given dsh's path", "node", `node /Users/alice/app/run.js ${NPM}/bin/dsh`],
  ["a script whose name ends alike", "node", "node /Users/alice/app/cabin/dsh.js"],
  ["another bin/…dsh", "node", "node /Users/alice/app/bin/notdsh"],
  ["a script whose name only ends in dsh", "node", "node /Users/alice/app/mydsh"],
  ["an editor on dsh's file", "vim", `vim ${NPM}/lib/node_modules/@deepseek-ai/dsh/lib/bin.js`],
  ["Claude Code's daemon", "claude", "claude daemon run --origin transient"],
  [
    "its daemon in a path with a space",
    "claude",
    "/Users/alice/my tools/claude daemon run --origin x",
  ],
  ["its terminal's host", "claude", "claude bg-pty-host /tmp/x.sock"],
  ["node alone", "node", "node"],
  ["a bun program", "bun", "bun run dev"],
  ["a deno program", "deno", "deno run -A /Users/alice/app/main.ts"],
];

async function serve(
  t: TestContext,
  text: string | (() => string),
  extra: Partial<Registry> = {},
  log: (line: string) => void = () => {},
) {
  const sb = new Sandbox(t);
  let clock = 0;
  const snapshots = new ProcessSnapshots({
    now: () => (clock += 5_000),
    read: async () => (typeof text === "string" ? text : text()),
  });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, log),
    snapshots,
    ...extra,
  }));
  await local.start(identity(sb.home));
  const hello = async (fields: Record<string, unknown>) => {
    const conn = await sb.raw();
    t.after(() => conn.close());
    const reply = await conn.helloReply(fields);
    const caller = (reply["caller"] ?? reply["error"]) as Record<string, unknown>;
    return { conn, caller, what: caller["kind"] ?? caller["code"] };
  };
  const adapter = async (d: AdapterDeclaration) => {
    const conn = await sb.raw();
    t.after(() => conn.close());
    const r = await conn.helloReply({ client: { kind: "adapter", version: "0" }, adapter: d });
    assert.equal(r["ok"], true, JSON.stringify(r));
    return conn;
  };
  return { sb, local, store: local.store as Store, hello, adapter, snapshots };
}

describe("who runs a command, by the processes above it (4.2)", () => {
  // Fails if a host is left out of the one list both the local process and the command line use.
  it("every host that comes with batolin is known", () => {
    assert.deepEqual(BUILTIN_HOST_PROCESS.map((h) => h.host).sort(), [...BUILTIN_HOSTS].sort());
  });

  // Fails if a declaration names an interpreter without saying which scripts: every program run by
  // it would be that host, and people in it sessions.
  it("no interpreter counts by its name alone", () => {
    const interpreters = [
      "node",
      "nodejs",
      "bun",
      "deno",
      "python",
      "python3",
      "ruby",
      "sh",
      "bash",
    ];
    for (const { host, hostProcess: h } of BUILTIN_HOST_PROCESS) {
      const bare = h.exe.filter(
        (x) => interpreters.includes(x) && (h.scripts?.[x] ?? []).length === 0,
      );
      assert.deepEqual(bare, [], host);
    }
  });

  // Fails if a session of any of these hosts could do what only a person may. No adapter is
  // connected: the hosts that come with batolin are known all the same.
  for (const [what, , comm, args] of SESSIONS) {
    it(`a session: ${what}`, async (t) => {
      const s = await serve(t, under(comm, args));
      assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
      assert.equal(await inHostSession(300, s.snapshots), true, "the command line on its own");
    });
  }

  // Fails if a person is taken for a session, and can no longer do what only they may.
  for (const [what, comm, args] of PEOPLE) {
    it(`a person: ${what}`, async (t) => {
      const s = await serve(t, under(comm, args));
      assert.equal((await s.hello({ pid: 300 })).what, "operator");
      assert.equal(await inHostSession(300, s.snapshots), false);
    });
  }

  // Fails if batolin's own command line, run by node and naming a host, makes a person a session.
  it("a person's own command naming dsh", async (t) => {
    for (const own of [
      `${NODE} ${CLI} start --exe dsh=${NPM}/lib/node_modules/@deepseek-ai/dsh/lib/bin.js`,
      `${NODE} ${CLI} account add --host dsh --dsh ${NPM}/bin/dsh`,
      `${NODE} ${NPM}/bin/dsh`,
    ]) {
      const s = await serve(t, under("login", "login -pf alice", own));
      assert.equal((await s.hello({ pid: 300 })).what, "operator", own);
    }
  });

  // Fails if an adapter's own declaration, an external host's, is not asked.
  it("a host only an external adapter declares", async (t) => {
    const s = await serve(t, under("other", "other --chat"));
    assert.equal((await s.hello({ pid: 300 })).what, "operator");
    const d = testDeclaration("other");
    await s.adapter({ ...d, host_process: { ...d.host_process, exe: ["other"] } });
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
  });
});

/**
 * Each host as it is installed: what ps calls its program, how a person starts it, and the path by
 * which it starts itself again. A new host has a line for each way to install it.
 */
const INSTALLED: Record<string, [how: string, name: string, ...lines: string[]][]> = {
  "claude-code": [
    [
      "npm",
      "claude.exe",
      "claude",
      "/n/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe --session-id 1",
    ],
    ["Homebrew", "claude", "claude", "/opt/homebrew/Caskroom/claude-code/2.1.352/claude -p x"],
    [
      "its installer",
      "2.1.358",
      // As it is typed.
      "claude",
      "/Users/alice/.local/bin/claude",
      "/Users/alice/.local/share/claude/versions/2.1.358 -p x",
    ],
  ],
  codex: [
    ["npm", "node", "node /n/bin/codex", "node /n/lib/node_modules/@openai/codex/bin/codex.js"],
    ["npm, its program", "codex", "codex", "/n/@openai/codex-darwin-arm64/vendor/codex exec -"],
    ["Homebrew", "codex", "codex", "/opt/homebrew/Caskroom/codex/0.180.0/bin/codex app-server"],
  ],
  dsh: [
    ["npm", "node", "node /n/bin/dsh", "node /n/lib/node_modules/@deepseek-ai/dsh/lib/bin.js"],
    ["its installer", "node", "node /Users/alice/.local/share/dsh/bin/dsh", "node ./dsh web"],
  ],
  antigravity: [["its installer", "agy", "agy", "/Users/alice/.local/bin/agy --conversation 1"]],
  opencode: [
    ["npm", "opencode.exe", "opencode", "/n/@opencode/cli/bin/opencode.exe serve --stdio"],
    ["Homebrew", "opencode", "opencode", "/opt/homebrew/bin/opencode serve --stdio"],
    ["its installer", "opencode", "opencode", "/Users/alice/.opencode/bin/opencode serve --stdio"],
  ],
};

describe("each host's processes, however it was installed (4.2)", () => {
  const of = (exe: string, args: string) => ({ ppid: 1, uid: 501, start: null, exe, args });
  const CLAUDE = "/Users/alice/.local/share/claude/versions/2.1.358";

  // Fails if a program is taken for Claude Code by a version for a name, by another directory, or by
  // a path it was given: a person in it could no longer do what only they may.
  it("by where the program is: the program itself, and there alone", () => {
    for (const [exe, args, host] of [
      ["2.1.358", `${CLAUDE} --session-id 1`, "claude-code"],
      // A home directory with a space in it, cut by ps.
      ["2.1.358", `/Users/al ice/.local/share/claude/versions/2.1.358 -p x`, "claude-code"],
      ["2.1.358", "/opt/other/versions/2.1.358 --serve", null],
      ["2.1.358", "/opt/claude/versions/deep/2.1.358", null],
      ["2.1.358", "2.1.358 run", null],
      ["vim", `/usr/bin/vim ${CLAUDE}`, null],
      ["ls", `ls ${CLAUDE}`, null],
      ["node", `/usr/bin/node /srv/x.js ${CLAUDE}`, null],
    ] as const)
      assert.equal(hostByFeatures(of(exe, args)), host, args);
  });

  // Its resident daemon is none of one session's processes there either.
  it("what is told by the words after it", () => {
    const h = BUILTIN_HOST_PROCESS.find((x) => x.host === "claude-code")
      ?.hostProcess as HostProcess;
    assert.equal(looksLikeHostProcess("2.1.358", `${CLAUDE} daemon run`, h), false);
    assert.equal(looksLikeHostProcess("2.1.358", `${CLAUDE} -p daemon run`, h), true);
  });

  // Fails if a host is added and nobody said what its programs are called; or one, started by a
  // person or by itself, is not known for that host's.
  it("known by name, all of them", () => {
    assert.deepEqual(Object.keys(INSTALLED).sort(), [...BUILTIN_HOSTS].sort());
    for (const [host, ways] of Object.entries(INSTALLED))
      for (const [how, exe, ...lines] of ways)
        for (const args of lines)
          assert.equal(hostByFeatures(of(exe, args)), host, `${host}, ${how}: ${args}`);
  });
});

it("a path is gone by only where the command line begins with one (4.14 exe_paths)", () => {
  const h = BUILTIN_HOST_PROCESS.find((x) => x.host === "claude-code")?.hostProcess as HostProcess;
  const is = (args: string) => looksLikeHostProcess("2.1.358", args, h);
  assert.equal(is("/x/claude/versions/2.1.358 -p x"), true);
  assert.equal(is("./x/claude/versions/2.1.358 -p x"), false);
});

describe("a process of one session, or of several (4.2)", () => {
  // Fails if OpenCode's server, with the sessions of others in it, is taken for one session's own
  // process; or the process of a seat's batch is not.
  it("opencode serve and opencode acp", () => {
    const h = BUILTIN_HOST_PROCESS.find((x) => x.host === "opencode")?.hostProcess as HostProcess;
    const of = (args: string) => [
      looksLikeHostProcess("opencode", args, h),
      runsManySessions("opencode", args, h),
    ];
    assert.deepEqual(of("opencode serve --port 0"), [false, true]);
    assert.deepEqual(of("opencode acp"), [true, false]);
    assert.deepEqual(of("opencode run serve it"), [true, false]);
    // The same of npm's, whose program has another name.
    const npm = (args: string) => [
      looksLikeHostProcess("opencode.exe", args, h),
      runsManySessions("opencode.exe", args, h),
    ];
    assert.deepEqual(npm("/n/bin/opencode acp"), [true, false]);
    assert.deepEqual(npm("/n/@opencode/cli/bin/opencode.exe serve --stdio"), [false, true]);
  });
});

describe("the script an interpreter runs, from one line of ps (4.14 scripts)", () => {
  // Fails if a path with a space (fnm's default place on macOS) is cut at it, so that the dsh of
  // everyone who has such a path is not recognized.
  it("paths with spaces", () => {
    const base = "/Users/alice/Library/Application Support/fnm/v26/installation";
    const files = new Set([`${base}/bin/dsh`, "/Users/alice/my app/run.js"]);
    const script = (args: string) => commandLine("node", args, true, (p) => files.has(p)).script;
    assert.equal(script(`${base}/bin/node ${base}/bin/dsh web`), `${base}/bin/dsh`);
    assert.equal(script(`node --no-warnings ${base}/bin/dsh`), `${base}/bin/dsh`);
    // The first length that is a file: what follows it is an argument.
    assert.equal(
      script(`node /Users/alice/my app/run.js ${base}/bin/dsh`),
      "/Users/alice/my app/run.js",
    );
    assert.equal(script("node /gone/bin/dsh web"), "/gone/bin/dsh", "not a file any more");
    assert.equal(script("node --version"), null);
  });
});

// Fails if a `ps` a session put first on PATH is run, or the caller's environment changes what ps
// prints: either makes the session's own command line see no host above it.
test("the process table is the system's ps, whatever the caller's environment", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-fakeps-")));
  const ran = join(dir, "ran");
  writeFileSync(join(dir, "ps"), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
  const before = { PATH: process.env["PATH"], COLUMNS: process.env["COLUMNS"] };
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env["PATH"] = `${dir}:${before.PATH}`;
  process.env["COLUMNS"] = "20";
  const snapshots = new ProcessSnapshots();
  const table = await snapshots.fresh();
  assert.ok(table);
  const commands = await snapshots.commandsOf(table, [process.pid]);
  assert.equal(existsSync(ran), false, "the one on PATH was not run");
  const me = commands.get(process.pid);
  assert.ok(me && me.args.length > 40, `cut short: ${me?.args}`);
  // Only Linux's ps cuts lines by COLUMNS: what it is given is looked at as well.
  const show = join(dir, "show");
  writeFileSync(show, "#!/bin/sh\nenv\n", { mode: 0o755 });
  const given = await runPs([], { timeout: 5_000, maxBuffer: 100_000 }, [show]);
  assert.match(given, /^LC_ALL=C$/m);
  // Start times in UTC, whatever this process's own time zone (process-start.ts).
  assert.match(given, /^TZ=UTC0$/m);
  assert.doesNotMatch(given, /^COLUMNS=|fakeps/m);
  // None where it is looked for: no table, and the caller is then a session's (4.2).
  const o = { timeout: 1_000, maxBuffer: 1_000 };
  await assert.rejects(runPs(["-A"], o, [join(dir, "none")]), /ps was not found \(.*none\)/);
  await assert.rejects(runPs(["-A"], o, ["/usr/bin/false", "/bin/ps"]), /ps failed/);
  // The rest told apart, for the person who reads why.
  const slow = join(dir, "slow");
  writeFileSync(slow, "#!/bin/sh\nexec sleep 5\n", { mode: 0o755 });
  await assert.rejects(runPs([], { ...o, timeout: 200 }, [slow]), /did not finish within 200 ms/);
  await assert.rejects(runPs(["-A"], { ...o, maxBuffer: 10 }), /gave more than 10 bytes/);
});

// Fails if a command that cannot read the processes above it goes on as a person's (a session could
// then make itself one by breaking ps), or a person refused for that is not told what is wrong.
test("no process table: a session's command, and the refusal says why", async (t) => {
  const sb = new Sandbox(t);
  const run = async (read: () => Promise<string>, ...more: string[]) => {
    const text = { out: "", err: "" };
    const stdout = new PassThrough().on("data", (d) => (text.out += d));
    const stderr = new PassThrough().on("data", (d) => (text.err += d));
    const io = { env: { BATOLIN_HOME: sb.home }, stdin: Readable.from([]), stdout, stderr };
    const processes = new ProcessSnapshots({ read });
    const code = await main(["hub", "status", ...more], { ...io, processes });
    await new Promise((r) => setImmediate(r));
    return { code, ...text };
  };
  const gone = () =>
    runPs(["-A"], { timeout: 1_000, maxBuffer: 1_000 }, [join(sb.home, "bin", "ps")]);
  const refused = await run(gone);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /not_allowed: /);
  assert.match(refused.err, /ps was not found \(.*bin\/ps\); so this command counts as/);
  const json = await run(gone, "--json");
  assert.equal(JSON.parse(json.out).error.code, "not_allowed");
  assert.match(json.err, /ps was not found/);
  // The same command with this one under a person's shell, then under a session, says nothing of ps.
  const above = (comm: string) => async () =>
    [row(100, 1, comm, comm), row(process.pid, 100, "node", `${NODE} ${CLI} hub status`)].join(
      "\n",
    );
  const person = await run(above("zsh"));
  assert.equal(person.code, 0, person.err);
  assert.doesNotMatch(person.err, /not_allowed|processes/);
  const session = await run(above("claude"));
  assert.match(session.err, /not_allowed: /);
  assert.doesNotMatch(session.err, /cannot be read/);
});

// Fails if a session whose prompt names the daemon is read as the daemon, or the daemon is missed.
test("a resident process by the words in their place (4.11 resident_args)", () => {
  const h = { exe: ["claude"], exclude_args: ["daemon run"], resident_args: ["daemon run"] };
  assert.ok(isResident("claude", "claude daemon run --origin transient", h));
  assert.ok(isResident("claude", "/Users/alice/my tools/claude daemon run", h));
  assert.ok(!isResident("claude", "claude -p daemon run", h));
  assert.ok(!isResident("claude", "claude daemon running", h));
  // A mark of nothing but spaces matches nothing: every session would be passed over by it.
  assert.ok(!isResident("claude", "claude", { ...h, resident_args: [" "] }));
  const s = { ...h, exe: ["node"], scripts: { node: ["bin/x"] } };
  assert.ok(isResident("node", "node --no-warnings /opt/bin/x daemon run", s));
  assert.ok(!isResident("node", "node daemon run /opt/bin/x", s));
});

describe("a session of which only the host is known (4.2)", () => {
  const AGY = "agy --conversation 26075eb0";
  const C1 = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
  const hint = (host: string, session_id: string) => ({ session_hint: { host, session_id } });

  /** A seat whose instance is a session of `host`, with no process on record; its credential. */
  function seat(store: Store, host: string, sessionId: string) {
    const ids = store.identities;
    ids.newInstance(
      "default",
      "be",
      "operator",
      { push: ["turn"], take: [], confirms: false },
      { host, sessionId, hostPid: null, hostStart: null },
    );
    return ids.issueCredential("seat", "default", "be").credential;
  }

  // Fails if the commands of a seat batolin started are refused: its batch runs in a process on
  // no record, dsh's with no session marker at all.
  it("a seat's credential holds in its own host's process", async (t) => {
    for (const [host, comm, args, marker] of [
      ["dsh", "node", `${NODE} ${NPM}/bin/dsh --profile batolin`, {}],
      ["antigravity", "agy", AGY, hint("antigravity", C1)],
    ] as const) {
      const s = await serve(t, under(comm, args));
      const credential = seat(s.store, host, C1);
      const { caller } = await s.hello({ pid: 300, credential, ...marker });
      assert.deepEqual([caller["kind"], caller["name"]], ["seat", "be"], host);
    }
  });

  // Fails if a credential carried into another host's session, or beside another session's
  // marker, still makes the caller that seat.
  it("a seat's credential is refused in another host's session", async (t) => {
    const s = await serve(t, under("claude", "claude -p"));
    const credential = seat(s.store, "dsh", C1);
    assert.equal((await s.hello({ pid: 300, credential })).what, "bad_credential");
    const a = await serve(t, under("agy", AGY));
    const own = seat(a.store, "antigravity", C1);
    const other = hint("antigravity", "7c6b5a49-3e2d-4f10-8a9b-c8d7e6f5a4b3");
    assert.equal((await a.hello({ pid: 300, credential: own, ...other })).what, "bad_credential");
    const d = await serve(t, under("node", `${NODE} ${NPM}/bin/dsh web`));
    const dshs = seat(d.store, "dsh", C1);
    const claudes = hint("claude-code", C1);
    assert.equal(
      (await d.hello({ pid: 300, credential: dshs, ...claudes })).what,
      "bad_credential",
    );
  });

  // Fails if a session that is a seat becomes an unclaimed one now that its process is known, or
  // another host's marker, inherited from further out, is believed.
  it("its host's marker names the session; another host's does not", async (t) => {
    const s = await serve(t, under("agy", AGY));
    seat(s.store, "antigravity", C1);
    assert.equal((await s.hello({ pid: 300, ...hint("antigravity", C1) })).what, "seat");
    const d = await serve(t, under("node", `${NODE} ${NPM}/bin/dsh web`));
    seat(d.store, "claude-code", C1);
    assert.equal((await d.hello({ pid: 300, ...hint("claude-code", C1) })).what, "unclaimed");
  });

  // Fails if a session that cannot be told from the others of its process registers a seat: every
  // other session in that process would then be it.
  it("it registers no seat", async (t) => {
    const s = await serve(t, under("node", `${NODE} ${NPM}/bin/dsh web`));
    const one = await s.hello({ pid: 300 });
    const r = await one.conn.request("seat.register", { name: "one" });
    assert.equal((r["error"] as { code: string }).code, "bad_request");
    assert.equal(s.store.identities.seat("default", "one"), null);
  });

  // Fails if a session started inside a seat's session, on no list, counts as that seat.
  it("the nearest decides: a dsh inside a listed claude", async (t) => {
    const text = [
      row(200, 1, "claude", "claude"),
      row(250, 200, "node", `${NODE} ${NPM}/bin/dsh web`),
      row(300, 250, "node", `${NODE} ${CLI} status`),
      row(301, 200, "node", `${NODE} ${CLI} status`),
    ].join("\n");
    const listed = {
      host: "claude-code",
      sessionId: C1,
      pid: 200,
      claimed: { line: "default", seat: "fe", instance: "1.1" },
    };
    const s = await serve(t, text, {
      hostSessions: { byPid: (p) => (p === 200 ? listed : null), bySessionId: () => null },
    });
    assert.equal((await s.hello({ pid: 301 })).what, "seat");
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
  });
});

describe("the processes an adapter reports (4.14 session_processes)", () => {
  const OTHER = `${NODE} /Users/alice/.dsh/profiles/mine/front-end.js`;
  const report = (pids: unknown) => ({ sessions: [], listed: [], session_processes: pids });

  /** Live seats of dsh sessions: `session` → its line. */
  const seats = (s: Awaited<ReturnType<typeof serve>>, of: Record<string, string>) => {
    for (const [session, line] of Object.entries(of)) {
      s.store.identities.newInstance(
        line,
        `seat-${session}`,
        "session",
        { push: ["turn"], take: [], confirms: false },
        { host: "dsh", sessionId: session, hostPid: null, hostStart: null },
      );
    }
  };
  const chosen = async (s: Awaited<ReturnType<typeof serve>>, fields: Record<string, unknown>) => {
    const conn = await s.sb.raw();
    const r = await conn.helloReply(fields);
    conn.close();
    return { caller: r["caller"], line: r["line"], from: r["line_from"], lines: r["lines"] };
  };

  // Fails if a command in a dsh process that names no line does not look at the line the seats in
  // that process are on; is taken for one of them; or gets that line although it named another,
  // the seats are on two, none of its sessions is a seat, or the seat's session is elsewhere now.
  it("line: that of the seats in the same process, when it is one", async (t) => {
    const s = await serve(t, under("node", OTHER));
    const a = await s.adapter(dsh());
    const tell = (sessions: string[]) =>
      a.request("adapter.sessions", report([{ pid: 200, sessions }]));
    seats(s, { d1: "team", d2: "team", d3: "other" });
    await tell(["d1", "d2", "plain"]);
    const caller = { kind: "unclaimed", line: "team" };
    assert.deepEqual(await chosen(s, { pid: 300 }), {
      caller,
      line: "team",
      from: "process",
      lines: undefined,
    });
    const named = await chosen(s, { pid: 300, line: "other" });
    assert.deepEqual([named.line, named.from, named.lines], ["other", "given", undefined]);
    for (const [why, sessions] of [
      ["two lines", ["d1", "d3"]],
      ["no seats", ["plain"]],
      ["none told", []],
      ["too many to tell", ["d1", ...Array.from({ length: 64 }, (_, i) => `x${i}`)]],
    ] as const) {
      await tell([...sessions]);
      const c = await chosen(s, { pid: 300 });
      assert.deepEqual([c.line, c.from, c.lines], ["default", "default", ["other", "team"]], why);
    }
    await tell(["d1"]);
    await a.request("adapter.sessions", report([]));
    assert.equal((await chosen(s, { pid: 300 })).from, "default", "not in the last report");
  });

  // Fails if a session that registers itself is not kept as one that joined when its process tells
  // which it is, or is when only its marker does (anyone can write one) or a hook registered it.
  it("registered by the command: kept, when its process tells which session it is", async (t) => {
    const text = [
      row(200, 1, "claude", "claude --resume x"),
      row(300, 200, "node", `${NODE} ${CLI} seat register dev`),
      // Another session, which no adapter lists, with a command in it.
      row(500, 1, "claude", "claude"),
      row(600, 500, "node", `${NODE} ${CLI} seat register dev`),
    ].join("\n");
    const s = await serve(t, text);
    const a = await s.adapter(claude(null));
    const env = { CLAUDE_CONFIG_DIR: "" };
    const listed = { session_id: "c1", pid: 200, name: "notes", status: "idle", state: null };
    const r = await a.request("adapter.sessions", {
      ...{ listed: [env], sessions: [{ ...listed, host_env: env }] },
    });
    assert.equal(r["ok"], true, JSON.stringify(r));
    /** Registers, then ends that instance; the records there are. */
    const register = async (name: string, via: string, hello: Record<string, unknown>) => {
      const { conn } = await s.hello(hello);
      const got = await conn.request("seat.register", { name, via });
      assert.equal(got["ok"], true, JSON.stringify(got));
      const live = s.store.identities.seat("default", name)?.instance?.seq as number;
      s.store.identities.endInstance(live);
      return s.store.joins
        .ofHost("claude-code")
        .map((j) => [j.sessionId, j.seat, j.by, j.name, j.pid]);
    };
    const hint = { session_hint: { host: "claude-code", session_id: "c1" } };
    assert.deepEqual(await register("hooked", "env", { pid: 300 }), []);
    assert.deepEqual(await register("marked", "command", hint), []);
    assert.deepEqual(await register("elsewhere", "command", { ...hint, pid: 600 }), []);
    assert.deepEqual(await register("dev", "command", { pid: 300 }), [
      ["c1", "dev", "session", "notes", 200],
    ]);
    assert.notEqual(s.store.joins.ofHost("claude-code")[0]?.pidStart, null);
  });

  // Fails if a command with --json in a session that is not known does not say so beside its
  // output, says it in more than a line, or it gets into the output, whose shape programs read.
  it("line: with --json, said on standard error", async (t) => {
    const text = [
      row(200, 1, "node", `${NODE} ${NPM}/bin/dsh web`),
      row(process.pid, 200, "node", `${NODE} ${CLI} status`),
    ].join("\n");
    const s = await serve(t, text);
    seats(s, { d1: "team" });
    const io = { out: "", err: "" };
    const into = (k: "out" | "err") => {
      const p = new PassThrough();
      p.on("data", (d) => {
        io[k] += String(d);
      });
      return p;
    };
    await main(["--json", "status"], {
      env: { BATOLIN_HOME: s.sb.home },
      stdin: Readable.from([]),
      stdout: into("out"),
      stderr: into("err"),
    });
    await new Promise((r) => setImmediate(r));
    assert.match(
      io.err,
      /^batolin: batolin cannot tell which session .* seats on this device: team\. .*\n$/,
    );
    assert.doesNotMatch(io.out, /cannot tell/);
    JSON.parse(io.out);
  });

  // Fails if a session that is known (its marker), or a person, is told what is for one that is
  // not known, or chosen a line for.
  it("line: a known session and a person, as before", async (t) => {
    const s = await serve(t, under("zsh", "-zsh"));
    seats(s, { d1: "team" });
    const hint = { host: "claude-code", session_id: "c1" };
    const known = await chosen(s, { pid: 300, session_hint: hint });
    assert.deepEqual([known.line, known.from, known.lines], ["default", "default", undefined]);
    const person = await chosen(s, { pid: 300 });
    assert.deepEqual(person.caller, { kind: "operator", line: "default" });
    assert.deepEqual([person.from, person.lines], ["current", undefined]);
  });

  // Fails if a session that its marker names, in a host process whose seats are on another line, is
  // put on that line: it is known, whatever process it is in (its connections alone count by the
  // process, 4.14). Or if it is told what is for one that is not known.
  it("line: a session its marker names, in a process with seats: never theirs", async (t) => {
    const s = await serve(t, under("node", OTHER));
    const a = await s.adapter(dsh());
    seats(s, { d1: "team", mine: "other" });
    await a.request("adapter.sessions", report([{ pid: 200, sessions: ["d1", "plain"] }]));
    // Without one: the line of the seats there. The same process, so the marker alone decides.
    assert.equal((await chosen(s, { pid: 300 })).line, "team");
    const named = await chosen(s, { pid: 300, session_hint: { host: "dsh", session_id: "plain" } });
    assert.deepEqual(named.caller, { kind: "unclaimed", line: "default" });
    assert.deepEqual([named.line, named.from, named.lines], ["default", "default", undefined]);
    // One that is a seat is on its own.
    const seat = await chosen(s, { pid: 300, session_hint: { host: "dsh", session_id: "mine" } });
    assert.equal((seat.caller as { line: string }).line, "other");
  });

  // Fails if a front end nobody declared makes its sessions operators though the plugin in it is
  // connected, or they become operators again in a gap: the adapter away, or back and not yet
  // told of the process (its plugin still to reconnect).
  it("a command under one is a session's, also in every gap of the reports", async (t) => {
    const s = await serve(t, under("node", OTHER));
    assert.equal((await s.hello({ pid: 300 })).what, "operator");
    const a = await s.adapter(dsh());
    assert.equal((await a.request("adapter.sessions", report([{ pid: 200 }])))["ok"], true);
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
    a.close();
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
    const again = await s.adapter(dsh());
    await again.request("adapter.sessions", report([]));
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed", "not in this report");
    await again.request("adapter.sessions", { sessions: [], listed: [] });
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed", "no field at all");
  });

  // Fails if a pid used again by another process keeps making its commands a session's, also
  // when the adapter has not noticed and reports it still.
  it("not once the pid is another process", async (t) => {
    let start = T;
    const s = await serve(t, () =>
      [row(200, 1, "node", OTHER, start), row(300, 200, "node", `${NODE} ${CLI} status`)].join(
        "\n",
      ),
    );
    const a = await s.adapter(dsh());
    await a.request("adapter.sessions", report([{ pid: 200 }]));
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
    start = LATER;
    assert.equal((await s.hello({ pid: 300 })).what, "operator");
    await a.request("adapter.sessions", report([{ pid: 200 }]));
    assert.equal((await s.hello({ pid: 300 })).what, "operator");
  });

  // Fails if, its process ended and the id another's (one the name check passes), a report that
  // still names the first is taken for the other, whose commands would become a session's; or a
  // plugin's own new process, reported with its own start, is not taken.
  it("a used id: judged by when the reported process started", async (t) => {
    let start = T;
    const s = await serve(t, () =>
      [row(200, 1, "node", OTHER, start), row(300, 200, "node", `${NODE} ${CLI} status`)].join(
        "\n",
      ),
    );
    const a = await s.adapter(dsh());
    const tell = (at: string) =>
      a.request("adapter.sessions", report([{ pid: 200, started_at: parseLstart(at) }]));
    await tell(T);
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
    start = LATER;
    for (let i = 0; i < 3; i++) {
      await tell(T);
      assert.equal((await s.hello({ pid: 300 })).what, "operator", `report ${i}`);
    }
    await tell(LATER);
    assert.equal((await s.hello({ pid: 300 })).what, "unclaimed");
    const bad = await a.request("adapter.sessions", report([{ pid: 200, started_at: "now" }]));
    assert.equal((bad["error"] as { code: string }).code, "bad_request");
  });

  // Fails if a process that ended keeps its place, so that once 64 have been known no new one is
  // taken; if more than 64 are known; or if leaving one out is not said, or said at each report.
  it("at most 64 known, those that ended first out of the way", async (t) => {
    // No process's: one that was this test's own, or above it, would be left out for that.
    const P = STAND_IN_PID;
    const ids = Array.from({ length: 64 }, (_, i) => P + i);
    const [more, command] = [P + 1000, 5000];
    let alive = ids;
    const logs: string[] = [];
    const s = await serve(
      t,
      () =>
        [
          ...[...alive, more].flatMap((p) => [
            row(p, 1, "node", OTHER),
            row(p + command, p, "node", `${NODE} ${CLI} status`),
          ]),
        ].join("\n"),
      {},
      (l) => logs.push(l),
    );
    const a = await s.adapter(dsh());
    const tell = (pids: number[]) =>
      a.request("adapter.sessions", report(pids.map((pid) => ({ pid }))));
    await tell(ids);
    for (let i = 0; i < 3; i++) await tell([more]);
    assert.equal((await s.hello({ pid: more + command })).what, "operator", "full: not taken");
    const full = () => logs.filter((l) => l.includes("1 more left out")).length;
    assert.equal(full(), 1, "said once");
    alive = ids.slice(1);
    await tell([more]);
    assert.equal((await s.hello({ pid: more + command })).what, "unclaimed", "one ended: taken");
    assert.equal((await s.hello({ pid: P + 63 + command })).what, "unclaimed", "the others stay");
  });

  // Fails if one of two reports sent together is lost.
  it("two reports at once: both count", async (t) => {
    const rows = [200, 210].flatMap((p) => [
      row(p, 1, "node", OTHER),
      row(p + 100, p, "node", `${NODE} ${CLI} status`),
    ]);
    const s = await serve(t, rows.join("\n"));
    const a = await s.adapter(dsh());
    await Promise.all([200, 210].map((pid) => a.request("adapter.sessions", report([{ pid }]))));
    for (const pid of [300, 310]) assert.equal((await s.hello({ pid })).what, "unclaimed");
  });

  // Fails if a report can make a person's terminal, or everything under batolin, a session.
  it("only this user's processes named as the host's, never batolin's own", async (t) => {
    const own = process.pid;
    const text = [
      row(200, 1, "zsh", "-zsh"),
      row(210, 1, "node", OTHER, T, EUID + 1),
      row(own, 1, "node", OTHER),
      ...[200, 210, own].map((p, i) => row(300 + i, p, "node", `${NODE} ${CLI} status`)),
    ].join("\n");
    const s = await serve(t, text);
    const a = await s.adapter(dsh());
    await a.request("adapter.sessions", report([200, 210, own, 999].map((pid) => ({ pid }))));
    for (const pid of [300, 301, 302]) assert.equal((await s.hello({ pid })).what, "operator");
    for (const bad of ["x", [1.5], [{ pid: "200" }], new Array(65).fill({ pid: 200 })]) {
      const r = await a.request("adapter.sessions", report(bad));
      assert.equal((r["error"] as { code: string }).code, "bad_request", JSON.stringify(bad));
    }
  });
});

// Fails if the real ps, on this platform, shows a dsh installed by npm in a way the list does not
// know: a fake dsh, run by node through a link, runs a command and the table is read as it is.
test("a real process: dsh through npm's link", async (t) => {
  for (const place of ["plain", "with a space"]) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-dshreal-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const lib = join(root, place, "lib", "node_modules", "@deepseek-ai", "dsh", "lib");
    const bin = join(root, place, "bin");
    for (const d of [lib, bin]) mkdirSync(d, { recursive: true });
    writeFileSync(
      join(lib, "bin.js"),
      `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const c = spawn("/bin/sh", ["-c", "echo $$; read x"], { stdio: ["inherit", "inherit", "inherit"] });
c.on("exit", () => process.exit(0));
`,
    );
    chmodSync(join(lib, "bin.js"), 0o755);
    symlinkSync(join(lib, "bin.js"), join(bin, "dsh"));
    const child = spawn(join(bin, "dsh"), ["web"], {
      env: { ...process.env, PATH: `${join(process.execPath, "..")}:${process.env["PATH"]}` },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const pid = await new Promise<number>((ok, fail) => {
      child.stdout.once("data", (d: Buffer) => ok(Number(d.toString().trim())));
      child.once("error", fail);
    });
    const snapshots = new ProcessSnapshots();
    const table = await snapshots.fresh();
    const commands = await snapshots.commandsOf(table ?? new Map(), [pid, child.pid ?? 0]);
    child.stdin.end("\n");
    assert.ok(table);
    // Only the part under the fake: this test may itself run inside a host's session.
    const rows = new Map(
      [...table].filter(([p]) => p === pid || p === child.pid).map(([p, e]) => [p, e]),
    );
    const said = commands.get(child.pid ?? 0)?.args;
    assert.equal(insideHost(rows, commands, pid), true, `${place}: ${said}`);
  }
});

test("a declaration's scripts and multi_session_args pass, and are checked", async (t) => {
  const s = await serve(t, under("login", "login"));
  for (const d of [dsh(), antigravity()]) {
    const a = await s.adapter(d);
    assert.deepEqual(
      s.local.declarations.get(d.host)?.host_process,
      d.host_process,
      "kept as declared",
    );
    a.close();
  }
  const base = testDeclaration("x");
  for (const over of [
    { scripts: { python: ["x"] } },
    { scripts: ["bin/dsh"] },
    { scripts: { node: "bin/dsh" } },
    { multi_session_args: ["--standalone"] },
  ]) {
    const conn = await s.sb.raw();
    const r = await conn.helloReply({
      client: { kind: "adapter", version: "0" },
      adapter: { ...base, host_process: { ...base.host_process, exe: ["node"], ...over } },
    });
    assert.equal((r["error"] as { code: string })?.code, "bad_request", JSON.stringify(over));
    conn.close();
  }
  assert.ok(parseProcessTable(under("x", "y")).size === 4);
});
