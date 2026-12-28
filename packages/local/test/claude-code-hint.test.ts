import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import {
  hintCommand,
  selfCommand,
  sessionHint,
  shellWords,
} from "../src/adapters/claude-code/hook/output.ts";
import { main } from "../src/cli/main.ts";
// HOME is a throwaway one: the hook looks at the data directory.
import "./helpers.ts";

// The batolin command the session-start hint names (4.13 as of !268): `batolin` when it is on
// the session's PATH, else the command the hook itself runs, quoted as a shell would need.

// Fails if a word that needs quoting is not quoted, or one that cannot be shown safely (a
// control character, a quote) is shown.
test("shellWords: as they are, quoted, or not at all", () => {
  assert.equal(
    shellWords(["/usr/bin/node", "/opt/batolin/cli.ts"]),
    "/usr/bin/node /opt/batolin/cli.ts",
  );
  assert.equal(
    shellWords(["/Users/alice/Library/Application Support/node", "/x/cli.ts"]),
    "'/Users/alice/Library/Application Support/node' /x/cli.ts",
  );
  assert.equal(shellWords(["/x/it's"]), null);
  assert.equal(shellWords(["/x/a\nb"]), null);
  assert.equal(shellWords([""]), null);
  assert.equal(shellWords([]), null);
});

// Fails if the hint does not name batolin when it is on the session's PATH, or the hook's own
// command when it is not, or names a command that cannot be shown.
test("hintCommand and the hint: batolin on PATH, else the hook's own command", () => {
  const self = ["/usr/local/bin/node", "/opt/batolin/packages/local/src/cli/main.ts"];
  assert.equal(hintCommand(true, self), "batolin");
  assert.equal(hintCommand(false, self), self.join(" "));
  assert.equal(hintCommand(false, ["/x/it's"]), "batolin");
  assert.match(
    sessionHint({ kind: "unclaimed", line: "default" }, hintCommand(false, self)),
    /run: \/usr\/local\/bin\/node \/opt\/batolin\/packages\/local\/src\/cli\/main\.ts guide/,
  );
});

// Fails if the hook's own command is not the shim's path when the shim passed it on
// (BATOLIN_ENTRY, !277), or a relative or missing one is taken instead of Node.js and the entry.
test("selfCommand: the shim's path from BATOLIN_ENTRY, else Node.js and the entry", () => {
  const node = "/usr/local/bin/node";
  const main = "/opt/batolin/packages/local/src/cli/main.ts";
  assert.deepEqual(selfCommand({ BATOLIN_ENTRY: "/home/alice/.local/bin/batolin" }, node, main), [
    "/home/alice/.local/bin/batolin",
  ]);
  assert.deepEqual(selfCommand({}, node, main), [node, main]);
  assert.deepEqual(selfCommand({ BATOLIN_ENTRY: "batolin" }, node, main), [node, main]);
  assert.equal(
    hintCommand(
      false,
      selfCommand({ BATOLIN_ENTRY: "/home/alice/.local/bin/batolin" }, node, main),
    ),
    "/home/alice/.local/bin/batolin",
  );
});

// Fails if the hook command, run by the shim (BATOLIN_ENTRY) in a session whose PATH has no
// batolin, does not name the shim in the session-start hint.
test("the hook command names the shim when batolin is not on the session's PATH", async () => {
  const out = new PassThrough();
  const text: string[] = [];
  out.on("data", (d: Buffer) => text.push(d.toString()));
  const input = JSON.stringify({
    session_id: "37e39487-0594-427d-901d-fde89620dd6d",
    transcript_path: "/home/alice/.claude/projects/p/x.jsonl",
    cwd: "/home/alice/project",
    hook_event_name: "SessionStart",
    source: "startup",
  });
  const code = await main(["hook", "claude-code", "SessionStart"], {
    env: {
      PATH: "/nonexistent",
      BATOLIN_ENTRY: "/home/alice/.local/bin/batolin",
      CLAUDE_CODE_SESSION_ID: "37e39487-0594-427d-901d-fde89620dd6d",
    },
    stdin: Readable.from([input]),
    stdout: out,
    stderr: new PassThrough(),
  });
  assert.equal(code, 0);
  const hint = JSON.parse(text.join("")).hookSpecificOutput.additionalContext;
  assert.match(hint, /run: \/home\/alice\/\.local\/bin\/batolin guide/);
});
