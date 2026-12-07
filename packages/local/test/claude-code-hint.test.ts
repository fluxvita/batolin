import assert from "node:assert/strict";
import { test } from "node:test";
import { hintCommand, sessionHint, shellWords } from "../src/adapters/claude-code/hook/output.ts";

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
