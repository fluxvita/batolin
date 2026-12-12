// scripts/release-check.ts: the repository's release set has no problem, and each kind of fault
// in a throwaway copy of the manifests is found.

import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  allowedImport,
  importProblems,
  type Manifest,
  moduleSpecifiers,
  releaseProblems,
} from "../release-check.ts";

type T = { after: (fn: () => void) => void };

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

// Fails if the repository as it is has anything a release would trip on.
test("the repository: no problem", () => {
  assert.deepEqual(releaseProblems(ROOT), []);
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

// Fails if a module of @fluxvita/batolin may load a development dependency (ws, jose) or any
// package but the protocol, by any form of import (static, export … from, import type, dynamic,
// spread over lines), or if what only looks like an import (a comment, a string, a property
// named from) counts; or the repository's own sources have one (0028).
test("imports: node:, its own files and the protocol only", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-imports-"));
  try {
    mkdirSync(join(dir, "sub"));
    writeFileSync(
      join(dir, "a.ts"),
      [
        'import { x } from "node:fs";',
        'import { y } from "./b.ts";',
        'import type { Z } from "../c.ts";',
        'import { p } from "@fluxvita/batolin-protocol/limits.ts";',
        'import { jwtVerify } from "jose";',
        "import {",
        "  WebSocket,",
        '} from "ws";',
        'import type { T } from "some-types";',
        'import "side-effect";',
        '// import { nope } from "commented";',
        '/* import { nope } from "blocked"; */',
        "const s = 'import { fake } from \"in-a-string\"';",
        'const r = row["from"];',
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "sub", "b.js"),
      [
        'export * from "leaked";',
        'export { q } from "./ok.js";',
        'export type { R } from "typed-leak";',
        'const m = await import("dynamic-leak");',
        "const n = await import(name);",
        'const k = await import("./fine.js");',
        "",
      ].join("\n"),
    );
    assert.deepEqual(importProblems(dir, "src").sort(), [
      "src/a.ts: imports jose",
      "src/a.ts: imports side-effect",
      "src/a.ts: imports some-types",
      "src/a.ts: imports ws",
      "src/sub/b.js: imports dynamic-leak",
      "src/sub/b.js: imports leaked",
      "src/sub/b.js: imports something not a string literal",
      "src/sub/b.js: imports typed-leak",
    ]);
    for (const ok of [
      "node:crypto",
      "./x.ts",
      "../y.ts",
      "@fluxvita/batolin-protocol",
      "@fluxvita/batolin-protocol/a.ts",
    ]) {
      assert.equal(allowedImport(ok), true, ok);
    }
    for (const bad of [
      "jose",
      "ws",
      "@fluxvita/batolin-cloud/x.ts",
      "@fluxvita/batolin-protocolx",
      "fs",
    ]) {
      assert.equal(allowedImport(bad), false, bad);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const root = fileURLToPath(new URL("../..", import.meta.url));
  assert.deepEqual(importProblems(join(root, "packages/local/src")), [], "the repository's own");
  assert.ok(moduleSpecifiers('import {\n  a,\n} from "node:fs";\n').includes("node:fs"));
});
