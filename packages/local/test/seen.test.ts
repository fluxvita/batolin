import assert from "node:assert/strict";
import { test } from "node:test";
import { allSeen, checkText, seen } from "../src/checks.ts";
import { formatProblems } from "../src/cli/commands/rules.ts";
import { row, showSeat } from "../src/cli/commands/status.ts";

const ODD = "/srv/a\x1b[2J\nerror: forged\u202eb";
const one = (text: string) => assert.doesNotMatch(text, /[\p{Cc}\p{Cf}]/u);

// Fails if a character that is not seen as it is reaches the terminal, or plain text changes.
test("seen", () => {
  one(seen(ODD));
  assert.equal(seen("/srv/项目 one"), "/srv/项目 one");
  assert.ok(allSeen("/srv/项目"));
  assert.equal(allSeen(ODD), false);
});

// Fails if a finding, or a problem in the rules, is more than one line, whatever it names.
test("a finding is one line (doctor, start)", () => {
  one(checkText({ level: "warning", code: "x", message: `in ${ODD}`, file: ODD }));
  const p = { severity: "warning" as const, file: "config.json", path: ODD, message: ODD };
  assert.equal(formatProblems({ ok: true, problems: [p] } as never).split("\n").length, 2);
});

// Fails if status or seat show print what a session chose (a directory in the launcher's
// account, a session's name, the command to open it) as it is.
test("status and seat show", () => {
  const o = {
    line: "default",
    seat: "dev",
    state: "failed",
    since: null,
    instance: "1.1",
    host: "claude-code",
    capabilities: null,
    session_id: ODD,
    launcher: { code: "host_untrusted", cwd: ODD },
    same_name: [{ session_id: ODD, pid: null, name: ODD }],
    open: { argv: ["claude", ODD], env: { CLAUDE_CONFIG_DIR: ODD } },
  };
  for (const cell of row(o)) one(cell);
  const shown = showSeat(o);
  for (const line of shown.split("\n")) assert.doesNotMatch(line, /^error|[\p{Cc}\p{Cf}]/u);
  assert.match(shown, /^open: .*not to be copied/m);
  const plain = showSeat({ ...o, open: { argv: ["claude"], env: {} } });
  assert.match(plain, /^open: claude$/m);
});
