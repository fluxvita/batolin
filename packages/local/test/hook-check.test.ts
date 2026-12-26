// This data directory's hooks in a person's Claude Code settings (4.13): which entries are its
// (the fixed entry, the older forms with its BATOLIN_HOME, never another data directory's), and
// doctor's look at each configuration directory: events without the hook, hooks still written
// the older way. Temporary files only.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { HOOK_EVENTS } from "../src/adapters/claude-code/launch.ts";
import {
  entryHookSettings,
  type HookOwner,
  ownHook,
  planHookInstall,
  planHookUninstall,
  shWords,
} from "../src/adapters/claude-code/user-settings.ts";
import { hookChecks, installedHooks } from "../src/cli/hook-check.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { localParts } from "../src/local/process.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

function tmp(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-hookcheck-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const HOME = "/d/data";
const OTHER = "/d/other";
/** This data directory's owner: not the default one; another data directory's entry known. */
const OWN: HookOwner = {
  home: HOME,
  defaultHome: "/h/.batolin",
  isFixedEntry: (path) => path === `${OTHER}/bin/batolin` || path === `${HOME}/bin/batolin`,
};

/** A settings file with this data directory's hooks (and the person's own one before Stop's). */
function settings(file: string, home = HOME) {
  const hooks = entryHookSettings(home);
  hooks["Stop"]?.unshift({ hooks: [{ type: "command", command: "say done", timeout: 5 }] });
  writeFileSync(file, JSON.stringify({ model: "opus", hooks }));
}

describe("whose hook an entry is", () => {
  // Fails if sh's simple words (quotes, an escaped character, '\'' ) are not split as sh does, or
  // anything a person could have written with expansion or more than one command is read at all.
  it("shWords: as sh splits a simple command", () => {
    assert.deepEqual(shWords("A='x y' /b/batolin hook claude-code Stop"), [
      "A=x y",
      "/b/batolin",
      "hook",
      "claude-code",
      "Stop",
    ]);
    assert.deepEqual(shWords("'/a b'\\''c' x\\ y"), ["/a b'c", "x y"]);
    for (const bad of ['"x"', "$X y", "a; b", "a | b", "a && b", "`x`", "a > b"]) {
      assert.equal(shWords(bad), null, bad);
    }
  });

  // Fails if this data directory's fixed entry is not its, an older form with its BATOLIN_HOME
  // (a batolin program, or a Node.js given batolin's cli/main) is not, an older form without
  // BATOLIN_HOME is taken although this is not the default data directory, another data
  // directory's fixed entry or BATOLIN_HOME is taken, or another event's or program's is.
  it("ownHook: the fixed entry, the older forms; never another data directory's", () => {
    const e = (command: string) => ownHook(command, "Stop", OWN);
    assert.equal(e(`'${HOME}/bin/batolin' hook claude-code Stop`), "entry");
    assert.equal(e(`BATOLIN_HOME=${HOME} /u/bin/batolin hook claude-code Stop`), "older");
    assert.equal(e(`BATOLIN_HOME='${HOME}' /n/node /c/cli/main.ts hook claude-code Stop`), "older");
    assert.equal(e("/u/bin/batolin hook claude-code Stop"), null, "not the default data directory");
    assert.equal(
      ownHook("/u/bin/batolin hook claude-code Stop", "Stop", { ...OWN, defaultHome: HOME }),
      "older",
      "without BATOLIN_HOME: the default data directory's",
    );
    assert.equal(e(`'${OTHER}/bin/batolin' hook claude-code Stop`), null);
    assert.equal(
      ownHook(`'${OTHER}/bin/batolin' hook claude-code Stop`, "Stop", {
        ...OWN,
        defaultHome: HOME,
      }),
      null,
      "another data directory's fixed entry is no older form, even of the default one",
    );
    assert.equal(e(`BATOLIN_HOME=${OTHER} /u/bin/batolin hook claude-code Stop`), null);
    assert.equal(e(`'${HOME}/bin/batolin' hook claude-code SessionStart`), null, "another event");
    assert.equal(e(`BATOLIN_HOME=${HOME} /u/bin/notify hook claude-code Stop`), null);
    assert.equal(e("say done"), null);
  });

  // Fails if, this being the default data directory, another data directory's fixed entry whose
  // file is not there to read (its local process never ran, it was removed, its volume is not
  // mounted) is taken for this one's older form: install would replace it, uninstall remove it.
  // An older form by an absolute path, unquoted, stays this one's.
  it("another data directory's entry, its file gone: never the default one's", () => {
    const own: HookOwner = { home: HOME, defaultHome: HOME, isFixedEntry: () => false };
    const theirs = `'${OTHER}/bin/batolin' hook claude-code Stop`;
    assert.equal(ownHook(theirs, "Stop", own), null);
    assert.equal(ownHook("/usr/local/bin/batolin hook claude-code Stop", "Stop", own), "older");
    const text = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: "command", command: theirs, timeout: 10 }] }] },
    });
    assert.deepEqual(planHookUninstall(text, own), { text: null, changes: [] });
    const installed = JSON.parse(planHookInstall(text, own).text ?? "{}");
    const stops = installed.hooks.Stop.flatMap((g: { hooks: { command: string }[] }) =>
      g.hooks.map((h) => h.command),
    );
    assert.deepEqual(stops, [theirs, `'${HOME}/bin/batolin' hook claude-code Stop`]);
  });

  // Fails if installedHooks finds anything but this data directory's entries, or gives the wrong
  // form; or an unreadable file is not simply none.
  it("installedHooks: this data directory's entries only, each with its form", () => {
    const hooks = entryHookSettings(HOME);
    hooks["Stop"]?.push(
      { hooks: [{ type: "command", command: "say done", timeout: 5 }] },
      {
        hooks: [
          { type: "command", command: `'${OTHER}/bin/batolin' hook claude-code Stop`, timeout: 10 },
        ],
      },
    );
    const older = `BATOLIN_HOME=${HOME} /u/bin/batolin hook claude-code SessionStart`;
    hooks["SessionStart"] = [{ hooks: [{ type: "command", command: older, timeout: 10 }] }];
    const found = installedHooks(JSON.stringify({ hooks }), OWN);
    assert.deepEqual(
      found.map((h) => [h.event, h.form]),
      [["SessionStart", "older"], ...HOOK_EVENTS.slice(1).map((e) => [e, "entry"])],
    );
    assert.deepEqual(installedHooks("{ nope", OWN), []);
  });
});

describe("hookChecks", () => {
  // Fails if a directory that is not there gives warnings; no file, a file without this data
  // directory's hooks, or one missing an event is not one hook_missing naming the missing events
  // with batolin start; hooks of the fixed entry give any; or an older form is not pointed out.
  it("missing events with batolin start; the older form; all well: nothing", (t) => {
    const dir = tmp(t);
    const file = join(dir, "settings.json");
    assert.deepEqual(
      hookChecks("en", join(dir, "nowhere"), OWN),
      [],
      "no directory, nothing to say",
    );
    const none = hookChecks("en", dir, OWN);
    assert.deepEqual(
      none.map((w) => w.kind),
      ["hook_missing"],
    );
    assert.match(
      none[0]?.message ?? "",
      new RegExp(
        `hook for ${HOOK_EVENTS.join(", ")} is not in .*settings\\.json.*; run batolin start$`,
      ),
    );
    settings(file, OTHER);
    assert.deepEqual(
      hookChecks("en", dir, OWN).map((w) => w.kind),
      ["hook_missing"],
      "another data directory's hooks are not this one's",
    );
    settings(file);
    assert.deepEqual(hookChecks("en", dir, OWN), [], "all well");
    const older = entryHookSettings(HOME);
    older["Stop"] = [
      {
        hooks: [
          {
            type: "command",
            command: `BATOLIN_HOME=${HOME} /u/bin/batolin hook claude-code Stop`,
            timeout: 10,
          },
        ],
      },
    ];
    delete older["StopFailure"];
    writeFileSync(file, JSON.stringify({ hooks: older }));
    const found = hookChecks("en", dir, OWN);
    assert.deepEqual(
      found.map((w) => w.kind),
      ["hook_missing", "hook_older"],
    );
    assert.match(found[0]?.message ?? "", /hook for StopFailure is not in/);
    assert.match(
      found[1]?.message ?? "",
      /hook for Stop in .* is written the older way.*run batolin start/,
    );
  });

  // Fails if a missing hook in a settings.json that is a symbolic link points at batolin start
  // (which leaves it alone) rather than hook print, or in one install cannot read (not JSON, hooks
  // not shaped as the host's) at batolin start rather than at fixing the file first.
  it("a symbolic link: hook print; a file install cannot read: fix it first", (t) => {
    const dir = tmp(t);
    const file = join(dir, "settings.json");
    const target = join(dir, "elsewhere.json");
    writeFileSync(target, "{}");
    symlinkSync(target, file);
    assert.match(hookChecks("en", dir, OWN)[0]?.message ?? "", /symbolic link.*batolin hook print/);
    rmSync(file);
    for (const text of ["{ nope", '{"hooks": []}']) {
      writeFileSync(file, text);
      assert.match(
        hookChecks("en", dir, OWN)[0]?.message ?? "",
        /cannot read it .*fix the file first/,
        text,
      );
    }
  });
});

// Fails if doctor looks only at the command's own configuration directory and not also at the
// accounts config.json lists (adapters.claude-code env and scan), reports a listed directory
// that is not there, reports the same directory twice, or does not tell an older form apart.
it("doctor: every account config.json lists, each once; the older form", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const home = tmp(t);
  const own = join(home, ".claude");
  const work = join(home, ".claude-work");
  const old = join(home, ".claude-old");
  for (const d of [own, work, old]) mkdirSync(d);
  writeFileSync(
    join(sb.home, "config.json"),
    JSON.stringify({
      version: 1,
      adapters: {
        "claude-code": {
          builtin: false,
          env: { CLAUDE_CONFIG_DIR: work },
          scan: [
            { CLAUDE_CONFIG_DIR: work },
            { CLAUDE_CONFIG_DIR: old },
            { CLAUDE_CONFIG_DIR: join(home, ".claude-gone") },
            {},
          ],
        },
      },
    }),
    { mode: 0o600 },
  );
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  settings(join(own, "settings.json"), sb.home);
  const older = entryHookSettings(sb.home);
  older["Stop"] = [
    {
      hooks: [
        {
          type: "command",
          command: `BATOLIN_HOME=${sb.home} /u/bin/batolin hook claude-code Stop`,
          timeout: 10,
        },
      ],
    },
  ];
  writeFileSync(join(old, "settings.json"), JSON.stringify({ hooks: older }));
  const stdout = new PassThrough();
  const out: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  await main(
    ["doctor", "--json"],
    {
      env: { BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout,
      stderr: new PassThrough(),
    },
    COMMANDS,
  );
  const json = JSON.parse(out.join(""));
  // The entry the local process wrote is hook-entry.test.ts's: its paths are this machine's.
  const hooks = json.checks.filter(
    (w: { code: string }) => w.code.startsWith("hook_") && w.code !== "hook_entry",
  );
  assert.deepEqual(
    hooks.map((w: { code: string; message: string }) => [w.code, w.message.split(":")[0]]),
    [
      [
        "hook_missing",
        `batolin's hook for ${HOOK_EVENTS.join(", ")} is not in ${join(work, "settings.json")}`,
      ],
      [
        "hook_older",
        `batolin's hook for Stop in ${join(old, "settings.json")} is written the older way (it does not run the data directory's fixed entry, and breaks when its program goes)`,
      ],
    ],
    JSON.stringify(hooks),
  );
});
