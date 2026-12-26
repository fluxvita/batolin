import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { skillCheck } from "../src/cli/commands/doctor.ts";
import {
  applySkill,
  applySkillForTests,
  planSkillInstall,
  planSkillRemove,
  skillOwner,
  skillState,
  skillText,
} from "../src/cli/skill.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

// batolin's skill in an account's configuration directory (4.13 "会话怎么知道 batolin"): a plain
// file pointing at batolin guide, batolin's own only (its data directory's identifier), never
// written through a symbolic link.

const ID = "0123456789abcdef";
const OTHER = "fedcba9876543210";

function account(t: TestContext): { dir: string; file: string } {
  const dir = join(realpathSync(new Sandbox(t).home), ".claude");
  mkdirSync(dir, { mode: 0o700 });
  return { dir, file: join(dir, "skills", "batolin", "SKILL.md") };
}

function install(dir: string, version = "0.1.0", id = ID) {
  const plan = planSkillInstall(dir, "claude-code", version, id);
  applySkill(plan, dir);
  return plan.result;
}

function remove(dir: string, id: string | null = ID) {
  const plan = planSkillRemove(dir, "claude-code", id);
  applySkill(plan, dir);
  return plan.result;
}

describe("the skill's text (4.13)", () => {
  // Fails if the file is not a skill with name and description, does not carry the version and
  // data directory's identifier, does not send the agent to batolin guide (when its user is away
  // too), or names anything the guide may not (a command that lifts a limit, rules, configuration).
  it("frontmatter, the batolin field, guide; nothing more", () => {
    const text = skillText({ version: "0.1.0", dataId: ID });
    assert.match(
      text,
      /^---\nname: batolin\ndescription: .+\nbatolin: 0\.1\.0 0123456789abcdef\n---\n/,
    );
    assert.deepEqual(skillOwner(text), { version: "0.1.0", dataId: ID });
    // Its first step, whichever of the two the session has (0056).
    assert.match(
      text,
      /a tool named batolin, call it with\naction: guide\. If not, run `batolin guide`/,
    );
    // A copy a person puts in place is nobody's to update or remove, and does not say it is.
    const copy = skillText(null);
    assert.equal(skillOwner(copy), null);
    assert.doesNotMatch(copy, /^batolin: |This file is batolin's/m);
    assert.ok(text.startsWith(copy.slice(0, copy.indexOf("\n---\n"))), "the same description");
    assert.match(copy, /take part as a seat\.\n$/);
    // One line, as frontmatter takes it: nothing in it that would end the value or start another.
    const description = /^description: (.+)$/m.exec(text)?.[1] ?? "";
    assert.doesNotMatch(description, /: | #/);
    assert.match(
      description,
      /if this session is a seat, before your turn ends when the work is done/,
    );
    for (const forbidden of [
      /\bcap\b/,
      /\brules\b/,
      /config\.json/,
      /BATOLIN_CREDENTIAL/,
      /seat (clear|rebind)/,
    ]) {
      assert.doesNotMatch(text, forbidden);
    }
    assert.equal(skillOwner("---\nname: x\n---\nbatolin: 0.1.0 0123456789abcdef\n"), null, "body");
    assert.equal(skillOwner("no frontmatter"), null);
  });
});

describe("putting the skill (hook install, start, account add)", () => {
  // Fails if it is not created (skills/ too, as the configuration directory's mode), is not a
  // plain file, is written again unchanged, or an older one of this data directory is not
  // updated.
  it("added, unchanged, updated", (t) => {
    const a = account(t);
    assert.equal(install(a.dir), "added");
    assert.ok(lstatSync(a.file).isFile());
    assert.equal(statSync(join(a.dir, "skills")).mode & 0o777, 0o700);
    assert.equal(readFileSync(a.file, "utf8"), skillText({ version: "0.1.0", dataId: ID }));
    assert.equal(install(a.dir), "unchanged");
    assert.equal(install(a.dir, "0.2.0"), "updated");
    assert.equal(skillOwner(readFileSync(a.file, "utf8"))?.version, "0.2.0");
  });

  // Fails if another's skill is overwritten: no batolin field, another data directory's, or its
  // directory holding something else.
  it("occupied: left as it was", (t) => {
    const a = account(t);
    mkdirSync(join(a.dir, "skills", "batolin"), { recursive: true });
    for (const theirs of [
      "# my own batolin notes\n",
      skillText({ version: "0.1.0", dataId: OTHER }),
    ]) {
      writeFileSync(a.file, theirs);
      assert.equal(install(a.dir), "occupied");
      assert.equal(readFileSync(a.file, "utf8"), theirs);
    }
    const b = account(t);
    mkdirSync(join(b.dir, "skills", "batolin"), { recursive: true });
    writeFileSync(join(b.dir, "skills", "batolin", "notes.md"), "x");
    assert.equal(install(b.dir), "occupied");
    assert.equal(existsSync(b.file), false);
  });

  // Fails if anything is written through a symbolic link (skills/ into a dotfiles repository,
  // skills/batolin, SKILL.md), or the link or what it points at is changed.
  it("skipped through a symbolic link, the link and its target as they were", (t) => {
    for (const at of ["skills", "batolin", "SKILL.md"]) {
      const a = account(t);
      const target = join(a.dir, "..", `target-${at}`);
      mkdirSync(join(a.dir, "skills", "batolin"), { recursive: true });
      const link =
        at === "skills"
          ? join(a.dir, "skills")
          : at === "batolin"
            ? join(a.dir, "skills", "batolin")
            : a.file;
      if (at === "SKILL.md") writeFileSync(target, "theirs\n");
      else mkdirSync(target);
      // Replace what is there with the link.
      if (at !== "SKILL.md") {
        rmSync(link, { recursive: true });
      }
      symlinkSync(target, link);
      assert.equal(install(a.dir), "skipped", at);
      assert.equal(readlinkSync(link), target, at);
      assert.equal(remove(a.dir), "kept", at);
      if (at === "SKILL.md") assert.equal(readFileSync(target, "utf8"), "theirs\n");
      else
        assert.equal(
          existsSync(join(target, "SKILL.md")) || existsSync(join(target, "batolin")),
          false,
          at,
        );
    }
  });

  // Fails if a host with no skills gets one.
  it("a host without skills: skipped", (t) => {
    const a = account(t);
    assert.equal(planSkillInstall(a.dir, "codex", "0.1.0", ID).result, "skipped");
  });
});

describe("removing the skill (hook uninstall, account rm, uninstall)", () => {
  // Fails if this data directory's is not removed (with its emptied directory), another's or
  // one with no batolin field is, or none there is not unchanged.
  it("removed; kept; unchanged", (t) => {
    const a = account(t);
    assert.equal(remove(a.dir), "unchanged");
    install(a.dir);
    assert.equal(remove(a.dir, OTHER), "kept");
    assert.equal(remove(a.dir, null), "kept", "no identifier here: nothing is ours");
    assert.ok(existsSync(a.file));
    assert.equal(remove(a.dir), "removed");
    assert.equal(existsSync(join(a.dir, "skills", "batolin")), false);
    assert.ok(existsSync(join(a.dir, "skills")), "skills/ itself stays");
  });
});

describe("doctor on the skill (4.13)", () => {
  // Fails if a missing, older, occupied or linked skill is not reported at its level, or a
  // current (or newer) one is.
  it("missing and occupied warn; older informs; current says nothing", (t) => {
    const a = account(t);
    const state = (id: string | null = ID) => skillState(a.dir, "claude-code", "0.2.0", id);
    assert.equal(skillCheck("en", a.dir, state())?.level, "warning");
    install(a.dir, "0.1.0");
    assert.equal(skillCheck("en", a.dir, state())?.level, "info");
    install(a.dir, "0.2.0");
    assert.equal(skillCheck("en", a.dir, state()), null);
    install(a.dir, "0.3.0");
    assert.equal(state(), "current", "a newer one is left");
    assert.equal(skillCheck("en", a.dir, state(OTHER))?.code, "skill_occupied");
    const b = account(t);
    mkdirSync(join(b.dir, "..", "dotfiles"));
    symlinkSync(join(b.dir, "..", "dotfiles"), join(b.dir, "skills"));
    assert.equal(
      skillCheck("en", b.dir, skillState(b.dir, "claude-code", "0.2.0", ID))?.code,
      "skill_linked",
    );
  });
});

describe("the skill after review (4.13)", () => {
  // Fails if an older command line writes over a newer skill (or one whose version cannot be
  // compared), which doctor would call current.
  it("never back to an older version", (t) => {
    const a = account(t);
    install(a.dir, "2.0.0");
    assert.equal(install(a.dir, "1.0.0"), "unchanged");
    assert.equal(skillOwner(readFileSync(a.file, "utf8"))?.version, "2.0.0");
    writeFileSync(
      a.file,
      skillText({ version: "2.0.0", dataId: ID }).replace("batolin: 2.0.0", "batolin: next"),
    );
    assert.equal(install(a.dir, "1.0.0"), "unchanged", "not comparable: left");
  });

  // Fails if a version field with characters outside a version's (an escape sequence) is read.
  it("the version field: a version's characters only", () => {
    assert.equal(skillOwner(`---\nbatolin: 1.0\u001b[31m ${ID}\n---\n`), null);
  });

  // Fails if a FIFO put in place of SKILL.md between the plan and the removal hangs the command
  // (it must fail at once) or is removed.
  it("a FIFO in its place: failed, at once", (t) => {
    const a = account(t);
    install(a.dir);
    const plan = planSkillRemove(a.dir, "claude-code", ID);
    rmSync(a.file);
    execFileSync("mkfifo", [a.file]);
    applySkill(plan, a.dir);
    assert.equal(plan.result, "failed");
    assert.ok(lstatSync(a.file).isFIFO(), "left as it is");
  });

  // Fails if the skill's directory replaced by a link after the checks gets the skill (or a
  // temporary file) written through it.
  it("its directory switched to a link before the write: failed, nothing there", (t) => {
    const a = account(t);
    const elsewhere = join(a.dir, "..", "elsewhere");
    mkdirSync(elsewhere);
    applySkillForTests.beforeWrite = (own) => {
      rmSync(own, { recursive: true });
      symlinkSync(elsewhere, own);
    };
    t.after(() => {
      delete applySkillForTests.beforeWrite;
    });
    assert.equal(install(a.dir), "failed");
    assert.deepEqual(readdirSync(elsewhere), []);
  });

  // Fails if a temporary file left by a write killed halfway makes the account occupied for
  // good, or keeps the directory from going on removal.
  it("a temporary file left behind: not in the way", (t) => {
    const a = account(t);
    const own = join(a.dir, "skills", "batolin");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, ".SKILL.md.batolin-4242.tmp"), "half");
    assert.equal(install(a.dir), "added");
    writeFileSync(join(own, ".SKILL.md.batolin-4243.tmp"), "half");
    assert.equal(remove(a.dir), "removed");
    assert.equal(existsSync(own), false);
  });
});

describe("the configuration directory switched to a link (4.13)", () => {
  // Fails if, the configuration directory replaced by a link after the plan (to a project's
  // .claude, say), the skill or its skills/ is made through the link.
  it("failed, nothing made through it", (t) => {
    const a = account(t);
    const project = join(a.dir, "..", "proj-claude");
    mkdirSync(project);
    const plan = planSkillInstall(a.dir, "claude-code", "0.1.0", ID);
    renameSync(a.dir, `${a.dir}.moved`);
    symlinkSync(project, a.dir);
    applySkill(plan, a.dir);
    assert.equal(plan.result, "failed");
    assert.deepEqual(readdirSync(project), []);
  });
});
