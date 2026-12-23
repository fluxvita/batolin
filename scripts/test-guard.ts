// Loaded into every test process (by test-stdout.ts) and every process those start (NODE_OPTIONS,
// put into the environment of each child): nothing of the person's own is written, and no account
// of theirs found.
//
// - A write outside the temporary directory throws, whoever makes it: tests once put batolin's
//   hooks into a real Claude Code account, found through a process running there. Excepted are this
//   checkout and what package managers keep. It fails the test file too when the error is caught on
//   the way, or was in a child: each is noted in a file, looked at when the test process ends.
// - The environment of a process that no test started cannot be read. It is how an account in use
//   is found (its CLAUDE_CONFIG_DIR, say).
// - A host's program installed on this computer (claude, dsh, agy, codex) does not start: it is no
//   node process of ours, and would write where it likes. A stand-in in the tests' own directories
//   does.
//
// A guardrail of the tests, not a boundary: programs that are not node, and SQLite, write as they
// like. HOME is the tests' own (packages/local/test/helpers.ts), which covers most of those.

import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The file in which writes refused are noted; set by the first process, for all below it. */
const LOG = "BL_TEST_GUARD_LOG";
/** The first process: what it and those below it started may be read. */
const ROOT = "BL_TEST_GUARD_ROOT";
/** The temporary directory of the first process: a child may be given another environment. */
const TMP = "BL_TEST_GUARD_TMP";
/** A temporary directory that counts as one of the person's, for the guard's own tests. */
const STAND_IN = "BL_TEST_GUARD_HOME";

const own = {
  appendFileSync: fs.appendFileSync,
  execFileSync: childProcess.execFileSync,
  readFileSync: fs.readFileSync,
  realpathSync: fs.realpathSync,
  rmSync: fs.rmSync,
};

const first = process.env[LOG] === undefined;
if (first) {
  process.env[LOG] = join(os.tmpdir(), `bl-guard-${process.pid}-${Date.now()}.log`);
  process.env[ROOT] = String(process.pid);
  process.env[TMP] = os.tmpdir();
}
const log = process.env[LOG] as string;
const root = Number(process.env[ROOT]);

/** The real path of `path`, or of the nearest directory above it that is there. */
function real(path: string): string {
  let at = resolve(path);
  let rest = "";
  for (;;) {
    try {
      return join(own.realpathSync(at), rest);
    } catch {
      const up = dirname(at);
      if (up === at) return join(at, rest);
      rest = join(basename(at), rest);
      at = up;
    }
  }
}

const within = (path: string, dir: string) => path === dir || path.startsWith(`${dir}${sep}`);
const standIn = process.env[STAND_IN] ? real(process.env[STAND_IN]) : null;
// Not HOME, which the tests set: that of the person's account on this computer.
const home = real(os.userInfo().homedir);
const checkout = real(fileURLToPath(new URL("..", import.meta.url)));
const ALLOWED = [
  checkout,
  real(process.env[TMP] ?? os.tmpdir()),
  real("/tmp"),
  "/dev",
  ...[".npm", ".cache", "Library/Caches", "Library/pnpm", ".local/share/pnpm"].map((d) =>
    join(home, d),
  ),
];

function refused(path: unknown): string | null {
  const text =
    typeof path === "string"
      ? path
      : path instanceof URL && path.protocol === "file:"
        ? fileURLToPath(path)
        : Buffer.isBuffer(path)
          ? path.toString()
          : null;
  if (text === null) return null;
  // Of the entry itself, not of what a link there leads to; and of that too, as it is written to.
  for (const at of new Set([
    join(real(dirname(resolve(text))), basename(resolve(text))),
    real(text),
  ])) {
    if (standIn !== null && within(at, standIn)) return at;
    if (!ALLOWED.some((d) => within(at, d))) return at;
  }
  return null;
}

function check(what: string, path: unknown): void {
  const at = refused(path);
  if (at === null) return;
  const text = `${what} ${at}`;
  own.appendFileSync(log, `${process.pid} ${text}\n`);
  throw Object.assign(new Error(`a test wrote outside its temporary directory: ${text}`), {
    code: "ETESTGUARD",
  });
}

const { O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND } = fs.constants;
const writes = (flags: unknown) =>
  typeof flags === "number"
    ? (flags & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND)) !== 0
    : typeof flags === "string" && /[wa+]/.test(flags);

/** Which arguments of each are written to (removed, made, changed). */
const WRITING: Record<string, readonly number[]> = {
  appendFile: [0],
  chmod: [0],
  chown: [0],
  copyFile: [1],
  cp: [1],
  lchown: [0],
  link: [1],
  lutimes: [0],
  mkdir: [0],
  mkdtemp: [0],
  rename: [0, 1],
  rm: [0],
  rmdir: [0],
  symlink: [1],
  truncate: [0],
  unlink: [0],
  utimes: [0],
  writeFile: [0],
};

type Fn = (this: unknown, ...a: unknown[]) => unknown;
type Fns = Record<string, Fn>;

function guard(on: Fns, name: string, before: (a: unknown[]) => void, rejects: boolean): void {
  const plain = on[name];
  if (typeof plain !== "function") return;
  const guarded = function (this: unknown, ...a: unknown[]): unknown {
    try {
      before(a);
    } catch (error) {
      if (rejects) return Promise.reject(error);
      throw error;
    }
    return plain.apply(this, a);
  };
  // What hangs on it (realpath.native, util.promisify's own) stays.
  on[name] = Object.defineProperties(guarded, Object.getOwnPropertyDescriptors(plain)) as Fn;
}

const sync = fs as unknown as Fns;
const promises = fs.promises as unknown as Fns;
for (const [name, args] of Object.entries(WRITING)) {
  const before = (a: unknown[]) => {
    for (const i of args) check(name, a[i]);
  };
  guard(sync, name, before, false);
  guard(sync, `${name}Sync`, before, false);
  guard(promises, name, before, true);
}
const opening = (a: unknown[]) => {
  if (writes(a[1])) check("open", a[0]);
};
guard(sync, "open", opening, false);
guard(sync, "openSync", opening, false);
guard(promises, "open", opening, true);
guard(sync, "createWriteStream", (a) => check("createWriteStream", a[0]), false);

// ---- Other processes' environments ----

/** Whether a test started the process: the first one is above it. */
function ours(pid: number): boolean {
  for (let p = pid, n = 0; p > 1 && n < 64; n++) {
    if (p === root) return true;
    try {
      const out = own.execFileSync("/bin/ps", ["-o", "ppid=", "-p", String(p)], {
        encoding: "utf8",
      });
      p = Number(String(out).trim());
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Whether this `ps` prints the environment of a process that may not be read: as batolin asks for
 * it (`eww`). The tests' own way (`-E`, helpers.ts) looks for batolin's processes they left.
 */
function foreignEnv(file: unknown, args: unknown): boolean {
  if (typeof file !== "string" || basename(file) !== "ps" || !Array.isArray(args)) return false;
  if (!args.some((a) => typeof a === "string" && /^-?[a-z]*e[a-z]*w/.test(a))) return false;
  const at = args.indexOf("-p");
  return at < 0 || !ours(Number(args[at + 1]));
}

const environ = (a: unknown[]) => {
  const m = typeof a[0] === "string" ? /^\/proc\/(\d+)\/environ$/.exec(a[0]) : null;
  if (m !== null && !ours(Number(m[1]))) {
    throw Object.assign(new Error("the environment of a process no test started"), {
      code: "EACCES",
    });
  }
};
guard(sync, "readFile", environ, false);
guard(sync, "readFileSync", environ, false);
guard(promises, "readFile", environ, true);

// ---- The hosts' own programs ----

const HOSTS = new Set(["claude", "dsh", "dsh-tui", "agy", "codex", "language_server"]);

/** Throws for a host's program that is this computer's: found, and in no directory of the tests. */
function hostProgram(file: unknown, path: string | undefined): void {
  if (typeof file !== "string" || !HOSTS.has(basename(file))) return;
  const dirs = file.includes("/") ? [""] : (path ?? "").split(":").map((d) => `${d}/`);
  for (const dir of dirs) {
    const at = resolve(`${dir}${file}`);
    if (!fs.existsSync(at)) continue;
    const dirOf = real(dirname(at));
    const theirs = standIn !== null && within(dirOf, standIn);
    if (!theirs && ALLOWED.some((d) => within(dirOf, d))) return;
    own.appendFileSync(log, `${process.pid} start ${at}\n`);
    throw Object.assign(new Error(`a test started a host's real program: ${at}`), {
      code: "ETESTGUARD",
    });
  }
}

// ---- Children: guarded too ----

const OPTION = `--import=${import.meta.url}`;
const withOption = (given: string | undefined) =>
  given?.includes(OPTION) ? given : given ? `${given} ${OPTION}` : OPTION;
process.env["NODE_OPTIONS"] = withOption(process.env["NODE_OPTIONS"]);

const children = childProcess as unknown as Fns;
for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
  const plain = children[name] as Fn;
  const guarded = function (this: unknown, ...a: unknown[]): unknown {
    const i = a.findIndex(
      (x, n) => n > 0 && typeof x === "object" && x !== null && !Array.isArray(x),
    );
    const options = a[i] as { env?: NodeJS.ProcessEnv } | undefined;
    if (options?.env !== undefined) {
      // Its own LOG and ROOT, when it names them (undefined: a run of its own), are kept.
      const env = {
        [LOG]: log,
        [ROOT]: String(root),
        [TMP]: process.env[TMP],
        [STAND_IN]: process.env[STAND_IN],
        ...options.env,
        NODE_OPTIONS: withOption(options.env["NODE_OPTIONS"]),
      };
      a[i] = { ...options, env };
    }
    hostProgram(a[0], options?.env === undefined ? process.env["PATH"] : options.env["PATH"]);
    if (foreignEnv(a[0], a[1])) {
      if (process.env["BL_TEST_GUARD_SAY"]) {
        const by = new Error().stack?.split("\n").slice(2, 10).join("\n");
        own.appendFileSync(
          process.env["BL_TEST_GUARD_SAY"],
          `${process.argv[1]} -> ${a[1]}\n${by}\n`,
        );
      }
      a[0] = "/usr/bin/false";
    }
    return plain.apply(this, a);
  };
  children[name] = Object.defineProperties(guarded, Object.getOwnPropertyDescriptors(plain)) as Fn;
}
syncBuiltinESMExports();

process.on("exit", () => {
  if (!first) return;
  let noted = "";
  try {
    noted = String(own.readFileSync(log, "utf8"));
    own.rmSync(log);
  } catch {
    // None: nothing was refused.
  }
  if (noted === "") return;
  process.stderr.write(
    `test-guard: refused (writes outside the temporary directory, hosts' programs):\n${noted}`,
  );
  process.exitCode = 1;
});
