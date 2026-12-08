// `node scripts/check-dco.ts <base> <head> [<exclude>…]`: every commit of a pull request carries a
// Signed-off-by from its author (the Developer Certificate of Origin, CONTRIBUTING.md). The pull
// request workflow runs it; it reads the repository only.
//
// The pull request's commits are those <head> has and neither <base> nor any <exclude> has (the
// workflow excludes origin/main), merge commits left out, as saveslot's check does. A pull request
// that merges main in, with a base older than main, would otherwise take in commits already on
// main: their squash commits have the hosting account's address as their author and the person's
// own in their sign-off. A merge made by the host's "update branch" button has no sign-off at all.
// Signing off merge commits all the same stays the project's habit; this check does not ask it.
//
// A sign-off counts when its email is the commit author's (letter case aside): the person
// certifying is the person the commit names. Exit 0 when all are signed off, 1 when one is not
// (each listed with how to fix it), 2 on a usage or git error.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export interface Unsigned {
  commit: string;
  subject: string;
  author: string;
  signoffs: string[];
}

/** The email inside a `Name <email>` value, lowercased, or null. */
export function emailOf(value: string): string | null {
  const m = /<([^<>\s]+)>\s*$/.exec(value.trim());
  return m === null ? null : (m[1] as string).toLowerCase();
}

/** Runs git in `cwd`; its standard output, or throws with its standard error. */
function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr || "").trim()}`);
  return r.stdout;
}

/** The commits of head, not of base nor of `exclude`, no merges, without their author's sign-off. */
export function unsigned(
  cwd: string,
  base: string,
  head: string,
  exclude: readonly string[] = [],
): Unsigned[] {
  const SEP = "\u001e";
  const FIELD = "\u001f";
  const out = git(cwd, [
    "log",
    "--no-color",
    "--no-merges",
    `--format=%H${FIELD}%s${FIELD}%an <%ae>${FIELD}%(trailers:key=Signed-off-by,valueonly,separator=%x1d)${SEP}`,
    head,
    "--not",
    base,
    ...exclude,
    "--",
  ]);
  const found: Unsigned[] = [];
  for (const record of out.split(SEP)) {
    const text = record.replace(/^\n+/, "");
    if (text === "") continue;
    const [commit = "", subject = "", author = "", trailers = ""] = text.split(FIELD);
    const signoffs = trailers
      .split("\u001d")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    const mine = emailOf(author);
    if (mine !== null && signoffs.some((s) => emailOf(s) === mine)) continue;
    found.push({ commit, subject, author, signoffs });
  }
  return found;
}

function run(argv: string[]): number {
  const [base, head] = argv;
  const exclude = argv.slice(2);
  if (base === undefined || head === undefined || argv.some((a) => a.startsWith("-"))) {
    process.stderr.write("usage: node scripts/check-dco.ts <base> <head> [<exclude>…]\n");
    return 2;
  }
  let found: Unsigned[];
  try {
    found = unsigned(process.cwd(), base, head, exclude);
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    return 2;
  }
  if (found.length === 0) {
    process.stdout.write(`every commit in ${base}..${head} is signed off by its author\n`);
    return 0;
  }
  process.stdout.write(
    `${found.length} commit(s) without a Signed-off-by from their author (see CONTRIBUTING.md):\n`,
  );
  for (const u of found) {
    const has = u.signoffs.length === 0 ? "none" : u.signoffs.join("; ");
    process.stdout.write(`  ${u.commit.slice(0, 12)} ${u.subject}\n`);
    process.stdout.write(`    author: ${u.author}; Signed-off-by: ${has}\n`);
  }
  process.stdout.write(
    "Sign them off as their author, e.g. `git rebase --signoff <base>` (or `git commit --amend -s` for the last one), then push again.\n",
  );
  return 1;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = run(process.argv.slice(2));
}
