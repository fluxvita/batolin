// `batolin hook print` and `batolin hook install` (4.13 `batolin hook`), through main in-process
// against a local process run in-process. Every test uses a temporary HOME and configuration
// directory: nothing here reads or writes the real ~/.claude.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext, test } from "node:test";
import { HOOK_EVENTS, MARKED_EVENTS } from "../src/adapters/claude-code/launch.ts";
import { writeDirForTests } from "../src/adapters/claude-code/settings-write.ts";
import { entryHookSettings } from "../src/adapters/claude-code/user-settings.ts";
import { yesNo } from "../src/cli/asking.ts";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { CLI_ENTRY, hookEntryPath, readHookEntry } from "../src/hook-entry.ts";
import { localParts } from "../src/local/process.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

/** `p`, or a failure saying `what`: a question never answered waits for ever. */
const within = <T>(p: Promise<T>, what: string): Promise<T> =>
  Promise.race([
    p,
    new Promise<never>((_, no) => setTimeout(() => no(new Error(what)), 5_000).unref()),
  ]);

/** A batolin entry on PATH, as `pnpm cli:install` puts one (a stand-in: hooks are not run). */
function entry(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "batolin");
  writeFileSync(path, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return path;
}

/** `text` answers the question to write; `allow` the one before it, on batolin's commands. */
async function run(
  argv: string[],
  env: NodeJS.ProcessEnv,
  input?: { tty: boolean; text: string; allow?: string },
) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  let stdin: Readable = Readable.from([]);
  if (input !== undefined) {
    const s = new PassThrough();
    (s as unknown as { isTTY: boolean }).isTTY = input.tty;
    if (!input.tty) s.end(input.text);
    else {
      stderr.on("data", (d: Buffer) => {
        if (d.toString().includes("Allow them?")) s.write(input.allow ?? "\n");
        else if (d.toString().includes("[Y/n]")) s.end(input.text);
      });
    }
    stdin = s;
  }
  // The tests' own process tree may be a host session's (they may run inside one): an operator's
  // runs here say so; a session is told by its variables or its connection.
  const io = { env, stdin, stdout, stderr, inHostSession: async () => false };
  const code = await main(argv, io, COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

/**
 * A local process, and a temporary HOME with a configuration directory in it (`~/.claude`
 * there) and a batolin entry on PATH. The environment names them all, so the default directory
 * is never the real one. The data directory is not the default one: the hooks carry it.
 */
async function serve(t: TestContext, config?: (home: string) => Record<string, unknown>) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-hookhome-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  if (config !== undefined) {
    writeFileSync(join(sb.home, "config.json"), JSON.stringify(config(home)), { mode: 0o600 });
  }
  // This test's local process writes the fixed hook entry, as a real one does (4.13).
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    hookEntry: { node: process.execPath, main: CLI_ENTRY },
  }));
  await local.start(identity(sb.home));
  const dir = join(home, ".claude");
  mkdirSync(dir);
  const bin = entry(join(home, ".local", "bin"));
  const env: NodeJS.ProcessEnv = {
    BATOLIN_HOME: sb.home,
    HOME: home,
    PATH: `${join(home, ".local", "bin")}:/usr/bin:/bin`,
  };
  const wanted = entryHookSettings(sb.home);
  return { sb, local, home, dir, bin, file: join(dir, "settings.json"), env, wanted };
}

const backups = (dir: string) =>
  readdirSync(dir).filter((n) => n.startsWith("settings.json.batolin-backup-"));

describe("batolin hook print", () => {
  // Fails if the printed hooks do not run the data directory's fixed entry, in single quotes, with
  // nothing else before it (no PATH entry, no Node.js path, no BATOLIN_HOME: the entry sets it);
  // the entry the local process wrote is not there; --json is not the same object; or another
  // host is not a usage error.
  it("the data directory's fixed entry; another host: usage", async (t) => {
    const s = await serve(t);
    const env = s.env;
    const r = await run(["hook", "print"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { hooks: s.wanted });
    const commands = HOOK_EVENTS.map(
      (event) => JSON.parse(r.stdout).hooks[event][0].hooks[0].command as string,
    );
    for (const [i, event] of HOOK_EVENTS.entries()) {
      // An event on every tool call first looks for the question marker (4.11).
      const guard = MARKED_EVENTS.includes(event)
        ? `[ -e '${s.sb.home}/question-pending' ] || exit 0; exec `
        : "";
      assert.equal(commands[i], `${guard}'${s.sb.home}/bin/batolin' hook claude-code ${event}`);
    }
    assert.ok(!r.stdout.includes(process.execPath), "no Node.js path");
    assert.equal(r.stderr, "", "the local process wrote the entry: no warning");
    assert.ok(readHookEntry(s.sb.home), "the entry is there");
    const json = await run(["hook", "print", "--host", "claude-code", "--json"], env);
    assert.deepEqual(JSON.parse(json.stdout), { hooks: s.wanted });
    assert.equal((await run(["hook", "print", "--host", "other"], env)).code, EXIT.usage);
  });
});

/** The config.json of the local process `serve` starts (written before it starts). */
function configWith(claudeCode: Record<string, unknown>): Record<string, unknown> {
  return { version: 1, adapters: { "claude-code": { builtin: false, ...claudeCode } } };
}

/** hook install's --json result: one item per directory. */
interface Item {
  config_dir: string;
  settings: string;
  result: string;
  message: string;
  backup: string | null;
}

const items = (stdout: string) => JSON.parse(stdout) as Item[];

describe("batolin hook install", () => {
  // Fails if a missing settings.json is not created with the hooks alone (0600, no backup), the
  // default directory is not ~/.claude under HOME, or ~/.claude, named both by the command's
  // environment and by config.json's default account, is written twice.
  it("no settings file yet: created with the hooks, in ~/.claude, once", async (t) => {
    const s = await serve(t);
    const r = await run(["hook", "install", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.deepEqual(items(r.stdout), [
      {
        config_dir: s.dir,
        settings: s.file,
        result: "added",
        message: "created with batolin's hooks",
        backup: null,
        skill: "added",
        allowed: null,
      },
    ]);
    assert.deepEqual(JSON.parse(readFileSync(s.file, "utf8")), { hooks: s.wanted });
    assert.equal(statSync(s.file).mode & 0o777, 0o600);
    assert.deepEqual(backups(s.dir), []);
    const text = await run(["hook", "install", "--yes"], s.env);
    assert.match(text.stdout, new RegExp(`${s.file}: already installed, nothing to write`));
  });

  // Fails if anything else in the file is changed or reordered (other keys, a person's own hooks
  // in the same events, matcher groups), the file's mode is not kept, the backup is not the file
  // as it was, or a second install writes or backs up anything.
  it("an existing file: everything else kept; backed up; again, unchanged", async (t) => {
    const s = await serve(t);
    const mine = {
      model: "opus",
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "say done", timeout: 5 }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "check-bash" }] }],
      },
      permissions: { allow: ["Bash(ls:*)"] },
    };
    const before = `${JSON.stringify(mine, null, 4)}\n`;
    // Group-writable: a mode the umask would narrow, so keeping it is seen.
    writeFileSync(s.file, before);
    chmodSync(s.file, 0o664);
    const r = await run(["hook", "install", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const [result] = items(r.stdout);
    assert.equal(result?.result, "added");
    const backup = result?.backup as string;
    assert.equal(readFileSync(backup, "utf8"), before, "the backup is the file as it was");
    assert.deepEqual(backups(s.dir), [backup.slice(s.dir.length + 1)]);
    const after = JSON.parse(readFileSync(s.file, "utf8"));
    assert.deepEqual(Object.keys(after), ["model", "hooks", "permissions"]);
    // The person's own events first, as they were; batolin's missing ones after them.
    assert.deepEqual(Object.keys(after.hooks), [
      "Stop",
      "PreToolUse",
      ...HOOK_EVENTS.filter((e) => e !== "Stop" && e !== "PreToolUse"),
    ]);
    assert.deepEqual(after.hooks.Stop, [mine.hooks.Stop[0], ...(s.wanted["Stop"] ?? [])]);
    assert.deepEqual(after.hooks.PreToolUse, [
      ...mine.hooks.PreToolUse,
      ...(s.wanted["PreToolUse"] ?? []),
    ]);
    assert.deepEqual(after.permissions, mine.permissions);
    assert.equal(statSync(s.file).mode & 0o777, 0o664, "its mode kept");
    const written = readFileSync(s.file, "utf8");
    const again = await run(["hook", "install", "--yes", "--json"], s.env);
    assert.equal(again.code, EXIT.ok);
    assert.equal(items(again.stdout)[0]?.result, "unchanged");
    assert.equal(readFileSync(s.file, "utf8"), written);
    assert.equal(backups(s.dir).length, 1, "no second backup");
  });

  // Fails if batolin's hook from another installation (another Node.js or checkout) is added to
  // instead of replaced where it is, an event missing from an older install is not added, or the
  // result is not "replaced".
  it("batolin's hooks of another installation: replaced in place; a missing event added", async (t) => {
    const s = await serve(t);
    // Written the older ways for this data directory (BATOLIN_HOME it): ours, so replaced.
    const old = (event: string) =>
      event === "SessionStart"
        ? `BATOLIN_HOME=${s.sb.home} /old/node /old/cli/main.js hook claude-code ${event}`
        : `BATOLIN_HOME=${s.sb.home} /old/bin/batolin hook claude-code ${event}`;
    const want = (event: string) => s.wanted[event]?.[0]?.hooks[0];
    writeFileSync(
      s.file,
      JSON.stringify({
        hooks: {
          SessionStart: [
            { hooks: [{ type: "command", command: old("SessionStart"), timeout: 10 }] },
          ],
          UserPromptSubmit: [
            {
              hooks: [
                { type: "command", command: "mine" },
                { type: "command", command: old("UserPromptSubmit"), timeout: 5 },
              ],
            },
          ],
          // This installation's command with another timeout: replaced too.
          Stop: [{ hooks: [{ type: "command", command: want("Stop")?.command, timeout: 30 }] }],
        },
      }),
    );
    const r = await run(["hook", "install", "--yes"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stdout, /replace SessionStart: BATOLIN_HOME=\S+ \/old\/node/);
    assert.match(r.stdout, /replace UserPromptSubmit: BATOLIN_HOME=\S+ \/old\/bin\/batolin/);
    assert.match(r.stdout, /add StopFailure: /);
    assert.match(r.stdout, new RegExp(`${s.file}: replaced: `));
    const after = JSON.parse(readFileSync(s.file, "utf8"));
    assert.deepEqual(after.hooks.SessionStart, [{ hooks: [want("SessionStart")] }]);
    assert.deepEqual(after.hooks.UserPromptSubmit, [
      { hooks: [{ type: "command", command: "mine" }, want("UserPromptSubmit")] },
    ]);
    assert.deepEqual(after.hooks.Stop, [{ hooks: [want("Stop")] }]);
    assert.deepEqual(after.hooks.StopFailure, s.wanted["StopFailure"]);
  });

  // Fails if a settings.json that is a symbolic link is written through or replaced (the link
  // would become a plain file), it is not "skipped" with exit 1, or the reason does not point at
  // hook print.
  it("a symbolic link: skipped, the link and its target as they were", async (t) => {
    const s = await serve(t);
    const target = join(s.home, "dotfiles-settings.json");
    writeFileSync(target, '{"model": "opus"}\n');
    symlinkSync(target, s.file);
    const r = await run(["hook", "install", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.error);
    const [item] = items(r.stdout);
    assert.equal(item?.result, "skipped");
    assert.match(item?.message ?? "", /symbolic link.*batolin hook print/);
    assert.ok(lstatSync(s.file).isSymbolicLink());
    assert.equal(readFileSync(target, "utf8"), '{"model": "opus"}\n');
    assert.deepEqual(backups(s.dir), []);
  });

  // Fails if a file that is not JSON, not an object, or whose hooks are not shaped as the
  // host's are is changed or backed up, or is not "failed" with exit 1.
  it("a file it cannot read safely: failed, untouched", async (t) => {
    const s = await serve(t);
    for (const text of [
      "{ not json",
      "[]",
      '{"hooks": []}',
      '{"hooks": {"Stop": {}}}',
      '{"hooks": {"Stop": [{"command": "x"}]}}',
    ]) {
      writeFileSync(s.file, text);
      const r = await run(["hook", "install", "--yes", "--json"], s.env);
      assert.equal(r.code, EXIT.error, text);
      assert.equal(items(r.stdout)[0]?.result, "failed", text);
      assert.equal(readFileSync(s.file, "utf8"), text);
    }
    assert.deepEqual(backups(s.dir), []);
    // Not a file at all.
    rmSync(s.file);
    mkdirSync(s.file);
    const dir = await run(["hook", "install", "--yes"], s.env);
    assert.equal(dir.code, EXIT.error);
    assert.match(dir.stdout, /cannot: it is not a regular file/);
  });

  // Fails if, without --yes, the change is not shown first, a run outside a terminal writes, a
  // no at the prompt (or the input ending before a line does) writes, or a yes or an empty
  // answer (yes is the default) does not.
  it("without --yes: shown first; outside a terminal, usage; no, nothing; yes or Enter, written", async (t) => {
    const s = await serve(t);
    const piped = await run(["hook", "install"], s.env, { tty: false, text: "y\n" });
    assert.equal(piped.code, EXIT.usage);
    assert.match(piped.stdout, /add SessionStart: /, "the change shown first");
    assert.match(piped.stderr, /needs --yes when not run in a terminal/);
    assert.equal(existsSync(s.file), false);
    const no = await run(["hook", "install"], s.env, { tty: true, text: "n\n" });
    assert.equal(no.code, EXIT.ok);
    assert.match(no.stderr, /Write the hooks \(1 file\) and batolin's skill \(1 file\)\? \[Y\/n\]/);
    assert.match(no.stdout, /declined: nothing written/);
    assert.equal(existsSync(s.file), false);
    assert.equal(existsSync(join(s.dir, "skills")), false, "nor the skill");
    const ended = await run(["hook", "install"], s.env, { tty: true, text: "" });
    assert.match(ended.stdout, /declined/, "the end of input is not a yes");
    assert.equal(existsSync(s.file), false);
    const enter = await run(["hook", "install"], s.env, { tty: true, text: "\n" });
    assert.equal(enter.code, EXIT.ok, enter.stderr);
    assert.deepEqual(JSON.parse(readFileSync(s.file, "utf8")), { hooks: s.wanted });
    rmSync(s.file);
    const yes = await run(["hook", "install"], s.env, { tty: true, text: "yes\n" });
    assert.equal(yes.code, EXIT.ok, yes.stderr);
    assert.deepEqual(JSON.parse(readFileSync(s.file, "utf8")), { hooks: s.wanted });
  });

  // Fails if a session (4.13 "接入命令") may install without --yes (even in a terminal), or its
  // change is not recorded before it is made, naming the caller as the connection is.
  it("a session: with --yes only; recorded first, by the connection's caller", async (t) => {
    const s = await serve(t);
    const reg = await run(["seat", "register", "dev", "--json"], s.env);
    const credential = JSON.parse(reg.stdout).credential as string;
    const env = { ...s.env, BATOLIN_CREDENTIAL: credential };
    const asked = await run(["hook", "install"], env, { tty: true, text: "y\n" });
    assert.equal(asked.code, EXIT.usage, asked.stderr);
    assert.equal(existsSync(s.file), false);
    const r = await run(["hook", "install", "--yes"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.ok(existsSync(s.file));
    const records = s.local.store?.events().filter((e) => e.type === "setup") ?? [];
    assert.deepEqual(
      records.map((e) => [e.caller, e.command, e.files, e.outcome]),
      [
        [{ seat: "dev", line: "default" }, "hook install", [s.file], "intended"],
        [
          { seat: "dev", line: "default" },
          "hook install",
          [join(s.dir, "skills", "batolin", "SKILL.md")],
          "intended",
        ],
      ],
    );
  });

  // Fails if CLAUDE_CONFIG_DIR in the command's environment is not among the directories, or
  // ~/.claude (config.json's default account) is dropped because of it; --config-dir, given
  // (more than once), is not taken alone; or a given directory that is not there is not skipped
  // with exit 1 and left uncreated.
  it("which directories: the command's own and config.json's; --config-dir alone", async (t) => {
    const s = await serve(t);
    const work = join(s.home, ".claude-work");
    mkdirSync(work);
    const viaEnv = await run(["hook", "install", "--yes"], { ...s.env, CLAUDE_CONFIG_DIR: work });
    assert.equal(viaEnv.code, EXIT.ok, viaEnv.stderr);
    assert.ok(existsSync(join(work, "settings.json")));
    assert.ok(existsSync(s.file), "config.json's default account, ~/.claude, too");
    const one = join(s.home, "one");
    const two = join(s.home, "two");
    mkdirSync(one);
    mkdirSync(two);
    const given = await run(
      ["hook", "install", "--yes", "--json", "--config-dir", one, "--config-dir", two],
      { ...s.env, CLAUDE_CONFIG_DIR: join(s.home, "unused") },
    );
    assert.equal(given.code, EXIT.ok, given.stderr);
    assert.deepEqual(
      items(given.stdout).map((i) => [i.config_dir, i.result]),
      [
        [one, "added"],
        [two, "added"],
      ],
    );
    const missing = await run(
      ["hook", "install", "--yes", "--json", "--config-dir", join(s.home, "nowhere")],
      s.env,
    );
    assert.equal(missing.code, EXIT.error);
    assert.equal(items(missing.stdout)[0]?.result, "skipped");
    assert.match(
      items(missing.stdout)[0]?.message ?? "",
      /there is no directory.*open Claude Code once/,
    );
    assert.equal(existsSync(join(s.home, "nowhere")), false);
  });

  // Fails if taking hooks out of a directory that is not there is a failure (exit 1, as uninstall
  // then said) rather than unchanged (no hooks in it, 4.13), or says it twice (the plan's line,
  // then the result's); or a directory written to no longer gets its result line.
  it("uninstall from a directory that is not there: unchanged, said once", async (t) => {
    const s = await serve(t);
    const nowhere = join(s.home, "nowhere");
    const gone = await run(["hook", "uninstall", "--yes", "--config-dir", nowhere], s.env);
    assert.equal(gone.code, EXIT.ok, gone.stdout + gone.stderr);
    const said = gone.stdout.split("\n").filter((l) => l.includes(nowhere));
    assert.deepEqual(said, [
      `${join(nowhere, "settings.json")}: no hooks of this data directory, nothing to write`,
    ]);
    const json = await run(
      ["hook", "uninstall", "--yes", "--json", "--config-dir", nowhere],
      s.env,
    );
    assert.equal(items(json.stdout)[0]?.result, "unchanged");
    assert.match(
      items(json.stdout)[0]?.message ?? "",
      /there is no directory .*no hooks to take out/,
    );
    const there = join(s.home, "there");
    mkdirSync(there);
    const added = await run(["hook", "install", "--yes", "--config-dir", there], s.env);
    assert.match(added.stdout, /settings\.json: added: /);
  });

  // Fails if the accounts config.json lists (adapters.claude-code env and scan) are not all
  // installed into by default, one named twice (or by a link to it) gets two results, one that
  // is not there is not skipped (exit 1) while the others are still written, or a failure in one
  // directory stops another from being written.
  it("every account config.json lists: each on its own, each once", async (t) => {
    const s = await serve(t, (home) =>
      configWith({
        env: { CLAUDE_CONFIG_DIR: join(home, ".claude-work") },
        scan: [
          { CLAUDE_CONFIG_DIR: join(home, ".claude-work") },
          { CLAUDE_CONFIG_DIR: join(home, "work-link") },
          { CLAUDE_CONFIG_DIR: join(home, ".claude-gone") },
          {},
        ],
      }),
    );
    const work = join(s.home, ".claude-work");
    mkdirSync(work);
    symlinkSync(work, join(s.home, "work-link"));
    // ~/.claude cannot be read safely: it fails, the others go on.
    writeFileSync(s.file, "{ not json");
    const r = await run(["hook", "install", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.error);
    assert.deepEqual(
      items(r.stdout).map((i) => [i.config_dir, i.result]),
      [
        [s.dir, "failed"],
        [work, "added"],
        [join(s.home, ".claude-gone"), "skipped"],
      ],
    );
    assert.deepEqual(JSON.parse(readFileSync(join(work, "settings.json"), "utf8")), {
      hooks: s.wanted,
    });
    assert.equal(readFileSync(s.file, "utf8"), "{ not json");
    // Fixed: all installed or not there. Nothing to write, so no question even without --yes.
    rmSync(s.file);
    writeFileSync(s.file, "{}");
    await run(["hook", "install", "--yes"], s.env);
    const done = await run(["hook", "install", "--json"], s.env, { tty: false, text: "" });
    assert.equal(done.code, EXIT.error, "the directory not there is still skipped");
    assert.deepEqual(
      items(done.stdout).map((i) => i.result),
      ["unchanged", "unchanged", "skipped"],
    );
    mkdirSync(join(s.home, ".claude-gone"));
    await run(["hook", "install", "--yes"], s.env);
    const all = await run(["hook", "install"], s.env, { tty: false, text: "" });
    assert.equal(all.code, EXIT.ok, "all installed: no question, exit 0");
    assert.doesNotMatch(all.stderr, /\[Y\/n\]/);
  });

  // Fails if, with a config.json the local process could not adopt, hook install does not say
  // so and fall back to the command's own directory alone, or still writes the accounts the
  // broken file lists.
  it("config.json not adopted: only the command's own directory, with a warning", async (t) => {
    const s = await serve(t, (home) => ({
      version: 1,
      adapters: {
        "claude-code": { builtin: false, scan: [{ CLAUDE_CONFIG_DIR: join(home, "w") }] },
      },
      no_such_key: true,
    }));
    mkdirSync(join(s.home, "w"));
    const r = await run(["hook", "install", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stderr, /config\.json is not adopted.*only this command's own/);
    assert.deepEqual(
      items(r.stdout).map((i) => i.config_dir),
      [s.dir],
    );
    assert.equal(existsSync(join(s.home, "w", "settings.json")), false);
  });

  // Fails if a file changed while the person was asked (the host writing its settings) is
  // overwritten: the change since it was read would be lost.
  it("the file changed while asking: failed, the newer file kept", async (t) => {
    const s = await serve(t);
    writeFileSync(s.file, '{"model": "opus"}\n');
    const stdin = new PassThrough();
    (stdin as unknown as { isTTY: boolean }).isTTY = true;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const err: string[] = [];
    const out: string[] = [];
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    stderr.on("data", (d: Buffer) => {
      err.push(d.toString());
      if (d.toString().includes("Allow them?")) stdin.write("\n");
      // At the prompt: the host writes the file, then the person says yes.
      if (err.join("").includes("[Y/n]")) {
        writeFileSync(s.file, '{"model": "sonnet"}\n');
        stdin.end("y\n");
      }
    });
    const io = { env: s.env, stdin, stdout, stderr, inHostSession: async () => false };
    const code = await main(["hook", "install"], io, COMMANDS);
    assert.equal(code, EXIT.error);
    assert.match(out.join(""), /failed: it changed while this ran/);
    assert.equal(readFileSync(s.file, "utf8"), '{"model": "sonnet"}\n');
    assert.deepEqual(
      readdirSync(s.dir).filter((n) => n.includes(".tmp")),
      [],
      "no temporary file left",
    );
    assert.deepEqual(backups(s.dir), [], "nothing backed up");
  });
});

/**
 * hook install run in a terminal: `atPrompt` runs when it asks, then the person answers yes.
 * Its exit code and standard output.
 */
async function answeredAfter(env: NodeJS.ProcessEnv, atPrompt: () => void) {
  const stdin = new PassThrough();
  (stdin as unknown as { isTTY: boolean }).isTTY = true;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const err: string[] = [];
  const out: string[] = [];
  let asked = false;
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => {
    err.push(d.toString());
    if (!asked && err.join("").includes("[Y/n]")) {
      asked = true;
      atPrompt();
      stdin.end("y\n");
    }
  });
  const io = { env, stdin, stdout, stderr, inHostSession: async () => false };
  const code = await main(["hook", "install", "--json"], io, COMMANDS);
  return { code, items: items(out.join("")), asked };
}

describe("batolin hook install: while asking", () => {
  // Fails if, of two directories, one changed while the person was asked is overwritten, or the
  // other is not written because of it: each directory is checked again on its own.
  it("two directories, the second changed: the first written, the second failed", async (t) => {
    const s = await serve(t, (home) =>
      configWith({ scan: [{ CLAUDE_CONFIG_DIR: join(home, ".claude-work") }] }),
    );
    const work = join(s.home, ".claude-work");
    mkdirSync(work);
    const workFile = join(work, "settings.json");
    writeFileSync(s.file, '{"model": "opus"}\n');
    writeFileSync(workFile, '{"model": "opus"}\n');
    const r = await answeredAfter(s.env, () => writeFileSync(workFile, '{"model": "sonnet"}\n'));
    assert.ok(r.asked);
    assert.equal(r.code, EXIT.error);
    assert.deepEqual(
      r.items.map((i) => [i.config_dir, i.result]),
      [
        [s.dir, "added"],
        [work, "failed"],
      ],
    );
    assert.match(r.items[1]?.message ?? "", /changed while this ran/);
    assert.deepEqual(JSON.parse(readFileSync(s.file, "utf8")).hooks, s.wanted);
    assert.equal(readFileSync(workFile, "utf8"), '{"model": "sonnet"}\n');
    assert.deepEqual(backups(work), [], "nothing backed up there");
  });

  // Fails if a settings.json replaced by a symbolic link while the person was asked (its target
  // reading the same, so the content check passes) is replaced: the link would become a file.
  it("made a symbolic link meanwhile: failed, the link kept", async (t) => {
    const s = await serve(t);
    const before = '{"model": "opus"}\n';
    writeFileSync(s.file, before);
    const target = join(s.home, "dotfiles-settings.json");
    const r = await answeredAfter(s.env, () => {
      writeFileSync(target, before);
      rmSync(s.file);
      symlinkSync(target, s.file);
    });
    assert.ok(r.asked);
    assert.equal(r.code, EXIT.error);
    assert.equal(r.items[0]?.result, "failed");
    assert.match(r.items[0]?.message ?? "", /symbolic link/);
    assert.ok(lstatSync(s.file).isSymbolicLink());
    assert.equal(readFileSync(target, "utf8"), before);
    assert.deepEqual(
      readdirSync(s.dir).filter((n) => n.includes(".tmp")),
      [],
      "no temporary file left",
    );
  });
});

describe("the hook's program", () => {
  // Fails if a data directory path needing quotes is not single-quoted as POSIX sh takes it (a
  // quote as '\''), or anything but the entry is in the command.
  it("the entry quoted as sh needs", async (t) => {
    const s = await serve(t);
    const odd = await run(["hook", "print", "--json"], { ...s.env, BATOLIN_HOME: "/tmp/a b's" });
    const command = JSON.parse(odd.stdout).hooks.Stop[0].hooks[0].command as string;
    assert.equal(command, `'/tmp/a b'\\''s/bin/batolin' hook claude-code Stop`);
    assert.match(odd.stderr, /no hook entry .* yet, so these hooks cannot run: run batolin start/);
  });

  // Fails if hook install without HOME (and no --config-dir) falls back to the process's home
  // directory instead of saying so: run in-process, that would be the real one. Run without
  // --yes and not in a terminal, so that even then it stops before writing anything (it would
  // say --yes is needed): the message tells the two apart, never a write to the real file.
  it("install without HOME: usage, nothing written", async (t) => {
    const s = await serve(t);
    const { HOME: _home, ...noHome } = s.env;
    const r = await run(["hook", "install"], noHome);
    assert.equal(r.code, EXIT.usage);
    assert.match(r.stderr, /HOME is not set/);
    assert.doesNotMatch(r.stderr, /needs --yes/);
    assert.equal(r.stdout, "", "no change shown: no settings file was looked at");
  });
});

/** A data directory with no local process running: never started by these commands. */
function idle(t: TestContext, config?: (home: string) => Record<string, unknown>) {
  const sb = new Sandbox(t);
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-hookhome-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  if (config !== undefined) {
    writeFileSync(join(sb.home, "config.json"), JSON.stringify(config(home)), { mode: 0o600 });
  }
  const dir = join(home, ".claude");
  mkdirSync(dir);
  const env: NodeJS.ProcessEnv = { BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin" };
  return { sb, home, dir, file: join(dir, "settings.json"), env };
}

describe("without a local process: an operator's hook install and uninstall start none", () => {
  // Fails if an operator's hook install starts the local process (the data directory gets its
  // socket), or with none running does not judge the caller by the session variables in its
  // environment (a session's changes are recorded, so it needs the local process: one that cannot
  // be started, here disabled, leaves nothing written), or does not fall back to the command's
  // own directory with a warning that the local process is not running.
  it("install: the caller by its environment; only its own directory", async (t) => {
    const s = idle(t, (home) => configWith({ scan: [{ CLAUDE_CONFIG_DIR: join(home, "w") }] }));
    mkdirSync(join(s.home, "w"));
    writeFileSync(join(s.sb.home, "disabled"), "", { mode: 0o600 });
    const session = await run(["hook", "install", "--yes"], {
      ...s.env,
      CLAUDE_CODE_SESSION_ID: "a-session",
    });
    assert.equal(session.code, EXIT.unreachable, session.stderr);
    assert.equal(existsSync(s.file), false);
    unlinkSync(join(s.sb.home, "disabled"));
    const r = await run(["hook", "install", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stderr, /the local process is not running.*only this command's own/s);
    assert.match(r.stderr, /no hook entry/, "the entry is not written without a local process");
    assert.deepEqual(
      JSON.parse(r.stdout).map((i: { config_dir: string }) => i.config_dir),
      [s.dir],
    );
    assert.equal(existsSync(join(s.home, "w", "settings.json")), false);
    assert.equal(existsSync(s.sb.paths.socket), false, "no local process was started");
  });

  // Fails if hook uninstall takes out anything but this data directory's hooks (the fixed entry,
  // and the older forms with BATOLIN_HOME this data directory), leaves an event or a group it
  // emptied, touches another data directory's hooks or the person's own, does not read the
  // accounts from config.json itself (no local process), keeps no backup, or starts the local
  // process.
  it("uninstall: only this data directory's hooks, from config.json's accounts too", async (t) => {
    const s = idle(t, (home) => configWith({ scan: [{ CLAUDE_CONFIG_DIR: join(home, "w") }] }));
    const work = join(s.home, "w");
    mkdirSync(work);
    const ours = entryHookSettings(s.sb.home);
    const other = join(s.home, "other-data");
    const theirs = (event: string) => `'${other}/bin/batolin' hook claude-code ${event}`;
    const before = {
      model: "opus",
      hooks: {
        SessionStart: ours["SessionStart"],
        UserPromptSubmit: [
          {
            hooks: [
              { type: "command", command: "mine", timeout: 5 },
              ...(ours["UserPromptSubmit"]?.[0]?.hooks ?? []),
            ],
          },
        ],
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command: `BATOLIN_HOME=${s.sb.home} /old/bin/batolin hook claude-code Stop`,
                timeout: 10,
              },
            ],
          },
          { hooks: [{ type: "command", command: theirs("Stop"), timeout: 10 }] },
        ],
      },
    };
    writeFileSync(s.file, JSON.stringify(before));
    writeFileSync(join(work, "settings.json"), JSON.stringify({ hooks: ours }));
    const r = await run(["hook", "uninstall", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const items = JSON.parse(r.stdout) as { config_dir: string; result: string; backup: string }[];
    assert.deepEqual(
      items.map((i) => [i.config_dir, i.result]),
      [
        [s.dir, "removed"],
        [work, "removed"],
      ],
    );
    assert.deepEqual(JSON.parse(readFileSync(s.file, "utf8")), {
      model: "opus",
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: "command", command: "mine", timeout: 5 }] }],
        Stop: [{ hooks: [{ type: "command", command: theirs("Stop"), timeout: 10 }] }],
      },
    });
    assert.deepEqual(JSON.parse(readFileSync(join(work, "settings.json"), "utf8")), { hooks: {} });
    assert.equal(
      readFileSync(items[0]?.backup as string, "utf8"),
      JSON.stringify(before),
      "the file as it was, kept",
    );
    const again = await run(["hook", "uninstall", "--yes", "--json"], s.env);
    assert.deepEqual(
      JSON.parse(again.stdout).map((i: { result: string }) => i.result),
      ["unchanged", "unchanged"],
    );
    assert.equal(existsSync(s.sb.paths.socket), false, "no local process was started");
  });
});

describe("the fixed entry the local process writes (4.13)", () => {
  // Fails if a local process does not point the entry at the Node.js and the command line entry
  // file running it (directories as real paths), with BATOLIN_HOME its data directory.
  it("written at start: this Node.js, this command line", async (t) => {
    const s = await serve(t);
    const target = readHookEntry(s.sb.home);
    assert.ok(target);
    assert.equal(
      target.node,
      join(realpathSync(dirname(process.execPath)), basename(process.execPath)),
    );
    assert.match(target.main, /[\\/]cli[\\/]main\.[jt]s$/);
    const text = readFileSync(hookEntryPath(s.sb.home), "utf8");
    assert.ok(text.includes(`BATOLIN_HOME='${s.sb.home}'`));
  });
});

// Fails if a second question on the same input is never answered: the first pauses it.
test("yesNo, without raw mode: asked twice", async () => {
  const stdin = new PassThrough();
  const stderr = new PassThrough();
  const ctx = {
    env: {},
    stdin,
    stdout: stderr,
    stderr,
    signal: new AbortController().signal,
  } as never;
  const answers: boolean[] = [];
  for (const typed of ["y\n", "n\n"]) {
    const asked = yesNo(ctx, "Go on?");
    setImmediate(() => stdin.write(typed));
    answers.push(await within(asked, "never answered"));
  }
  assert.deepEqual(answers, [true, false]);
});

describe("batolin hook install: the skill alone asked for", () => {
  // Fails if the question leaves the skill out when only it is to be written, a no writes it,
  // or hooks already there are reported as declined.
  it("the skill named; a no leaves it out and the hooks unchanged", async (t) => {
    const s = await serve(t);
    assert.equal((await run(["hook", "install", "--yes"], s.env)).code, EXIT.ok);
    rmSync(join(s.dir, "skills"), { recursive: true });
    const no = await run(["hook", "install", "--json"], s.env, { tty: true, text: "n\n" });
    assert.match(no.stderr, /Write batolin's skill \(1 file\)\? \[Y\/n\]/);
    const [item] = items(no.stdout) as unknown as { result: string; skill: string }[];
    assert.deepEqual([item?.result, item?.skill], ["unchanged", "skipped"]);
    assert.equal(existsSync(join(s.dir, "skills", "batolin", "SKILL.md")), false);
  });
});

/** The rule, and the settings' `permissions.allow` (undefined: none). */
const RULE = "Bash(batolin:*)";
const allowIn = (file: string) =>
  JSON.parse(readFileSync(file, "utf8")).permissions?.allow as string[] | undefined;

// 4.13 "放行 batolin 的命令", decision record 0041.
describe("batolin hook install: batolin's commands allowed", () => {
  const recordIn = (home: string) => join(home, "allowed.json");
  const allowedOf = (stdout: string) =>
    (items(stdout) as unknown as { allowed: string | null }[]).map((i) => i.allowed);

  // Fails if it is allowed without being asked for, the rest of the settings changes, it is not
  // recorded by the real path, is added twice, or is not taken out with the hooks (its record
  // too), also from a directory that is not taken in; or an empty list is left behind.
  it("--allow-batolin: added once, recorded, taken out with the hooks", async (t) => {
    const s = await serve(t);
    const other = join(s.home, "other");
    mkdirSync(other);
    const file = join(other, "settings.json");
    const before = { model: "opus", permissions: { deny: ["Read(x)"] } };
    writeFileSync(file, JSON.stringify(before));
    const at = ["--config-dir", other, "--yes", "--json"];
    assert.deepEqual(allowedOf((await run(["hook", "install", ...at], s.env)).stdout), [null]);
    assert.equal(allowIn(file), undefined);
    const add = await run(["hook", "install", "--allow-batolin", ...at], s.env);
    assert.deepEqual(allowedOf(add.stdout), ["added"], add.stderr);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
      model: "opus",
      permissions: { deny: ["Read(x)"], allow: [RULE] },
      hooks: s.wanted,
    });
    const record = JSON.parse(readFileSync(recordIn(s.sb.home), "utf8"));
    assert.deepEqual(record, { version: 1, dirs: [other] });
    assert.equal(statSync(recordIn(s.sb.home)).mode & 0o777, 0o600);
    const again = await run(["hook", "install", "--allow-batolin", ...at], s.env);
    assert.deepEqual(allowedOf(again.stdout), ["unchanged"]);
    assert.deepEqual(allowIn(file), [RULE]);
    const out = await run(["hook", "uninstall", ...at], s.env);
    assert.deepEqual(allowedOf(out.stdout), ["removed"]);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ...before, hooks: {} });
    assert.deepEqual(JSON.parse(readFileSync(recordIn(s.sb.home), "utf8")).dirs, []);
  });

  // Fails if a rule the person put there is recorded as batolin's, or taken out.
  it("there already: the person's, kept when the hooks go", async (t) => {
    const s = await serve(t);
    writeFileSync(s.file, JSON.stringify({ permissions: { allow: ["Read", RULE] } }));
    const add = await run(["hook", "install", "--allow-batolin", "--yes", "--json"], s.env);
    assert.deepEqual(allowedOf(add.stdout), ["unchanged"]);
    assert.equal(existsSync(recordIn(s.sb.home)), false);
    const out = await run(["hook", "uninstall", "--yes", "--json"], s.env);
    assert.deepEqual(allowedOf(out.stdout), ["kept"]);
    assert.deepEqual(allowIn(s.file), ["Read", RULE]);
  });

  // Fails if other rules go with batolin's, or a rule the person took out meanwhile leaves its
  // record behind (one they add later would then be taken out as batolin's).
  it("only the same rule; one gone already: its record too", async (t) => {
    const s = await serve(t);
    const install = ["hook", "install", "--allow-batolin", "--yes"];
    writeFileSync(s.file, JSON.stringify({ permissions: { allow: ["Bash(batolin status:*)"] } }));
    await run(install, s.env);
    await run(["hook", "uninstall", "--yes"], s.env);
    assert.deepEqual(allowIn(s.file), ["Bash(batolin status:*)"]);
    await run(install, s.env);
    writeFileSync(s.file, "{}");
    await run(["hook", "uninstall", "--yes"], s.env);
    assert.deepEqual(JSON.parse(readFileSync(recordIn(s.sb.home), "utf8")).dirs, []);
  });

  // Fails if a record that cannot be read has a rule taken out, is written over, lets a rule be
  // added that nothing would take out, or stops the hooks; or the person is not told.
  it("allowed.json broken: nothing taken out nor added, and said", async (t) => {
    const s = await serve(t);
    await run(["hook", "install", "--allow-batolin", "--yes"], s.env);
    writeFileSync(recordIn(s.sb.home), "{broken", { mode: 0o600 });
    const out = await run(["hook", "uninstall", "--yes", "--json"], s.env);
    assert.deepEqual(allowedOf(out.stdout), ["kept"]);
    assert.deepEqual(allowIn(s.file), [RULE]);
    assert.match(out.stderr, /stays in permissions\.allow of .*allowed\.json cannot be read/);
    writeFileSync(s.file, "{}");
    const add = await run(["hook", "install", "--allow-batolin", "--yes", "--json"], s.env);
    assert.equal(add.code, EXIT.error);
    assert.deepEqual(allowedOf(add.stdout), ["failed"]);
    assert.deepEqual(JSON.parse(readFileSync(s.file, "utf8")), { hooks: s.wanted });
    assert.equal(readFileSync(recordIn(s.sb.home), "utf8"), "{broken");
  });

  // Fails if the entry is written before it is recorded (a run cut short would leave one nobody
  // takes out), or a record stays although the settings could not be written; or, the record
  // left by a run cut short, the next install does not forget it.
  it("recorded before the settings; taken back when they are not written", async (t) => {
    const s = await serve(t);
    const dirs = () => JSON.parse(readFileSync(recordIn(s.sb.home), "utf8")).dirs as string[];
    const install = ["hook", "install", "--allow-batolin", "--yes", "--json"];
    let atWrite: string[] = [];
    t.after(() => {
      delete writeDirForTests.beforeWrite;
    });
    writeDirForTests.beforeWrite = () => {
      atWrite = dirs();
      writeFileSync(s.file, '{"model": "opus"}');
    };
    const failed = await run(install, s.env);
    assert.deepEqual(atWrite, [s.dir]);
    assert.deepEqual(allowedOf(failed.stdout), ["failed"]);
    assert.deepEqual(dirs(), []);
    writeDirForTests.beforeWrite = () => {
      throw new Error("cut short");
    };
    await run(install, s.env);
    assert.deepEqual(dirs(), [s.dir], "cut short: a record without an entry");
    delete writeDirForTests.beforeWrite;
    await run(["hook", "install", "--yes"], s.env);
    assert.deepEqual(dirs(), []);
    assert.equal(allowIn(s.file), undefined);
  });

  // Fails if, in a terminal, what it means is not said, Enter allows it, a yes does not, or a
  // no to writing still records it; or it is asked where it is allowed already.
  it("in a terminal: asked, no by default", async (t) => {
    const s = await serve(t);
    const no = await run(["hook", "install"], s.env, { tty: true, text: "y\n" });
    assert.match(no.stderr, /can then run any batolin command without asking/);
    assert.equal(allowIn(s.file), undefined);
    const declined = { tty: true, allow: "y\n", text: "n\n" };
    const gaveUp = await run(["hook", "install"], s.env, declined);
    assert.match(gaveUp.stderr, /Write the permission for batolin's commands \(1 file\)\?/);
    assert.equal(allowIn(s.file), undefined);
    assert.equal(existsSync(recordIn(s.sb.home)), false);
    await run(["hook", "install"], s.env, { tty: true, allow: "y\n", text: "\n" });
    assert.deepEqual(allowIn(s.file), [RULE]);
    const again = await run(["hook", "install"], s.env, { tty: true, text: "\n" });
    assert.doesNotMatch(again.stderr, /Allow/);
  });

  // Fails if a session may allow itself batolin's commands, or anything is written when it asks.
  it("a session: not_allowed, nothing written", async (t) => {
    const s = await serve(t);
    const env = { ...s.env, CLAUDE_CODE_SESSION_ID: "x" };
    for (const yes of [[], ["--yes"]]) {
      const r = await run(["hook", "install", "--allow-batolin", ...yes], env);
      assert.equal(r.code, EXIT.error);
      assert.match(r.stderr, /not_allowed: .*does not widen its own permissions/);
    }
    assert.deepEqual(readdirSync(s.dir), []);
    assert.equal(existsSync(recordIn(s.sb.home)), false);
  });
});

// 4.13 "放行 batolin 的命令", after batolin start's question: changed at any time.
describe("batolin account allow-batolin", () => {
  const ALLOW = ["account", "allow-batolin"];
  const results = (stdout: string) =>
    (JSON.parse(stdout) as { result: string }[]).map((r) => r.result);
  const file = (home: string, name: string) => {
    try {
      return JSON.parse(readFileSync(join(home, name), "utf8")) as Record<string, unknown>;
    } catch {
      return null;
    }
  };

  // Fails if it does not go to every account taken in, or to those given alone; changes anything
  // else of the settings, the hooks among it; is not recorded; or --undo does not take out just
  // that, forget the record, and keep batolin start from asking again.
  it("every account, or those given; --undo takes back only that", async (t) => {
    const s = await serve(t, (home) => ({
      version: 1,
      adapters: { "claude-code": { scan: [{ CLAUDE_CONFIG_DIR: join(home, "work") }] } },
    }));
    const work = join(s.home, "work");
    mkdirSync(work, { recursive: true });
    await run(["hook", "install", "--yes"], s.env);
    const hooks = JSON.parse(readFileSync(s.file, "utf8"));
    const one = await run([...ALLOW, work, "--yes", "--json"], s.env);
    assert.deepEqual(results(one.stdout), ["allowed"], one.stderr);
    assert.equal(allowIn(s.file), undefined);
    const all = await run([...ALLOW, "--yes", "--json"], s.env);
    assert.deepEqual(results(all.stdout).sort(), ["allowed", "unchanged"]);
    assert.deepEqual(JSON.parse(readFileSync(s.file, "utf8")), {
      ...hooks,
      permissions: { allow: [RULE] },
    });
    assert.deepEqual(file(s.sb.home, "allowed.json")?.["dirs"], [s.dir, work].sort());
    const back = await run([...ALLOW, "--undo", "--yes", "--json"], s.env);
    assert.deepEqual(results(back.stdout), ["taken_back", "taken_back"], back.stderr);
    assert.deepEqual(JSON.parse(readFileSync(s.file, "utf8")), hooks);
    assert.deepEqual(file(s.sb.home, "allowed.json")?.["dirs"], []);
    const asked = file(s.sb.home, "start.json")?.["allow_batolin_asked"] as string[];
    assert.deepEqual([...asked].sort(), [s.dir, work].sort());
  });

  // Fails if --undo takes out an entry the person put there, or does not say where it is; or if
  // settings behind a link are replaced, or a directory that is not there is made.
  it("the person's own entry kept, and said; a link and no directory left alone", async (t) => {
    const s = await serve(t);
    writeFileSync(s.file, JSON.stringify({ permissions: { allow: [RULE] } }));
    const kept = await run([...ALLOW, "--undo", "--yes"], s.env);
    assert.equal(kept.code, EXIT.ok);
    assert.match(
      kept.stdout,
      /settings\.json: .*batolin did not put it there: take it out yourself/,
    );
    assert.deepEqual(allowIn(s.file), [RULE]);
    const linked = join(s.home, "linked");
    mkdirSync(linked);
    writeFileSync(join(s.home, "real.json"), "{}");
    symlinkSync(join(s.home, "real.json"), join(linked, "settings.json"));
    const none = join(s.home, "none");
    const r = await run([...ALLOW, linked, none, "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.error);
    assert.deepEqual(results(r.stdout), ["skipped", "skipped"]);
    assert.equal(readFileSync(join(s.home, "real.json"), "utf8"), "{}");
    assert.equal(existsSync(none), false);
  });

  // Fails if a session allows itself batolin's commands, or may not take it back; if anything is
  // written without a yes; or if a record that cannot be read lets it be added or taken out.
  it("a session only takes it back; asked in a terminal; a broken record: nothing", async (t) => {
    const s = await serve(t);
    const session = { ...s.env, CLAUDE_CODE_SESSION_ID: "x" };
    const refused = await run([...ALLOW, "--yes"], session);
    assert.match(refused.stderr, /not_allowed: .*does not widen its own permissions/);
    assert.equal((await run(ALLOW, s.env)).code, EXIT.usage, "no terminal, no --yes");
    const no = await run(ALLOW, s.env, { tty: true, text: "n\n" });
    assert.match(no.stderr, /message other sessions and set them to work before you see it/);
    assert.equal(existsSync(s.file), false);
    await run(ALLOW, s.env, { tty: true, text: "\n" });
    assert.deepEqual(allowIn(s.file), [RULE]);
    assert.equal((await run([...ALLOW, "--undo"], session)).code, EXIT.usage);
    writeFileSync(join(s.sb.home, "allowed.json"), "{broken", { mode: 0o600 });
    const broken = await run([...ALLOW, "--undo", "--yes"], s.env);
    assert.equal(broken.code, EXIT.error);
    assert.match(broken.stderr, /allowed\.json cannot be read/);
    assert.deepEqual(allowIn(s.file), [RULE]);
    const record = JSON.stringify({ version: 1, dirs: [s.dir] });
    writeFileSync(join(s.sb.home, "allowed.json"), record, { mode: 0o600 });
    const back = await run([...ALLOW, "--undo", "--yes", "--json"], session);
    assert.equal(back.code, EXIT.ok, back.stderr + back.stdout);
    assert.deepEqual(results(back.stdout), ["taken_back"], back.stderr);
    assert.equal(allowIn(s.file), undefined);
  });

  // Fails if the entry is written although it could not be recorded (--undo would then leave it as
  // the person's); or if a record stays of one that was not written: the same entry, added by the
  // person later, would be taken out as batolin's.
  it("recorded first; no entry without its record, no record without its entry", async (t) => {
    const s = await serve(t);
    t.after(() => {
      delete writeDirForTests.beforeWrite;
    });
    writeDirForTests.beforeWrite = () => writeFileSync(s.file, '{"model": "opus"}');
    const changed = await run([...ALLOW, "--yes", "--json"], s.env);
    assert.deepEqual([changed.code, results(changed.stdout)], [EXIT.error, ["failed"]]);
    assert.deepEqual(file(s.sb.home, "allowed.json")?.["dirs"], []);
    assert.equal(allowIn(s.file), undefined);
    delete writeDirForTests.beforeWrite;
    // Not to be written: its temporary file cannot be made in the data directory.
    chmodSync(s.sb.home, 0o500);
    const unrecorded = await run([...ALLOW, "--yes", "--json"], s.env);
    chmodSync(s.sb.home, 0o700);
    assert.deepEqual([unrecorded.code, results(unrecorded.stdout)], [EXIT.error, ["failed"]]);
    assert.match(unrecorded.stdout, /could not be written first/);
    assert.equal(allowIn(s.file), undefined);
  });
});
