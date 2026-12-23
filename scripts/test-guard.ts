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
// A guardrail of the tests, not a boundary. HOME is the tests' own (packages/local/test/helpers.ts),
// which covers most of what is not held here:
//
// - programs that are not node, SQLite's own files, and a node one started with this taken out of
//   its environment by another program (`sh -c 'unset NODE_OPTIONS; …'`) or a worker given an
//   execArgv of its own;
// - a host's program started by another program (`sh -c claude`);
// - a copy of a directory (`cp`) into one with a link to another of the tests' own, in which there is
//   a link that leads out: only the links in the first are looked at;
// - a write by a detached child once the test file has ended: refused, but the file has passed;
// - reading /proc/<pid>/environ synchronously, which the tests do to find what they left running
//   (helpers.ts), and nothing of batolin's own does.
//
// Not loaded, it holds nothing: packages/local/test/helpers.ts throws then. A test file without
// those helpers has it only from the way it is run (`pnpm test`, or the same --import).

import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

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
  readlinkSync: fs.readlinkSync,
  readdirSync: fs.readdirSync,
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

/**
 * Where `path` leads, taken word by word as the system does: a link is followed where it stands,
 * so `link/../x` is beside what the link leads to, and one to nothing yet leads there all the
 * same (a write makes it). With `entry` the last word is not followed: what is removed, renamed or
 * made is that entry, not what it leads to.
 */
function real(path: string, entry = false): string {
  const words = (p: string) => p.split(sep).filter((w) => w !== "" && w !== ".");
  const from = path.startsWith(sep) ? "" : `${process.cwd()}${sep}`;
  const rest = words(`${from}${path}`);
  const slash = path.endsWith(sep);
  let at: string = sep;
  for (let links = 0; rest.length > 0; ) {
    const word = rest.shift() as string;
    if (word === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, word);
    let to: string | null = null;
    if (rest.length > 0 || !entry || slash) {
      try {
        to = own.readlinkSync(next);
      } catch {
        // No link, or nothing there.
      }
    }
    if (to === null) {
      at = next;
      continue;
    }
    if (++links > 40) throw new Error(`too many links: ${path}`);
    if (to.startsWith(sep)) at = sep;
    rest.unshift(...words(to));
  }
  return at;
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

/** Another checkout under this one's `.worktrees/` is not this one. */
const others = join(checkout, ".worktrees");

const theirs = (at: string) =>
  (standIn !== null && within(at, standIn)) ||
  within(at, others) ||
  !ALLOWED.some((d) => within(at, d));

function textOf(path: unknown): string | null {
  if (typeof path === "string") return path;
  if (path instanceof URL) return path.protocol === "file:" ? fileURLToPath(path) : null;
  return path instanceof Uint8Array ? Buffer.from(path).toString() : null;
}

/** Throws when a write to `path` (to the entry itself, with `entry`) is not the tests' to make. */
function check(what: string, path: unknown, entry = false): void {
  const text = textOf(path);
  if (text === null) return;
  const at = real(text, entry);
  if (theirs(at)) refuse(what, at);
}

function refuse(what: string, at: string): never {
  own.appendFileSync(log, `${process.pid} ${what} ${at}\n`);
  throw Object.assign(new Error(`a test wrote outside its temporary directory: ${what} ${at}`), {
    code: "ETESTGUARD",
  });
}

/** A copy into a directory goes through the links there: none may lead out. */
function checkTree(what: string, path: unknown): void {
  const text = textOf(path);
  if (text === null) return;
  const look = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = own.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // Not a directory, or not there.
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) check(what, join(dir, e.name));
      else if (e.isDirectory()) look(join(dir, e.name));
    }
  };
  look(real(text));
}

const node = real(process.execPath);

const { O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND } = fs.constants;
const writes = (flags: unknown) =>
  typeof flags === "number"
    ? (flags & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND)) !== 0
    : typeof flags === "string" && /[wa+]/.test(flags);

/** Which arguments of each are written to, where they lead. */
const WRITING: Record<string, readonly number[]> = {
  appendFile: [0],
  chmod: [0],
  chown: [0],
  copyFile: [1],
  cp: [1],
  truncate: [0],
  utimes: [0],
  writeFile: [0],
};
/** The same of those that make, remove, rename or change the entry itself. */
const ENTRIES: Record<string, readonly number[]> = {
  lchown: [0],
  // Its source too: writing to the new name writes to it.
  link: [0, 1],
  lutimes: [0],
  mkdir: [0],
  mkdtemp: [0],
  rename: [0, 1],
  rm: [0],
  rmdir: [0],
  symlink: [1],
  unlink: [0],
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
  on[name] = Object.defineProperties(guarded, Object.getOwnPropertyDescriptors(plain)) as Fn;
}

const sync = fs as unknown as Fns;
const promises = fs.promises as unknown as Fns;
for (const [name, args] of [...Object.entries(WRITING), ...Object.entries(ENTRIES)]) {
  const before = (a: unknown[]) => {
    for (const i of args) {
      // The Node.js that runs this, under another name: only ever run, to pass for a host.
      if (
        name === "link" &&
        i === 0 &&
        textOf(a[0]) !== null &&
        real(textOf(a[0]) as string) === node
      )
        continue;
      check(name, a[i], Object.hasOwn(ENTRIES, name));
    }
    if (name === "cp") checkTree(name, a[1]);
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
    // Where it is, and what it is a link to.
    if (!theirs(real(at, true)) && !theirs(real(at))) return;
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

/** The environment a child is given: the one it would have, and what loads and tells the guard. */
function guardedEnv(given: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Its own LOG and ROOT, when it names them (undefined: a run of its own), are kept.
  return {
    [LOG]: log,
    [ROOT]: String(root),
    [TMP]: process.env[TMP],
    [STAND_IN]: process.env[STAND_IN],
    ...given,
    NODE_OPTIONS: withOption(given["NODE_OPTIONS"]),
  };
}

const children = childProcess as unknown as Fns;
for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
  const plain = children[name] as Fn;
  const guarded = function (this: unknown, ...a: unknown[]): unknown {
    // (file, args?, options?, callback?), or (command, options?, callback?).
    const none = a[1] === undefined || a[1] === null;
    const i = Array.isArray(a[1]) || (none && typeof a[2] === "object") ? 2 : 1;
    const given = (typeof a[i] === "object" ? a[i] : null) as { env?: NodeJS.ProcessEnv } | null;
    const env = given?.env ?? process.env;
    const options = { ...given, env: guardedEnv(env) };
    if (typeof a[i] === "function") a.splice(i, 0, options);
    else a[i] = options;
    hostProgram(a[0], env["PATH"]);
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
  const all = Object.getOwnPropertyDescriptors(plain) as PropertyDescriptorMap;
  // util.promisify's own of the plain one would go past this one.
  if (Object.hasOwn(plain, promisify.custom)) {
    all[promisify.custom as unknown as string] = {
      value: (...a: unknown[]) => {
        let child: unknown;
        const done = new Promise((resolve, reject) => {
          child = guarded(...a, (error: Error | null, stdout: unknown, stderr: unknown) => {
            if (error === null) resolve({ stdout, stderr });
            else reject(Object.assign(error, { stdout, stderr }));
          });
        });
        return Object.assign(done, { child });
      },
    };
  }
  children[name] = Object.defineProperties(guarded, all) as Fn;
}
syncBuiltinESMExports();
// Seen by packages/local/test/helpers.ts.
(globalThis as Record<symbol, unknown>)[Symbol.for("batolin.test-guard")] = true;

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
