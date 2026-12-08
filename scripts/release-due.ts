// `node scripts/release-due.ts`: whether the release workflow publishes this commit (RELEASING.md,
// decision record 0017). Prints the reason; writes `publish=true` to $GITHUB_OUTPUT when it does;
// exits 1 when the commit must not be published from here at all (a branch that is not a release
// branch, a version older than one released, a retry by hand whose check did not pass).
//
// Reads RELEASE_BRANCH (the branch of the commit) and CHECK_PASSED ("true" once `check` passed on
// the commit), and asks npm (`npm view`) what is published.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED } from "./release-check.ts";

export const RELEASE_BRANCH = /^release\/0\.(0|[1-9][0-9]*)$/;

export interface Npm {
  /** Whether `name@version` is on npm. */
  has(name: string, version: string): boolean;
  /** Every version of `name` on npm (none when it is not there). */
  versions(name: string): string[];
}

export type Due =
  | { kind: "publish"; version: string; missing: string[] }
  | { kind: "skip"; reason: string }
  | { kind: "refuse"; reason: string };

/** `a` compared with `b`, as x.y.z with an optional `-pre.n` (a prerelease is lower). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = "", pre] = v.split("-", 2);
    return { nums: core.split(".").map(Number), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d;
  }
  if (x.pre === undefined) return y.pre === undefined ? 0 : 1;
  if (y.pre === undefined) return -1;
  return x.pre.localeCompare(y.pre, "en", { numeric: true });
}

export function due(o: {
  version: string;
  preMode: boolean;
  branch: string;
  checkPassed: boolean;
  npm: Npm;
}): Due {
  if (!RELEASE_BRANCH.test(o.branch)) {
    return { kind: "refuse", reason: `${o.branch} is not a release branch (release/0.<minor>)` };
  }
  // The branch's line: release/0.2 releases 0.2.x, nothing else.
  const minor = o.branch.slice("release/".length);
  if (!o.version.startsWith(`${minor}.`) && o.version !== "0.0.0") {
    return { kind: "refuse", reason: `${o.version} is not of ${minor}.x, the line of ${o.branch}` };
  }
  if (!o.checkPassed) {
    return { kind: "refuse", reason: "check has not passed on this commit" };
  }
  if (o.preMode)
    return {
      kind: "skip",
      reason: "Changesets pre mode: prereleases are published by a maintainer",
    };
  if (o.version === "0.0.0")
    return { kind: "skip", reason: "version 0.0.0: no version commit yet" };
  const names = Object.values(PUBLISHED);
  const missing = names.filter((n) => !o.npm.has(n, o.version));
  if (missing.length === 0) return { kind: "skip", reason: `${o.version} is on npm already` };
  // Only the newest release line publishes: latest, next and the latest Release never go back.
  // A prerelease of a newer version counts (its line is newer: next is on it); one of this very
  // version (0.3.0-rc.0 before 0.3.0) does not.
  const core = (v: string) => v.split("-", 1)[0] as string;
  const newer = o.npm
    .versions("@fluxvita/batolin")
    .filter((v) => compareVersions(core(v), o.version) > 0);
  if (newer.length > 0) {
    return {
      kind: "refuse",
      reason: `${newer.sort(compareVersions).at(-1)} is on npm, newer than ${o.version}: only the newest release branch publishes`,
    };
  }
  return { kind: "publish", version: o.version, missing };
}

/** A run of `npm view … --json`: its exit status and standard output. */
export type NpmView = (args: string[]) => { status: number | null; stdout: string };

/**
 * npm, asked with `npm view … --json` (no credentials needed). Only E404 (no such package, no such
 * version) means "not there"; any other failure (the registry unreachable, ECONNREFUSED, a timeout)
 * throws, so the run fails rather than taking an outage for "nothing published" (fail closed).
 */
export function npmFrom(view: NpmView): Npm {
  const ask = (args: string[]): unknown | null => {
    const r = view([...args, "--json"]);
    let out: unknown;
    try {
      out = r.stdout.trim() === "" ? null : JSON.parse(r.stdout);
    } catch {
      throw new Error(`npm ${args.join(" ")}: unreadable output (exit ${r.status})`);
    }
    const error = (out as { error?: { code?: unknown; summary?: unknown } } | null)?.error;
    if (error !== undefined) {
      if (error.code === "E404") return null;
      throw new Error(`npm ${args.join(" ")}: ${String(error.code)}: ${String(error.summary)}`);
    }
    if (r.status !== 0) throw new Error(`npm ${args.join(" ")}: exit ${r.status}`);
    return out;
  };
  return {
    has: (name, version) => ask(["view", `${name}@${version}`, "version"]) === version,
    versions: (name) => {
      const v = ask(["view", name, "versions"]);
      if (v === null) return [];
      if (typeof v === "string") return [v];
      if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v as string[];
      throw new Error(`npm view ${name} versions: not a list of versions`);
    },
  };
}

const realNpm = npmFrom((args) => {
  const r = spawnSync("npm", args, { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout ?? "" };
});

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const version = (
    JSON.parse(readFileSync(join(root, "packages/local/package.json"), "utf8")) as {
      version: string;
    }
  ).version;
  let d: Due;
  try {
    d = due({
      version,
      preMode: existsSync(join(root, ".changeset/pre.json")),
      branch: process.env["RELEASE_BRANCH"] ?? "",
      checkPassed: process.env["CHECK_PASSED"] === "true",
      npm: realNpm,
    });
  } catch (e) {
    // npm could not be asked: fail rather than guess.
    process.stderr.write(`Refused: ${(e as Error).message}\n`);
    process.exit(1);
  }
  if (d.kind === "publish") {
    process.stdout.write(`Publishing ${d.version}: not on npm yet: ${d.missing.join(", ")}\n`);
    const out = process.env["GITHUB_OUTPUT"];
    if (out !== undefined) appendFileSync(out, "publish=true\n");
  } else {
    process.stdout.write(
      `${d.kind === "refuse" ? "Refused" : "Nothing to publish"}: ${d.reason}\n`,
    );
    if (d.kind === "refuse") process.exitCode = 1;
  }
}
