import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { confirmPage } from "../src/cli/confirm-page.ts";
import { type English, hashOf } from "../src/cli/words/catalogue.ts";
import { uiAssets } from "../src/ui/assets.ts";
import { formatPaletteDefaultLineButton, formatRuleChangeGuidance } from "../src/ui/page/app.js";
import { parseUiLanguage } from "../src/ui/page/capabilities.js";
import { endingNotes, foldedText, leftNotes } from "../src/ui/page/ending-lines.js";
import {
  createSpeaker,
  getLanguage,
  hydrateStaticDom,
  ours,
  setLanguage,
} from "../src/ui/page/i18n.js";
import { parseProposalPageLines } from "../src/ui/page/inbox-sheet.js";
import { validateLineDescriptionField } from "../src/ui/page/line-describe.js";
import { accountGroups, lineRows, queueRows, rulesView, seatRow } from "../src/ui/page/model.js";
import { lostRows, refusedText } from "../src/ui/page/not-delivered.js";
import { formatRelativeShort } from "../src/ui/page/text.js";
import { wakesUsedUp } from "../src/ui/page/wakes.js";
import * as wordsBoard from "../src/ui/page/words-board.js";
import * as wordsChrome from "../src/ui/page/words-chrome.js";
import * as wordsForyou from "../src/ui/page/words-foryou.js";
import * as wordsSeat from "../src/ui/page/words-seat.js";
import { all, COMMAND, textsOf } from "./words-list.ts";

// Decision 0054 drift gate for `batolin ui` browser catalogues (`src/ui/page/words-*.js`).
// Enforces the same 6 invariants as `test/words.test.ts`, plus `i18n.js` engine tests,
// `assets.ts` `data-i18n*` integrity, bilingual `parseProposalPageLines`, and converted-module
// regression scanning.

interface UiCatalogue {
  en: Record<string, English>;
  zh: Record<string, readonly [string, string]>;
  asTheyAre?: readonly string[];
  inWords?: readonly string[];
}

const PAGE_DIR = new URL("../src/ui/page/", import.meta.url);

/** Registered UI catalogues (every `src/ui/page/words-*.js` must be listed here). */
const UI_WORDS: Record<string, UiCatalogue> = {
  "words-board": {
    en: wordsBoard.en,
    zh: wordsBoard.zh,
    asTheyAre: wordsBoard.asTheyAre,
  },
  "words-chrome": {
    en: wordsChrome.en,
    zh: wordsChrome.zh,
    asTheyAre: wordsChrome.asTheyAre,
  },
  "words-foryou": {
    en: wordsForyou.en,
    zh: wordsForyou.zh,
    asTheyAre: wordsForyou.asTheyAre,
  },
  "words-seat": {
    en: wordsSeat.en,
    zh: wordsSeat.zh,
    asTheyAre: wordsSeat.asTheyAre,
  },
};

/** What must match identically in both English and Chinese (decision 0054). */
const SAME: [string, RegExp][] = [
  ["names in braces", /\{\w+\}/g],
  ["commands", new RegExp(COMMAND, "g")],
  ["options", /(?<![\w-])--[a-z][a-z-]*/g],
  ["files and settings", /\b[a-z_]+(?:\.[a-z_{}]+)+/g],
  ["numbers", /(?<![\w{])\d+(?![\w}])/g],
];

/** Modules fully converted to UI catalogues (expanded slice by slice). */
const CONVERTED_UI_FILES: Record<string, readonly RegExp[]> = {
  "notify.js": [],
  "ending-lines.js": [],
  "wakes.js": [],
  "not-delivered.js": [
    // Exported English constant kept for Slice 2/3 modules (`overview`, `seat-drawer`, `collab`, `overlay`).
    /^another computer$/,
  ],
  "line-describe.js": [
    // Exported English constants kept for backwards-compatible callers/tests; UI renders via `words-chrome.js`.
    /^Everyone who takes part in this line sees its name and description\.$/,
    /^Not on the hub yet: other computers do not see them\.$/,
    /^Only the line's owner can change these\.$/,
  ],
  // Slice 2 — Board / Canvas / Overview
  "overview.js": [/^No ask$/],
  "triage-dock.js": [],
  "graph.js": [],
  "board-edges.js": [],
  "avatars.js": [/^xMidYMax meet$/],
  "timeline-rail.js": [],
  "constellation.js": [],
  "constellation-interior.js": [],
  "perm-inspector.js": [],
  "line-rail.js": [],
  "canvas-shared.js": [/^start fail$/],
  // Slice 2 — Seat Drawer / Forms / Capabilities / Rebind / Compose / Same-Seat
  "seat-drawer.js": [
    /^This host's adapter does not provide a live session transcript\.$/,
    /^noopener noreferrer$/,
    /^mono hint$/,
  ],
  "seat-form.js": [/^confirm-quoted-name mono\$\{extraCls \?$/],
  "capabilities.js": [
    /^Sending messages from this page is not available on this local process yet\. Click Enter to continue in the host terminal\.$/,
    /^Write to a seat from its details\.$/,
    /^The session sees the message only when the command it is running is done\. To stop a running command, enter the session and interrupt it\.$/,
    /^This seat cannot reply to you under the current rules\. You can still send; to allow replies, add person\.\* to its publish\.allow in version 4 rules\.$/,
    /^This does not answer the question it is waiting for: enter the session for that\.$/,
    /^Its turn ended, with no answer here\.$/,
    /^Accepted here, waiting for the hub$/,
    /^Sent on to the other computer$/,
    /^Passed on to the hub\. If it is refused, this says so\.$/,
    /^Restart batolin \(batolin start\) to take waiting messages out of a queue from this page\.$/,
  ],
  "seat-rebind.js": [/^its session is changed in a terminal$/],
  "drawer-compose.js": [
    /^Only UTF-8 plain-text files can be attached \(binary and image files are not supported\)\.$/,
    /^Kept as long as the message, by default up to 14 days\.$/,
    /^Over 4 KiB: the session sees the beginning first and has to fetch the rest\.$/,
    /^Send \(Enter · Shift\+Enter for new line\)$/,
  ],
  "same-seat.js": [
    /^A new session has this name now: read what you wrote before you send it\.$/,
    /^A seat has this name again, perhaps another session: read what you wrote before you send it\.$/,
  ],
  // Slice 2 — For You / Threads / Collab
  "threads.js": [],
  "for-you.js": [
    /^Written by your sessions — not verified by batolin\.$/,
    /^the seat is no more$/,
    /^it waited too long$/,
    /^the line's rules do not allow it any more$/,
    /^this computer left the line before it was sent$/,
    /^the hub, or the other computer, did not take it$/,
    /^hint error$/,
  ],
  "collab.js": [/^eyebrow crumbs$/, /^tag ask$/, /^eyebrow bad$/],
  "collab-view.js": [],
};

describe("what a person reads in batolin ui, in both languages (0054)", () => {
  it("every src/ui/page/words-*.js catalogue is registered in UI_WORDS", () => {
    const discovered = readdirSync(PAGE_DIR)
      .filter((f) => /^words-[a-z0-9-]+\.js$/.test(f))
      .map((f) => f.slice(0, -3))
      .sort();
    assert.deepEqual(Object.keys(UI_WORDS).sort(), discovered);
  });

  it("each Chinese UI text matches the 8-char SHA-256 hash of its current English source", () => {
    for (const [name, { en, zh }] of Object.entries(UI_WORDS)) {
      const enKeys = Object.keys(en).sort();
      const zhKeys = Object.keys(zh).sort();
      assert.deepEqual(zhKeys, enKeys, `${name}: zh keys must match en keys`);
      const stale = Object.entries(en).filter(([k, e]) => zh[k]?.[0] !== hashOf(e));
      assert.deepEqual(
        stale.map(([k, e]) => `${name}.${k}: read its Chinese again, then ${hashOf(e)}`),
        [],
      );
    }
  });

  it("preserves placeholders, commands, options, files/settings, numbers, and Han presence", () => {
    for (const [name, { en, zh, asTheyAre = [], inWords = [] }] of Object.entries(UI_WORDS)) {
      for (const allowKey of asTheyAre) {
        assert.ok(Object.hasOwn(en, allowKey), `${name}.asTheyAre has unknown key: ${allowKey}`);
      }
      for (const [key, e] of Object.entries(en)) {
        const chinese = zh[key]?.[1] ?? "";
        for (const text of textsOf(e)) {
          for (const [what, pattern] of SAME) {
            const [has, wants] = [all(chinese, pattern), all(text, pattern)];
            const why = `${name}.${key}: ${what}`;
            if (what === "numbers" && inWords.includes(key)) assert.notDeepEqual(has, wants, why);
            else assert.deepEqual(has, wants, why);
          }
        }
        if (!textsOf(e).some((t) => /[a-z]/i.test(t.replace(/\{\w+\}/g, "")))) continue;
        const translated = /\p{Script=Han}/u.test(chinese);
        assert.equal(translated, !asTheyAre.includes(key), `${name}.${key} is Chinese`);
      }
    }
  });

  it("i18n.js engine: single-pass substitution, ours() spacing, full-width brackets, and plurals", () => {
    const prev = getLanguage();
    try {
      const say = createSpeaker(
        {
          pair: "{a} and {b}",
          inside: "in {a} is",
          two: "{a} {b} is",
          only: "only {a} may {b}",
          items: {
            one: "Show {count} more line ({total} total)",
            other: "Show {count} more lines ({total} total)",
          },
          seats: {
            one: "{seats} seat · {working} working",
            other: "{seats} seats · {working} working",
          },
        },
        {
          pair: ["", "{b} 和 {a}"],
          inside: ["", "在 {a} 里"],
          two: ["", "上的{a} {b} 没有"],
          only: ["", "只有 {a} 能 {b} 做"],
          items: ["", "展开另外 {count} 行（共 {total} 行）"],
          seats: ["", "{seats} 个席位 · {working} 个运行中"],
        },
      );

      setLanguage("zh");
      assert.equal(say("pair", { a: "{b}", b: "$&" }), "$& 和 {b}");
      assert.equal(say("inside", { a: ours("默认环境") }), "在默认环境里");
      assert.equal(say("inside", { a: ours("dsh 的环境") }), "在 dsh 的环境里");
      assert.equal(say("inside", { a: "/Users/alice/项目" }), "在 /Users/alice/项目 里");
      assert.equal(say("two", { a: ours("席位"), b: "dev" }), "上的席位 dev 没有");
      assert.equal(say("only", { a: "（没有）", b: "x" }), "只有（没有）能 x 做");
      assert.equal(say("only", { a: "「默认」", b: "x" }), "只有「默认」能 x 做");
      assert.equal(say("only", { a: '"a （b） c"', b: "y（z）" }), '只有 "a （b） c" 能 y（z）做');
      assert.equal(say("items", { count: 1, total: 10 }), "展开另外 1 行（共 10 行）");

      setLanguage("en");
      assert.equal(say("inside", { a: ours("b") }), "in b is");
      assert.equal(say("items", { count: 1, total: 10 }), "Show 1 more line (10 total)");
      assert.equal(say("items", { count: 3, total: 10 }), "Show 3 more lines (10 total)");
      assert.equal(say("seats", { seats: 1, working: 1 }), "1 seat · 1 working");
      assert.equal(say("seats", { seats: 2, working: 1 }), "2 seats · 1 working");

      // Explicit per-call language override does not mutate active language.
      assert.equal(say("items", { count: 2, total: 5 }, "zh"), "展开另外 2 行（共 5 行）");
      assert.equal(getLanguage(), "en");

      assert.equal(parseUiLanguage({ language: "zh" }), "zh");
      assert.equal(parseUiLanguage({ language: "en" }), "en");
      assert.equal(parseUiLanguage({ api: 1 }), "en");
      assert.equal(parseUiLanguage({ language: "fr" }), "en");
      assert.equal(parseUiLanguage(null), "en");
    } finally {
      setLanguage(prev);
    }
  });

  it("hydrateStaticDom updates text, title, dataset.uiTip, aria-label, and placeholder", () => {
    const prev = getLanguage();
    try {
      const makeNode = (
        init: Record<string, string>,
        text = "",
        dataset: Record<string, string> = {},
      ) => {
        const a = new Map(Object.entries(init));
        return {
          textContent: text,
          dataset,
          getAttribute: (k: string) => a.get(k) ?? null,
          setAttribute: (k: string, v: string) => {
            a.set(k, v);
          },
          attrs: a,
        };
      };
      const textNode = makeNode({ "data-i18n": "shell.navBoard" }, "Board");
      const titleNode = makeNode({ "data-i18n-title": "shell.titleOps", title: "Ops" });
      const ariaNode = makeNode({ "data-i18n-aria": "shell.ariaViews", "aria-label": "Views" });
      const phNode = makeNode({ "data-i18n-placeholder": "shell.phSeat", placeholder: "seat" });
      const root = {
        querySelectorAll(sel: string) {
          if (sel === "[data-i18n]") return [textNode];
          if (sel === "[data-i18n-title]") return [titleNode];
          if (sel === "[data-i18n-aria]") return [ariaNode];
          if (sel === "[data-i18n-placeholder]") return [phNode];
          return [];
        },
      };
      setLanguage("zh");
      hydrateStaticDom(root as never, wordsChrome.t);
      assert.equal(textNode.textContent, "看板");
      assert.equal(titleNode.attrs.get("title"), "运行日志、规则、账号与诊断");
      assert.equal(ariaNode.attrs.get("aria-label"), "视图切换");
      assert.equal(phNode.attrs.get("placeholder"), "席位");

      setLanguage("en");
      hydrateStaticDom(root as never, wordsChrome.t);
      assert.equal(textNode.textContent, "Board");
      assert.equal(titleNode.attrs.get("title"), "Logs, rules, accounts, and doctor");
      assert.equal(ariaNode.attrs.get("aria-label"), "Views");
      assert.equal(phNode.attrs.get("placeholder"), "seat");
    } finally {
      setLanguage(prev);
    }
  });

  it("every data-i18n* attribute in assets.ts SHELL maps to an existing words-chrome key", () => {
    const html = Buffer.from(uiAssets().get("")?.body ?? "").toString("utf8");
    const attrMatches = [
      ...html.matchAll(/\b(data-i18n(?:-title|-aria|-placeholder)?)\s*=\s*"([^"]+)"/g),
    ];
    assert.ok(
      attrMatches.length >= 150,
      `expected >= 150 data-i18n* attrs, got ${attrMatches.length}`,
    );
    for (const [, attr, key] of attrMatches) {
      assert.ok(key && wordsChrome.t.has(key), `assets.ts ${attr} references missing key: ${key}`);
    }
  });

  it("converted Domain 1 UI files write no raw multi-word English sentences past the catalogue", () => {
    for (const [file, stays] of Object.entries(CONVERTED_UI_FILES)) {
      const whole = readFileSync(new URL(file, PAGE_DIR), "utf8");
      const source = whole
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*(?:\/\/|import\b|\} from\b).*$/gm, "");
      const used = new Set<RegExp>();
      const own = [...source.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)]
        .map((m) => (m[1] ?? m[2] ?? "").replace(/\\n$/, "").trim())
        // Skip CSS class lists (contain `-`, `_`, `.`, or `#`), command templates, and non-prose tokens.
        .filter((s) => {
          const cleaned = s.replace(/\$\{[^}]*\}/g, "").trim();
          const isCssLike =
            /^[.#]?[a-z0-9_-]+(?:\s+[.#]?[a-z0-9_-]+)*$/.test(cleaned) && /[.#_-]/.test(cleaned);
          return (
            !isCssLike &&
            !/^(?:batolin|btl) /.test(cleaned) &&
            /[A-Z][a-z]+\s+[a-z]{2,}|[a-z]{3,}\s+[a-z]{3,}/.test(cleaned)
          );
        })
        .filter((s) => {
          const hit = stays.filter((r) => r.test(s));
          for (const r of hit) used.add(r);
          return hit.length === 0;
        });
      assert.deepEqual(own, [], `${file}: raw English sentence outside catalogue`);
      const idle = stays.filter((r) => !used.has(r));
      assert.deepEqual(idle, [], `${file}: unused exception in CONVERTED_UI_FILES`);
    }
  });

  it("Domain 1 Chrome helpers localize cleanly in Chinese and keep English exact", () => {
    const prev = getLanguage();
    try {
      setLanguage("zh");
      const now = Date.parse("2027-01-02T12:00:00Z");
      const ending = endingNotes(
        [{ line: "team", clears_at: now + 3_600_000, by: "work-mac" }],
        now,
      );
      assert.match(ending[0]?.text ?? "", /line "team".*"work-mac"/);
      assert.match(ending[0]?.text ?? "", /\p{Script=Han}/u);

      const left = leftNotes([{ line: "shared", owner: "alice", at: Math.floor(now / 1000) }]);
      assert.match(left[0]?.text ?? "", /"alice".*"shared"/);
      assert.match(foldedText([...ending, ...left]), /\p{Script=Han}/u);

      const wakes = wakesUsedUp(
        [
          {
            seat: "dev",
            undelivered: 1,
            usage: [{ limit: "line_day", left: 0, max: 100, resets_at: "2027-01-02T15:00:00Z" }],
          },
        ],
        now,
      );
      assert.match(wakes.texts[0] ?? "", /line_day/);
      assert.match(wakes.texts[0] ?? "", /\p{Script=Han}/u);

      const lost = lostRows({
        seat: "dev",
        records: [{ type: "failed", message_id: "m1", seat: "dev", ts: "2027-01-02T11:00:00Z" }],
        messages: new Map([["m1", { from: { kind: "person", name: "alice" }, body: "hi" }]]),
        givenUp: new Set(["dev\0m1"]),
      });
      assert.equal(lost[0]?.other, "你");
      assert.match(lost[0]?.reason ?? "", /没能送进这个会话/);

      assert.match(
        refusedText({ line: "team", seat: "dev", code: "name_taken", device: "mac-2" }),
        /你的电脑 "mac-2".*batolin join team:<name>/,
      );

      assert.match(validateLineDescriptionField("title", "") ?? "", /请写点内容/);
      assert.match(validateLineDescriptionField("title", "a".repeat(65)) ?? "", /^名称最多 64/);
      assert.match(validateLineDescriptionField("about", "bad\nline") ?? "", /^简介只能是一行/);

      const rows = lineRows(
        [{ line: "team", seats: 2, sources: 1, pending: true, rules: { state: "stale" } }],
        "team",
      );
      assert.match(
        rows[0]?.text ?? "",
        /team（当前）：2 个席位，1 个来源，规则 stale（还没同步到中枢）/,
      );

      const sr = seatRow({
        seat: "dev",
        instance: "1",
        state: "idle",
        undelivered: 2,
        unconfirmed: 1,
      });
      assert.ok(sr.cells.some(([k, v]) => k === "正在等待" || v === "2 条未送达，1 条未确认"));
      assert.equal(
        queueRows([{ message: { id: "m1" }, stage: "closed", mode: "turn" }])[0]?.text.startsWith(
          "等待中（已关闭）",
        ),
        true,
      );
      assert.match(
        accountGroups([
          {
            host: "claude-code",
            config_dir: "~/.claude",
            default: true,
            hook: "ok",
            sessions: "1",
          },
        ]).get("claude-code")?.[0] ?? "",
        /~\/\.claude（默认）：hook ok，会话 1/,
      );
      assert.equal(
        rulesView({ line: "team", source: "invalid", rules: null, defaulted: [] }).json,
        "没有可用规则",
      );
      assert.equal(formatRelativeShort("2027-01-02T11:59:50Z", now), "刚刚");
      assert.equal(formatRelativeShort("2027-01-02T11:55:00Z", now), "5 分钟前");
      assert.equal(formatPaletteDefaultLineButton("team", "default").text, "把 team 设为默认 line");
      assert.match(formatRuleChangeGuidance("team", "owner", true), /batolin rules push team/);
    } finally {
      setLanguage(prev);
    }
  });

  it("parseProposalPageLines extracts check code, claimed name, and tech lines from both EN and ZH confirmPage output", () => {
    const proposal: Record<string, unknown> = {
      version: 1,
      kind: "device.approve",
      initiator: { user: "lan:alice" },
      created: 1_760_000_000,
      exp: 1_760_003_600,
      params: {
        device: "dev-thumbprint-1234567890",
        confirm_key: "ck-thumbprint-1234567890",
        check_code: "ABCD-1234",
        device_name: "alice-laptop",
      },
    };

    const enLines = confirmPage(proposal, "en").slice(1);
    const enParsed = parseProposalPageLines(enLines);
    assert.equal(enParsed.checkCode?.code, "ABCD-1234");
    assert.match(enParsed.checkCode?.note ?? "", /refuse if the device is not at hand/);
    assert.equal(enParsed.claimedName, '"alice-laptop"');
    assert.ok(enParsed.techLines.some((l) => l.includes("its key:")));
    assert.ok(enParsed.techLines.some((l) => l.includes("its confirm key:")));

    const zhLines = confirmPage(proposal, "zh").slice(1);
    const zhParsed = parseProposalPageLines(zhLines);
    assert.equal(zhParsed.checkCode?.code, "ABCD-1234");
    assert.match(zhParsed.checkCode?.note ?? "", /那台电脑不在手边，就不要批准/);
    assert.equal(zhParsed.claimedName, '"alice-laptop"');
    assert.ok(zhParsed.techLines.some((l) => l.includes("它的密钥：")));
    assert.ok(zhParsed.techLines.some((l) => l.includes("它的确认密钥：")));
    assert.equal(
      zhParsed.summaryLines.some((l) => l.includes("它的密钥：") || l.includes("核对码：")),
      false,
      "tech lines and check code should not leak into summaryLines",
    );

    // Also recognizes Chinese proposal ID header (`编号 <id>（<kind>）`).
    const idParsed = parseProposalPageLines(["编号 AAAAAAAAAAAAAAAAAAAAAA（device.approve）"]);
    assert.equal(idParsed.techLines.length, 1);
    assert.equal(idParsed.summaryLines.length, 0);

    // Supports 3-segment check codes (e.g. `ABCD-EFGH-1234`) without breaking the parenthesized warning.
    const threeSegProposal = {
      ...proposal,
      params: {
        ...(proposal["params"] as Record<string, unknown>),
        check_code: "ABCD-EFGH-1234",
      },
    };
    const threeSegEn = parseProposalPageLines(confirmPage(threeSegProposal, "en").slice(1));
    assert.equal(threeSegEn.checkCode?.code, "ABCD-EFGH-1234");
    assert.match(threeSegEn.checkCode?.note ?? "", /refuse if the device is not at hand/);
    const threeSegZh = parseProposalPageLines(confirmPage(threeSegProposal, "zh").slice(1));
    assert.equal(threeSegZh.checkCode?.code, "ABCD-EFGH-1234");
    assert.match(threeSegZh.checkCode?.note ?? "", /那台电脑不在手边，就不要批准/);

    // Preserves boundary spaces across 32-column box-drawing wraps of long device names.
    const longSpacedName = "alice macbook pro 16 inch work desk build machine";
    const longProposal = {
      ...proposal,
      params: {
        ...(proposal["params"] as Record<string, unknown>),
        device_name: longSpacedName,
      },
    };
    for (const lang of ["en", "zh"] as const) {
      const wrapped = confirmPage(longProposal, lang).slice(1);
      const parsed = parseProposalPageLines(wrapped);
      assert.equal(
        parsed.claimedName,
        `"${longSpacedName}"`,
        `boundary spaces preserved in ${lang} wrapped name`,
      );
    }
  });
});
