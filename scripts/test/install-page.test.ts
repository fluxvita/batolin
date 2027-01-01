// The block of docs/install-for-agents.md that puts Node.js into the home directory (#1248), run as
// it stands on the page and the way an agent runs it: where the shell takes no notice of `set -e`
// (Claude Code's Bash tool; here, `eval` on the left of `&&`). The home directory is a temporary
// one, and `curl` a stand-in that copies files: no network.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

type T = { after: (fn: () => void) => void };

const PAGE = readFileSync(new URL("../../docs/install-for-agents.md", import.meta.url), "utf8");

function block(): string {
  const found = [...PAGE.matchAll(/^```sh\n([\s\S]*?)^```$/gm)]
    .map((m) => m[1] ?? "")
    .filter((b) => b.includes("SHASUMS256"));
  assert.equal(found.length, 1, "one block of the page downloads Node.js");
  return found[0] ?? "";
}

/** A new home, and a nodejs.org with one release in it; `damage` changes what is served. */
function computer(t: T, damage?: (served: string, file: string) => void) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-page-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (...names: string[]) => join(dir, ...names);
  for (const d of ["home", "tmp", "served", "bin", "node-v26.0.0/bin"])
    mkdirSync(at(d), { recursive: true });
  const program = (path: string, text: string) => {
    writeFileSync(path, `#!/bin/sh\n${text}\n`);
    chmodSync(path, 0o755);
  };
  program(at("node-v26.0.0/bin/node"), `echo ran >> "${at("ran")}"; echo v26.0.0`);
  // curl -fsSLO <url>: the file of that name, or 22 as curl has it for a 404.
  program(at("bin/curl"), `cp "${at("served")}/$(basename "$2")" . 2>/dev/null || exit 22`);
  const arch = spawnSync("uname", ["-m"], { encoding: "utf8" }).stdout.trim();
  const file = `node-v26.0.0-darwin-${arch === "arm64" ? "arm64" : "x64"}.tar.gz`;
  const tar = spawnSync("tar", ["-czf", at("served", file), "-C", dir, "node-v26.0.0"]);
  assert.equal(tar.status, 0, String(tar.stderr));
  const sum = createHash("sha256")
    .update(readFileSync(at("served", file)))
    .digest("hex");
  writeFileSync(at("served/SHASUMS256.txt"), `${sum}  ${file}\n`);
  damage?.(at("served"), file);
  const run = (before = "") =>
    spawnSync(SHELL, ["-c", `${before}\neval "$BLOCK" && :`], {
      encoding: "utf8",
      cwd: dir,
      env: {
        PATH: `${at("bin")}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOME: at("home"),
        TMPDIR: at("tmp"),
        BLOCK: block(),
      },
    });
  return { at, run };
}

// bash 3.2, which macOS has, does take notice of it there; zsh and a newer bash do not.
const SHELL = ["/bin/zsh", "/bin/bash"].find((s) => existsSync(s)) ?? "/bin/sh";

const INSTALLED = "home/.local/share/node-26";

test("the shell of these tests takes no notice of set -e, as an agent's", () => {
  const r = spawnSync(SHELL, ["-c", 'eval "$BLOCK" && :'], {
    encoding: "utf8",
    env: { BLOCK: "( set -e; false; echo went on )" },
  });
  assert.equal(r.stdout, "went on\n");
});

test("the page's block installs Node.js, and a second time writes nothing over", (t) => {
  const { at, run } = computer(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.ok(existsSync(at(INSTALLED, "bin/node")));
  const zshrc = readFileSync(at("home/.zshrc"), "utf8");
  assert.match(zshrc, /^export PATH="\$HOME\/\.local\/share\/node-26\/bin:\$PATH"$/m);
  const second = run();
  assert.notEqual(second.status, 0);
  assert.match(second.stdout, /is there already/);
  assert.equal(readFileSync(at("home/.zshrc"), "utf8"), zshrc);
});

test("the line goes into the .zshrc that zsh reads, where ZDOTDIR is set and not exported", (t) => {
  const { at, run } = computer(t);
  mkdirSync(at("home/zsh"));
  const r = run('ZDOTDIR="$HOME/zsh"');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(at("home/zsh/.zshrc")));
  assert.ok(!existsSync(at("home/.zshrc")));
});

const damaged: Record<string, (served: string, file: string) => void> = {
  "the checksum is another one": (served, file) =>
    writeFileSync(join(served, "SHASUMS256.txt"), `${"0".repeat(64)}  ${file}\n`),
  "the archive cannot be downloaded": (served, file) => rmSync(join(served, file)),
  "the list of checksums cannot be downloaded": (served) => rmSync(join(served, "SHASUMS256.txt")),
  "the archive cannot be unpacked": (served, file) => {
    writeFileSync(join(served, file), "not an archive");
    const sum = createHash("sha256").update("not an archive").digest("hex");
    writeFileSync(join(served, "SHASUMS256.txt"), `${sum}  ${file}\n`);
  },
};
for (const [what, damage] of Object.entries(damaged))
  test(`${what}: it stops, runs nothing of it and leaves nothing behind`, (t) => {
    const { at, run } = computer(t, damage);
    const r = run();
    assert.notEqual(r.status, 0, r.stdout);
    assert.ok(!existsSync(at("ran")), "what was downloaded was run");
    assert.ok(!existsSync(at(INSTALLED)));
    assert.ok(!existsSync(at("home/.zshrc")));
  });
