import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { PassThrough, Writable } from "node:stream";
import { describe, it } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { COMMAND_NAMES } from "../src/cli/command-names.ts";
import { type Choice, fit, Steps, wrap } from "../src/cli/look.ts";
import { COMMANDS } from "../src/cli/main.ts";
import { type Terminal, width } from "../src/cli/picker.ts";
import type { Language } from "../src/cli/words/catalogue.ts";

// How the command line's questions look (0049), on a screen of the test's own: what is drawn and
// taken away again is played as a terminal would, so that what stays on it can be read.

const ESC = "\x1b";
const KEY = { up: "\x1b[A", down: "\x1b[B", ctrlC: "\x03" };
const tick = () => new Promise((r) => setTimeout(r, 5));

/** What takes a question away: so many rows up, and all below. */
const ERASED = new RegExp(`(${ESC}\\[\\d+F${ESC}\\[J|\\n)`);
const UP = new RegExp(`^${ESC}\\[(\\d+)F`);
const COLOUR = new RegExp(`${ESC}\\[[\\d;]*m`);

function screen(
  o: {
    columns?: number;
    rows?: number;
    env?: Record<string, string>;
    raw?: boolean;
    language?: Language;
  } = {},
) {
  const input = new PassThrough() as PassThrough & { setRawMode?: (raw: boolean) => void };
  const modes: boolean[] = [];
  if (o.raw !== false) input.setRawMode = (raw) => void modes.push(raw);
  let out = "";
  let lines = [""];
  const output = new Writable({
    write(chunk, _enc, cb) {
      const text = chunk.toString() as string;
      out += text;
      for (const part of text.split(ERASED)) {
        const up = UP.exec(part);
        if (up !== null) lines = [...lines.slice(0, lines.length - 1 - Number(up[1])), ""];
        else if (part === "\n") lines.push("");
        else lines[lines.length - 1] += part;
      }
      cb();
    },
  }) as Writable & { columns?: number; rows?: number; isTTY?: boolean };
  output.isTTY = true;
  if (o.columns !== undefined) output.columns = o.columns;
  if (o.rows !== undefined) output.rows = o.rows;
  const stop = new AbortController();
  const term: Terminal = { input, output, signal: stop.signal };
  const steps = new Steps(
    term,
    { NO_COLOR: "1", LANG: "en_US.UTF-8", ...o.env },
    o.language ?? "en",
  );
  const type = async (...keys: string[]) => {
    for (const k of keys) {
      input.write(k);
      await tick();
    }
  };
  const shown = () => lines.map((l) => stripVTControlCharacters(l)).join("\n");
  return { steps, input, output, modes, type, shown, out: () => out, stop };
}

const COLOURS = { NO_COLOR: "" };
const three = (): Choice[] => [
  { label: "~/one", hint: "always in", selected: true, locked: true },
  { label: "~/two" },
  { label: "~/three" },
];

describe("text on the command line", () => {
  // Fails if a line is wider than asked for (Chinese counted as one column), or a word is lost.
  it("wrap and fit, by columns", () => {
    assert.deepEqual(wrap("one two three", 8), ["one two", "three"]);
    assert.deepEqual(wrap("加入一条 line", 6), ["加入一", "条", "line"]);
    assert.deepEqual(wrap("abcdefghij", 4), ["abcd", "efgh", "ij"]);
    for (const none of [0, -3]) assert.deepEqual(wrap("ab c", none), ["a", "b", "c"]);
    // A path stays in one piece, to be copied: the terminal goes on with it in the next row.
    assert.deepEqual(wrap("rules: /a/b/c/d/e.json there", 8), [
      "rules:",
      "/a/b/c/d/e.json",
      "there",
    ]);
    assert.equal(fit("short", 10), "short");
    // Between Chinese characters too, so that no line ends far short of its end.
    assert.deepEqual(wrap("默认的 line：default（规则）", 14), [
      "默认的 line：",
      "default（规",
      "则）",
    ]);
    const path = fit("/Users/alice/accounts/work/client", 16);
    assert.ok(width(path) <= 16 && path.startsWith("/User") && path.endsWith("k/client"), path);
    assert.ok(width(fit("甲乙丙丁戊己庚辛", 9)) <= 9);
  });
});

describe("a line broken, and what is not broken", () => {
  const says = [
    "中枢把你的几台电脑连起来，上面的会话就能互相发消息：一台电脑跑中枢，别的加入。",
    "在那台电脑上：装好 batolin，执行 batolin start，选「加入已经有的中枢」。它一加入，这里马上会问你。",
    "那边找不到中枢的话：batolin device join --lan 192.168.1.8，再执行 batolin device lines add team",
    "以后再加：batolin account add <directory>；要去掉：batolin account rm <directory>",
    "中枢只用 127.0.0.1（先 batolin hub stop，再 batolin hub start --listen <address>）",
    "会话靠执行 batolin 的命令来用它（batolin send、batolin reply……）。每执行一条，都会先问你。",
    "There: install batolin, run batolin start, and choose “Join a hub that is there already”.",
    "Later: batolin account add <directory>, or batolin account rm <directory> to take one out.",
    "If it does not find the hub: batolin device join --lan [fe80::1]:7443, then batolin device lines add team",
    "它没有启动，处理好原因之后执行 batolin seat clear dev --line team，再看一次状态",
    "装在别处的，执行 btl start --exe codex=/opt/bin/codex，再看一次状态",
    "See what it does: batolin seat show dev --line team --follow --transcript, in another window",
  ];
  const typed = [
    "batolin start",
    "batolin device join --lan 192.168.1.8",
    "batolin device lines add team",
    "batolin account add <directory>",
    "batolin account rm <directory>",
    "batolin hub start --listen <address>",
    "batolin device join --lan [fe80::1]:7443",
    "batolin seat clear dev --line team",
    "btl start --exe codex=/opt/bin/codex",
    "batolin seat show dev --line team --follow --transcript",
  ];

  // Fails if a full stop, a comma or a closing mark stands at the start of a line, an opening one at
  // its end; if a command that fits a line is in two; or if a character is lost or a line too wide.
  it("at every width", () => {
    for (const text of says) {
      for (let max = 12; max <= 100; max++) {
        const lines = wrap(text, max);
        const at = `${max}: ${lines.join(" ⏎ ")}`;
        assert.equal(lines.join("").replaceAll(" ", ""), text.replaceAll(" ", ""), at);
        for (const l of lines) {
          // But a path, in one piece however long.
          assert.ok(width(l) <= max || /^[^ ]*\/[^ ]*$/.test(l), at);
          assert.doesNotMatch(l, /^[。，、；：！？…）」』》”]|[（「『《“]$/u, at);
          assert.doesNotMatch(l, /^ | $/, at);
        }
        for (const c of typed.filter((c) => text.includes(c) && width(c) + 2 <= max))
          assert.ok(
            lines.some((l) => l.includes(c)),
            `${c} in one piece, ${at}`,
          );
      }
    }
  });

  // Fails if a line is broken elsewhere: read where (test/fixtures/lines.txt; BATOLIN_TEST_WRITE=1
  // writes it anew). A rule on the right marks the width.
  it("as kept, in windows of four widths", () => {
    const text = [40, 60, 80, 100]
      .map((max) =>
        [
          `# ${max} columns`,
          ...says.flatMap((s) => [
            ...wrap(s, max).map((l) => `${l}${" ".repeat(Math.max(0, max - width(l)))}|`),
            "",
          ]),
        ].join("\n"),
      )
      .join("\n");
    const file = new URL("./fixtures/lines.txt", import.meta.url);
    if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, text);
    assert.equal(text, readFileSync(file, "utf8"));
  });

  // Fails if a word of the sentence after a command goes with it: the line would be short for that.
  it("a command, not the sentence it stands in", () => {
    const text = "Put that right, then run batolin start again once that is done";
    assert.deepEqual(wrap(text, 38), [
      "Put that right, then run batolin start",
      "again once that is done",
    ]);
  });

  // Fails if a command is not known to be one here: it would be broken in two.
  it("every command is known", () => {
    assert.deepEqual([...COMMAND_NAMES].sort(), COMMANDS.map((c) => c.name).sort());
  });
});

describe("a question on the command line", () => {
  // Fails if one in already can be unmarked, the first that is free is not where it starts, or an
  // answered question is not folded to what was chosen, its explanations gone.
  it("some of a list: folded to what was chosen", async () => {
    const s = screen({ columns: 80 });
    const choices = three();
    const q = { title: "Which?", before: ["Why it is asked."], after: ["How to change it."] };
    const r = s.steps.some(q, choices, { extra: "Add…", none: "none" });
    await tick();
    assert.match(
      s.shown(),
      /◆ {2}Which\?\n│ {2}Why it is asked\.\n│\n│ {2}◼ ~\/one \(always in\)\n/,
    );
    assert.match(
      s.shown(),
      /◻ ~\/three\n│ {2}\+ Add…\n│\n│ {2}How to change it\.\n│\n.*enter go on/,
    );
    await s.type(" ", KEY.up, " ", "\r");
    assert.deepEqual(await r, { ending: "done", cursor: 0 });
    assert.deepEqual(
      choices.map((c) => c.selected === true),
      [true, true, false],
    );
    assert.equal(s.shown(), "◇  Which?\n│  ~/one\n│  ~/two\n│\n");
    assert.deepEqual(s.modes, [true, false]);
  });

  // Fails if the last entry is not chosen by Enter on it, or leaves its question on the screen.
  it("the entry that adds one", async () => {
    const s = screen({ columns: 80 });
    const r = s.steps.some({ title: "Which?" }, three(), { extra: "Add…", none: "none" });
    await tick();
    await s.type(KEY.down, KEY.down, "\r");
    assert.deepEqual(await r, { ending: "extra", cursor: 3 });
    assert.equal(s.shown(), "");
  });

  // Fails if Enter alone does not take the first, the default is not said, or giving up is not told
  // from an answer.
  it("one of two; given up", async () => {
    const s = screen({ columns: 80 });
    const choices = [{ label: "No", hint: "default" }, { label: "Yes" }];
    const first = s.steps.one({ title: "Sure?" }, choices);
    await tick();
    assert.match(s.shown(), /● No \(default\)\n│ {2}○ Yes/);
    await s.type("\r");
    assert.equal(await first, 0);
    assert.equal(s.shown(), "◇  Sure?  No\n│\n");
    const second = s.steps.one({ title: "Sure?" }, choices);
    await tick();
    await s.type(KEY.ctrlC);
    assert.equal(await second, "aborted");
    assert.match(s.shown(), /■ {2}Sure\? {2}given up\n│\n$/);
  });

  // Fails if what is said under a choice takes the label's room, is not under its own, stays on the
  // screen after the answer, or stands where the window has no room for all the choices.
  it("a row under each: the label has its own whole; first to go in a low window", async () => {
    const label = `Invite lan:bob to the line "${"a-long-name-".repeat(3)}x"`;
    const choices = [
      { label, below: 'asked for on "MBP", open until 20:44' },
      { label: "Two", below: "2" },
    ];
    const s = screen({ columns: 80 });
    const r = s.steps.one({ title: "Which?" }, choices);
    await tick();
    assert.ok(
      s
        .shown()
        .includes(`● ${label}\n│    asked for on "MBP", open until 20:44\n│  ○ Two\n│    2\n`),
      s.shown(),
    );
    await s.type(KEY.down, "\r");
    assert.equal(await r, 1);
    assert.equal(s.shown(), "◇  Which?  Two\n│\n");
    const low = screen({ columns: 80, rows: 8 });
    const l = low.steps.one({ title: "Which?" }, choices);
    await tick();
    assert.ok(low.shown().includes(`● ${label}\n│  ○ Two\n`), low.shown());
    await low.type("\r");
    assert.equal(await l, 0);
  });

  // Fails if what is typed wrong is taken, why is not said, the text is lost with it, or one within
  // another question leaves anything behind.
  it("a line typed: why it is not taken; the default; nothing left of one within another", async () => {
    const s = screen({ columns: 80 });
    const wrong = (t: string) => (t === "no" ? "not that" : null);
    const r = s.steps.type({ title: "Name?" }, "default", wrong);
    await tick();
    await s.type("no", "\r");
    assert.match(s.shown(), /│ {2}no_\n│ {2}not that/);
    await s.type("\x7f\x7fyes", "\r");
    assert.deepEqual(await r, { text: "yes" });
    const d = s.steps.type({ title: "Name?" }, "default", wrong);
    await tick();
    await s.type("\r");
    assert.deepEqual(await d, { text: "default" });
    const before = s.shown();
    for (const key of [KEY.ctrlC, "\r"]) {
      const f = s.steps.type({ title: "Path?" }, "", () => null, { fleeting: true });
      await tick();
      await s.type(key);
      await f;
      assert.equal(s.shown(), before);
    }
  });

  // Fails if a colour goes to a terminal that is to have none, the signs are such as it cannot show,
  // or what is said differs with colours.
  it("NO_COLOR, TERM=dumb, another character set; the same words with colours", async () => {
    const run = async (env: Record<string, string>) => {
      const s = screen({ columns: 80, env });
      const r = s.steps.some({ title: "Which?", before: ["Why."] }, three(), { none: "none" });
      await tick();
      const open = s.shown();
      await s.type(" ", "\r");
      await r;
      return { open, out: s.out(), end: s.shown() };
    };
    const plain = await run({});
    assert.doesNotMatch(plain.out, COLOUR);
    const coloured = await run(COLOURS);
    assert.match(coloured.out, COLOUR);
    assert.deepEqual([coloured.open, coloured.end], [plain.open, plain.end]);
    for (const env of [{ ...COLOURS, TERM: "dumb" }, { LANG: "C" }, { TERM: "linux" }]) {
      const ascii = await run(env);
      assert.doesNotMatch(ascii.out, COLOUR);
      assert.match(ascii.open, /^\* {2}Which\?\n\| {2}Why\.\n\|\n\| {2}\[x\] ~\/one/);
      assert.match(ascii.open, /up\/down move - space choose/);
      assert.ok([...ascii.out].every((ch) => ch < "\x80"));
    }
  });

  // Fails if a terminal that says 0 for its width, or a very narrow one, ends in an error; if a
  // line is wider than the window; or if one too narrow for it has the line down the left.
  it("narrow windows, and one of unknown width", async () => {
    for (const columns of [0, 2, 10, 30, 48, 60, 200]) {
      const s = screen({ columns });
      const long = { label: `~/${"client-".repeat(20)}`, hint: "found in your home directory" };
      const under = { label: "one", below: "said under it ".repeat(12) };
      const q = { title: "A title of quite some words in it", before: ["word ".repeat(60).trim()] };
      s.steps.open("batolin start");
      const r = s.steps.some(q, [long, under, ...three()], { none: "none" });
      await tick();
      const widest = Math.max(...s.shown().split("\n").map(width));
      if (columns >= 48) assert.ok(widest <= Math.min(columns, 100), `${columns}: ${widest}`);
      assert.equal(s.shown().includes("│"), columns === 0 || columns >= 60, String(columns));
      await s.type("\r");
      await r;
      const next = { how: "Next:", what: "join it", more: "More: guide" };
      s.steps.close(["the end"], { ready: "well", next });
      if (columns >= 30) {
        const end = s.shown().slice(s.shown().lastIndexOf("✓")).split("\n");
        const said = end.map((l) => l.replace(/^[│└]?\s*/, "")).filter((l) => l !== "");
        assert.deepEqual(said, ["✓ well", "the end", "Next:", "join it", "More: guide"]);
      }
    }
  });

  // Fails if a question taller than the window is drawn whole (its top is out of reach of what
  // takes it away, and stays at every key), or the entry one is at is not among those shown.
  it("a low window: fewer entries, the one it is at among them", async () => {
    const s = screen({ columns: 80, rows: 10 });
    const many = Array.from({ length: 30 }, (_, i) => ({ label: `entry-${i}.` }));
    const q = { title: "Which?", before: ["Why."], after: ["Later."] };
    const r = s.steps.some(q, many, { none: "none" });
    await tick();
    for (let i = 0; i < 31; i++) {
      const shown = s.shown().trimEnd().split("\n");
      assert.ok(shown.length < 10, `${shown.length} lines`);
      assert.ok(s.shown().includes(`entry-${i % 30}.`), `at ${i}`);
      await s.type(KEY.down);
    }
    await s.type("\r");
    await r;
    assert.equal(s.shown(), "◇  Which?  none\n│\n");
  });

  // Fails if a window made narrower keeps rows of the question as it was: its lines are broken anew
  // by the terminal, and more rows have to go; or if the colours are taken for columns, and rows
  // above the question go with it.
  it("a window made narrower: the rows it takes now are taken away", async () => {
    for (const env of [{}, COLOURS]) {
      const s = screen({ columns: 80, env });
      const r = s.steps.one({ title: "x".repeat(70) }, [{ label: "No, not now, thank you" }]);
      await tick();
      s.output.columns = 40;
      s.output.emit("resize");
      // The title on two rows and four more lines: the choice, an empty one, the keys, the end.
      const ups = s
        .out()
        .split(ERASED)
        .filter((x) => UP.test(x));
      assert.equal(ups[0], `${ESC}[6F${ESC}[J`, JSON.stringify(ups));
      await s.type("\r");
      await r;
      assert.equal(s.output.listenerCount("resize"), 0);
    }
  });

  // Fails if a name from outside can write to the terminal, or the home directory is spelt out.
  it("names from outside: no control characters; ~ for the home directory", async () => {
    const s = screen({ columns: 80, env: { HOME: "/home/alice" } });
    const label = "/home/alice/a\x1b[2Jb\nc";
    const r = s.steps.some({ title: "Which?" }, [{ label }], { none: "none" });
    await tick();
    await s.type(" ", "\r");
    await r;
    assert.ok(!s.out().includes("\x1b[2J"));
    assert.match(s.shown(), /~\/a\?\[2Jb\?c/);
    assert.ok(!s.out().includes("/home/alice"));
  });

  // Fails if a signal, or the input's end, leaves the terminal in raw mode or without its cursor;
  // or anything is drawn where there is no raw mode.
  it("a signal; the input's end; no raw mode", async () => {
    for (const how of ["interrupted", "eof"] as const) {
      const s = screen({ columns: 80, env: COLOURS });
      const r = s.steps.one({ title: "Sure?" }, [{ label: "No" }]);
      await tick();
      if (how === "eof") s.input.end();
      else s.stop.abort();
      assert.equal(await r, how);
      assert.deepEqual(s.modes, [true, false]);
      assert.ok(s.out().lastIndexOf("\x1b[?25h") > s.out().lastIndexOf("\x1b[?25l"));
    }
    const none = screen({ raw: false });
    assert.equal(await none.steps.one({ title: "Sure?" }, [{ label: "No" }]), "no_raw");
    assert.equal(none.out(), "");
  });
});
