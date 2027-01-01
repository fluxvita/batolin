// What batolin says when it refuses a command or request from a session (4.2): the refusal is for
// the person, who runs it in their own terminal. It never tells how to get around the guardrail
// (clearing the session's variables, unsetting them): an agent reading it would do just that.
// Every string literal of the sources that says a command is for operators, or names a session's
// variables or terminal, is checked.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ofCommand } from "../src/cli/main.ts";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : e.name.endsWith(".ts")
        ? [join(dir, e.name)]
        : [],
  );
}

/** The string and template literals of a source (one line each: messages are one line). */
function literals(text: string): string[] {
  return [...text.matchAll(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\\n]|\\.)*`/g)].map((m) => m[0]);
}

const REFUSAL = /is for (operators|an operator)|not sessions|from a session|session's variables/;
const AROUND = /\b(clear|unset|env -u|remove)\b[^.;:]*\b(variable|them|those|env)/i;

// Fails if a refusal for sessions says how to get around it (clear or unset the variables), or
// sends the person to "a terminal not started from a session" instead of their own terminal.
test("refusals for sessions: run it in your own terminal; never how to get around them", () => {
  const found: string[] = [];
  let checked = 0;
  for (const file of sources(SRC)) {
    for (const lit of literals(readFileSync(file, "utf8"))) {
      if (!REFUSAL.test(lit)) continue;
      checked++;
      if (AROUND.test(lit) || /a terminal not started from a session/.test(lit)) {
        found.push(`${file.slice(SRC.length)}: ${lit.slice(0, 120)}`);
      }
    }
  }
  assert.ok(checked >= 10, `only ${checked} refusals found: the pattern no longer finds them`);
  assert.deepEqual(found, []);
});

// Fails if a refusal of the local process that names a request (`cloud.control is for operators`)
// reaches whoever ran a command as it is (#1099): one written in another form than ofCommand knows
// is found here. Or if what says why the caller counts as a session is lost with it.
test("a request for operators: the command is named, and where to run it", () => {
  const found: string[] = [];
  let checked = 0;
  for (const file of sources(join(SRC, "local"))) {
    for (const lit of literals(readFileSync(file, "utf8"))) {
      if (!/is for operators/.test(lit)) continue;
      checked++;
      const said = lit.slice(1, -1).replaceAll("${op}", "cloud.control");
      if (
        !/^batolin invite accept( --[a-z-]+)? is for operators: run it in your own terminal$/.test(
          ofCommand(said, "invite accept"),
        )
      ) {
        found.push(`${file.slice(SRC.length)}: ${lit}`);
      }
    }
  }
  assert.ok(checked >= 5, `only ${checked} found`);
  assert.deepEqual(found, []);
  assert.equal(
    ofCommand("seat.start with new_session is for operators", "seat start"),
    "batolin seat start --new-session is for operators: run it in your own terminal",
  );
  assert.equal(
    ofCommand("cloud.control is for operators; it counts as a session: try again", "invite accept"),
    "batolin invite accept is for operators: run it in your own terminal; it counts as a session: try again",
  );
  const other = "the rules of line team do not let dev send to ops";
  assert.equal(ofCommand(other, "send"), other);
});
