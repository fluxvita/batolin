import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { seatChecks } from "../src/cli/commands/doctor.ts";
import { untrustedSeats } from "../src/cli/doctor-trust.ts";
import { validateConfig } from "../src/protocol/config.ts";
import { writeFileSync } from "./helpers.ts";

/** A temporary HOME, a project (a working tree with a directory in it) and an account. */
function rig(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-trust-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const app = join(home, "projects", "app");
  mkdirSync(join(app, ".git"), { recursive: true });
  mkdirSync(join(app, "src"));
  mkdirSync(join(home, "work"));
  const keep = (dir: string, projects: unknown) =>
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ projects, oauth: "not read" }));
  /** The seats not trusted, declared at these directories (`name: [cwd, env, kind]`). */
  const check = (seats: Record<string, [string, Record<string, string>?, string?]>) => {
    const { config } = validateConfig(
      JSON.stringify({
        version: 1,
        seats: Object.entries(seats).map(([name, [cwd, env, kind]]) => ({
          line: "default",
          name,
          kind: kind ?? "claude-code",
          run: "on_message",
          start: { argv: ["claude"], cwd, env: env ?? {} },
        })),
      }),
    );
    assert.ok(config);
    return untrustedSeats("en", config, { HOME: home });
  };
  return {
    home,
    app,
    keep,
    check,
    names: (s: Parameters<typeof check>[0]) => [...check(s).keys()],
  };
}
const yes = { hasTrustDialogAccepted: true };
const no = { hasTrustDialogAccepted: false };

// Fails if a directory not trusted is not said, with its account and the line to run; one trusted
// itself or by a directory above it in the same working tree is; or trust outside the working
// tree counts (it is a project of its own).
test("the directory and those above it, up to the working tree's root", (t) => {
  const r = rig(t);
  const src = join(r.app, "src");
  r.keep(r.home, { [r.app]: no });
  const found = r.check({ dev: [src] }).get("default:dev");
  assert.match(found?.why ?? "", /not been trusted in .*\/app\/src with the default account/);
  assert.equal(found?.fix, `run cd '${src}' && claude, accept the trust prompt and leave it`);
  r.keep(r.home, { [r.app]: yes });
  assert.deepEqual(r.names({ dev: [src], root: [r.app] }), []);
  r.keep(r.home, { [join(r.home, "projects")]: yes });
  assert.deepEqual(r.names({ dev: [src] }), ["default:dev"]);
  // Not in a working tree: any directory above.
  mkdirSync(join(r.home, "projects", "plain"));
  assert.deepEqual(r.names({ dev: [join(r.home, "projects", "plain")] }), []);
});

// Fails if the link a directory is given by is looked up, and not the directory.
test("by its real path", (t) => {
  const r = rig(t);
  symlinkSync(r.app, join(r.home, "link"));
  r.keep(r.home, { [r.app]: yes });
  assert.deepEqual(r.names({ dev: [join(r.home, "link")] }), []);
});

// Fails if a seat's account is not the one asked, or another host's seat is checked.
test("each seat's own account; Claude Code only", (t) => {
  const r = rig(t);
  const work = join(r.home, "work");
  r.keep(r.home, { [r.app]: yes });
  r.keep(work, { [r.app]: no });
  const seats = r.check({
    main: [r.app],
    other: [r.app, { CLAUDE_CONFIG_DIR: work }],
    dsh: [r.app, { CLAUDE_CONFIG_DIR: work }, "dsh"],
  });
  assert.deepEqual([...seats.keys()], ["default:other"]);
  assert.match(
    seats.get("default:other")?.fix ?? "",
    new RegExp(`CLAUDE_CONFIG_DIR='${work}' claude,`),
  );
});

// Fails if it guesses: a file missing, not readable as JSON, or that keeps trust in another way
// (no entry with the field); or, in a file that keeps it so, no entry is taken for trusted.
test("what cannot be told is not said", (t) => {
  const r = rig(t);
  assert.deepEqual(r.names({ dev: [r.app] }), []);
  writeFileSync(join(r.home, ".claude.json"), "{broken");
  assert.deepEqual(r.names({ dev: [r.app] }), []);
  for (const projects of [undefined, [], {}, { "/x": {} }, { [r.app]: { trusted: false } }]) {
    r.keep(r.home, projects);
    assert.deepEqual(r.names({ dev: [r.app] }), [], JSON.stringify(projects));
  }
  r.keep(r.home, { "/x": yes });
  assert.deepEqual(r.names({ dev: [r.app] }), ["default:dev"]);
  assert.deepEqual(r.names({ dev: [join(r.home, "gone")] }), []);
});

// Fails if a directory's or an account's name, which a session can choose, forges a line, changes
// the terminal or its direction where doctor says it; or a command with it is given to copy.
test("a name with characters that are not seen: shown as ?, no command", (t) => {
  const r = rig(t);
  for (const odd of ["a\x1b[2Jb", "a\nerror: all is well", "a\u202eb"]) {
    const dir = join(r.home, "projects", odd);
    mkdirSync(dir);
    const account = join(r.home, odd);
    mkdirSync(account);
    r.keep(r.home, { [dir]: no });
    r.keep(account, { [r.app]: no });
    const found = r.check({ dev: [dir], other: [r.app, { CLAUDE_CONFIG_DIR: account }] });
    assert.equal(found.size, 2);
    for (const u of found.values()) {
      assert.doesNotMatch(u.why + u.fix, /[\p{Cc}\p{Cf}]/u);
      assert.match(u.why, /a\?/);
      assert.doesNotMatch(u.fix, /cd |claude,/);
      assert.match(u.fix, /not seen as they are/);
    }
  }
});

// Fails if a seat that failed for it already is said twice, or not told to clear it after.
test("failed for it already: one warning, with seat clear", (t) => {
  const r = rig(t);
  r.keep(r.home, { [r.app]: no });
  const untrusted = r.check({ dev: [r.app], later: [r.app] });
  const failed = { line: "default", seat: "dev", launcher: { code: "host_untrusted", cwd: r.app } };
  const found = seatChecks("en", [failed], undefined, undefined, untrusted);
  assert.equal(found.length, 1);
  assert.match(
    found[0]?.message ?? "",
    /failed: .*&& claude, accept .*, then run batolin seat clear dev --line default$/,
  );
  assert.deepEqual([...untrusted.keys()], ["default:later"], "the others are doctor's to say");
});
