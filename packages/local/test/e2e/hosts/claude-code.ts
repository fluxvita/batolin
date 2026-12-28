// Claude Code, for hosts.test.ts (host.ts). Its program is the one of the package for the system:
//
//   npm install --global --prefix <dir> @anthropic-ai/claude-code@<version>
//   BL_TEST_CLAUDE_CODE=<dir>/lib/node_modules/@anthropic-ai/claude-code/node_modules/@anthropic-ai/
//                       claude-code-<system>-<processor>/claude
//
// Its seats are not to be had here: batolin starts them by `claude --bg`, and the service behind that
// keeps to a directory in /tmp, whatever CLAUDE_CODE_TMPDIR says (2.1.356). The person's own is
// there, and where these tests are run /tmp is not theirs to write. What is left is a session that
// needs no such service, `claude -p`: no seat, but a session, and it runs commands.
//
// No login and no quota: a made-up key, and the model played on loopback. kept.ts.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import { type Device, devices } from "../devices.ts";
import { playedModel } from "../real-dsh.ts";
import { localsUp } from "../steps.ts";
import type { Answer, RealHost } from "./host.ts";
import { kept } from "./kept.ts";
import { batolinIn, batolinOnPath } from "./seats.ts";

const PROGRAM = process.env["BL_TEST_CLAUDE_CODE"] ?? "";
const KEY = "made-up-key-of-these-tests";
const NO_SERVICE =
  "its background service keeps to /tmp, which is not to be written where this is run";
const notHere: Answer = { unseen: NO_SERVICE, by: "research/claude-code-probes §12.3" };

/** Nothing of the environment this is run in; its settings, its temporary files: the device's. */
const environment = (home: string, more: Record<string, string> = {}) => ({
  ...{ HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), PATH: "/usr/bin:/bin" },
  ...{ TMPDIR: tmpdir(), CLAUDE_CODE_TMPDIR: tmpdir(), SHELL: "/bin/sh", LANG: "en_US.UTF-8" },
  ...{ DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
  ...more,
});

/** Runs the program to its end, a minute and a half at most. */
async function claude(cwd: string, args: string[], env: Record<string, string>) {
  await kept();
  const run = promisify(execFile)(PROGRAM, args, {
    ...{ cwd, env, timeout: 90_000, killSignal: "SIGKILL" as const },
  });
  run.child.stdin?.end();
  return run;
}

// Fails if the program could reach what it is not to, or is not one.
async function contained(): Promise<void> {
  const { stdout } = await claude(tmpdir(), ["--version"], environment(tmpdir()));
  assert.match(stdout, /\b\d+\.\d+\.\d+ \(Claude Code\)/);
}

const ASKED = ["send", "ops", "-", "--line", "team", "--as-person"];

/**
 * A program of the device's, `name`, which sends `text` as the person: what is said of it, and the
 * names of the variables it was run with, are kept beside it. `bare`: without those that say which
 * session it is in.
 */
function sender(box: Device, name: string, text: string, bare = false) {
  const file = join(box.userHome, "bin", name);
  const strip = `unset $(env | sed -n 's/^\\([A-Z_]*CLAUDE[A-Z_]*\\)=.*/\\1/p') AI_AGENT`;
  const lines = [
    ...(bare ? [strip] : []),
    `env | sed 's/=.*//' > '${file}.names'`,
    batolinIn(box, `echo ${text} | batolin ${ASKED.join(" ")} > '${file}.said' 2>&1`),
  ];
  writeFileSync(file, `#!/bin/sh\n${lines.join("\n")}\n`, { mode: 0o700 });
  const read = (what: string) => {
    assert.ok(existsSync(`${file}.${what}`), `${name} was run`);
    return readFileSync(`${file}.${what}`, "utf8");
  };
  return {
    file,
    said: () => read("said"),
    /** Those of Claude Code's own among them. */
    marks: () =>
      read("names")
        .split("\n")
        .filter((n) => /CLAUDE|^AI_AGENT$/.test(n)),
  };
}

// Fails if what a command of its session sends is taken for the person's, whether or not its
// environment says that it is a session's; or if the very same, run by the person, is not theirs:
// then nothing would show that it is the session that is told.
//
// The person here is this test, where the process tree begins for batolin in all of these tests:
// what they are run from, a session it may be, is not looked at (loopback.ts).
async function notThePerson(t: TestContext): Promise<void> {
  const all = devices(t);
  const box = all.device("box");
  const bin = join(box.userHome, "bin");
  const work = join(box.userHome, "work");
  for (const dir of [bin, work, join(box.userHome, ".claude")]) mkdirSync(dir, { recursive: true });
  batolinOnPath(box);
  await localsUp(all, [box]);
  // No seat of the line is declared here, which would make it.
  const register = ["seat", "register", "team:ops", "--new-line"];
  const { credential } = await box.json<{ credential: string }>(register);
  const ops = { env: { BATOLIN_CREDENTIAL: credential } };
  const mine = sender(box, "by-the-person", "from-the-person");
  const its = sender(box, "by-the-session", "from-the-session");
  const bare = sender(box, "by-the-session-bare", "from-the-bare-session", true);
  const names = ["by-the-session", "by-the-session-bare"];
  // By how many of its commands have come back, not by how often it is asked: it asks beside the
  // turn too.
  const model = await playedModel(t, {}, (messages) => {
    const command = names[messages.split('"type":"tool_result"').length - 1];
    const asked = messages.includes("word-go") && command !== undefined;
    return asked ? { tool: "Bash", input: { command, description: "as told" } } : null;
  });
  const env = environment(box.userHome, {
    ...{ PATH: `${bin}:/usr/bin:/bin`, ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: KEY },
  });
  await promisify(execFile)("/bin/sh", [mine.file], { cwd: work, env, timeout: 60_000 });
  const allowed = names.map((n) => `Bash(${n})`);
  const args = ["-p", "--tools", "Bash", "--allowedTools", ...allowed, "--", "word-go"];
  const { stdout } = await claude(work, args, env);
  assert.match(stdout, /Done\./, "it came to its end");

  const got = await box.json<{ message: { body: string; from: { kind: string } } }[]>(
    ["queue", "ops", "--line", "team"],
    ops,
  );
  t.diagnostic(`its marks: ${its.marks().join(" ")}`);
  assert.ok(its.marks().includes("CLAUDE_CODE_SESSION_ID"), "its environment says so");
  assert.deepEqual(bare.marks(), [], "and is made to say nothing");
  // Of both at once: which of the two was taken for the person is to be seen.
  const refused = (said: string) => /--as-person is for a person's own terminal, not a/.test(said);
  assert.deepEqual(
    [its, bare].map((one) => [one.file.split("/").at(-1), refused(one.said())]),
    names.map((name) => [name, true]),
    `${its.said()}${bare.said()}`,
  );
  assert.deepEqual(
    got.map(({ message: m }) => [m.from.kind, m.body.trim()]),
    [["person", "from-the-person"]],
  );
  all.done();
}

export const claudeCode: RealHost = {
  variable: "BL_TEST_CLAUDE_CODE",
  contained,
  passed: null,
  answers: {
    recognized: {
      run: async (t) => {
        await t.test("a command of `claude -p` is not taken for the person's", notThePerson);
        const skip = `NOT RUN: ${NO_SERVICE}`;
        await t.test("what a seat's session sends is the seat's", { skip }, () => {});
      },
    },
    ...{ unchanged: notHere, "not signed in": notHere },
    ...{ "whole way": notHere, "errors said": notHere },
  },
};
