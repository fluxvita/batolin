// The release set, checked without publishing anything (decision record 0017, as saveslot's
// `releaseProblems`): the published packages and what each says about itself, so that a release
// does not find out on npm. Its test runs in `pnpm check`; `node scripts/release-check.ts` prints
// the problems (exit 1) or nothing (exit 0).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What is published, by package directory; every other package is private. */
export const PUBLISHED: Readonly<Record<string, string>> = {
  "packages/local": "@fluxvita/batolin",
  "packages/protocol": "@fluxvita/batolin-protocol",
};
export const REPOSITORY = "git+https://github.com/fluxvita/batolin.git";
export const HOMEPAGE = "https://github.com/fluxvita/batolin#readme";
export const BUGS = "https://github.com/fluxvita/batolin/issues";
/** What a published package ships: its build (no source maps: `sourceMap` is off in the build's
 * tsconfig) and the notice (npm adds the README and LICENSE itself). */
export const FILES = ["dist", "NOTICE"];
/** The `batolin` command, and `btl`, its short name: the same entry (4.13). */
export const BIN = { batolin: "dist/cli/main.js", btl: "dist/cli/main.js" };
/** Scripts npm or pnpm run on install, pack or publish: none in a published package. */
export const LIFECYCLE = [
  "preinstall",
  "install",
  "postinstall",
  "prepare",
  "preprepare",
  "postprepare",
  "prepack",
  "postpack",
  "prepublish",
  "prepublishOnly",
  "publish",
  "postpublish",
];
export const NODE_RANGE = ">=24";
/** protocol's exports as published: the source's module names, mapped to the build. */
export const PROTOCOL_EXPORTS = {
  "./*.ts": { types: "./dist/*.d.ts", default: "./dist/*.js" },
};

export interface Manifest {
  name?: string;
  version?: string;
  private?: boolean;
  license?: string;
  repository?: { type?: string; url?: string; directory?: string };
  homepage?: string;
  bugs?: { url?: string };
  files?: string[];
  engines?: { node?: string };
  scripts?: Record<string, string>;
  exports?: unknown;
  publishConfig?: Record<string, unknown>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  bundleDependencies?: unknown;
  bundledDependencies?: unknown;
  bin?: unknown;
}

/** The workspace's packages: directory (from the root) and manifest. */
export function workspacePackages(root: string): { dir: string; manifest: Manifest }[] {
  return readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, "packages", e.name, "package.json")))
    .map((e) => ({
      dir: `packages/${e.name}`,
      manifest: JSON.parse(
        readFileSync(join(root, "packages", e.name, "package.json"), "utf8"),
      ) as Manifest,
    }))
    .sort((a, b) => (a.dir < b.dir ? -1 : 1));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Everything wrong with the release set in the repository at `root`. */
/**
 * What a module of `@fluxvita/batolin` may load (0028): a `node:` module, a file of its own
 * (a relative path), or the protocol package. A development dependency (`ws`, `jose`) imported
 * by mistake passes the typecheck and the tests, and breaks only once the package is installed.
 */
export function allowedImport(specifier: string): boolean {
  return (
    specifier.startsWith("node:") ||
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier === "@fluxvita/batolin-protocol" ||
    specifier.startsWith("@fluxvita/batolin-protocol/")
  );
}

/**
 * The modules a source file loads: the specifier of each `import … from`, bare `import "…"`,
 * `import type`, `export * from`, `export { … } from` (statements at the start of a line, as the
 * formatter writes them, read to their end), and of each `import("…")`; `null` among them for an
 * `import(` of anything but a string literal (what it loads cannot be checked). Block comments
 * are dropped first, and line comments for the dynamic ones.
 */
export function moduleSpecifiers(text: string): (string | null)[] {
  const out: (string | null)[] = [];
  const lines = text.replace(/\/\*[\s\S]*?\*\//g, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (/^import(?!\s*\()\b|^export\s*(\*|\{|type\s*\{)/.test(line)) {
      let statement = line;
      while (!/;\s*$/.test(statement) && i + 1 < lines.length) statement += `\n${lines[++i]}`;
      const m =
        /\bfrom\s*["']([^"']+)["']\s*(with\s*\{[^}]*\}\s*)?;\s*$/.exec(statement) ??
        /^import\s*["']([^"']+)["']/.exec(statement);
      if (m !== null) out.push(m[1] as string);
      continue;
    }
    const code = line.replace(/(^|\s)\/\/.*$/, "");
    for (const d of code.matchAll(/\bimport\s*\(\s*(["'`]?)([^"'`)]*)/g)) {
      out.push(d[1] === '"' || d[1] === "'" ? (d[2] as string) : null);
    }
  }
  return out;
}

/** Every import of a file under `dir` (.ts, .js) that `allowedImport` refuses, as problems. */
export function importProblems(dir: string, label: string = dir): string[] {
  const problems: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, entry.name);
      const shown = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path, shown);
      else if (/\.(ts|js)$/.test(entry.name)) {
        for (const spec of moduleSpecifiers(readFileSync(path, "utf8"))) {
          if (spec === null) problems.push(`${shown}: imports something not a string literal`);
          else if (!allowedImport(spec)) problems.push(`${shown}: imports ${spec}`);
        }
      }
    }
  };
  walk(dir, label);
  return problems;
}

export function releaseProblems(root: string): string[] {
  const problems: string[] = [];
  const packages = workspacePackages(root);
  const rootVersion = (
    JSON.parse(readFileSync(join(root, "packages/local/package.json"), "utf8")) as Manifest
  ).version;
  for (const { dir, manifest: m } of packages) {
    const name = PUBLISHED[dir];
    if (name === undefined) {
      if (m.private !== true) problems.push(`${dir}: not published, but not private`);
      continue;
    }
    if (m.name !== name) problems.push(`${dir}: named ${m.name}, not ${name}`);
    if (m.private === true) problems.push(`${name}: published, but private`);
    if (m.version !== rootVersion) {
      problems.push(`${name}: version ${m.version}, not ${rootVersion} as @fluxvita/batolin`);
    }
    if (m.license !== "Apache-2.0") problems.push(`${name}: license is not Apache-2.0`);
    const repo = m.repository;
    if (repo?.type !== "git" || repo.url !== REPOSITORY || repo.directory !== dir) {
      problems.push(
        `${name}: repository is not {"type": "git", "url": "${REPOSITORY}", "directory": "${dir}"}`,
      );
    }
    if (m.homepage !== HOMEPAGE) problems.push(`${name}: homepage is not ${HOMEPAGE}`);
    if (m.bugs?.url !== BUGS) problems.push(`${name}: bugs is not ${BUGS}`);
    if (!same(m.files, FILES)) {
      problems.push(`${name}: files is ${JSON.stringify(m.files)}, not ${JSON.stringify(FILES)}`);
    }
    if (m.engines?.node !== NODE_RANGE) problems.push(`${name}: engines.node is not ${NODE_RANGE}`);
    if (m.publishConfig?.["access"] !== "public") {
      problems.push(`${name}: publishConfig.access is not "public"`);
    }
    // Only what 0017 publishes: the bin of @fluxvita/batolin, protocol's exports.
    const keys = Object.keys(m.publishConfig ?? {}).sort();
    const allowed = dir === "packages/protocol" ? ["access", "exports"] : ["access"];
    if (!same(keys, allowed)) {
      problems.push(
        `${name}: publishConfig has ${keys.join(", ")}, not only ${allowed.join(", ")}`,
      );
    }
    if (!same(m.bin, dir === "packages/local" ? BIN : undefined)) {
      problems.push(`${name}: bin is ${JSON.stringify(m.bin)}`);
    }
    if (typeof m.scripts?.["build"] !== "string") problems.push(`${name}: no build script`);
    for (const script of Object.keys(m.scripts ?? {})) {
      if (LIFECYCLE.includes(script)) problems.push(`${name}: has a ${script} script`);
    }
    // No runtime dependency but each other (0002: none on the local side), at the very version.
    for (const [dep, range] of Object.entries(m.dependencies ?? {})) {
      if (!Object.values(PUBLISHED).includes(dep)) {
        problems.push(`${name}: depends on ${dep}, which is not published`);
      } else if (range !== "workspace:*") {
        problems.push(`${name}: ${dep} is ${range}, not workspace:*`);
      }
    }
    for (const field of [
      "optionalDependencies",
      "peerDependencies",
      "bundleDependencies",
      "bundledDependencies",
    ] as const) {
      if (m[field] !== undefined) problems.push(`${name}: has ${field}`);
    }
    const build = join(root, dir, "tsconfig.build.json");
    const sourceMap = existsSync(build)
      ? (JSON.parse(readFileSync(build, "utf8")) as { compilerOptions?: { sourceMap?: unknown } })
          .compilerOptions?.sourceMap
      : undefined;
    if (sourceMap !== false) {
      problems.push(`${name}: tsconfig.build.json does not set sourceMap to false`);
    }
    for (const legal of ["LICENSE", "NOTICE"]) {
      const mine = join(root, dir, legal);
      if (
        !existsSync(mine) ||
        readFileSync(mine, "utf8") !== readFileSync(join(root, legal), "utf8")
      ) {
        problems.push(`${name}: ${legal} is not the root's`);
      }
    }
    if (!existsSync(join(root, dir, "README.md"))) problems.push(`${name}: no README.md`);
  }
  // The specifiers @fluxvita/batolin's build keeps (`…/subjects.ts`) resolve to protocol's build
  // once published, and to its sources in the workspace (decision record 0017).
  const protocol = packages.find((p) => p.dir === "packages/protocol")?.manifest;
  if (protocol !== undefined) {
    if (!same(protocol.exports, { "./*": "./src/*" })) {
      problems.push(`@fluxvita/batolin-protocol: exports is not {"./*": "./src/*"}`);
    }
    if (!same(protocol.publishConfig?.["exports"], PROTOCOL_EXPORTS)) {
      problems.push(
        `@fluxvita/batolin-protocol: publishConfig.exports is not ${JSON.stringify(PROTOCOL_EXPORTS)}`,
      );
    }
  }
  // One Changesets fixed group, the published packages; the private ones not versioned.
  const changesets = join(root, ".changeset/config.json");
  if (!existsSync(changesets)) {
    problems.push(".changeset/config.json: missing");
  } else {
    const c = JSON.parse(readFileSync(changesets, "utf8")) as {
      fixed?: string[][];
      linked?: unknown[];
      ignore?: unknown[];
      access?: string;
      baseBranch?: string;
      privatePackages?: { version?: boolean; tag?: boolean };
      format?: unknown;
    };
    const group = [...(c.fixed?.[0] ?? [])].sort();
    if (c.fixed?.length !== 1 || !same(group, Object.values(PUBLISHED).sort())) {
      problems.push(
        `.changeset/config.json: fixed is not one group of ${Object.values(PUBLISHED).join(", ")}`,
      );
    }
    if (c.access !== "public") problems.push(`.changeset/config.json: access is not "public"`);
    if ((c.linked ?? []).length > 0) problems.push(".changeset/config.json: has linked groups");
    if ((c.ignore ?? []).length > 0) problems.push(".changeset/config.json: ignores packages");
    // Changesets would format the changelogs with the formatter it detects (biome), which ignores
    // Markdown here and then refuses the files it is given: `changeset version` fails.
    if (c.format !== false) problems.push(".changeset/config.json: format is not false");
    if (c.baseBranch !== "main") problems.push(`.changeset/config.json: baseBranch is not main`);
    if (c.privatePackages?.version !== false || c.privatePackages?.tag !== false) {
      problems.push(".changeset/config.json: private packages are versioned or tagged");
    }
  }
  // @fluxvita/batolin's modules load nothing but node:, its own files and the protocol (0028).
  problems.push(...importProblems(join(root, "packages/local/src"), "packages/local/src"));
  // The VERSION line itself, as release-version.ts writes it: not some line that mentions it.
  const lines = readFileSync(join(root, "packages/local/src/version.ts"), "utf8")
    .split("\n")
    .filter((l) => /^export const VERSION = "[^"]*";$/.test(l));
  if (!same(lines, [`export const VERSION = "${rootVersion}";`])) {
    problems.push(`packages/local/src/version.ts: VERSION is not ${rootVersion}`);
  }
  return problems;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const problems = releaseProblems(root);
  for (const p of problems) process.stdout.write(`${p}\n`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
