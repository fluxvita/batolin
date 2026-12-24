import assert from "node:assert/strict";
import { test } from "node:test";
import { lastSaid } from "../src/cli/commands/dsh-account.ts";

// Fails if a person is shown the source line, the stack or the version Node.js prints with an error
// nobody caught, and not the error's own sentence; or what a program said plainly is lost.
test("what a program said of its failure: its sentence, not its stack", () => {
  const uncaught = [
    "file:///opt/lib/node_modules/@deepseek-ai/dsh/lib/index.js:2539",
    '\tif (name === "" || name === "node_modules") throw new Error(`dsh: invalid profile name`);',
    "\t                                                  ^",
    "",
    'Error: dsh: invalid profile name "node_modules"',
    "    at resolveProfileDir (file:///opt/lib/index.js:2539:142)",
    "    at async main (file:///opt/lib/bin.js:10:3)",
    "    at <anonymous>",
    "",
    "Node.js v26.13.1",
    "",
  ].join("\n");
  assert.equal(lastSaid(uncaught), 'dsh: invalid profile name "node_modules"');
  const caused = [
    "x.js:1",
    "Error: cannot add the plugin",
    "    at f (x.js:1:1) {",
    "  [cause]: Error: ENOENT: no such file or directory, open 'package.json'",
    "      at g (x.js:2:2) {",
    "    errno: -2,",
    "    code: 'ENOENT'",
    "  }",
    "}",
  ].join("\r\n");
  assert.equal(lastSaid(caused), "ENOENT: no such file or directory, open 'package.json'");
  assert.equal(lastSaid("TypeError [ERR_X]: bad value {\n  code: 'ERR_X'\n}\n"), "bad value");
  assert.equal(lastSaid("no network\n  try again\n"), "no network try again");
  assert.equal(lastSaid("\n \n"), "");
  assert.equal(lastSaid(`Error: ${"x".repeat(900)}`).length, 400);
});
