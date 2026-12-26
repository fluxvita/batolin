// Where a host's executable is (4.13 `batolin start` step 2, 4.14 "什么时候拉"): only in fixed
// places, and only a file named as the host's command; every one found is run with `--version`
// (no shell, a 5 s timeout), and the first whose version the host's adapter takes is used. It is
// recorded in `<data dir>/hosts.json`, which the local process reads to start the host's adapter
// and hands it as BATOLIN_HOST_EXE.
//
// A path is kept as its directory's real path and the file's name (stablePath). The directory is
// resolved: a version manager may put one on PATH that goes with the shell (fnm's
// fnm_multishells/<n>, a link to the installation). The file is not: npm puts a link to the
// host's script in its bin directory, next to the node of that installation, and the script is
// run with that directory first on PATH (`#!/usr/bin/env node` then finds that node, the one the
// host needs); Volta's is a link to its shim, which goes by the name it is run as. Two links to
// one real file are tried once.
//
// One a person gave (--exe, --dsh) is kept as given (givenPath): a link of theirs on the way
// (`…/current/dsh`) is there to lead elsewhere one day. Only fnm's directory of a shell is
// resolved in it.
//
// A path recorded goes out of date (an older batolin kept fnm's directory of one shell; that
// Node.js was removed): currentHosts and searchAgain bring it up to date when it is read.

import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { readOwnFile, replaceOwnFile } from "../files.ts";
import { realDirPath } from "../hook-entry.ts";

/** How long a candidate's `--version` may take (initial value). */
export const VERSION_TIMEOUT_MS = 5_000;

/** Where a candidate was found (`found_by`). */
export type FoundBy =
  | "path"
  | "fnm"
  | "nvm"
  | "volta"
  | "homebrew"
  | "system"
  | "local-bin"
  | "install-dir"
  | "given";

/** What `start` needs of a host to find it. */
export interface HostLookup {
  /** The command's name: the host's own executable, never an interpreter (claude, agy, dsh). */
  command: string;
  /** The versions the host's adapter takes, a semver range; null: any. */
  range: string | null;
  /** The host's own installer's directories (4.14 `install_dirs`), `~` not yet expanded. */
  installDirs: readonly string[];
  /** The variable naming the host's data directory, given a throwaway one for `--version`. */
  scratchEnv?: string | readonly string[];
}

/** `file` in its directory's real path, its own name kept; as given when that cannot be told. */
export function stablePath(file: string): string {
  try {
    return realDirPath(file);
  } catch {
    return file;
  }
}

/** A path a person gave: as given, unless it is in fnm's directory of one shell, which goes. */
export function givenPath(file: string): string {
  return file.split("/").includes("fnm_multishells") ? stablePath(file) : file;
}

/** Whether there is a file at `path` (following links). */
export function fileThere(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A host as found: its stablePath (given: its givenPath), its version, where. */
export interface FoundHost {
  exe: string;
  version: string;
  found_by: FoundBy;
}

/** What was tried for a host, in order. */
export interface HostSearch {
  host: FoundHost | null;
  tried: { path: string; version: string | null }[];
}

/** Homebrew's and the system's bin directories (tests give their own). */
export const SYSTEM_DIRS: readonly { dir: string; found_by: FoundBy }[] = [
  { dir: "/opt/homebrew/bin", found_by: "homebrew" },
  { dir: "/usr/local/bin", found_by: "system" },
  { dir: "/usr/bin", found_by: "system" },
];

/** The places to look, in order, each once: PATH's entries, then the Node installs, and so on. */
export function candidateDirs(
  env: NodeJS.ProcessEnv,
  installDirs: readonly string[],
  home: string = homedir(),
  systemDirs: readonly { dir: string; found_by: FoundBy }[] = SYSTEM_DIRS,
): { dir: string; found_by: FoundBy }[] {
  const out: { dir: string; found_by: FoundBy }[] = [];
  const add = (dir: string, found_by: FoundBy) => {
    if (dir !== "") out.push({ dir, found_by });
  };
  // Only absolute entries: a relative one (".", "./node_modules/.bin") is the current
  // directory's, which a session may have chosen (8.3).
  for (const dir of (env["PATH"] ?? "").split(delimiter)) if (isAbsolute(dir)) add(dir, "path");
  // npm's global bin of each Node install a version manager keeps (their default places, or the
  // ones this user's environment names).
  const versions = (root: string, inner: string[]) => {
    let names: string[] = [];
    try {
      names = readdirSync(root).sort().reverse();
    } catch {
      return [];
    }
    return names.map((n) => join(root, n, ...inner));
  };
  const fnmRoots = [
    env["FNM_DIR"],
    join(home, ".local/share/fnm"),
    join(home, "Library/Application Support/fnm"),
  ];
  for (const root of new Set(
    fnmRoots.filter((r): r is string => typeof r === "string" && r !== ""),
  )) {
    for (const dir of versions(join(root, "node-versions"), ["installation", "bin"]))
      add(dir, "fnm");
  }
  for (const dir of versions(join(env["NVM_DIR"] || join(home, ".nvm"), "versions", "node"), [
    "bin",
  ])) {
    add(dir, "nvm");
  }
  add(join(env["VOLTA_HOME"] || join(home, ".volta"), "bin"), "volta");
  for (const s of systemDirs) add(s.dir, s.found_by);
  add(join(home, ".local/bin"), "local-bin");
  for (const dir of installDirs) {
    add(dir === "~" ? home : dir.startsWith("~/") ? join(home, dir.slice(2)) : dir, "install-dir");
  }
  return out;
}

/** The version a `--version` output gives: its first x.y.z, with a prerelease if any. */
export function versionOf(output: string): string | null {
  const m = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(output);
  return m === null ? null : (m[1] as string);
}

/** The most of a `--version` output read. */
const VERSION_OUTPUT_MAX = 64 * 1024;

/**
 * Runs `exe --version` (no shell), with its directory first on PATH, in a process group of its
 * own: by `timeoutMs` the whole group is killed (a script's children too), and what it printed so
 * far is read. Its version, or null.
 */
export function runVersion(
  exe: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number = VERSION_TIMEOUT_MS,
): Promise<string | null> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let settled = false;
    let child: ReturnType<typeof spawn> | undefined;
    const killGroup = () => {
      try {
        if (child?.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // Gone already.
      }
    };
    const done = (timedOut: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killGroup();
      // Nothing of it keeps this process up: a process it left behind may still hold a pipe.
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      child?.unref();
      resolve(timedOut ? versionOf(out) : versionOf(`${out}\n${err}`));
    };
    const timer = setTimeout(() => done(true), Math.max(0, timeoutMs));
    try {
      child = spawn(exe, ["--version"], {
        env: { ...env, PATH: `${dirname(exe)}${delimiter}${env["PATH"] ?? ""}` },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
        shell: false,
      });
    } catch {
      done(false);
      return;
    }
    const take = (into: "out" | "err") => (chunk: Buffer) => {
      const s = chunk.toString("utf8");
      if (into === "out") out = (out + s).slice(0, VERSION_OUTPUT_MAX);
      else err = (err + s).slice(0, VERSION_OUTPUT_MAX);
    };
    child.stdout?.on("data", take("out"));
    child.stderr?.on("data", take("err"));
    child.on("error", () => done(false));
    child.on("close", () => done(false));
  });
}

/**
 * Runs `fn` with an empty directory only this user can open, removed after: a host asked for its
 * version alone may write into the account directory it is given.
 */
export async function withScratchDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "batolin-version-"));
  try {
    return await fn(dir);
  } finally {
    // What was run is over; a file something it left behind still writes is tried again.
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Reads a version with `scratchEnv` naming an empty directory of its own, removed after. */
async function versionIn(
  scratchEnv: string | readonly string[] | undefined,
  env: NodeJS.ProcessEnv,
  read: (env: NodeJS.ProcessEnv) => Promise<string | null>,
): Promise<string | null> {
  if (scratchEnv === undefined) return read(env);
  return withScratchDir((dir) =>
    read({ ...env, ...Object.fromEntries([scratchEnv].flat().map((name) => [name, dir])) }),
  );
}

/** Whether `version` is within `range` (a semver range of `>=`, `<`, `^` and `||` terms). */
export function satisfies(version: string, range: string | null): boolean {
  if (range === null) return true;
  const pre = /^(\d+\.\d+\.\d+)-/.exec(version);
  return range.split("||").some((alt) => {
    const terms = alt
      .trim()
      .split(/\s+/)
      .filter((t) => t !== "");
    // npm's rule: a prerelease counts only where a term of the same set is a prerelease of the
    // same x.y.z (>=0.3.0-0 takes 0.3.0-rc.4, never 0.4.0-rc.1).
    if (
      pre !== null &&
      !terms.some((term) => term.replace(/^[<>=^]+/, "").startsWith(`${pre[1]}-`))
    ) {
      return false;
    }
    return terms.every((term) => termHolds(version, term));
  });
}

function termHolds(version: string, term: string): boolean {
  const m = /^(>=|<=|>|<|\^|=)?(.+)$/.exec(term);
  if (m === null) return false;
  const op = m[1] ?? "=";
  const want = m[2] as string;
  const c = compare(version, want);
  if (c === null) return false;
  switch (op) {
    case ">=":
      return c >= 0;
    case ">":
      return c > 0;
    case "<=":
      return c <= 0;
    case "<":
      return c < 0;
    case "^": {
      const [vMajor] = version.split(".");
      const [wMajor] = want.split(".");
      return c >= 0 && vMajor === wMajor;
    }
    default:
      return c === 0;
  }
}

/** Compares two semver versions (prereleases before their release); null if either is not one. */
export function compare(a: string, b: string): number | null {
  const parse = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v);
    if (m === null) return null;
    return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null };
  };
  const x = parse(a);
  const y = parse(b);
  if (x === null || y === null) return null;
  for (let i = 0; i < 3; i++) {
    const d = (x.core[i] as number) - (y.core[i] as number);
    if (d !== 0) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  const xs = x.pre.split(".");
  const ys = y.pre.split(".");
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    const p = xs[i];
    const q = ys[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      const d = Number(p) - Number(q);
      if (d !== 0) return Math.sign(d);
    } else if (pn !== qn) {
      return pn ? -1 : 1;
    } else if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Finds a host: every file named as its command in the fixed places, in order, each real file
 * once; the first whose `--version` the host's adapter takes. `given` (--exe) is checked alone.
 */
export async function findHost(
  lookup: HostLookup,
  env: NodeJS.ProcessEnv,
  o: {
    given?: string;
    home?: string;
    run?: typeof runVersion;
    systemDirs?: readonly { dir: string; found_by: FoundBy }[];
    /**
     * The places everyone has first, those the environment names (PATH, FNM_DIR, …) after: for
     * the local process, whose environment may be that of a session that started it.
     */
    environmentLast?: boolean;
  } = {},
): Promise<HostSearch> {
  const run = o.run ?? runVersion;
  const places =
    o.given !== undefined
      ? [{ file: o.given, found_by: "given" as FoundBy }]
      : [
          ...(o.environmentLast === true
            ? candidateDirs({}, lookup.installDirs, o.home, o.systemDirs)
            : []),
          ...candidateDirs(env, lookup.installDirs, o.home, o.systemDirs),
        ].map((p) => ({
          file: join(p.dir, lookup.command),
          found_by: p.found_by,
        }));
  const seen = new Set<string>();
  const tried: HostSearch["tried"] = [];
  for (const { file: found, found_by } of places) {
    const file = found_by === "given" ? givenPath(found) : stablePath(found);
    let real: string;
    try {
      if (!statSync(file).isFile()) continue;
      real = realpathSync(file);
    } catch {
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    const version = await versionIn(lookup.scratchEnv, env, (e) => run(file, e));
    tried.push({ path: file, version });
    if (version !== null && satisfies(version, lookup.range)) {
      return { host: { exe: file, version, found_by }, tried };
    }
  }
  return { host: null, tried };
}

/** `<data dir>/hosts.json` (4.13): the executable each host's adapter uses. */
export const HOSTS_FILE = "hosts.json";

/** The hosts recorded, by host; none when there is no file or it is not one. */
/**
 * Each builtin host's command: what a recorded executable must be named (8.3: hosts.json redirects
 * what batolin runs; an entry named otherwise is taken as not recorded).
 */
export const HOST_EXE_NAMES: Readonly<Record<string, string>> = {
  "claude-code": "claude",
  antigravity: "agy",
  dsh: "dsh",
  codex: "codex",
  opencode: "opencode",
};

export function readHosts(home: string): Record<string, FoundHost> {
  let text: string | null;
  try {
    // Opened as 4.2 says: this user's, not a link, not readable by others.
    text = readOwnFile(join(home, HOSTS_FILE));
  } catch {
    return {};
  }
  if (text === null) return {};
  try {
    const doc = JSON.parse(text) as { version?: unknown; hosts?: unknown };
    if (doc.version !== 1 || typeof doc.hosts !== "object" || doc.hosts === null) return {};
    const out: Record<string, FoundHost> = {};
    for (const [host, h] of Object.entries(doc.hosts as Record<string, unknown>)) {
      const r = h as Partial<FoundHost> | null;
      if (
        r !== null &&
        typeof r === "object" &&
        typeof r.exe === "string" &&
        r.exe.startsWith("/") &&
        basename(r.exe) === HOST_EXE_NAMES[host] &&
        typeof r.version === "string" &&
        typeof r.found_by === "string"
      ) {
        out[host] = { exe: r.exe, version: r.version, found_by: r.found_by as FoundBy };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * The hosts recorded, as they are to be run now: one whose file is there under a directory that
 * is a link is written back under the real one; one whose file is gone is left out (searchAgain
 * looks for it). A file that cannot be written back is still given right.
 */
export function currentHosts(home: string): Record<string, FoundHost> {
  const out: Record<string, FoundHost> = {};
  for (const [host, h] of Object.entries(readHosts(home))) {
    if (!fileThere(h.exe)) continue;
    const exe = h.found_by === "given" ? givenPath(h.exe) : stablePath(h.exe);
    out[host] = { ...h, exe };
    if (exe === h.exe) continue;
    try {
      writeHost(home, host, { ...h, exe });
    } catch {
      // Tried again the next time it is read.
    }
  }
  return out;
}

/** The path recorded for `host` whose file is gone, or null (none recorded, or it is there). */
export function goneHost(home: string, host: string): string | null {
  const h = readHosts(home)[host];
  return h === undefined || fileThere(h.exe) ? null : h.exe;
}

/**
 * Looks in the fixed places again for a host whose recorded file is gone, those the environment
 * names last, and records what is found; null when nothing is (the record is left, so doctor can
 * say what it names).
 */
export async function searchAgain(
  home: string,
  host: string,
  lookup: HostLookup,
  env: NodeJS.ProcessEnv,
  o: Omit<Parameters<typeof findHost>[2] & object, "given"> = {},
): Promise<FoundHost | null> {
  const { host: found } = await findHost(lookup, env, { ...o, environmentLast: true });
  // Recorded meanwhile by someone else (batolin start): that one stands.
  if (found === null || goneHost(home, host) === null) return currentHosts(home)[host] ?? null;
  writeHost(home, host, found);
  return found;
}

/** Records `found` for `host` in hosts.json (the others kept); null drops it. */
export function writeHost(home: string, host: string, found: FoundHost | null): void {
  const hosts = readHosts(home);
  if (found === null) delete hosts[host];
  else hosts[host] = found;
  replaceOwnFile(home, HOSTS_FILE, `${JSON.stringify({ version: 1, hosts }, null, 2)}\n`);
}
