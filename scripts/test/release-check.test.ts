// scripts/release-check.ts: the repository's release set has no problem, and each kind of fault
// in a throwaway copy of the manifests is found.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  allowedImport,
  changesetProblems,
  importProblems,
  type Manifest,
  minorProblems,
  moduleSpecifiers,
  releaseProblems,
} from "../release-check.ts";

type T = { after: (fn: () => void) => void };

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

// Fails if the repository as it is has anything a release would trip on.
test("the repository: no problem", () => {
  assert.deepEqual(releaseProblems(ROOT), []);
  assert.deepEqual(minorProblems(ROOT), []);
});

/** A copy of what the check reads; `edit` changes one package's manifest. */
function copy(t: T) {
  const dir = mkdtempSync(join(tmpdir(), "bl-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [
    "LICENSE",
    "NOTICE",
    "packages/local/package.json",
    "packages/local/LICENSE",
    "packages/local/NOTICE",
    "packages/local/README.md",
    "packages/local/src/version.ts",
    "packages/local/tsconfig.build.json",
    "packages/protocol/tsconfig.build.json",
    "packages/protocol/package.json",
    "packages/protocol/LICENSE",
    "packages/protocol/NOTICE",
    "packages/protocol/README.md",
    "packages/cloud/package.json",
    ".changeset/config.json",
  ];
  for (const f of files) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    cpSync(join(ROOT, f), join(dir, f));
  }
  const edit = (pkg: string, change: (m: Manifest & Record<string, unknown>) => void) => {
    const path = join(dir, "packages", pkg, "package.json");
    const m = JSON.parse(readFileSync(path, "utf8"));
    change(m);
    writeFileSync(path, JSON.stringify(m));
  };
  return { dir, edit };
}

// Fails if any of the faults a release would meet on npm goes unnoticed.
test("each fault found", (t) => {
  const cases: [string, (c: ReturnType<typeof copy>) => void, RegExp][] = [
    [
      "published but private",
      (c) => c.edit("local", (m) => (m.private = true)),
      /@fluxvita\/batolin: published, but private/,
    ],
    [
      "cloud not private",
      (c) => c.edit("cloud", (m) => delete m.private),
      /packages\/cloud: not published, but not private/,
    ],
    [
      "another name",
      (c) => c.edit("protocol", (m) => (m.name = "@batolin/protocol")),
      /packages\/protocol: named @batolin\/protocol/,
    ],
    [
      "versions differ",
      (c) => c.edit("protocol", (m) => (m.version = "9.9.9")),
      /batolin-protocol: version 9\.9\.9/,
    ],
    ["files", (c) => c.edit("local", (m) => (m.files = ["dist"])), /@fluxvita\/batolin: files is/],
    [
      "access",
      (c) =>
        c.edit("protocol", (m) => (m.publishConfig = { exports: m.publishConfig?.["exports"] })),
      /publishConfig\.access/,
    ],
    [
      "exports as published",
      (c) => c.edit("protocol", (m) => (m.publishConfig = { access: "public" })),
      /publishConfig\.exports is not/,
    ],
    [
      "exports in the workspace",
      (c) => c.edit("protocol", (m) => (m.exports = { "./*.ts": "./dist/*.js" })),
      /exports is not \{"\.\/\*": "\.\/src\/\*"\}/,
    ],
    [
      "repository",
      (c) =>
        c.edit(
          "local",
          (m) => (m.repository = { type: "git", url: "x", directory: "packages/local" }),
        ),
      /repository is not/,
    ],
    ["homepage", (c) => c.edit("local", (m) => delete m.homepage), /homepage is not/],
    ["bugs", (c) => c.edit("protocol", (m) => delete m.bugs), /bugs is not/],
    [
      "engines",
      (c) => c.edit("local", (m) => (m.engines = { node: ">=22" })),
      /engines\.node is not >=24/,
    ],
    ["license", (c) => c.edit("local", (m) => (m.license = "MIT")), /license is not Apache-2\.0/],
    ["no build", (c) => c.edit("protocol", (m) => delete m.scripts?.["build"]), /no build script/],
    [
      "a dependency's range",
      (c) =>
        c.edit("local", (m) => (m.dependencies = { "@fluxvita/batolin-protocol": "workspace:^" })),
      /is workspace:\^, not workspace:\*/,
    ],
    [
      "an unpublished dependency",
      (c) =>
        c.edit("local", (m) => (m.dependencies = { "@fluxvita/batolin-cloud": "workspace:*" })),
      /depends on @fluxvita\/batolin-cloud, which is not published/,
    ],
    [
      "NOTICE",
      (c) => writeFileSync(join(c.dir, "packages/protocol/NOTICE"), "old"),
      /batolin-protocol: NOTICE is not the root's/,
    ],
    [
      "LICENSE",
      (c) => rmSync(join(c.dir, "packages/local/LICENSE")),
      /@fluxvita\/batolin: LICENSE is not the root's/,
    ],
    [
      "README",
      (c) => rmSync(join(c.dir, "packages/local/README.md")),
      /@fluxvita\/batolin: no README\.md/,
    ],
    [
      "VERSION",
      (c) =>
        writeFileSync(
          join(c.dir, "packages/local/src/version.ts"),
          'export const VERSION = "1.2.3";\n',
        ),
      /VERSION is not/,
    ],
  ];
  const changesets = (c: ReturnType<typeof copy>, change: (x: Record<string, unknown>) => void) => {
    const path = join(c.dir, ".changeset/config.json");
    const x = JSON.parse(readFileSync(path, "utf8"));
    change(x);
    writeFileSync(path, JSON.stringify(x));
  };
  cases.push(
    [
      "fixed group",
      (c) => changesets(c, (x) => (x["fixed"] = [["@fluxvita/batolin"]])),
      /fixed is not one group/,
    ],
    [
      "two groups",
      (c) =>
        changesets(
          c,
          (x) => (x["fixed"] = [["@fluxvita/batolin", "@fluxvita/batolin-protocol"], ["x"]]),
        ),
      /fixed is not one group/,
    ],
    [
      "changesets access",
      (c) => changesets(c, (x) => (x["access"] = "restricted")),
      /access is not "public"/,
    ],
    ["format", (c) => changesets(c, (x) => delete x["format"]), /format is not false/],
    [
      "base branch",
      (c) => changesets(c, (x) => (x["baseBranch"] = "master")),
      /baseBranch is not main/,
    ],
    [
      "private versioned",
      (c) => changesets(c, (x) => (x["privatePackages"] = { version: true, tag: false })),
      /private packages are versioned/,
    ],
    [
      "no changesets",
      (c) => rmSync(join(c.dir, ".changeset/config.json")),
      /\.changeset\/config\.json: missing/,
    ],
  );
  // What the independent review of !290 found passing the check (each must fail it now).
  const json = (
    c: ReturnType<typeof copy>,
    path: string,
    change: (x: Record<string, unknown>) => void,
  ) => {
    const full = join(c.dir, path);
    const x = JSON.parse(readFileSync(full, "utf8"));
    change(x);
    writeFileSync(full, JSON.stringify(x));
  };
  cases.push(
    [
      "no bin",
      (c) => c.edit("local", (m) => delete m["bin"]),
      /@fluxvita\/batolin: bin is undefined/,
    ],
    [
      "no btl",
      (c) => c.edit("local", (m) => (m["bin"] = { batolin: "dist/cli/main.js" })),
      /@fluxvita\/batolin: bin is/,
    ],
    [
      "btl another entry",
      (c) =>
        c.edit(
          "local",
          (m) => (m["bin"] = { batolin: "dist/cli/main.js", btl: "dist/cli/other.js" }),
        ),
      /@fluxvita\/batolin: bin is/,
    ],
    [
      "a bin in protocol",
      (c) => c.edit("protocol", (m) => (m["bin"] = { x: "dist/x.js" })),
      /batolin-protocol: bin is/,
    ],
    [
      "a runtime dependency by range",
      (c) => c.edit("local", (m) => (m.dependencies = { ...m.dependencies, ws: "^8" })),
      /depends on ws, which is not published/,
    ],
    [
      "an optional dependency",
      (c) => c.edit("local", (m) => (m["optionalDependencies"] = { ws: "8.0.0" })),
      /has optionalDependencies/,
    ],
    [
      "a peer dependency",
      (c) => c.edit("protocol", (m) => (m["peerDependencies"] = { ws: "8.0.0" })),
      /has peerDependencies/,
    ],
    [
      "protocol by its version, not workspace:*",
      (c) => c.edit("local", (m) => (m.dependencies = { "@fluxvita/batolin-protocol": "0.0.0" })),
      /batolin-protocol is 0\.0\.0, not workspace:\*/,
    ],
    [
      "another registry",
      (c) =>
        c.edit(
          "local",
          (m) =>
            (m.publishConfig = { ...m.publishConfig, registry: "https://registry.example.com" }),
        ),
      /publishConfig has access, registry/,
    ],
    [
      "an install script",
      (c) => c.edit("local", (m) => (m.scripts = { ...m.scripts, prepare: "node x.js" })),
      /has a prepare script/,
    ],
    [
      "a postinstall script",
      (c) => c.edit("protocol", (m) => (m.scripts = { ...m.scripts, postinstall: "node x.js" })),
      /has a postinstall script/,
    ],
    [
      "protocol ignored by Changesets",
      (c) => changesets(c, (x) => (x["ignore"] = ["@fluxvita/batolin-protocol"])),
      /ignores packages/,
    ],
    [
      "a linked group",
      (c) =>
        changesets(c, (x) => (x["linked"] = [["@fluxvita/batolin", "@fluxvita/batolin-protocol"]])),
      /has linked groups/,
    ],
    [
      "VERSION only in a comment",
      (c) =>
        writeFileSync(
          join(c.dir, "packages/local/src/version.ts"),
          '// export const VERSION = "0.0.0";\nexport const VERSION = "9.9.9";\n',
        ),
      /VERSION is not/,
    ],
    [
      "two VERSION lines",
      (c) =>
        writeFileSync(
          join(c.dir, "packages/local/src/version.ts"),
          'export const VERSION = "0.0.0";\nexport const VERSION = "0.0.0";\n',
        ),
      /VERSION is not/,
    ],
    [
      "source maps",
      (c) =>
        json(
          c,
          "packages/protocol/tsconfig.build.json",
          (x) => delete (x["compilerOptions"] as Record<string, unknown>)["sourceMap"],
        ),
      /batolin-protocol: tsconfig\.build\.json does not set sourceMap to false/,
    ],
  );
  for (const [label, breakIt, expected] of cases) {
    const c = copy(t);
    assert.deepEqual(releaseProblems(c.dir), [], `${label}: the copy starts clean`);
    breakIt(c);
    const problems = releaseProblems(c.dir);
    assert.ok(
      problems.some((p) => expected.test(p)),
      `${label}: ${JSON.stringify(problems)}`,
    );
  }
});

/** importProblems over files written for it, under src/ in a temporary directory. */
function scan(files: Record<string, string>): string[] {
  const dir = mkdtempSync(join(tmpdir(), "rc-imports-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, "src", name)), { recursive: true });
      writeFileSync(join(dir, "src", name), text);
    }
    return importProblems(join(dir, "src"), "src").sort();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Fails if a module of @fluxvita/batolin may load a development dependency (ws, jose) or any
// package but the protocol, by any form of import (static, export … from, import type, dynamic,
// spread over lines), or if what only looks like an import (a comment, a string, a property
// named from, a regex) counts; or the repository's own sources have one (0028).
test("imports: node:, its own files and the protocol only", () => {
  assert.deepEqual(
    scan({
      "a.ts": [
        'import { x } from "node:fs";',
        'import { y } from "./b.ts";',
        'import type { Z } from "./c.ts";',
        'import { p } from "@fluxvita/batolin-protocol/limits.ts";',
        'import { jwtVerify } from "jose";',
        "import {",
        "  WebSocket,",
        '} from "ws";',
        'import type { T } from "some-types";',
        'import "side-effect";',
        'import * as all from "star";',
        '// import { nope } from "commented";',
        '/* import { nope } from "blocked"; */',
        "const s = 'import { fake } from \"in-a-string\"';",
        'const r = row["from"];',
        "const meta = import.meta.url;",
        "",
      ].join("\n"),
      "sub/b.js": [
        'export * from "leaked";',
        'export * as ns from "leaked-ns";',
        'export { q } from "./ok.js";',
        'export type { R } from "typed-leak";',
        'const m = await import("dynamic-leak");',
        "const n = await import(name);",
        'const k = await import("./fine.js");',
        "",
      ].join("\n"),
    }),
    [
      "src/a.ts: imports jose",
      "src/a.ts: imports side-effect",
      "src/a.ts: imports some-types",
      "src/a.ts: imports star",
      "src/a.ts: imports ws",
      "src/sub/b.js: an import that is not of a known form",
      "src/sub/b.js: imports dynamic-leak",
      "src/sub/b.js: imports leaked",
      "src/sub/b.js: imports leaked-ns",
      "src/sub/b.js: imports typed-leak",
    ],
  );
  const root = fileURLToPath(new URL("../..", import.meta.url));
  assert.deepEqual(importProblems(join(root, "packages/local/src")), [], "the repository's own");
});

// Fails if any of these ways around the scan (each found in review) gets an import through:
// a line comment after the statement; a string holding "/*" before it; a regex holding quotes
// before it; a relative path out of the sources; createRequire; getBuiltinModule; require();
// an import in a form not understood; a .mts or .cts file.
test("imports: the ways around it are caught", () => {
  const cases: [string, Record<string, string>, string][] = [
    [
      "a trailing comment",
      { "a.ts": 'import { a } from "jose"; // the reference\n' },
      "src/a.ts: imports jose",
    ],
    [
      "/* in a string",
      { "a.ts": 'const s = "/*";\nimport { b } from "jose";\nconst e = "*/";\n' },
      "src/a.ts: imports jose",
    ],
    [
      "quotes in a regex",
      { "a.ts": 'const r = /["\'`]/g;\nimport { c } from "jose";\n' },
      "src/a.ts: imports jose",
    ],
    [
      "out of the sources",
      { "deep/a.ts": 'import x from "../../node_modules/jose/dist/index.js";\n' },
      "src/deep/a.ts: imports ../../node_modules/jose/dist/index.js",
    ],
    [
      "createRequire",
      {
        "a.ts":
          'import { createRequire } from "node:module";\nconst j = createRequire(import.meta.url)("jose");\n',
      },
      "src/a.ts: createRequire",
    ],
    [
      "getBuiltinModule",
      { "a.ts": 'const m = process.getBuiltinModule("node:module");\n' },
      "src/a.ts: getBuiltinModule",
    ],
    ["require()", { "a.cts": 'const j = require("jose");\n' }, "src/a.cts: require()"],
    [
      "import x = require()",
      { "a.ts": 'import j = require("jose");\n' },
      "src/a.ts: an import that is not of a known form",
    ],
    // A backquote in a regex: read as a template, it would run to the end and hide the import.
    [
      "a backquote in a regex",
      { "a.ts": 'const r = /`/;\nimport { c } from "jose";\nconst z = 1;\n' },
      "src/a.ts: imports jose",
    ],
    [".mts", { "a.mts": 'import { a } from "jose";\n' }, "src/a.mts: imports jose"],
  ];
  for (const [what, files, expected] of cases) {
    assert.ok(scan(files).includes(expected), `${what}: ${JSON.stringify(scan(files))}`);
  }
  // Not imports: "import(" inside a string or a template, a template's text.
  assert.deepEqual(
    scan({
      "a.ts": [
        'const s = "await import(x)";',
        'const t = `import(${name}) from "jose"`;',
        "const u = `/*`;",
        'import { ok } from "./fine.ts";',
        "",
      ].join("\n"),
    }),
    [],
  );
  // A relative path that stays under the sources is allowed; one that leaves them is not.
  assert.equal(allowedImport("../x.ts", "/r/src/a/b.ts", "/r/src"), true);
  assert.equal(allowedImport("../../x.ts", "/r/src/a/b.ts", "/r/src"), false);
  assert.equal(allowedImport("./x.ts"), true, "without a file to resolve against");
  for (const bad of [
    "jose",
    "ws",
    "@fluxvita/batolin-cloud/x.ts",
    "@fluxvita/batolin-protocolx",
    "fs",
  ]) {
    assert.equal(allowedImport(bad), false, bad);
  }
  assert.deepEqual(moduleSpecifiers('import {\n  a,\n} from "node:fs";\n').specifiers, ["node:fs"]);
});

/** A root with packages/local's version and these changesets (name to front matter's bumps). */
function changesetRoot(
  t: { after: (fn: () => void) => void },
  version: string,
  changesets: Record<string, Record<string, string>>,
): string {
  // Its real path: a script run from it is known as run directly only by its real path.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-changesets-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "packages/local"), { recursive: true });
  writeFileSync(join(dir, "packages/local/package.json"), JSON.stringify({ version }));
  mkdirSync(join(dir, ".changeset/pre"), { recursive: true });
  writeFileSync(join(dir, ".changeset/README.md"), "# Changesets\n");
  // One a prerelease used, a minor: history, not waiting.
  writeFileSync(join(dir, ".changeset/pre/lan.md"), '---\n"@fluxvita/batolin": minor\n---\n\nx\n');
  for (const [name, bumps] of Object.entries(changesets)) {
    const head = Object.entries(bumps)
      .map(([p, b]) => `"${p}": ${b}`)
      .join("\n");
    writeFileSync(join(dir, `.changeset/${name}.md`), `---\n${head}\n---\n\nA change.\n`);
  }
  return dir;
}

// Fails if a release branch whose line has a release takes a changeset other than a patch
// (a minor would make 0.3.0 of release/0.2), the first release of a line is refused its minor,
// a major is ever taken there, or main (or any other branch) is checked at all.
test("changesets on a release branch: fixes only", (t) => {
  const pkg = "@fluxvita/batolin";
  const fix = { fix: { [pkg]: "patch", "@fluxvita/batolin-protocol": "patch" } };
  assert.deepEqual(changesetProblems(changesetRoot(t, "0.2.0-rc.2", fix), "release/0.2"), []);
  assert.deepEqual(changesetProblems(changesetRoot(t, "0.2.0", fix), "release/0.2"), []);
  const minor = changesetRoot(t, "0.2.0-rc.2", { ...fix, feature: { [pkg]: "minor" } });
  const found = changesetProblems(minor, "release/0.2");
  assert.equal(found.length, 1);
  assert.match(
    found[0] ?? "",
    /^\.changeset\/feature\.md: @fluxvita\/batolin minor on release\/0\.2, which takes patch only/,
  );
  // The line's first release (0.1.x on release/0.2): its minor is what makes 0.2.0.
  assert.deepEqual(
    changesetProblems(changesetRoot(t, "0.1.0", { lan: { [pkg]: "minor" } }), "release/0.2"),
    [],
  );
  assert.equal(
    changesetProblems(changesetRoot(t, "0.1.0", { big: { [pkg]: "major" } }), "release/0.2").length,
    1,
  );
  assert.deepEqual(changesetProblems(minor, "main"), [], "main takes the next minor's changes");
  assert.deepEqual(changesetProblems(minor, ""), []);
  // A changeset with no front matter: said, not skipped.
  const bare = changesetRoot(t, "0.2.0", {});
  writeFileSync(join(bare, ".changeset/bare.md"), "No front matter.\n");
  assert.match(changesetProblems(bare, "release/0.2")[0] ?? "", /bare\.md: no front matter/);
});

// Fails if a minor passes while the next release is a patch (it would make 0.3.0 of 0.2.2), is
// refused once the page of the next minor version is there, or if the page of a later or an
// earlier one lets it pass; or if a major ever passes.
test("a minor changeset only once the next release is a new minor version", (t) => {
  const pkg = "@fluxvita/batolin";
  const root = changesetRoot(t, "0.2.1", { fix: { [pkg]: "patch" }, feature: { [pkg]: "minor" } });
  const refused = /^\.changeset\/feature\.md: .* minor, but the next release is a patch of 0\.2\.1/;
  const only = (problems: string[]) => {
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? "", refused);
  };
  only(minorProblems(root));
  const pages = join(root, "docs/releases");
  mkdirSync(pages, { recursive: true });
  for (const page of ["0.2.0.md", "0.2.2.md", "0.4.0.md"]) writeFileSync(join(pages, page), "x\n");
  only(minorProblems(root));
  writeFileSync(join(pages, "0.3.0-rc.0.md"), "x\n");
  assert.deepEqual(minorProblems(root), []);
  rmSync(join(pages, "0.3.0-rc.0.md"));
  writeFileSync(join(pages, "0.3.0.md"), "x\n");
  assert.deepEqual(minorProblems(root), []);
  const big = changesetRoot(t, "0.2.1", { big: { [pkg]: "major" } });
  assert.match(minorProblems(big)[0] ?? "", /big\.md: .* major: before 1\.0/);
});

// Fails if `pnpm release:version` versions anything on a release branch with a changeset that
// would leave its line: refused, exit 1, nothing written.
test("release:version refuses it before writing", (t) => {
  const root = changesetRoot(t, "0.2.0-rc.2", { feature: { "@fluxvita/batolin": "minor" } });
  cpSync(join(ROOT, "scripts"), join(root, "scripts"), { recursive: true });
  const r = spawnSync(process.execPath, [join(root, "scripts/release-version.ts")], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "", RELEASE_BRANCH: "release/0.2" },
  });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /feature\.md: @fluxvita\/batolin minor on release\/0\.2/);
  assert.match(r.stderr, /nothing versioned/);
  assert.equal(
    JSON.parse(readFileSync(join(root, "packages/local/package.json"), "utf8")).version,
    "0.2.0-rc.2",
  );
});
