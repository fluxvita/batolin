import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { readAcls } from "../src/acl.ts";
import { LocalUnavailable } from "../src/client.ts";
import {
  checkAncestorEntry,
  checkHome,
  checkHomeEntry,
  HOME_ENV,
  MAX_SOCKET_PATH_BYTES,
  pathsFor,
  prepareHome,
  testHooks,
  UnsafeHomeError,
} from "../src/home.ts";
import {
  assertNotRoot,
  connect,
  identity,
  inProcess,
  LOCAL_MAIN,
  removeTree,
  Sandbox,
} from "./helpers.ts";

assertNotRoot();

const macos = process.platform === "darwin";

/** A fresh directory, given by its real path. */
function scratch(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-h-")));
  t.after(() => removeTree(dir));
  return dir;
}

function refused(fn: () => void, pattern: RegExp): void {
  assert.throws(fn, (err: unknown) => err instanceof UnsafeHomeError && pattern.test(err.message));
}

function addAcl(path: string, entry: string): void {
  execFileSync("/bin/chmod", ["+a", entry, path]);
}

describe("data directory: path and creation", () => {
  // Fails if a missing directory is not created owner-only, or the real path is not returned.
  it("creates a missing directory, one level, mode 0700", (t) => {
    const dir = scratch(t);
    const checked = prepareHome(join(dir, "home"));
    assert.equal(checked.path, join(dir, "home"));
    assert.equal(statSync(checked.path).mode & 0o777, 0o700);
  });

  // Fails if a directory that is not empty right after creation (someone got files in
  // between) is accepted.
  it("refuses a newly created directory that is not empty", (t) => {
    const dir = scratch(t);
    testHooks.afterCreate = (path) => writeFileSync(join(path, "planted"), "");
    t.after(() => {
      testHooks.afterCreate = null;
    });
    refused(
      () => prepareHome(join(dir, "home")),
      /was not empty right after it was created \(planted\)/,
    );
  });

  // Fails if the filesystem check is not applied to an existing directory, or to the parent
  // before a new one is created. (The filesystem lookup is mocked; its parsing is tested in
  // fstype.test.ts.)
  it("refuses a filesystem that does not decide permissions by owner", (t) => {
    const dir = scratch(t);
    const seen: string[] = [];
    testHooks.fileSystemProblem = (path) => {
      seen.push(path);
      return "a msdos filesystem (/Volumes/USB), which does not decide permissions by owner";
    };
    t.after(() => {
      testHooks.fileSystemProblem = null;
    });
    refused(() => checkHome(dir), /is on a msdos filesystem/);
    refused(() => prepareHome(join(dir, "home")), /is on a msdos filesystem/);
    assert.equal(existsSync(join(dir, "home")), false, "nothing created");
    assert.deepEqual(seen, [dir, dir]);
  });

  // Fails if missing parents are created instead of refused.
  it("refuses a missing parent and creates nothing", (t) => {
    const dir = scratch(t);
    refused(
      () => prepareHome(join(dir, "a", "home")),
      /parent of the data directory.* does not exist/,
    );
    assert.equal(existsSync(join(dir, "a")), false);
  });

  // Fails if an existing directory is modified rather than only checked.
  it("checks an existing directory without changing it", (t) => {
    const home = scratch(t);
    chmodSync(home, 0o700);
    const before = statSync(home);
    prepareHome(home);
    checkHome(home);
    assert.equal(statSync(home).ctimeMs, before.ctimeMs);
  });

  // Fails if a symbolic link is not resolved to the real path before the checks.
  it("resolves a symbolic link and checks its target", (t) => {
    const dir = scratch(t);
    mkdirSync(join(dir, "real"), { mode: 0o700 });
    symlinkSync(join(dir, "real"), join(dir, "link"));
    assert.equal(checkHome(join(dir, "link")).path, join(dir, "real"));
    chmodSync(join(dir, "real"), 0o755);
    refused(() => checkHome(join(dir, "link")), new RegExp(`${dir}/real has mode 0755`));
  });

  // Fails if a link that leads through an unsafe directory passes because the link's own
  // path looks safe.
  it("checks the ancestors of the resolved path", (t) => {
    const dir = scratch(t);
    mkdirSync(join(dir, "open", "real"), { recursive: true, mode: 0o700 });
    chmodSync(join(dir, "open"), 0o777);
    symlinkSync(join(dir, "open", "real"), join(dir, "link"));
    refused(() => checkHome(join(dir, "link")), new RegExp(`${dir}/open, above .* has mode 0777`));
    chmodSync(join(dir, "open"), 0o700);
  });

  // Fails if a dangling symbolic link gives a raw error instead of a refusal.
  it("refuses a dangling symbolic link", (t) => {
    const dir = scratch(t);
    symlinkSync(join(dir, "nowhere"), join(dir, "home"));
    refused(() => prepareHome(join(dir, "home")), /dangling symbolic link/);
  });

  // Fails if a file in place of the directory, or of a parent, gives a raw error or passes.
  it("refuses a file in place of the directory or a parent", (t) => {
    const file = join(scratch(t), "file");
    writeFileSync(file, "");
    refused(() => prepareHome(file), /is not a directory/);
    refused(() => prepareHome(join(file, "home")), /cannot resolve the data directory .*ENOTDIR/);
  });

  // Fails if the socket path limit is measured on the given path rather than the resolved one,
  // or a too-long path is not refused up front.
  it("refuses a socket path over the limit, measured on the resolved path", (t) => {
    const dir = scratch(t);
    const long = join(dir, "d".repeat(MAX_SOCKET_PATH_BYTES - dir.length));
    refused(
      () => prepareHome(long),
      new RegExp(`over this platform's limit of ${MAX_SOCKET_PATH_BYTES}`),
    );
    assert.equal(existsSync(long), false);
    mkdirSync(long, { mode: 0o700 });
    const short = join(dir, "s");
    symlinkSync(long, short);
    assert.ok(Buffer.byteLength(pathsFor(short).socket) <= MAX_SOCKET_PATH_BYTES);
    refused(() => checkHome(short), /over this platform's limit/);
    const fits = join(
      dir,
      "d".repeat(MAX_SOCKET_PATH_BYTES - dir.length - "/batolin.sock".length - 1),
    );
    assert.equal(Buffer.byteLength(pathsFor(fits).socket), MAX_SOCKET_PATH_BYTES);
    prepareHome(fits);
  });
});

describe("data directory: owner and permissions", () => {
  // Fails if a directory owned by another user is accepted (simulated with another euid).
  it("refuses a directory owned by another user", (t) => {
    const home = scratch(t);
    const st = lstatSync(home);
    refused(
      () => checkHomeEntry(home, st, st.uid + 1, null),
      new RegExp(`owned by uid ${st.uid}, not by the effective user`),
    );
  });

  // Fails if any single group or other permission bit slips through, or the check fixes it.
  it("refuses each group and other permission bit", (t) => {
    const home = scratch(t);
    for (const bit of [0o040, 0o020, 0o010, 0o004, 0o002, 0o001]) {
      const mode = 0o700 | bit;
      chmodSync(home, mode);
      refused(() => checkHome(home), new RegExp(`has mode 0${mode.toString(8)}; group and other`));
      refused(() => prepareHome(home), /group and other must have no permissions/);
      assert.equal(statSync(home).mode & 0o777, mode, "the mode is left for the user to fix");
    }
  });

  // Fails if an ancestor writable by group or other without the sticky bit is accepted.
  it("refuses an ancestor writable by group or other without the sticky bit", (t) => {
    const dir = scratch(t);
    for (const mode of [0o775, 0o757, 0o777]) {
      chmodSync(dir, mode);
      refused(
        () => prepareHome(join(dir, "home")),
        new RegExp(`has mode 0${mode.toString(8)}: group or other can write`),
      );
    }
    chmodSync(dir, 0o700);
  });

  // Fails if a writable ancestor with the sticky bit (like /tmp) is refused.
  it("accepts a writable ancestor with the sticky bit", (t) => {
    const dir = scratch(t);
    chmodSync(dir, 0o1777);
    prepareHome(join(dir, "home"));
    chmodSync(dir, 0o700);
  });

  // Fails if an ancestor owned by someone other than the user or root is accepted, or a
  // root-owned one is refused (simulated with another euid).
  it("refuses an ancestor owned by another user, accepts root", (t) => {
    const dir = scratch(t);
    const st = lstatSync(dir);
    refused(
      () => checkAncestorEntry(dir, st, st.uid + 1),
      new RegExp(`is owned by uid ${st.uid}, neither the effective user`),
    );
    checkAncestorEntry("/", lstatSync("/"), st.uid + 1);
  });
});

describe("data directory: ACLs (macOS)", {
  skip: !macos && "ACLs are checked on macOS only",
}, () => {
  // Fails if an ACL allowing someone else into the directory passes on owner-only bits.
  it("refuses an allow entry for someone else on the directory", (t) => {
    const home = scratch(t);
    addAcl(home, "everyone allow search,list");
    refused(
      () => checkHome(home),
      /has an ACL entry allowing someone else in \(group:everyone allow/,
    );
  });

  // Fails if a deny entry (macOS home directories carry one by default) is refused.
  it("accepts a deny entry, and the owner's own entry", (t) => {
    const home = scratch(t);
    addAcl(home, "everyone deny delete");
    addAcl(home, `user:${execFileSync("id", ["-un"], { encoding: "utf8" }).trim()} allow list`);
    checkHome(home);
  });

  // Fails if an ancestor's ACL letting someone else add or delete entries is accepted.
  it("refuses an ancestor entry that lets someone else modify it", (t) => {
    const dir = scratch(t);
    addAcl(dir, "group:staff allow add_file,delete_child");
    refused(
      () => prepareHome(join(dir, "home")),
      /above the data directory, has an ACL entry letting someone else change it/,
    );
  });

  // Fails if an ancestor entry that applies only to children (only_inherit) is ignored: it
  // would let someone else modify the data directory once created inside it.
  it("refuses an ancestor entry that applies only to children", (t) => {
    const dir = scratch(t);
    addAcl(dir, "group:staff allow add_file,delete_child,only_inherit,directory_inherit");
    refused(
      () => prepareHome(join(dir, "home")),
      /letting someone else change it \(group:staff allow .*only_inherit/,
    );
  });

  // Fails if an ancestor entry that only lets others look is refused.
  it("accepts an ancestor entry that only lets others list and search", (t) => {
    const dir = scratch(t);
    addAcl(dir, "everyone allow list,search");
    prepareHome(join(dir, "home"));
  });

  // Fails if a new directory keeps the ACL entries it inherits from its parent.
  it("drops inherited entries from a directory it creates", (t) => {
    const dir = scratch(t);
    addAcl(dir, "everyone allow list,search,file_inherit,directory_inherit");
    const checked = prepareHome(join(dir, "home"));
    assert.deepEqual(readAcls([checked.path]), [[]]);
  });
});

describe("the local process refuses an unsafe data directory", () => {
  const cases: [string, (home: string) => void, RegExp][] = [
    ["mode 0750", (home) => chmodSync(home, 0o750), /has mode 0750/],
    ["mode 0701", (home) => chmodSync(home, 0o701), /has mode 0701/],
  ];
  if (macos) {
    cases.push(["an ACL allow entry", (home) => addAcl(home, "everyone allow list"), /ACL entry/]);
  }
  // Fails if the local process starts on (or creates anything in) a directory that fails the
  // check, or exits without saying why.
  for (const [label, prepare, reason] of cases) {
    it(`refuses ${label} and creates nothing`, async (t) => {
      // No config.json: the directory must stay empty.
      const sb = new Sandbox(t, { config: false });
      prepare(sb.home);
      const run = sb.spawn(LOCAL_MAIN);
      const timer = setTimeout(() => run.child.kill("SIGKILL"), 5000); // a process that started
      const r = await run.done.finally(() => clearTimeout(timer));
      assert.equal(r.code, 1);
      assert.match(r.stderr, /^batolin: refusing to start: /);
      assert.match(r.stderr, reason);
      chmodSync(sb.home, 0o700);
      assert.deepEqual(readdirSync(sb.home), [], "no socket, lock or log was created");
    });
  }

  // Fails if a too-long socket path crashes the local process instead of a stated refusal.
  it("refuses a socket path over the limit", async (t) => {
    const sb = new Sandbox(t);
    const home = join(sb.home, "d".repeat(MAX_SOCKET_PATH_BYTES));
    const r = await sb.spawn(LOCAL_MAIN, { [HOME_ENV]: home }).done;
    assert.equal(r.code, 1);
    assert.match(
      r.stderr,
      /^batolin: refusing to start: the socket path .* over this platform's limit/,
    );
    await assert.rejects(connect(home), /over this platform's limit/);
    assert.equal(existsSync(home), false);
  });

  // Fails if a client starts a local process on a bad directory (and then times out) instead
  // of reporting the reason at once.
  it("a client reports the reason instead of starting a process", async (t) => {
    const sb = new Sandbox(t);
    chmodSync(sb.home, 0o770);
    const started = Date.now();
    await assert.rejects(connect(sb.home), (err: unknown) => {
      return err instanceof UnsafeHomeError && /has mode 0770/.test(err.message);
    });
    assert.ok(Date.now() - started < 1000, "fails fast, without waiting for a spawn");
    assert.equal(existsSync(sb.paths.spawnLock), false);
    chmodSync(sb.home, 0o700);
  });

  // Fails if a client connects to a socket in a directory that fails the check: someone else
  // could have prepared both to collect what clients send.
  it("a client does not connect to a socket in an unsafe directory", async (t) => {
    const sb = new Sandbox(t);
    let accepted = 0;
    const fake = createServer((s) => {
      accepted++;
      s.end(`${JSON.stringify({ rid: 1, ok: true })}\n`);
    });
    await new Promise<void>((resolve) => fake.listen(sb.paths.socket, resolve));
    t.after(() => fake.close());
    chmodSync(sb.home, 0o777);
    for (const autospawn of [true, false]) {
      await assert.rejects(
        connect(sb.home, { autospawn }),
        (err: unknown) => err instanceof UnsafeHomeError && /has mode 0777/.test(err.message),
      );
    }
    assert.equal(accepted, 0, "nothing connected to the fake socket");
    chmodSync(sb.home, 0o700);
  });

  // Fails if a client without autospawn reports a missing data directory as unsafe, or creates it.
  it("a client without autospawn finds nothing running in a missing directory", async (t) => {
    const home = join(scratch(t), "missing");
    await assert.rejects(connect(home, { autospawn: false }), LocalUnavailable);
    assert.equal(existsSync(home), false);
  });

  // Fails if the identity checked before the bind is not compared after entering the
  // directory (a directory replaced between check and bind would then be served).
  it("refuses to serve a directory that is not the one checked", async (t) => {
    const sb = new Sandbox(t);
    const local = inProcess(t, sb);
    const id = identity(sb.home);
    await assert.rejects(
      local.start({ ...id, ino: id.ino + 1n }),
      (err: unknown) =>
        err instanceof UnsafeHomeError && /was replaced after entering it/.test(err.message),
    );
    assert.equal(existsSync(sb.paths.socket), false);
    await local.start(id);
    assert.ok(statSync(sb.paths.socket).isSocket());
    assert.equal(dirname(sb.paths.socket), sb.home);
  });

  // Fails if the check after bind does not compare the directory by its path: a directory
  // swapped in between bind and that check would be the one clients reach.
  it("refuses when the directory is swapped right after bind", async (t) => {
    const sb = new Sandbox(t);
    t.after(() => {
      testHooks.afterBind = null;
      removeTree(`${sb.home}-old`);
    });
    testHooks.afterBind = (home) => {
      renameSync(home, `${home}-old`);
      mkdirSync(home, { mode: 0o700 });
    };
    await assert.rejects(
      inProcess(t, sb).start(identity(sb.home)),
      (err: unknown) =>
        err instanceof UnsafeHomeError &&
        /was replaced after creating the socket/.test(err.message),
    );
  });

  // Fails if the socket's type is not checked after bind: something else put in its place
  // would be left for clients.
  it("refuses when the socket is replaced right after bind", async (t) => {
    const sb = new Sandbox(t);
    t.after(() => {
      testHooks.afterBind = null;
    });
    testHooks.afterBind = (home) => {
      rmSync(join(home, "batolin.sock"));
      writeFileSync(join(home, "batolin.sock"), "");
    };
    await assert.rejects(
      inProcess(t, sb).start(identity(sb.home)),
      (err: unknown) =>
        err instanceof UnsafeHomeError && /batolin\.sock is not a socket/.test(err.message),
    );
  });

  // Fails if the socket's owner is not checked after bind (simulated: the check runs as
  // another euid), or a socket with a second link passes.
  for (const [label, hook, reason] of [
    [
      "another owner",
      (t: TestContext) => {
        const real = process.geteuid as () => number;
        process.geteuid = () => real() + 1;
        t.after(() => {
          process.geteuid = real;
        });
      },
      /batolin\.sock is owned by uid/,
    ],
    [
      "a second link",
      (_t: TestContext, home: string) => {
        linkSync(join(home, "batolin.sock"), join(home, "other"));
      },
      /batolin\.sock has 2 hard links/,
    ],
  ] as const) {
    it(`refuses a socket with ${label} right after bind`, async (t) => {
      const sb = new Sandbox(t);
      t.after(() => {
        testHooks.afterBind = null;
      });
      testHooks.afterBind = (home) => hook(t, home);
      const local = inProcess(t, sb);
      await assert.rejects(
        local.start(identity(sb.home)),
        (err: unknown) => err instanceof UnsafeHomeError && reason.test(err.message),
      );
    });
  }
});
