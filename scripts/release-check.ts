// The release set, checked without publishing anything (decision record 0017, as saveslot's
// `releaseProblems`): the published packages and what each says about itself, so that a release
// does not find out on npm. Its test runs in `pnpm check`; `node scripts/release-check.ts` prints
// the problems (exit 1) or nothing (exit 0).
//
// On a release branch it also checks the changesets waiting there (changesetProblems): a release
// branch takes fixes only (RELEASING.md), so a patch, save a minor for its line's first release.
// The branch is RELEASE_BRANCH, as release-due.ts reads it, or the one checked out.
//
// On every branch: a changeset may ask for a minor only once the next release is a new minor
// version, which its page in docs/releases says (minorProblems).

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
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

/**
 * What a module of `@fluxvita/batolin` may load (0028): a `node:` module, the protocol package,
 * or a file of its own, a relative path that stays under the package's sources (`root`). A
 * development dependency (`ws`, `jose`) imported by mistake passes the typecheck and the tests,
 * and breaks only once the package is installed.
 */
export function allowedImport(specifier: string, from?: string, root?: string): boolean {
  if (specifier.startsWith("node:")) return true;
  if (specifier === "@fluxvita/batolin-protocol") return true;
  if (specifier.startsWith("@fluxvita/batolin-protocol/")) return true;
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return false;
  if (from === undefined || root === undefined) return true;
  // Resolved, it must stay under the sources: not ../../node_modules/jose/…
  const target = resolve(dirname(from), specifier);
  const rel = relative(resolve(root), target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** What a source file is, read as JavaScript: its code with strings as placeholders. */
interface Lexed {
  /** The code, comments removed, each string or template literal written `"#<n>"`. */
  code: string;
  /** The literals' contents, by n (a template's raw text, `${…}` parts included). */
  strings: string[];
}

/**
 * Splits `text` into code and literals: line and block comments dropped; '…', "…" and `…`
 * (with `${…}` parts read as code, nested) replaced by placeholders; a regular expression
 * literal (a `/` where an expression starts) kept as code but its contents never taken for a
 * quote or a comment. Enough to find imports without being fooled by what is in a string or a
 * comment; not a parser.
 */
export function lex(text: string): Lexed {
  let code = "";
  const strings: string[] = [];
  let i = 0;
  /** The last code character that is not white space (a `/` after it starts a regex or not). */
  let last = "";
  const regexBefore = (c: string, word: string) =>
    c === "" ||
    "(,=:[!&|?{};+-*%<>~^".includes(c) ||
    /^(return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/.test(word);
  const lastWord = () => /([A-Za-z_$][\w$]*)\s*$/.exec(code)?.[1] ?? "";
  const quoted = (q: string) => {
    let out = "";
    i++;
    while (i < text.length && text[i] !== q) {
      if (text[i] === "\\") {
        out += text.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (text[i] === "\n" && q !== "`") break;
      out += text[i];
      i++;
    }
    i++;
    return out;
  };
  const template = (): string => {
    // At the backquote. `${…}` parts are code, recursively.
    let raw = "";
    i++;
    while (i < text.length && text[i] !== "`") {
      if (text[i] === "\\") {
        raw += text.slice(i, i + 2);
        i += 2;
      } else if (text[i] === "$" && text[i + 1] === "{") {
        i += 2;
        let depth = 1;
        const start = code.length;
        code += " (";
        while (i < text.length && depth > 0) {
          if (text[i] === "}" && --depth === 0) break;
          if (text[i] === "{") depth++;
          step();
        }
        code += ") ";
        raw += `\${${code.slice(start + 2, code.length - 2)}}`;
        i++;
      } else {
        raw += text[i];
        i++;
      }
    }
    i++;
    return raw;
  };
  const step = () => {
    const c = text[i] as string;
    const next = text[i + 1];
    if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      code += " ";
    } else if (c === "'" || c === '"') {
      strings.push(quoted(c));
      code += `"#${strings.length - 1}"`;
      last = '"';
    } else if (c === "`") {
      const n = strings.length;
      strings.push("");
      strings[n] = template();
      code += `"#${n}"`;
      last = '"';
    } else if (c === "/" && regexBefore(last, lastWord())) {
      // A regular expression literal: to its unescaped closing /, outside a [class].
      let inClass = false;
      code += c;
      i++;
      while (i < text.length && text[i] !== "\n") {
        const d = text[i] as string;
        code += d;
        i++;
        if (d === "\\") {
          code += text[i] ?? "";
          i++;
        } else if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) break;
      }
      last = "/";
    } else {
      code += c;
      if (!/\s/.test(c)) last = c;
      i++;
    }
  };
  while (i < text.length) step();
  return { code, strings };
}

/** Each form an import takes, in the code as lex() gives it (literals as "#<n>"). */
const STATIC_IMPORT = [
  // import x from "…"; import { a } from "…"; import type { T } from "…"; import * as m from "…"
  /\bimport\s+(?:type\s+)?[\w$\s{},*]*?\bfrom\s*"#(\d+)"/g,
  // import "…"
  /\bimport\s*"#(\d+)"/g,
  // export * from "…"; export * as m from "…"; export { a } from "…"; export type { T } from "…"
  /\bexport\s+(?:type\s+)?(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*"#(\d+)"/g,
  // import("…")
  /\bimport\s*\(\s*"#(\d+)"\s*[,)]/g,
];

/**
 * What a source file loads, and what in it cannot be checked: the specifiers of its imports
 * (static, `export … from`, `import type`, `import("…")`), and problems for an `import(` of
 * anything but a string literal, an import statement in a form not understood, a `from "…"`
 * that belongs to none, and the ways around imports (createRequire, getBuiltinModule).
 */
export function moduleSpecifiers(text: string): { specifiers: string[]; problems: string[] } {
  const { code, strings } = lex(text);
  const specifiers: string[] = [];
  const problems: string[] = [];
  const covered = new Set<number>();
  for (const re of STATIC_IMPORT) {
    for (const m of code.matchAll(re)) {
      specifiers.push(strings[Number(m[1])] as string);
      for (let k = m.index; k < m.index + m[0].length; k++) covered.add(k);
    }
  }
  // Every `import` keyword (but import.meta) and every `from "…"` belongs to one of those forms.
  for (const m of code.matchAll(/\bimport\b(?!\s*\.)/g)) {
    if (!covered.has(m.index)) problems.push("an import that is not of a known form");
  }
  for (const m of code.matchAll(/\bfrom\s*"#\d+"/g)) {
    if (!covered.has(m.index)) problems.push("a from clause that is not of a known form");
  }
  // Loading without import: a require made from a module's URL, or the module system itself.
  if (/\bcreateRequire\b/.test(code)) problems.push("createRequire");
  if (/\bgetBuiltinModule\b/.test(code)) problems.push("getBuiltinModule");
  if (/\brequire\s*\(/.test(code)) problems.push("require()");
  return { specifiers, problems };
}

/** The source files a package's sources are made of. */
const SOURCE = /\.(ts|mts|cts|js|mjs|cjs)$/;

/** Every import of a source file under `dir` that is not allowed, as problems (0028). */
export function importProblems(dir: string, label: string = dir): string[] {
  const problems: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, entry.name);
      const shown = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path, shown);
      else if (SOURCE.test(entry.name)) {
        const found = moduleSpecifiers(readFileSync(path, "utf8"));
        for (const p of found.problems) problems.push(`${shown}: ${p}`);
        for (const spec of found.specifiers) {
          if (!allowedImport(spec, path, dir)) problems.push(`${shown}: imports ${spec}`);
        }
      }
    }
  };
  walk(dir, label);
  return problems;
}

/** Everything wrong with the release set in the repository at `root`. */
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

/** A release branch's name: release/0.<minor>. */
const RELEASE_BRANCH = /^release\/0\.(0|[1-9]\d*)$/;

/** The bumps a changeset asks for, by package (its front matter); null when it has none. */
export function changesetBumps(text: string): Record<string, string> | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (m === null) return null;
  const out: Record<string, string> = {};
  for (const line of (m[1] as string).split(/\r?\n/)) {
    const b = /^\s*["']?([^"':]+)["']?\s*:\s*([a-z]+)\s*$/.exec(line);
    if (b !== null) out[b[1] as string] = b[2] as string;
  }
  return out;
}

/**
 * The changesets waiting on release branch `branch` (`.changeset/*.md`; those a prerelease
 * already used are in `.changeset/pre/`) that would take it off its line (RELEASING.md): anything
 * but a patch once its line has a release (the version is 0.<minor>.x already), and a major
 * ever. Nothing on any other branch: main takes the next minor's changes too.
 */
export function changesetProblems(root: string, branch: string): string[] {
  const m = RELEASE_BRANCH.exec(branch);
  if (m === null) return [];
  const minor = Number(m[1]);
  const version = (
    JSON.parse(readFileSync(join(root, "packages/local/package.json"), "utf8")) as {
      version: string;
    }
  ).version;
  const current = /^0\.(\d+)\./.exec(version);
  const lineStarted = current !== null && Number(current[1]) === minor;
  const allowed = lineStarted ? ["patch"] : ["patch", "minor"];
  const dir = join(root, ".changeset");
  const problems: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".md") || name === "README.md") continue;
    const bumps = changesetBumps(readFileSync(join(dir, name), "utf8"));
    if (bumps === null) {
      problems.push(`.changeset/${name}: no front matter of bumps`);
      continue;
    }
    for (const [pkg, bump] of Object.entries(bumps)) {
      if (!allowed.includes(bump)) {
        problems.push(
          `.changeset/${name}: ${pkg} ${bump} on ${branch}, which takes ${allowed.join(" or ")} only (it releases 0.${minor}.x; a ${bump} would leave that line)`,
        );
      }
    }
  }
  return problems;
}

/**
 * The waiting changesets that ask for more than a patch while the next release is a patch: one of
 * them alone would make 0.3.0 of what was to be 0.2.2 (RELEASING.md, "Versions"). That the next
 * release is a new minor version is said by its page, docs/releases/0.<minor + 1>.0.md, or a
 * prerelease's. Whatever the branch: a pull request is told before it is merged.
 */
export function minorProblems(root: string): string[] {
  const version = (
    JSON.parse(readFileSync(join(root, "packages/local/package.json"), "utf8")) as {
      version: string;
    }
  ).version;
  const current = /^0\.(\d+)\./.exec(version);
  if (current === null) return [];
  const next = `0.${Number(current[1]) + 1}.0`;
  const pages = join(root, "docs/releases");
  const announced =
    existsSync(pages) &&
    readdirSync(pages).some((f) => f === `${next}.md` || f.startsWith(`${next}-rc.`));
  const allowed = announced ? ["patch", "minor"] : ["patch"];
  const problems: string[] = [];
  for (const name of readdirSync(join(root, ".changeset")).sort()) {
    if (!name.endsWith(".md") || name === "README.md") continue;
    const bumps = changesetBumps(readFileSync(join(root, ".changeset", name), "utf8"));
    for (const [pkg, bump] of Object.entries(bumps ?? {})) {
      if (allowed.includes(bump)) continue;
      problems.push(
        bump === "minor"
          ? `.changeset/${name}: ${pkg} minor, but the next release is a patch of ${version}: write patch, or, if the next release is ${next}, add docs/releases/${next}.md first`
          : `.changeset/${name}: ${pkg} ${bump}: before 1.0 a changeset is a patch or a minor`,
      );
    }
  }
  return problems;
}

/** The branch to check the changesets for: RELEASE_BRANCH, or the one checked out ("" if none). */
export function branchOf(root: string): string {
  const given = process.env["RELEASE_BRANCH"];
  if (given !== undefined && given !== "") return given;
  const r = spawnSync("git", ["branch", "--show-current"], { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const problems = [
    ...releaseProblems(root),
    ...minorProblems(root),
    ...changesetProblems(root, branchOf(root)),
  ];
  for (const p of problems) process.stdout.write(`${p}\n`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
