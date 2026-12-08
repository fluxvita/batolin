// The `batolin` command installed from a checkout (decision record 0015): a small sh script in a
// bin directory on PATH that runs the checkout's command line from source, with the Node.js that
// installed it. `pnpm cli:install` writes it, `pnpm cli:uninstall` removes it. Nothing else is
// touched: no shell configuration, no global package directory.
//
// `btl`, its short name (4.13), is the same script under that name beside it. It is optional: a
// `btl` this script did not write (another program's command of that name) is left as it is and
// said, and `batolin` is installed all the same.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The line that marks a file as this script's: only such a file is replaced or removed. */
export const MARKER = "# batolin-shim: installed from a checkout by scripts/cli-install.ts";

/** The oldest Node.js line batolin runs on (package.json engines, decision record 0002). */
export const MIN_NODE_MAJOR = 24;

/** Exit status of the shim when the Node.js or the checkout it was written for is gone. */
export const SHIM_GONE = 127;

/** The checkout this script is in, and the command line's entry point in it. */
export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const CLI_MAIN = join(REPO, "packages", "local", "src", "cli", "main.ts");

/** The default bin directory: ~/.local/bin. */
export function defaultBinDir(): string {
  return join(homedir(), ".local", "bin");
}

/** `value` as one sh word. */
export function shQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The shim: runs `main` with `node`, the arguments passed on as they are. When either is gone
 * (that Node.js version removed, the checkout moved), it says so and how to fix it.
 */
export function renderShim(node: string, main: string, repo: string): string {
  const again = `run 'pnpm cli:install' in ${repo} again`;
  return [
    "#!/bin/sh",
    MARKER,
    "# Remove it with `pnpm cli:uninstall` in the checkout; installing again replaces it.",
    `node=${shQuote(node)}`,
    `main=${shQuote(main)}`,
    'if [ ! -x "$node" ]; then',
    `  echo "batolin: the Node.js this command was installed with is gone ($node); "${shQuote(again)} >&2`,
    `  exit ${SHIM_GONE}`,
    "fi",
    'if [ ! -f "$main" ]; then',
    `  echo "batolin: the checkout this command was installed from is gone ($main); "${shQuote("install it again from the checkout")} >&2`,
    `  exit ${SHIM_GONE}`,
    "fi",
    // The shim's own path, for a hook to name the command a session should use (4.13 as of
    // !268): exec leaves no trace of it otherwise. Made absolute when called by a relative path.
    'case "$0" in /*) BATOLIN_ENTRY="$0" ;; *) BATOLIN_ENTRY="$(pwd)/$0" ;; esac',
    "export BATOLIN_ENTRY",
    'exec "$node" "$main" "$@"',
    "",
  ].join("\n");
}

/** Why this Node.js cannot be installed with, or null. */
export function nodeTooOld(version: string): string | null {
  const major = Number(version.split(".")[0]);
  return Number.isInteger(major) && major >= MIN_NODE_MAJOR
    ? null
    : `batolin needs Node.js ${MIN_NODE_MAJOR} or later; this is ${version}`;
}

/** What is at the shim's path: nothing, this script's shim, or something else. */
export function existing(path: string): "none" | "ours" | "other" {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(path);
  } catch {
    return "none";
  }
  if (!st.isFile()) return "other";
  try {
    return readFileSync(path, "utf8").split("\n").includes(MARKER) ? "ours" : "other";
  } catch {
    return "other";
  }
}

const sameDir = (a: string, b: string) => {
  if (resolve(a) === resolve(b)) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

/** The command's name, and its short name (4.13): the same shim under each. */
export const NAME = "batolin";
export const SHORT = "btl";

/** The first `name` on `path` (a PATH value) that can be run, or null. */
export function onPath(path: string, name = NAME): string | null {
  for (const dir of path.split(delimiter)) {
    if (dir === "" || !isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Not there.
    }
  }
  return null;
}

export interface InstallOptions {
  binDir: string;
  /** The Node.js the shim runs (its real path). */
  node: string;
  nodeVersion: string;
  main: string;
  repo: string;
  /** PATH as the person's shell has it, for the hints. */
  path: string;
}

export interface Outcome {
  ok: boolean;
  /** Lines for the person, in order. */
  lines: string[];
}

/** Writes `content` at `target`: beside it and renamed over it, so a shell never runs half. */
function writeShim(target: string, content: string): void {
  const temp = join(dirname(target), `.${basename(target)}.${process.pid}.tmp`);
  rmSync(temp, { force: true });
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o755);
  try {
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }
  chmodSync(temp, 0o755);
  renameSync(temp, target);
}

/**
 * Writes the shim into `binDir` (made if missing) as `batolin` and as `btl`, replacing earlier
 * ones of this script's and nothing else; then runs it once (`batolin help`) to see it works. A
 * `batolin` not of this script's stops it; a `btl` not of this script's is only skipped.
 */
export function install(o: InstallOptions): Outcome {
  const old = nodeTooOld(o.nodeVersion);
  if (old !== null) return { ok: false, lines: [old] };
  if (!existsSync(o.main)) return { ok: false, lines: [`no command line at ${o.main}`] };
  const binDir = resolve(o.binDir);
  const target = join(binDir, NAME);
  const there = existing(target);
  if (there === "other") {
    return {
      ok: false,
      lines: [
        `${target} exists and was not written by this script; it is left as it is.`,
        "Remove it yourself, or install elsewhere with --bin-dir <directory>.",
      ],
    };
  }
  mkdirSync(binDir, { recursive: true, mode: 0o755 });
  const shim = renderShim(o.node, o.main, o.repo);
  writeShim(target, shim);
  const lines = [`${there === "ours" ? "replaced" : "installed"} ${target}`, `  runs ${o.main}`];
  lines.push(`  with Node.js ${o.nodeVersion} at ${o.node}`);
  const short = join(binDir, SHORT);
  const shortThere = existing(short);
  if (shortThere === "other") {
    lines.push(
      `${short} exists and was not written by this script; it is left as it is, so ${SHORT}, ` +
        `the short name, is not installed (${NAME} is).`,
    );
  } else {
    writeShim(short, shim);
    lines.push(`${shortThere === "ours" ? "replaced" : "installed"} ${short}, the short name`);
  }
  const run = spawnSync(target, ["help"], { encoding: "utf8", timeout: 30_000 });
  if (run.status !== 0) {
    lines.push(`but \`${target} help\` failed (${run.status ?? run.signal}):`);
    lines.push(...`${run.stderr ?? ""}${run.stdout ?? ""}`.trim().split("\n"));
    return { ok: false, lines };
  }
  const dirs = o.path.split(delimiter).filter((d) => d !== "");
  if (!dirs.some((d) => sameDir(d, binDir))) {
    lines.push(
      `${binDir} is not on your PATH. Add this line to your shell's configuration`,
      "(~/.zshrc for zsh), then open a new terminal:",
      `  export PATH=${shQuote(binDir)}:"$PATH"`,
    );
  } else {
    const first = onPath(o.path);
    if (first !== null && !sameDir(dirname(first), binDir)) {
      lines.push(`Another batolin comes first on your PATH: ${first}. That one runs, not this.`);
    }
    const firstShort = onPath(o.path, SHORT);
    if (shortThere !== "other" && firstShort !== null && !sameDir(dirname(firstShort), binDir)) {
      lines.push(
        `Another ${SHORT} comes first on your PATH: ${firstShort}. That one runs as ${SHORT}, ` +
          `not this; ${NAME} is not affected.`,
      );
    }
  }
  lines.push(
    "After upgrading the checkout (git pull, pnpm install), run `batolin local stop`: the local",
    "process keeps running the code it started with until it is stopped.",
  );
  return { ok: true, lines };
}

/**
 * Removes the shims from `binDir` (`batolin`, and `btl`), each only if this script wrote it. A
 * `batolin` not of this script's fails it; a `btl` not of this script's is left and said.
 */
export function uninstall(binDirArg: string): Outcome {
  const binDir = resolve(binDirArg);
  const target = join(binDir, NAME);
  const short = join(binDir, SHORT);
  const there = existing(target);
  const shortThere = existing(short);
  const lines: string[] = [];
  if (shortThere === "ours") {
    rmSync(short);
    lines.push(`removed ${short}`);
  } else if (shortThere === "other") {
    lines.push(`${short} was not written by this script; it is left as it is.`);
  }
  if (there === "other") {
    lines.push(`${target} was not written by this script; it is left as it is.`);
    return { ok: false, lines };
  }
  if (there === "none") {
    lines.push(`nothing to remove: no ${target}`);
    return { ok: true, lines };
  }
  rmSync(target);
  lines.push(
    `removed ${target}`,
    "A local process already running is not stopped (`batolin local stop` does that, before",
    "uninstalling); the data directory (~/.batolin) is left as it is.",
  );
  return { ok: true, lines };
}
