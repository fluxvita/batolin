// `pnpm smoke:install`: the two packages as npm installs them (decision record 0017, after
// saveslot's): packed from the build (`pnpm build` first), their contents checked, installed
// globally with `npm install --global --offline` into a prefix of their own, and the installed
// `batolin` taken through the getting started steps, with an empty HOME and a data directory of
// its own. Nothing is published, no registry is reached, and nothing outside the temporary
// directory is read or written: not ~/.batolin, not ~/.claude, not the global npm prefix, cache
// or configuration.
//
// Run it in CI or in a terminal outside any Claude Code session: inside one, `hook install`
// refuses (it sees a Claude Code process among its ancestors, specification 4.2), whatever the
// environment says, and the run fails there.
//
// Usage: pnpm build && node scripts/smoke-install.ts [--keep]
// `--keep` leaves the temporary directory for a look afterwards.

import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED } from "./release-check.ts";

/** What each tarball must hold besides its build. */
const REQUIRED = ["package/package.json", "package/README.md", "package/LICENSE", "package/NOTICE"];

/** What is wrong with a tarball's file list (`tar -tzf`): sources, tests, maps, missing files. */
export function contentProblems(name: string, files: readonly string[]): string[] {
  const problems: string[] = [];
  for (const f of files) {
    if (f.endsWith(".ts") && !f.endsWith(".d.ts")) problems.push(`${name}: ships a source ${f}`);
    else if (f.endsWith(".map")) problems.push(`${name}: ships a source map ${f}`);
    else if (!f.startsWith("package/dist/") && !REQUIRED.includes(f)) {
      problems.push(`${name}: ships ${f}, outside dist`);
    }
  }
  for (const r of REQUIRED) if (!files.includes(r)) problems.push(`${name}: lacks ${r}`);
  if (!files.some((f) => f.startsWith("package/dist/"))) problems.push(`${name}: no dist`);
  return problems;
}

class SmokeFailure extends Error {}

function check(ok: unknown, what: string, r?: SpawnSyncReturns<string>): void {
  if (ok) return;
  const out = r === undefined ? "" : `\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}`;
  throw new SmokeFailure(`${what}${out}`);
}

function run(root: string): void {
  const keep = process.argv.includes("--keep");
  for (const dir of Object.keys(PUBLISHED)) {
    if (!existsSync(join(root, dir, "dist"))) {
      throw new SmokeFailure(`${dir}/dist is missing: run pnpm build first`);
    }
  }
  // Short: the data directory's socket path must stay under 104 bytes on macOS.
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "bl-smoke-")));
  const home = join(tmp, "home");
  const prefix = join(tmp, "prefix");
  const data = join(tmp, "b");
  const claude = join(tmp, "claude");
  for (const d of [home, prefix, claude, join(tmp, "packs"), join(tmp, "cache")]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(join(tmp, "npmrc"), "");
  writeFileSync(join(tmp, "npmrc-global"), "");
  // pnpm, by its path: run with the environment below, which has no PATH entry of this process.
  const found = spawnSync("sh", ["-c", "command -v pnpm"], { encoding: "utf8" });
  const pnpm = found.status === 0 ? found.stdout.trim() : "";
  if (pnpm === "") throw new SmokeFailure("pnpm is not on PATH");
  const node = dirname(realpathSync(process.execPath));
  // Built from nothing: no variable of this process (CLAUDE_CONFIG_DIR, BATOLIN_*, npm's) leaks in.
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    PATH: `${join(prefix, "bin")}:${node}:${dirname(pnpm)}:/usr/bin:/bin`,
    BATOLIN_HOME: data,
    // Neither ~/.npmrc nor the Node.js installation's etc/npmrc is read.
    npm_config_userconfig: join(tmp, "npmrc"),
    npm_config_globalconfig: join(tmp, "npmrc-global"),
    npm_config_cache: join(tmp, "cache"),
    npm_config_update_notifier: "false",
    LANG: "C",
  };
  const sh = (cmd: string, args: string[], opts: { cwd?: string; input?: string } = {}) =>
    spawnSync(cmd, args, {
      cwd: opts.cwd ?? tmp,
      env,
      encoding: "utf8",
      input: opts.input ?? "",
      timeout: 120_000,
    });
  const batolin = (args: string[], extra: NodeJS.ProcessEnv = {}, input = "") =>
    spawnSync(join(prefix, "bin", "batolin"), args, {
      cwd: tmp,
      env: { ...env, ...extra },
      encoding: "utf8",
      input,
      timeout: 60_000,
    });
  let localPid: number | null = null;
  let leftover = "";
  try {
    // 1. Packed as npm will get them, and their contents.
    const tarballs: string[] = [];
    for (const [dir, name] of Object.entries(PUBLISHED)) {
      const r = spawnSync(pnpm, ["pack", "--pack-destination", join(tmp, "packs")], {
        cwd: join(root, dir),
        env,
        encoding: "utf8",
      });
      check(r.status === 0, `pnpm pack ${name}`, r);
      const version = (
        JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as { version: string }
      ).version;
      const expected = `${name.slice(1).replace("/", "-")}-${version}.tgz`;
      const file = readdirSync(join(tmp, "packs")).find((f) => f === expected);
      check(file !== undefined, `no tarball for ${name}`);
      const list = sh("tar", ["-tzf", join(tmp, "packs", file as string)]);
      check(list.status === 0, `tar -tzf ${file}`, list);
      const problems = contentProblems(name, list.stdout.trim().split("\n"));
      check(problems.length === 0, problems.join("\n"));
      tarballs.push(file as string);
      process.stdout.write(`packed ${file}\n`);
    }
    // 2. Installed from those files only (--offline: no registry), into a prefix of its own.
    const install = sh("npm", [
      "install",
      "--global",
      "--offline",
      "--no-audit",
      "--no-fund",
      "--prefix",
      prefix,
      ...tarballs.map((f) => join(tmp, "packs", f)),
    ]);
    check(install.status === 0, "npm install --global --offline", install);
    process.stdout.write(`installed into ${prefix}\n`);
    // `btl`, the short name (4.13): installed too, the same file as `batolin`, and what it
    // writes still says batolin.
    const bin = join(prefix, "bin");
    check(
      existsSync(join(bin, "btl")) &&
        realpathSync(join(bin, "btl")) === realpathSync(join(bin, "batolin")),
      "btl is installed and runs the same file as batolin",
    );
    const short = spawnSync(join(bin, "btl"), ["help"], { cwd: tmp, env, encoding: "utf8" });
    check(
      short.status === 0 && /usage: batolin/.test(short.stdout + short.stderr),
      "btl help (its usage says batolin)",
      short,
    );
    // 3. The getting started steps, with the installed command.
    const help = batolin(["help"]);
    check(
      help.status === 0 && /usage: batolin/.test(help.stdout + help.stderr),
      "batolin help",
      help,
    );
    const guide = batolin(["guide"]);
    check(guide.status === 0 && /batolin/.test(guide.stdout), "batolin guide", guide);
    const credentials: Record<string, string> = {};
    for (const seat of ["alice", "bob"]) {
      const r = batolin(["seat", "register", seat, "--json"]);
      check(r.status === 0, `seat register ${seat}`, r);
      credentials[seat] = (JSON.parse(r.stdout) as { credential: string }).credential;
    }
    const status = batolin(["local", "status", "--json"]);
    check(status.status === 0, "local status", status);
    localPid = (JSON.parse(status.stdout) as { pid: number }).pid;
    const sent = batolin(
      ["send", "bob", "-"],
      { BATOLIN_CREDENTIAL: credentials["alice"] as string },
      "hello from the smoke test\n",
    );
    check(sent.status === 0, "send bob (as alice)", sent);
    const queue = batolin(["queue", "bob", "--json"]);
    check(queue.status === 0 && queue.stdout.includes('"seat"'), "queue bob", queue);
    const queued = JSON.stringify(JSON.parse(queue.stdout));
    check(/alice/.test(queued), "bob's queue holds alice's message", queue);
    const seats = batolin(["status"]);
    check(
      seats.status === 0 && /alice/.test(seats.stdout) && /bob/.test(seats.stdout),
      "status",
      seats,
    );
    const doctor = batolin(["doctor"]);
    check(doctor.status === 0, "doctor (warnings only: no Claude Code here)", doctor);
    const print = batolin(["hook", "print", "--json"]);
    check(print.status === 0, "hook print", print);
    const command = (
      JSON.parse(print.stdout) as { hooks: { Stop: { hooks: { command: string }[] }[] } }
    ).hooks.Stop[0]?.hooks[0]?.command;
    // The hooks run the data directory's fixed entry, which the local process (started above)
    // pointed at the installed package: running it is running the installed batolin.
    check(
      command === `'${data}/bin/batolin' hook claude-code Stop`,
      `hook print names the data directory's entry: ${command}`,
    );
    const entry = spawnSync(join(data, "bin", "batolin"), ["--version"], {
      cwd: tmp,
      env,
      encoding: "utf8",
    });
    check(
      entry.status === 0 && /^batolin \S+\n$/.test(entry.stdout),
      "the data directory's entry runs the installed batolin (--version)",
      entry,
    );
    check(
      readFileSync(join(data, "bin", "batolin"), "utf8").includes(realpathSync(prefix)),
      "the entry points into the installed package",
    );
    const hookInstall = batolin(["hook", "install", "--config-dir", claude, "--yes"]);
    check(
      hookInstall.status === 0,
      "hook install into a temporary configuration directory",
      hookInstall,
    );
    check(existsSync(join(claude, "settings.json")), "hook install wrote its settings file");
    process.stdout.write(
      "btl, help, guide, seat register, send, queue, status, doctor, hook print, hook install: ok\n",
    );
  } finally {
    // 4. The local process stops; one left (a command run in a session is not an operator, so
    // local stop is refused there) is ended by its pid, once its command line is seen to be ours.
    const stop = batolin(["local", "stop"]);
    if (stop.status !== 0 && localPid !== null) {
      const ps = spawnSync("ps", ["-o", "command=", "-p", String(localPid)], { encoding: "utf8" });
      if (ps.stdout.includes(prefix)) {
        process.kill(localPid, "SIGTERM");
        process.stdout.write(`local stop refused (${stop.stderr.trim()}); ended ${localPid}\n`);
      }
    }
    // Given a few seconds to go: SIGTERM, or local stop, lets it finish what it is doing.
    let left = spawnSync("pgrep", ["-f", tmp], { encoding: "utf8" });
    for (let i = 0; i < 50 && left.stdout.trim() !== ""; i++) {
      spawnSync("sleep", ["0.1"]);
      left = spawnSync("pgrep", ["-f", tmp], { encoding: "utf8" });
    }
    leftover = left.stdout.trim();
    // Still there: ended (they are this run's: their command line names its directory), and the
    // run fails all the same.
    for (const pid of leftover.split(/\s+/).filter((p) => /^\d+$/.test(p))) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {
        // Gone meanwhile.
      }
    }
    if (keep) process.stdout.write(`kept ${tmp}\n`);
    else rmSync(tmp, { recursive: true, force: true });
    // When a step failed, its failure is the one reported; the leftovers are said too.
    if (leftover !== "") {
      process.stderr.write(`processes left from ${tmp} (ended): ${leftover}\n`);
    }
  }
  if (leftover !== "") throw new SmokeFailure(`processes left from ${tmp} (ended): ${leftover}`);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    run(fileURLToPath(new URL("..", import.meta.url)));
    process.stdout.write("smoke:install passed\n");
  } catch (e) {
    process.stderr.write(`smoke:install failed: ${(e as Error).message}\n`);
    process.exitCode = 1;
  }
}
