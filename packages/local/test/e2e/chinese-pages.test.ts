// The pages a person whose terminal is in Chinese reads on the main path (0054), whole and in a
// row, every part a process of its own: a first start, a hub, a line shared, another computer let
// in and taking part, how it stands. The samples (test/fixtures) have each sentence; what this sees
// is a page put together: English left on it, a line too wide, one page that contradicts the one
// before.
//
// To look at them: BL_TEST_SCREENS=<directory> has each written there, as it was drawn at 60
// columns.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { COMMAND_NAMES } from "../../src/cli/command-names.ts";
import { width } from "../../src/cli/picker.ts";
import { freePort } from "../hub/ports.ts";
import { type Answer, type Device, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { E2E_COLUMNS_ENV } from "./root.ts";
import { CHECK_CODE, USER_CODE } from "./steps.ts";

const COLUMNS = 60;
const SCREENS = process.env["BL_TEST_SCREENS"] || null;

/**
 * What is no sentence of ours: a command by its name with its options, what stands for their values
 * and an address, not the words that go on after it; a path; the line that is in English on
 * purpose.
 */
const NOT_OURS: readonly RegExp[] = [
  new RegExp(
    `\\b(?:batolin|btl) (?:${[...COMMAND_NAMES].sort((a, b) => b.length - a.length).join("|")})(?![\\w-])` +
      "(?: (?:--[a-z][a-z-]*|[<[][^>\\]]*[>\\]]+|[\\d.:]+))*",
    "g",
  ),
  /(?:~|\/)[\w.@/-]+/g,
  /English: .*/g,
];
/** The lines too wide for the window; a path is not cut on purpose: whole, it can be copied. */
const tooWide = (page: string): string[] =>
  page.split("\n").filter((l) => width(l.replace(/(?:~|\/)[\w.@/-]+/g, "/…")) > COLUMNS);
/**
 * English left on a page: four words in a row, which no name or term here has. Three or fewer
 * ("nothing was sent") are not seen by this: the samples have each sentence beside its English.
 */
const english = (page: string): string[] =>
  page.split("\n").flatMap((l) => {
    const rest = NOT_OURS.reduce((text, r) => text.replace(r, "·"), l);
    return /[A-Za-z][a-z']+(?: [A-Za-z][a-z']+){3,}/.exec(rest)?.[0] ?? [];
  });

// Fails if English that goes on after a command ("run this, and then …") passes for a part of it.
it("English is seen beside a command too", () => {
  for (const left of [
    "team is shared; run batolin line share team again to see who has joined it by now",
    "restart batolin so that the new version is in use everywhere",
    "执行 batolin seat clear dev --line team once the cause is dealt with",
    "this device takes part in no line on the LAN hub",
  ])
    assert.equal(english(left).length, 1, left);
  for (const ours of [
    "再执行 batolin device lines add team，或者 batolin hub start --listen <address>[:<port>]",
    "默认的 line：default（规则：~/.batolin/lines/default/rules.json）",
    "claude-code 0.3.0（内置）；在每个会话里说：加入 batolin 的 team 这条 line，当 <名字>",
    "  English: batolin language en",
  ])
    assert.deepEqual(english(ours), [], ours);
});

describe("the main path in Chinese, every part a process of its own", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if a page has a sentence in English, or a line that a window of 60 columns breaks where
  // batolin breaks its lines itself (start); if start --several says of a computer that takes part
  // in a line that it takes part in none (#898); or if a page is not there at all.
  it("no English left, nothing too wide, nothing that is not so", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    if (SCREENS !== null) mkdirSync(SCREENS, { recursive: true });
    let n = 0;
    const page = async (
      d: Device,
      argv: string[],
      answers: Answer[] = [],
      onOutput?: (text: string) => Promise<unknown> | null,
    ) => {
      const env = { BATOLIN_LANG: "zh", [E2E_COLUMNS_ENV]: String(COLUMNS), NO_COLOR: "1" };
      const o = { answers, env, ...(onOutput === undefined ? {} : { onOutput }) };
      const ran = await d.cli(argv, o);
      const [text, code] = [stripVTControlCharacters(ran.all), ran.code];
      n += 1;
      const name = `${String(n).padStart(2, "0")} ${d.name} ${argv.join(" ")}`;
      if (SCREENS !== null) {
        const file = `${name.replace(/[^\w -]/g, "_")}.txt`;
        writeFileSync(join(SCREENS, file), `$ batolin ${argv.join(" ")}   [${code}]\n${text}`);
      }
      assert.equal(code, 0, `${name}\n${text}`);
      assert.match(text, /\p{Script=Han}/u, name);
      assert.deepEqual(english(text), [], `${name}\n${text}`);
      return text;
    };
    const pass = (when: RegExp): Answer => ({ when, type: PASS });
    const CONFIRM = [pass(/输入这台电脑的 batolin 口令来确认[^\n]*：$/)];
    const NEW = [pass(/定一个新的 batolin 口令：$/), pass(/定一个新的 batolin 口令，再输一遍：$/)];

    // Enter at each question of a first start: what it proposes.
    const asked = (title: string): Answer => ({
      when: new RegExp(`◆  ${title}\\n[^◇]*$`),
      type: "",
      optional: true,
    });
    const START = [
      asked("哪些 Claude Code 账号要用 batolin？"),
      asked("让会话执行 batolin 的命令时不再问你？"),
      asked("选一条默认的 line"),
      { when: /◆ {2}要几台电脑一起用吗？\n[^◇]*$/, type: "" },
    ];
    for (const d of [box, laptop]) {
      // Claude Code used once with it: then its hook and skill are put there.
      mkdirSync(join(d.userHome, ".claude", "projects"), { recursive: true });
      const first = await page(d, ["start"], START);
      assert.deepEqual(tooWide(first), []);
      assert.match(first, /hook 已加上；skill 已加上/);
    }
    for (const line of ["team", "lab"]) await box.ok(["line", "init", line]);
    await page(
      box,
      ["hub", "start", "--listen", `127.0.0.1:${port}`, "--same-user", "--allow-idle-sleep"],
      [{ when: /管理员的账号名：$/, type: "alice" }, ...NEW],
    );
    await all.wait("box connected", async () => {
      const s = await box.json<{ cloud: { state: string } }>(["local", "status"]);
      return s.cloud.state === "connected" ? true : null;
    });
    for (const line of ["team", "lab"]) await page(box, ["line", "share", line], CONFIRM);
    await page(
      laptop,
      ["device", "join", "--name", "laptop", "--lan", `127.0.0.1:${port}`],
      [...NEW, { when: /这是你的账号吗？\n[^◇]*$/, type: "y" }],
      (text) => {
        const [user, check] = [USER_CODE.exec(text)?.[1], codeIn(text)];
        if (user === undefined || check === undefined) return null;
        const same: Answer = {
          when: /显示的核对码也是 (\S+)，对吗？\n[^◇]*$/,
          type: (m) => {
            assert.equal(m[1], check, "as laptop shows it");
            return "y";
          },
        };
        return page(box, ["device", "approve", user], [same, ...CONFIRM]);
      },
    );
    assert.match(await page(laptop, ["device", "lines"]), /没有参加局域网中枢上的任何 line/);
    await page(laptop, ["device", "lines", "add", "team"], CONFIRM);
    const several = await page(
      laptop,
      ["start", "--several"],
      [{ when: /已经参加了：team\n[^◇]*$/, type: "" }],
    );
    assert.match(several, /没有再加：这台电脑参加着 team/);
    assert.doesNotMatch(several, /一条都不参加/);
    assert.deepEqual(tooWide(several), []);
    // What was confirmed a moment ago is still counted as waiting for a few seconds.
    for (const d of [box, laptop]) {
      await all.wait(`${d.name}: nothing waits to be confirmed`, async () => {
        const s = await d.json<{ cloud: { confirmable: number | null } }>(["local", "status"]);
        return s.cloud.confirmable === 0 ? true : null;
      });
    }
    for (const d of [box, laptop]) for (const c of ["status", "doctor"]) await page(d, [c]);
    await page(box, ["hub", "status"]);
    await page(box, ["hub", "stop"]);
    all.done();
  });
});

/** The check code a joining device shows, whatever stands before it. */
const codeIn = (text: string) =>
  CHECK_CODE.exec(text)?.[1] ?? /：([0-9A-Z]{5}-[0-9A-Z]{5})\n/.exec(text)?.[1];
