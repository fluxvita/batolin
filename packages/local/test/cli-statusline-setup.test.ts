// `batolin statusline install` and `uninstall` (4.13; decision 0033), through main in-process
// against a local process run in-process. Every test uses a temporary HOME and configuration
// directory: nothing here reads or writes the real ~/.claude.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { entryStatusLineCommand } from "../src/adapters/claude-code/statusline-settings.ts";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { CLI_ENTRY } from "../src/hook-entry.ts";
import { localParts } from "../src/local/process.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

async function run(argv: string[], env: NodeJS.ProcessEnv, input?: { tty: boolean; text: string }) {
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
    s.end(input.text);
    stdin = s;
  }
  const io = { env, stdin, stdout, stderr, inHostSession: async () => false };
  const code = await main(argv, io, COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

/** A local process, and a temporary HOME with `~/.claude` in it. */
async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-slhome-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    hookEntry: { node: process.execPath, main: CLI_ENTRY },
  }));
  await local.start(identity(sb.home));
  const dir = join(home, ".claude");
  mkdirSync(dir);
  const env: NodeJS.ProcessEnv = { BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin" };
  const file = join(dir, "settings.json");
  const record = () =>
    JSON.parse(readFileSync(join(sb.home, "statusline.json"), "utf8")) as {
      version: number;
      accounts: { config_dir: string; status_line: unknown }[];
    };
  return { sb, local, home, dir, file, env, record, ours: entryStatusLineCommand(sb.home) };
}

const items = (stdout: string) =>
  JSON.parse(stdout) as { result?: unknown; backup?: unknown; message?: unknown }[];
const backups = (dir: string) =>
  readdirSync(dir).filter((n) => n.startsWith("settings.json.batolin-backup-"));
const settingsOf = (file: string) => JSON.parse(readFileSync(file, "utf8"));

describe("batolin statusline install and uninstall", () => {
  // Fails if install does not put batolin's status line in (its padding kept), drops anything
  // else of the file, keeps no copy, or does not record the person's own by the account's real
  // path; if installing again writes or backs up anything; or if uninstall does not put the
  // person's own back exactly and forget the record.
  it("install records the person's own and replaces it; uninstall puts it back", async (t) => {
    const s = await serve(t);
    const mine = { type: "command", command: "~/bin/my-statusline.sh", padding: 2 };
    const before = `${JSON.stringify({ model: "opus", statusLine: mine, permissions: { allow: [] } }, null, 4)}\n`;
    writeFileSync(s.file, before);
    const r = await run(["statusline", "install", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const [result] = items(r.stdout);
    assert.equal(result?.result, "replaced");
    assert.equal(readFileSync(result?.backup as string, "utf8"), before);
    const after = settingsOf(s.file);
    assert.deepEqual(Object.keys(after), ["model", "statusLine", "permissions"]);
    assert.deepEqual(after.statusLine, { type: "command", command: s.ours, padding: 2 });
    assert.deepEqual(s.record(), {
      version: 1,
      accounts: [{ config_dir: s.dir, status_line: mine }],
    });
    const written = readFileSync(s.file, "utf8");
    const again = await run(["statusline", "install", "--yes", "--json"], s.env);
    assert.equal(again.code, EXIT.ok);
    assert.equal(items(again.stdout)[0]?.result, "unchanged");
    assert.equal(readFileSync(s.file, "utf8"), written);
    assert.equal(backups(s.dir).length, 1, "no second copy");
    const off = await run(["statusline", "uninstall", "--yes", "--json"], s.env);
    assert.equal(off.code, EXIT.ok, off.stderr);
    assert.equal(items(off.stdout)[0]?.result, "removed");
    assert.deepEqual(settingsOf(s.file).statusLine, mine);
    assert.deepEqual(s.record().accounts, []);
  });

  // Fails if a person with no status line gets anything else than batolin's added, and on
  // uninstall anything else than none again.
  it("no status line before: added; uninstall leaves none", async (t) => {
    const s = await serve(t);
    writeFileSync(s.file, `${JSON.stringify({ model: "opus" })}\n`);
    const r = await run(["statusline", "install", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.deepEqual(settingsOf(s.file).statusLine, { type: "command", command: s.ours });
    assert.deepEqual(s.record().accounts, [{ config_dir: s.dir, status_line: null }]);
    const off = await run(["statusline", "uninstall", "--yes", "--json"], s.env);
    assert.equal(off.code, EXIT.ok, off.stderr);
    assert.deepEqual(settingsOf(s.file), { model: "opus" });
  });

  // Fails if uninstall overwrites a status line the person set since (no longer batolin's), or
  // install replaces another batolin's (another data directory) instead of leaving it, with exit 1.
  it("changed since: left alone; another batolin's: not replaced", async (t) => {
    const s = await serve(t);
    writeFileSync(s.file, `${JSON.stringify({ statusLine: { type: "command", command: "a" } })}\n`);
    assert.equal((await run(["statusline", "install", "--yes"], s.env)).code, EXIT.ok);
    const theirs = { type: "command", command: "b-newer.sh" };
    writeFileSync(s.file, `${JSON.stringify({ statusLine: theirs })}\n`);
    const off = await run(["statusline", "uninstall", "--yes", "--json"], s.env);
    assert.equal(off.code, EXIT.ok, off.stderr);
    const [result] = items(off.stdout);
    assert.equal(result?.result, "unchanged");
    assert.match(result?.message as string, /not this batolin's/);
    assert.deepEqual(settingsOf(s.file).statusLine, theirs);
    const other = { type: "command", command: "'/elsewhere/.batolin/bin/batolin' statusline run" };
    writeFileSync(s.file, `${JSON.stringify({ statusLine: other })}\n`);
    const r = await run(["statusline", "install", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.error);
    assert.equal(items(r.stdout)[0]?.result, "skipped");
    assert.deepEqual(settingsOf(s.file).statusLine, other);
  });

  // Fails if, once batolin's is in the settings, `statusline run` does not show the person's own
  // (the one recorded), or runs itself.
  it("installed: statusline run shows the person's own", async (t) => {
    const s = await serve(t);
    writeFileSync(
      s.file,
      `${JSON.stringify({ statusLine: { type: "command", command: "printf 'mine'" } })}\n`,
    );
    assert.equal((await run(["statusline", "install", "--yes"], s.env)).code, EXIT.ok);
    // A process of its own, as the host runs it: its time limit counts from its own start.
    const shown = await new Promise<string>((resolve) => {
      const child = spawn(process.execPath, [CLI_ENTRY, "statusline", "run"], {
        env: s.env,
        stdio: ["pipe", "pipe", "ignore"],
      });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (c: string) => {
        out += c;
      });
      child.on("close", () => resolve(out));
      child.stdin.end("{}");
    });
    assert.equal(shown, "mine");
  });

  // Fails if a session can install without --yes, or its change is not recorded first (the
  // record file and the settings), by the connection's caller.
  it("a session: with --yes only; recorded first", async (t) => {
    const s = await serve(t);
    const reg = await run(["seat", "register", "dev", "--json"], s.env);
    const credential = JSON.parse(reg.stdout).credential as string;
    const env = { ...s.env, BATOLIN_CREDENTIAL: credential };
    const asked = await run(["statusline", "install"], env, { tty: true, text: "y\n" });
    assert.equal(asked.code, EXIT.usage, asked.stderr);
    assert.equal(existsSync(s.file), false);
    const r = await run(["statusline", "install", "--yes"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const records = s.local.store?.events().filter((e) => e.type === "setup") ?? [];
    assert.deepEqual(
      records.map((e) => [e.caller, e.command, e.files, e.outcome]),
      [
        [
          { seat: "dev", line: "default" },
          "statusline install",
          [join(s.sb.home, "statusline.json")],
          "intended",
        ],
        [{ seat: "dev", line: "default" }, "statusline install", [s.file], "intended"],
      ],
    );
  });

  // Fails if it writes without --yes where no terminal can be asked, or a no writes anything.
  it("without --yes: usage outside a terminal; a no writes nothing", async (t) => {
    const s = await serve(t);
    const r = await run(["statusline", "install"], s.env);
    assert.equal(r.code, EXIT.usage);
    assert.match(r.stderr, /needs --yes when not run in a terminal/);
    const no = await run(["statusline", "install"], s.env, { tty: true, text: "n\n" });
    assert.equal(no.code, EXIT.ok, no.stderr);
    assert.equal(existsSync(s.file), false);
    assert.equal(existsSync(join(s.sb.home, "statusline.json")), false);
  });
});

/** `statusline run` as its own process, as the host runs it. */
function runLine(env: NodeJS.ProcessEnv, input = "{}") {
  return new Promise<{ out: string }>((resolve) => {
    const child = spawn(process.execPath, [CLI_ENTRY, "statusline", "run"], {
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (c: string) => {
      out += c;
    });
    child.on("close", () => resolve({ out }));
    child.stdin.end(input);
  });
}

/**
 * What the status line shows, asked again while it shows nothing: it gives up after 2 s from its
 * start, by design, which on a busy computer is not enough. One that never finds what it is to
 * show shows nothing each time.
 */
async function shown(env: NodeJS.ProcessEnv): Promise<string> {
  let out = "";
  for (let i = 0; i < 6 && out === ""; i++) out = (await runLine(env)).out;
  return out;
}

describe("batolin statusline: what is batolin's, and the record", () => {
  // Fails if a session can point install at a directory that is no account (M1): a session
  // must not write settings where it likes.
  it("a session: a directory that is no account is refused", async (t) => {
    const s = await serve(t);
    const reg = await run(["seat", "register", "dev", "--json"], s.env);
    const env = { ...s.env, BATOLIN_CREDENTIAL: JSON.parse(reg.stdout).credential as string };
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "bl-notaccount-")));
    t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
    const r = await run(["statusline", "install", "--yes", "--config-dir", elsewhere], env);
    assert.notEqual(r.code, EXIT.ok);
    assert.match(r.stderr, /does not look like a Claude Code account directory/);
    assert.equal(existsSync(join(elsewhere, "settings.json")), false);
  });

  // Fails if this batolin's status line, wrapped by hand, is recorded as the person's own (run
  // would run itself), or another program's `statusline run` is taken for a batolin's.
  it("this batolin's, wrapped: replaced, never recorded; another program's: the person's", async (t) => {
    const s = await serve(t);
    const wrapped = { type: "command", command: `${s.ours} 2>/dev/null` };
    writeFileSync(s.file, `${JSON.stringify({ statusLine: wrapped })}\n`);
    const r = await run(["statusline", "install", "--yes", "--json"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.deepEqual(settingsOf(s.file).statusLine, { type: "command", command: s.ours });
    assert.equal(existsSync(join(s.sb.home, "statusline.json")), false, "nothing recorded");
    const mytool = { type: "command", command: "mytool statusline run" };
    writeFileSync(s.file, `${JSON.stringify({ statusLine: mytool })}\n`);
    assert.equal((await run(["statusline", "install", "--yes"], s.env)).code, EXIT.ok);
    assert.deepEqual(s.record().accounts, [{ config_dir: s.dir, status_line: mytool }]);
  });

  // Fails if a record that holds a batolin status line (written by hand, or by an older batolin)
  // is run (M3): it would run itself.
  it("a batolin status line in the record is never run", async (t) => {
    const s = await serve(t);
    // Left behind by the command as soon as it is run, whatever becomes of its output.
    const ran = join(s.home, "ran");
    writeFileSync(
      s.file,
      `${JSON.stringify({ statusLine: { type: "command", command: s.ours } })}\n`,
    );
    writeFileSync(
      join(s.sb.home, "statusline.json"),
      `${JSON.stringify({
        version: 1,
        accounts: [
          {
            config_dir: s.dir,
            status_line: { type: "command", command: `: > "${ran}"; ${s.ours} | cat; printf LOOP` },
          },
        ],
      })}\n`,
      { mode: 0o600 },
    );
    const r = await runLine(s.env);
    assert.equal(r.out, "");
    assert.equal(existsSync(ran), false, "not run");
  });

  // Fails if the record is not found when CLAUDE_CONFIG_DIR names the account through a link or
  // in another case (M6): the person's own status line would be gone.
  it("the account through a link, or in another case: its record found", async (t) => {
    const s = await serve(t);
    writeFileSync(
      s.file,
      `${JSON.stringify({ statusLine: { type: "command", command: "printf mine" } })}\n`,
    );
    assert.equal((await run(["statusline", "install", "--yes"], s.env)).code, EXIT.ok);
    const link = join(s.home, "claude-link");
    symlinkSync(s.dir, link);
    assert.equal(await shown({ ...s.env, CLAUDE_CONFIG_DIR: link }), "mine");
    const upper = s.dir.replace(/\.claude$/, ".CLAUDE");
    if (existsSync(upper)) {
      // A file system that ignores case (macOS by default).
      assert.equal(await shown({ ...s.env, CLAUDE_CONFIG_DIR: upper }), "mine");
      // Installed through another case: recorded as the file system spells it, found again.
      assert.equal((await run(["statusline", "uninstall", "--yes"], s.env)).code, EXIT.ok);
      const r = await run(["statusline", "install", "--yes", "--config-dir", upper], s.env);
      assert.equal(r.code, EXIT.ok, r.stderr);
      assert.deepEqual(
        s.record().accounts.map((a) => a.config_dir),
        [s.dir],
      );
    }
  });

  // Fails if a record that cannot be read is taken for none: install would write over the other
  // accounts' status lines, uninstall would find nothing to put back.
  it("a record that cannot be read: install and uninstall refuse, nothing written", async (t) => {
    const s = await serve(t);
    const mine = { type: "command", command: "~/sl.sh" };
    writeFileSync(s.file, `${JSON.stringify({ statusLine: mine })}\n`);
    writeFileSync(join(s.sb.home, "statusline.json"), "{ broken", { mode: 0o600 });
    const before = readFileSync(s.file, "utf8");
    const r = await run(["statusline", "install", "--yes"], s.env);
    assert.equal(r.code, EXIT.usage);
    assert.match(r.stderr, /statusline\.json cannot be read/);
    assert.equal(readFileSync(s.file, "utf8"), before);
    assert.equal(readFileSync(join(s.sb.home, "statusline.json"), "utf8"), "{ broken");
    const off = await run(["statusline", "uninstall", "--yes"], s.env);
    assert.equal(off.code, EXIT.usage);
    assert.equal(readFileSync(s.file, "utf8"), before);
  });
});
