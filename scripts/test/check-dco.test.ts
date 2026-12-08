// scripts/check-dco.ts against throwaway repositories: commits signed off by their author pass,
// any other does not, merge commits included. Fictional names; no network.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { emailOf, unsigned } from "../check-dco.ts";

type T = { after: (fn: () => void) => void };

const SCRIPT = fileURLToPath(new URL("../check-dco.ts", import.meta.url));

/** A repository with one commit on main; `commit` adds one as the given author. */
function repo(t: T) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-dco-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    PATH: process.env["PATH"] ?? "",
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: "1",
    // The identity of commits made without --author (a merge) and of -s: fictional, never the
    // machine's.
    GIT_AUTHOR_NAME: "Rob Ot",
    GIT_AUTHOR_EMAIL: "rob@example.com",
    GIT_COMMITTER_NAME: "Rob Ot",
    GIT_COMMITTER_EMAIL: "rob@example.com",
  };
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  let n = 0;
  const commit = (author: string, message: string) => {
    writeFileSync(join(dir, `f${n++}`), "x");
    git("add", ".");
    git("commit", "-q", `--author=${author}`, "-m", message);
    return git("rev-parse", "HEAD");
  };
  const base = commit("Ada Lovelace <ada@example.com>", "start");
  return { dir, git, commit, base };
}

const SIGNED = (who: string) => `change\n\nSigned-off-by: ${who}`;

// Fails if a commit signed off by its author (letter case of the email aside) is listed, or one
// with no sign-off, a sign-off by someone else, or one with no email is not.
test("signed off by the author: passes; otherwise listed", (t) => {
  const r = repo(t);
  r.commit("Ada Lovelace <ada@example.com>", SIGNED("Ada Lovelace <ADA@example.com>"));
  const none = r.commit("Ada Lovelace <ada@example.com>", "no sign-off");
  const other = r.commit("Ada Lovelace <ada@example.com>", SIGNED("Bo Byte <bo@example.com>"));
  r.commit(
    "Ada Lovelace <ada@example.com>",
    `two\n\nSigned-off-by: Bo Byte <bo@example.com>\nSigned-off-by: Ada Lovelace <ada@example.com>`,
  );
  const noEmail = r.commit("Ada Lovelace <ada@example.com>", SIGNED("Ada Lovelace"));
  const found = unsigned(r.dir, r.base, "HEAD");
  assert.deepEqual(
    found.map((u) => u.commit),
    [noEmail, other, none],
  );
  assert.deepEqual(found[1]?.signoffs, ["Bo Byte <bo@example.com>"]);
  assert.deepEqual(found[2]?.signoffs, []);
});

// Fails if a merge commit is checked (merging main in, or the host's "update branch" button,
// makes one without a sign-off), or the branch's own commits stop being checked around it.
test("merge commits are left out", (t) => {
  const r = repo(t);
  r.git("switch", "-q", "-c", "topic");
  const own = r.commit("Ada Lovelace <ada@example.com>", "not signed off");
  r.git("switch", "-q", "main");
  r.commit("Bo Byte <bo@example.com>", SIGNED("Bo Byte <bo@example.com>"));
  const base = r.git("rev-parse", "HEAD");
  r.git("switch", "-q", "topic");
  r.git("merge", "-q", "--no-edit", "main");
  assert.deepEqual(
    unsigned(r.dir, base, "HEAD").map((u) => u.commit),
    [own],
    "the merge is not listed; the branch's own commit is",
  );
});

// Fails if commits already on main (an excluded ref) are checked when a pull request merges main
// in and its base is older than main: main's squash commits are authored by the hosting account's
// address and signed off with the person's own.
test("commits already on an excluded ref are left out", (t) => {
  const r = repo(t);
  const base = r.base;
  r.git("switch", "-q", "-c", "topic");
  const mine = r.commit("Ada Lovelace <ada@example.com>", SIGNED("Ada Lovelace <ada@example.com>"));
  r.git("switch", "-q", "main");
  const squash = r.commit(
    "Bo Byte <12345+bo@users.noreply.example.com>",
    SIGNED("Bo Byte <bo@example.com>"),
  );
  r.git("switch", "-q", "topic");
  r.git("merge", "-q", "--no-edit", "main");
  assert.deepEqual(
    unsigned(r.dir, base, "HEAD").map((u) => u.commit),
    [squash],
    "without the exclusion, main's squash commit is taken in",
  );
  assert.deepEqual(unsigned(r.dir, base, "HEAD", ["main"]), [], "excluded");
  assert.notEqual(mine, squash);
});

// Fails if the program does not exit 0 when all are signed off, 1 with the commits and how to
// fix them when not, or 2 on a bad range or usage.
test("as a program: exit codes and output", (t) => {
  const r = repo(t);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { cwd: r.dir, encoding: "utf8" });
  r.commit("Ada Lovelace <ada@example.com>", SIGNED("Ada Lovelace <ada@example.com>"));
  const ok = run(r.base, "HEAD");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /every commit .* is signed off/);
  const bad = r.commit("Ada Lovelace <ada@example.com>", "oops");
  const no = run(r.base, "HEAD");
  assert.equal(no.status, 1);
  assert.ok(no.stdout.includes(`${bad.slice(0, 12)} oops`));
  assert.match(no.stdout, /author: Ada Lovelace <ada@example\.com>; Signed-off-by: none/);
  assert.match(no.stdout, /git rebase --signoff/);
  assert.equal(run("nonexistent", "HEAD").status, 2);
  assert.equal(run(r.base).status, 2);
  assert.equal(run(r.base, "HEAD", "--all").status, 2, "an option is not a ref");
  assert.equal(run(r.base, "HEAD", r.base).status, 1, "an exclusion that does not cover it");
  assert.equal(run(r.base, "HEAD", "HEAD").status, 0, "an exclusion that does");
});

test("emailOf", () => {
  assert.equal(emailOf("Ada <Ada@Example.com>"), "ada@example.com");
  assert.equal(emailOf("Ada"), null);
  assert.equal(emailOf("Ada <a b>"), null);
});
