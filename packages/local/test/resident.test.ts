// The host's resident processes and the variables they carry (4.11): parsing the environment as
// each platform gives it, recognising resident processes in a process table, and naming the
// extra variables. Nothing here reads this machine's processes: the table and the outputs are
// written out.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseProcessTable } from "../src/local/proctree.ts";
import {
  extraVariables,
  parseEnviron,
  parsePsEnv,
  platformEnvReader,
  psReading,
  residentProcesses,
  residentReport,
} from "../src/local/resident.ts";

describe("reading a resident process's environment", () => {
  // Fails if an entry is lost or split wrongly, a value with "=" or a space is cut, or an entry
  // without a name, or with one that is not a variable name, is kept.
  it("/proc/<pid>/environ: NUL-separated, exact", () => {
    const raw =
      "HOME=/home/alice\0PATH=/usr/bin:/bin\0OPTS=a=b c\0=junk\0noequals\0A-B=x\0EMPTY=\0";
    assert.deepEqual(parseEnviron(raw), {
      HOME: "/home/alice",
      PATH: "/usr/bin:/bin",
      OPTS: "a=b c",
      EMPTY: "",
    });
  });

  // Fails if the command line is taken for variables, a value with a space is cut, or a command
  // line ps printed otherwise than the table is not still read for what looks like variables.
  it("ps eww: after the command line, words that start NAME= begin a variable", () => {
    const args = "/opt/claude/bin/claude daemon run --origin transient";
    const output = `${args} HOME=/home/alice PATH=/usr/bin EXAMPLE_PROXY=http://proxy.example:8080 NOTE=two words CLAUDECODE=1\n`;
    assert.deepEqual(parsePsEnv(output, args), {
      HOME: "/home/alice",
      PATH: "/usr/bin",
      EXAMPLE_PROXY: "http://proxy.example:8080",
      NOTE: "two words",
      CLAUDECODE: "1",
    });
    // The table's command line differs (cut, or changed since): words before the first NAME=
    // are left out.
    assert.deepEqual(parsePsEnv("claude daemon run HOME=/h X=1", "something else"), {
      HOME: "/h",
      X: "1",
    });
    // A name read twice: one may be inside another variable's value ("NOTE=a CLAUDE_CONFIG_DIR=/x"),
    // which cannot be told apart, so neither is taken (8.3).
    assert.deepEqual(
      parsePsEnv(`${args} CLAUDE_CONFIG_DIR=/real NOTE=a CLAUDE_CONFIG_DIR=/planted HOME=/h`, args),
      { NOTE: "a", HOME: "/h" },
    );
  });

  // Fails if ps output with no variable after the command line is taken for an empty
  // environment (it would look like the default account) instead of unread.
  it("ps eww with nothing that reads as a variable: unread", () => {
    const args = "/opt/claude/bin/claude daemon run";
    assert.equal(psReading(`${args}\n`, args), null);
    assert.equal(psReading("", args), null);
    assert.deepEqual(psReading(`${args} HOME=/h\n`, args), { env: { HOME: "/h" }, certain: false });
  });

  // Fails if a platform without a reader reads anything.
  it("no reader on other platforms", async () => {
    assert.equal(await platformEnvReader("win32")(1, ""), null);
  });
});

describe("the resident processes", () => {
  const uid = 501;
  const table = parseProcessTable(
    [
      `101 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/claude/bin/claude daemon run --origin transient`,
      `102 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/claude/bin/claude --bg`,
      `103 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/claude/bin/claude bg-pty-host 9`,
      `104 1 0 Wed Dec  2 11:03:10 2026 claude /opt/claude/bin/claude daemon run`,
      `105 1 ${uid} Wed Dec  2 11:03:10 2026 node node /opt/claude/claude daemon run`,
      `106 1 ${uid} Wed Dec  2 11:03:10 2026 node node /srv/app.js daemon run`,
      `107 1 ${uid} Wed Dec  2 11:03:10 2026 claude claude daemonrun`,
    ].join("\n"),
  );

  // Fails if a resident process of this user is missed (named by ucomm, or by the first word of
  // its command line), or a session, another host process, another user's process, another
  // program, or a near miss of the arguments is taken for one.
  it("named as the host, this user's, with the resident arguments", () => {
    assert.deepEqual(
      residentProcesses(table, { exe: ["claude"], resident_args: ["daemon run"] }, uid).map(
        (p) => p.pid,
      ),
      [101],
    );
    // A host run by an interpreter: its command line's first word is not the host's name
    // either, so it is not recognised; the name has to match.
    assert.deepEqual(
      residentProcesses(table, { exe: ["claude", "node"], resident_args: ["daemon run"] }, uid).map(
        (p) => p.pid,
      ),
      [101, 105, 106],
    );
  });
});

describe("the resident processes, as 4.2 recognises host processes", () => {
  const uid = 501;
  // Fails if a host whose name ps cuts (15 characters and more) is not recognised as 4.2
  // recognises it, a mark is matched otherwise than exclude_args is (whitespace normalised, as
  // part of the command line), or an unknown uid (-1) matches anything.
  it("cut names, marks as in exclude_args, an unknown uid", () => {
    const table = parseProcessTable(
      [
        `301 1 ${uid} Wed Dec  2 11:03:10 2026 a-very-long-hos /opt/a-very-long-host-name serve --daemon=1`,
        `302 1 ${uid} Wed Dec  2 11:03:10 2026 a-very-long-hos /opt/a-very-long-host-name run`,
      ].join("\n"),
    );
    const hp = { exe: ["a-very-long-host-name"], resident_args: ["--daemon"] };
    assert.deepEqual(
      residentProcesses(table, hp, uid).map((p) => p.pid),
      [301],
    );
    assert.deepEqual(residentProcesses(table, hp, -1), []);
  });
});

describe("the extra variables", () => {
  // Fails if a base variable, LC_*, or an account variable is named, a session-only variable is
  // not told apart, or the names are not sorted.
  it("beyond base, LC_* and account variables; session-only ones apart", () => {
    const env = {
      HOME: "/h",
      PATH: "/usr/bin",
      LC_ALL: "C",
      CLAUDE_CONFIG_DIR: "/h/.claude-work",
      HTTPS_PROXY: "http://proxy.example:8080",
      CLAUDECODE: "1",
      ANTHROPIC_BASE_URL: "https://api.example",
      CLAUDE_CODE_CHILD_SESSION: "1",
    };
    assert.deepEqual(
      extraVariables(env, ["CLAUDE_CONFIG_DIR"], ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION"]),
      {
        session: ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION"],
        other: ["ANTHROPIC_BASE_URL", "HTTPS_PROXY"],
      },
    );
  });
});

describe("the resident processes' report (local.status)", () => {
  const uid = 501;
  const table = parseProcessTable(
    [
      `201 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/claude/bin/claude daemon run`,
      `202 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/claude/bin/claude daemon run --origin x`,
      `203 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/claude/bin/claude daemon run`,
      `204 1 ${uid} Wed Dec  2 11:03:10 2026 other other daemon run`,
    ].join("\n"),
  );
  const claude = {
    host: "claude-code",
    hostProcess: { exe: ["claude"], resident_args: ["daemon run"] },
    accountEnv: ["CLAUDE_CONFIG_DIR"],
  };

  // Fails if a reading's exactness is not reported, the account environment is not taken from
  // the account variables (an empty one meaning the default), a value leaves the report, an
  // unreadable process is not reported as none (also when the reader throws), or a host with no
  // resident process (empty resident_args) reports any.
  it("names only, how it was read, the account environment", async () => {
    const envs: Record<number, Record<string, string> | "throw" | null> = {
      201: {
        HOME: "/h",
        CLAUDE_CONFIG_DIR: "/h/.claude-work",
        HTTPS_PROXY: "http://p.example",
        CLAUDECODE: "1",
      },
      202: { HOME: "/h", CLAUDE_CONFIG_DIR: "" },
      203: null,
    };
    const report = await residentReport({
      table,
      hosts: [
        claude,
        { host: "other", hostProcess: { exe: ["other"], resident_args: [] }, accountEnv: [] },
      ],
      uid,
      read: async (pid) => {
        const e = envs[pid];
        if (e === "throw") throw new Error("boom");
        if (e === null || e === undefined) return null;
        return { env: e, certain: pid !== 202 };
      },
      sessionOnly: ["CLAUDECODE"],
    });
    assert.deepEqual(report, [
      {
        host: "claude-code",
        pid: 201,
        host_env: { CLAUDE_CONFIG_DIR: "/h/.claude-work" },
        env_read: "full",
        extra_env: [
          { name: "CLAUDECODE", session_only: true },
          { name: "HTTPS_PROXY", session_only: false },
        ],
      },
      { host: "claude-code", pid: 202, host_env: {}, env_read: "best_effort", extra_env: [] },
      { host: "claude-code", pid: 203, host_env: null, env_read: "none", extra_env: [] },
    ]);
    assert.equal(
      JSON.stringify(report).includes("p.example"),
      false,
      "no value of an extra variable",
    );
    envs[203] = "throw";
    const thrown = await residentReport({
      table,
      hosts: [claude],
      uid,
      read: async (pid) => {
        const e = envs[pid];
        if (e === "throw") throw new Error("boom");
        return e ? { env: e, certain: true } : null;
      },
      sessionOnly: [],
    });
    assert.equal(thrown.find((r) => r.pid === 203)?.env_read, "none");
    assert.deepEqual(
      await residentReport({
        table: null,
        hosts: [claude],
        uid,
        read: async () => null,
        sessionOnly: [],
      }),
      [],
    );
  });
});
