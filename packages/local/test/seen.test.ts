import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { checkText } from "../src/checks.ts";
import type { Command, CommandContext } from "../src/cli/command.ts";
import { msgGet } from "../src/cli/commands/msg.ts";
import { msgRecent } from "../src/cli/commands/msg-recent.ts";
import { formatProblems } from "../src/cli/commands/rules.ts";
import { row, showSeat } from "../src/cli/commands/status.ts";
import { main } from "../src/cli/main.ts";
import { visible } from "../src/cli/picker.ts";
import { eventText } from "../src/cli/text.ts";
import { table } from "../src/render.ts";
import { allSeen, seen, seenText } from "../src/seen.ts";

const ODD = "/srv/a\x1b[2J\nerror: forged\u202eb";
const one = (text: string) => assert.doesNotMatch(text, /[\p{Cc}\p{Cf}]/u);

// Fails if a character that is not seen as it is reaches the terminal, or plain text changes.
test("seen", () => {
  one(seen(ODD));
  assert.equal(seen("/srv/项目 one"), "/srv/项目 one");
  assert.ok(allSeen("/srv/项目"));
  assert.equal(allSeen(ODD), false);
  // C1's CSI, direction marks and isolates, a tag character, zero-width space, a Hangul filler.
  for (const c of [
    "\u009b",
    "\u202e",
    "\u2066",
    "\u200f",
    "\u{e0041}",
    "\u200b",
    "\u3164",
    "\u2028",
  ]) {
    assert.equal(seen(`a${c}b`), "a?b", c.codePointAt(0)?.toString(16));
    assert.equal(visible(`a${c}b`), "a?b");
  }
});

// Fails if ordinary writing is changed: emoji with a variation selector or joined, Persian with
// its non-joiner, Arabic's number sign.
test("ordinary writing is left as it is", () => {
  for (const s of ["❤️", "👨‍👩‍👧", "می\u200cخواهم", "\u0600١٢٣", "日本語", "é"]) {
    assert.equal(seen(s), s);
    assert.equal(visible(s), s);
  }
  assert.equal(seenText("a\r\n\tb\n"), "a\n\tb\n");
  assert.equal(seenText("a\rb\x1b[2J"), "a?b?[2J");
});

// Fails if a run log event is more than one line, or JSON's leaving U+009B and direction marks as
// they are lets one through in a setup event.
test("log: one line an event, a setup event too", () => {
  one(eventText({ ts: "t", type: "failed", seat: "dev", reason: ODD }));
  const files = ["/a\u009b2J\u202eb"];
  one(eventText({ ts: "t", type: "setup", caller: "operator", command: "start", files }));
});

// Fails if a table's cell starts another row.
test("a table's row is one line", () => {
  assert.equal(table(["A"], [[ODD]]).split("\n").length, 3);
});

/** What `command` prints, its requests answered with `answer`; on a terminal or not. */
async function printed(command: Command, argv: string[], answer: unknown, isTTY: boolean) {
  const stdout = Object.assign(new PassThrough(), { isTTY });
  let out = "";
  stdout.on("data", (d: Buffer) => {
    out += d.toString();
  });
  const wrapped: Command = {
    ...command,
    run: (ctx: CommandContext, args) =>
      command.run(
        { ...ctx, connect: async () => ({ caller: {}, request: async () => answer }) as never },
        args,
      ),
  };
  const io = { env: {}, stdin: Readable.from([]), stdout, stderr: new PassThrough() };
  await main([...command.name.split(" "), ...argv], io, [wrapped]);
  await new Promise((res) => setImmediate(res));
  return out;
}

const BODY = "first ❤️\n\tsecond\x1b[2J\u202e\u009b\n";

// Fails if a message's body, which any session can send, acts on the terminal of the person who
// reads it; loses its lines; or is changed for a pipe or a session, which are to get it as it is.
test("msg get: cleaned on a terminal only", async () => {
  const shown = await printed(msgGet, ["ABCD"], { text: BODY }, true);
  assert.equal(shown, "first ❤️\n\tsecond?[2J??\n");
  assert.equal(await printed(msgGet, ["ABCD"], { text: BODY }, false), BODY);
});

test("msg recent: the bodies cleaned, each line kept under its message", async () => {
  const m = { id: "1", ts: "t", subject: "s", body: `${BODY}line default\u2028x` };
  for (const tty of [true, false]) {
    const out = await printed(msgRecent, ["s"], { messages: [m], next: null }, tty);
    assert.deepEqual(out.split("\n").slice(1), [
      "  first ❤️",
      "  \tsecond?[2J??",
      "  line default?x",
      "",
    ]);
  }
});

// Fails if a command that forgets to clean what it prints reaches the terminal with it.
test("every command's text: nothing a terminal acts on", async () => {
  const command: Command = {
    name: "x",
    summary: "",
    usage: "x",
    run: async (ctx) => {
      ctx.emit({}, () => BODY);
      return undefined;
    },
  };
  assert.equal(await printed(command, [], null, false), "first ❤️\n\tsecond?[2J??\n");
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
  for (const cell of row(o, "en")) one(cell);
  const shown = showSeat(o);
  for (const line of shown.split("\n")) assert.doesNotMatch(line, /^error|[\p{Cc}\p{Cf}]/u);
  assert.match(shown, /^open: .*not to be copied/m);
  const plain = showSeat({ ...o, open: { argv: ["claude"], env: {} } });
  assert.match(plain, /^open: claude$/m);
});
