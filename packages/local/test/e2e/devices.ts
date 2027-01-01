// Several devices on one computer, everything a process of its own: each device a data directory
// and a HOME in one temporary directory, each command `node entry.ts <command>`, its local process
// started by the command that needs it (local/main.ts, detached, as on a person's computer), the
// hub by `hub start`. For what runs in the test's own process, see ../hub/lan-network.ts.
//
// - Never the real network: every process has the loopback interface alone and no UDP
//   (loopback.ts), so none finds a LAN address to listen on or multicasts. The hub is given
//   127.0.0.1 and a port (../hub/ports.ts).
// - Never the user's hosts: the environment is made from nothing, and the adapters that come with
//   batolin are off.
// - Everything started is stopped after the test, passed, failed or timed out: the pids are noted
//   from the data directories' locks after each command. One still running after that, or one
//   never noted, fails the test. Only a process whose environment names this test's own directory
//   is signalled.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { hubDir } from "../../src/hub/lan/control.ts";
import { LOCK_FILE } from "../../src/hub/process.ts";
import { alive, pidsWithEnv, removeTree } from "../helpers.ts";
import {
  E2E_ALSO_ENV,
  E2E_MARKER,
  E2E_PREFIX,
  E2E_ROOT_ENV,
  E2E_SRC_ENV,
  E2E_TERMINAL_ENV,
} from "./root.ts";

export const ENTRY = fileURLToPath(new URL("./entry.ts", import.meta.url));

/** Preloads loopback.ts into every process, by its URL (no spaces, where NODE_OPTIONS splits). */
export const NODE_OPTIONS = `--import=${new URL("./loopback.ts", import.meta.url).href}`;

/**
 * The line of a wait (cli/waiting.ts), drawn over and taken away: no part of what a command says,
 * which the answers are matched against to its end.
 */
const WAIT_LINE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: what the terminal is told to do
  /\r?(?:\x1b\[\?25l)?\x1b\[2K(?:\x1b\[\?25h|(?:(?!\x1b\[\?25h)[^\r\n])*)/g;

/** The most one command may take before it is killed and the test fails. */
const COMMAND_MS = 60_000;

/** The passphrase of every device's confirm key here. */
export const PASS = "correct horse battery staple";

export interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Both, as they came. */
  all: string;
}

/** What a person types once `when` shows: a line, or one made from what `when` matched. */
export interface Answer {
  when: RegExp;
  type: string | ((match: RegExpExecArray) => string | Promise<string>);
  /** Asked by some versions only: passed over once the next one is. */
  optional?: true;
}

export interface RunOptions {
  /** Standard input's text (a message's body); not with `answers`. */
  input?: string;
  /** Run as in a terminal, each question answered in turn; all of them must be asked. */
  answers?: Answer[];
  /**
   * Given what it printed so far each time more comes, until it gives a promise (what is done
   * elsewhere meanwhile): waited for, and its failure ends the command at once.
   */
  onOutput?: (text: string) => Promise<unknown> | null;
  env?: NodeJS.ProcessEnv;
  /** The most it may take, when longer than any command here should (COMMAND_MS). */
  ms?: number;
}

export interface Device {
  name: string;
  home: string;
  /** Its HOME (the person's own files). */
  userHome: string;
  /**
   * A module of this directory its processes started from now on load too (null: none): the
   * device made another in some way, a later batolin's say (newer.ts). `env`: what it is told by.
   */
  also(module: string | null, env?: Record<string, string>): void;
  /**
   * The batolin it runs from now on: the sources at this URL (`…/src/`, a release's: release.ts);
   * this checkout's until then, or again with null.
   */
  runs(src: string | null): void;
  /** What its commands have in their environment, for one run by something else (a host's). */
  environment(): Record<string, string>;
  /**
   * config.json written: `o` beside the adapters, all off but those `adapters` names. A session's
   * name makes it a seat unless one says otherwise: how these tests seat theirs, and what a new
   * data directory does not do by itself (4.2).
   */
  configure(o: Record<string, unknown> & { adapters?: Record<string, unknown> }): void;
  /** Its data directory made anew, after `uninstall --purge` deleted it. */
  renew(): void;
  /** Another process of the test's on this device (a host's session): ended with the test. */
  started(child: ChildProcess): void;
  /** Runs `batolin <argv>` on this device. */
  cli(argv: string[], o?: RunOptions): Promise<Ran>;
  /** As cli; fails unless it exits 0. */
  ok(argv: string[], o?: RunOptions): Promise<Ran>;
  /** As ok, with --json: what it printed. */
  json<T>(argv: string[], o?: RunOptions): Promise<T>;
}

export interface Devices {
  device(name: string): Device;
  /** The directory everything of this test is in. */
  root: string;
  /** One step a person takes: a failure in it names it, with the last commands and the logs. */
  step<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** Said at the end of the test: without it, the last commands and the logs are shown. */
  done(): void;
  /** Waits until `f` gives something other than null; else fails, saying `what`. */
  wait<T>(what: string, f: () => Promise<T | null>, ms?: number): Promise<T>;
}

/** The devices of one test, with everything they start gone after it. */
export function devices(t: TestContext): Devices {
  const root = realpathSync(mkdtempSync(join(tmpdir(), E2E_PREFIX)));
  writeFileSync(join(root, E2E_MARKER), "");
  const homes = new Map<string, string>();
  const also = new Map<string, { module: string; env: Record<string, string> }>();
  const sources = new Map<string, string>();
  const commands = new Set<ChildProcess>();
  /** Local processes and hubs seen running, by pid. */
  const noted = new Map<number, string>();
  const history: string[] = [];
  let at = "before the first step";
  let done = false;

  const note = () => {
    for (const [name, home] of homes) {
      for (const [what, file] of [
        ["local process", join(home, "local.pid")],
        ["hub", join(hubDir(home), LOCK_FILE)],
      ] as const) {
        const pid = Number.parseInt(textOf(file), 10);
        if (Number.isSafeInteger(pid) && pid > 0 && alive(pid)) noted.set(pid, `${name}'s ${what}`);
      }
    }
  };
  /** The processes of this test: their environment names its directory. */
  const running = () => pidsWithEnv(E2E_ROOT_ENV, root);
  const logs = () =>
    [...homes]
      .flatMap(([name, home]) =>
        [
          join(home, "local.log"),
          join(home, "adapter-dsh.log"),
          join(home, "adapter-codex.log"),
          join(hubDir(home), "hub.log"),
        ].map((file) => {
          const text = textOf(file).trimEnd().split("\n").slice(-15).join("\n");
          return text === ""
            ? ""
            : `--- ${name}: ${file.slice(home.length + 1)} (its end)\n${text}`;
        }),
      )
      .filter((x) => x !== "")
      .join("\n");

  t.after(async () => {
    if (!done) t.diagnostic(`stopped at: ${at}\n${history.slice(-3).join("\n")}\n${logs()}`);
    for (const c of commands) c.kill("SIGKILL");
    note();
    const up = [...noted.keys()].filter(alive);
    const mine = new Set(running());
    // Running before the look and after it, and not seen by it: the look is broken, and what it
    // says of the rest (nothing left) is worth nothing.
    const unseen = up.filter((pid) => alive(pid) && !mine.has(pid));
    const confined = new Set(pidsWithEnv("NODE_OPTIONS", NODE_OPTIONS));
    // One that ended between the two looks is in the first alone: only what still runs counts.
    const open = [...mine]
      .filter((pid) => !confined.has(pid) && alive(pid))
      .map((pid) => noted.get(pid) ?? pid);
    const signal = (s: NodeJS.Signals) => {
      for (const pid of noted.keys()) if (mine.has(pid) && alive(pid)) process.kill(pid, s);
    };
    signal("SIGTERM");
    // By their pids, a wide limit: a busy computer takes its time. The whole look (running), which
    // asks of every Node.js process here, is taken once only.
    const gone = async (pids: Iterable<number>) => {
      const end = Date.now() + 20_000;
      while ([...pids].some(alive) && Date.now() < end) await sleep(50);
    };
    await gone([...mine].filter((pid) => noted.has(pid)));
    // What SIGTERM did not end, and what was never noted: killed too, and said.
    const left = running();
    for (const pid of left) if (alive(pid)) process.kill(pid, "SIGKILL");
    await gone(left);
    const still = left.filter(alive);
    removeTree(root);
    assert.deepEqual(
      unseen.map((pid) => `${pid} (${noted.get(pid)})`),
      [],
      "processes of this test the look for them did not see: not stopped",
    );
    assert.deepEqual(open, [], "processes of this test without loopback.ts");
    assert.deepEqual(still, [], "processes of this test that SIGKILL did not end");
    assert.deepEqual(
      left.map((pid) => `${pid} (${noted.get(pid) ?? "never noted"})`),
      [],
      "processes of this test that SIGTERM by the pids noted did not end",
    );
  });

  /** What a command on `name` has in its environment, made from nothing. */
  const environment = (name: string, home: string): Record<string, string> => {
    const made = also.get(name);
    return {
      // Its own bin first, for a program of a host's (fake-dsh.ts); never the user's PATH.
      PATH: `${join(root, name, "h", "bin")}:/usr/bin:/bin`,
      TMPDIR: tmpdir(),
      HOME: join(root, name, "h"),
      BATOLIN_HOME: home,
      [E2E_ROOT_ENV]: root,
      NODE_OPTIONS,
      BL_TEST_ROOT_PID: String(process.pid),
      // Each command loads all of batolin from source: compiled once for this test's processes.
      NODE_COMPILE_CACHE: join(root, "cache"),
      ...(sources.has(name) ? { [E2E_SRC_ENV]: sources.get(name) as string } : {}),
      ...(made === undefined ? {} : { ...made.env, [E2E_ALSO_ENV]: made.module }),
    };
  };

  const run = async (name: string, home: string, argv: string[], o: RunOptions): Promise<Ran> => {
    assert.ok(!t.signal.aborted, "the test is over: nothing more is started");
    const child = spawn(process.execPath, [ENTRY, ...argv], {
      cwd: root,
      env: {
        ...environment(name, home),
        ...(o.answers === undefined ? {} : { [E2E_TERMINAL_ENV]: "1" }),
        ...o.env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    commands.add(child);
    const out = { stdout: "", stderr: "", all: "" };
    // Gone before it read its input: its exit says why.
    child.stdin.on("error", () => {});
    const answers = [...(o.answers ?? [])];
    let from = 0;
    let typing: Promise<void> = Promise.resolve();
    let wrong: unknown = null;
    let meanwhile: Promise<unknown> | null = null;
    const fail = (err: unknown) => {
      wrong ??= err;
      child.kill("SIGKILL");
    };
    const answer = async () => {
      for (let next = answers[0]; next !== undefined; next = answers[0]) {
        let m = next.when.exec(out.all.slice(from));
        if (m === null && next.optional === true && answers[1] !== undefined) {
          m = answers[1].when.exec(out.all.slice(from));
          if (m !== null) next = answers[1];
          if (m !== null) answers.shift();
        }
        if (m === null) return;
        from += m.index + m[0].length;
        answers.shift();
        const line = typeof next.type === "string" ? next.type : await next.type(m);
        child.stdin.write(`${line}\n`);
      }
      child.stdin.end();
    };
    const take = (k: "stdout" | "stderr") => (drawn: string) => {
      const d = drawn.replace(WAIT_LINE, "");
      if (d === "") return;
      out[k] += d;
      out.all += d;
      if (meanwhile === null) {
        meanwhile = o.onOutput?.(out.all) ?? null;
        meanwhile?.catch(fail);
      }
      if (o.answers === undefined) return;
      typing = typing.then(answer).catch(fail);
    };
    child.stdout.setEncoding("utf8").on("data", take("stdout"));
    child.stderr.setEncoding("utf8").on("data", take("stderr"));
    if (o.answers === undefined) child.stdin.end(o.input ?? "");
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
    }, o.ms ?? COMMAND_MS);
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (c) => resolve(c));
    });
    clearTimeout(timer);
    commands.delete(child);
    await typing;
    if (meanwhile !== null) await (meanwhile as Promise<unknown>).catch(fail);
    note();
    const said = `${name}$ batolin ${argv.join(" ")}\n${out.all.trimEnd()}\n[exit ${code}]`;
    history.push(said);
    if (wrong !== null) throw wrong;
    assert.ok(!late, `${argv.join(" ")} on ${name}: not done in ${(o.ms ?? COMMAND_MS) / 1000} s`);
    assert.deepEqual(
      answers.filter((a) => a.optional !== true).map((a) => String(a.when)),
      [],
      `questions ${argv.join(" ")} did not ask on ${name}\n${said}`,
    );
    return { code, ...out };
  };

  return {
    root,
    device(name) {
      const home = join(root, name, "d");
      const userHome = join(root, name, "h");
      mkdirSync(userHome, { recursive: true, mode: 0o700 });
      const off = { builtin: false };
      const adapters = { "claude-code": off, antigravity: off, dsh: off, testhost: off };
      const named = (of: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(of).map(([host, its]) => [host, { claim: "named", ...(its as object) }]),
        );
      const configure: Device["configure"] = (o) =>
        writeFileSync(
          join(home, "config.json"),
          `${JSON.stringify({ version: 1, ...o, adapters: named({ ...adapters, ...o.adapters }) })}\n`,
          { mode: 0o600 },
        );
      const renew = () => {
        mkdirSync(home, { mode: 0o700 });
        configure({});
      };
      renew();
      homes.set(name, home);
      const self: Device = {
        name,
        home,
        userHome,
        configure,
        environment: () => environment(name, home),
        runs(src) {
          if (src === null) sources.delete(name);
          else sources.set(name, src);
        },
        also(module, env = {}) {
          if (module === null) also.delete(name);
          else also.set(name, { module: new URL(module, import.meta.url).href, env });
        },
        renew,
        started: (child) => {
          commands.add(child);
          child.once("exit", () => commands.delete(child));
        },
        cli: (argv, o = {}) => run(name, home, argv, o),
        async ok(argv, o = {}) {
          const r = await self.cli(argv, o);
          assert.equal(r.code, 0, `batolin ${argv.join(" ")} on ${name}:\n${r.all}`);
          return r;
        },
        async json<T>(argv: string[], o: RunOptions = {}) {
          return JSON.parse((await self.ok([...argv, "--json"], o)).stdout) as T;
        },
      };
      return self;
    },
    async step(name, fn) {
      at = name;
      try {
        return await fn();
      } catch (err) {
        throw new Error(`step "${name}": ${(err as Error).message}`, { cause: err });
      }
    },
    done() {
      done = true;
    },
    async wait(what, f, ms = 30_000) {
      const end = Date.now() + ms;
      for (;;) {
        const r = await f();
        if (r !== null) return r;
        assert.ok(Date.now() < end, `${what}: not within ${ms / 1000} s`);
        await sleep(200);
      }
    },
  };
}

function textOf(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
