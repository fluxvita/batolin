import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { nextOf } from "../src/cli/commands/hub.ts";
import { confirmPage, confirmSummary, wideningLines } from "../src/cli/confirm-page.ts";
import { GUIDE_PARTS } from "../src/cli/guide-parts.ts";
import { COMMANDS } from "../src/cli/main.ts";
import { type English, hashOf, ours, speaker } from "../src/cli/words/catalogue.ts";
import * as confirm from "../src/cli/words/confirm.ts";
import * as confirmKey from "../src/cli/words/confirm-key.ts";
import * as page from "../src/cli/words/confirm-page.ts";
import * as approve from "../src/cli/words/device-approve.ts";
import * as join from "../src/cli/words/device-join.ts";
import * as devicesSaid from "../src/cli/words/devices.ts";
import * as doctor from "../src/cli/words/doctor.ts";
import * as guide from "../src/cli/words/guide.ts";
import * as hub from "../src/cli/words/hub.ts";
import * as invited from "../src/cli/words/invited.ts";
import * as language from "../src/cli/words/language.ts";
import * as lines from "../src/cli/words/lines.ts";
import * as menu from "../src/cli/words/menu.ts";
import * as notices from "../src/cli/words/notices.ts";
import * as opened from "../src/cli/words/opened.ts";
import * as passphrase from "../src/cli/words/passphrase.ts";
import * as person from "../src/cli/words/person.ts";
import * as several from "../src/cli/words/several.ts";
import * as shared from "../src/cli/words/shared.ts";
import * as start from "../src/cli/words/start.ts";
import * as startQuestions from "../src/cli/words/start-questions.ts";
import * as status from "../src/cli/words/status.ts";
import * as wasSeat from "../src/cli/words/was-seat.ts";
import { nextStep } from "../src/hub/lan/accept-record.ts";
import { rulesChanges } from "../src/hub/proposals/rules-diff.ts";
import { contentOf, drawnIn, kept, SAMPLES } from "./confirm-samples.ts";
import * as doctorSamples from "./doctor-samples.ts";

// The pages give times by the clock here.
process.env["TZ"] = "UTC";

/** Every catalogue: the English, and the Chinese by its keys. */
const CATALOGUES: Record<
  string,
  { en: Record<string, English>; zh: Record<string, readonly [string, string]> }
> = {
  "confirm-page": page,
  confirm,
  "confirm-key": confirmKey,
  "device-approve": approve,
  "device-join": join,
  devices: devicesSaid,
  doctor,
  guide,
  // Each host's page, beside its adapter.
  "guide-host": {
    en: Object.fromEntries(Object.entries(GUIDE_PARTS).map(([h, p]) => [h, p.person.en])),
    zh: Object.fromEntries(Object.entries(GUIDE_PARTS).map(([h, p]) => [h, p.person.zh])),
  },
  hub,
  invited,
  language,
  lines,
  menu,
  notices,
  opened,
  passphrase,
  person,
  several,
  shared,
  start,
  "start-questions": startQuestions,
  status,
  "was-seat": wasSeat,
};
const textsOf = (e: English) => (typeof e === "string" ? [e] : [e.one, e.other]);
/** The 0-9 of the characters a name may have are no numbers; 10-20 and 0-95 are. */
const all = (text: string, pattern: RegExp) =>
  [...new Set(text.replace(/(?<!\d)0-9(?!\d)/g, "").match(pattern) ?? [])].sort();
/** A command of batolin's as it is typed, the longest name first. */
const COMMAND = `\\b(?:batolin|btl) (?:${COMMANDS.map((c) => c.name)
  .sort((a, b) => b.length - a.length)
  .join("|")})(?![\\w-])`;
/** What must be the same in both: names to fill in; commands, options, files, limits; numbers. */
const SAME: [string, RegExp][] = [
  ["names in braces", /\{\w+\}/g],
  ["commands", new RegExp(COMMAND, "g")],
  ["options", /(?<![\w-])--[a-z][a-z-]*/g],
  ["files and settings", /\b[a-z_]+(?:\.[a-z_{}]+)+/g],
  ["numbers", /(?<![\w{])\d+(?![\w}])/g],
];

/** Texts with nothing to translate: a host's own word, or none in Chinese. */
const AS_THEY_ARE = new Set([
  "doctor.plugin_profile",
  "doctor.plugin_home",
  "doctor.where_waits",
  "several.lines",
  // Two of a list; a column of names, called as everywhere.
  "person.and",
  "person.h_line",
  "shared.was_on",
]);

describe("what a person reads, in both languages (0054)", () => {
  // Fails if an English text is changed and nobody looked at its Chinese.
  it("each Chinese text is of the English there is now", () => {
    for (const [name, { en, zh }] of Object.entries(CATALOGUES)) {
      const of = Object.entries(en).filter(([k, e]) => zh[k]?.[0] !== hashOf(e));
      assert.deepEqual(
        of.map(([k, e]) => `${name}.${k}: read its Chinese again, then ${hashOf(e)}`),
        [],
      );
    }
  });

  // Fails if a Chinese text leaves out, or adds, a value, a command, an option or a number.
  it("the same values, commands, options, settings and numbers", () => {
    for (const [name, { en, zh }] of Object.entries(CATALOGUES)) {
      for (const [key, e] of Object.entries(en)) {
        const chinese = zh[key]?.[1] ?? "";
        for (const text of textsOf(e)) {
          for (const [what, pattern] of SAME) {
            assert.deepEqual(all(chinese, pattern), all(text, pattern), `${name}.${key}: ${what}`);
          }
        }
        // Unless there is nothing in it but what is given.
        if (!textsOf(e).some((t) => /[a-z]/i.test(t.replace(/\{\w+\}/g, "")))) continue;
        if (AS_THEY_ARE.has(`${name}.${key}`)) continue;
        assert.match(chinese, /\p{Script=Han}/u, `${name}.${key} is Chinese`);
      }
    }
  });

  // Fails if a name a person chose, with braces in it, is filled in once more.
  it("what is given goes in as it is", () => {
    const say = speaker({ x: "{a} and {b}" }, { x: ["", "{b} 和 {a}"] }, "zh");
    assert.equal(say("x", { a: "{b}", b: "$&" }), "$& 和 {b}");
  });

  // Fails if Chinese of ours is kept apart from the sentence, or a path that ends in Chinese runs
  // on into it.
  it("no space next to Chinese of ours; one next to what is given from elsewhere", () => {
    const say = speaker({ x: "in {a} is" }, { x: ["", "在 {a} 里"] }, "zh");
    assert.equal(say("x", { a: ours("默认环境") }), "在默认环境里");
    assert.equal(say("x", { a: ours("dsh 的环境") }), "在 dsh 的环境里");
    assert.equal(say("x", { a: "/Users/alice/项目" }), "在 /Users/alice/项目 里");
    const two = speaker({ x: "{a} {b} is" }, { x: ["", "上的{a} {b} 没有"] }, "zh");
    assert.equal(two("x", { a: ours("席位"), b: "dev" }), "上的席位 dev 没有");
    assert.equal(speaker({ x: "in {a}" }, { x: ["", ""] }, "en")("x", { a: ours("b") }), "in b");
  });

  // Fails if a space is left next to a full-width bracket, or one inside a name is taken away.
  it("no space next to a full-width bracket, in Chinese", () => {
    const say = speaker({ x: "only {a} may {b}" }, { x: ["", "只有 {a} 能 {b} 做"] }, "zh");
    assert.equal(say("x", { a: "（没有）", b: "x" }), "只有（没有）能 x 做");
    assert.equal(say("x", { a: '"a （b） c"', b: "y（z）" }), '只有 "a （b） c" 能 y（z）做');
    for (const line of drawnIn("zh").split("\n")) {
      assert.doesNotMatch(
        line.trimStart().replace(/"(?:[^"\\]|\\.)*"/g, '""'),
        / （|） (?!$)/,
        line,
      );
    }
  });
});

/** What batolin help says of the commands: in Chinese later, with the others' (0054, 4). */
const HELP = new Set(
  COMMANDS.flatMap((c) => [c.name, c.summary, ...c.usage.split("\n").map((l) => l.trim())]),
);

/** The files that write what a command said in Chinese says; what in them stays English, and why. */
const SAID_BY: Record<string, string[]> = {
  confirm: [
    "commands/confirm.ts",
    "confirm-page.ts",
    "confirming.ts",
    "invite-page.ts",
    "opened.ts",
    "user-remove-page.ts",
  ],
  "device confirm-key reset": ["commands/device-confirm-key-reset.ts", "confirm-key-by-code.ts"],
  "hub user add": ["commands/hub-user.ts", "user-remove-page.ts"],
  "hub user ls": ["commands/hub-user.ts"],
  "hub user remove": ["commands/hub-user.ts", "user-remove-page.ts"],
  "hub user reset": ["commands/hub.ts", "commands/hub-user.ts"],
  "invite accept": ["commands/invites.ts"],
  "invite create": ["commands/collaborators.ts", "commands/invites.ts"],
  "invite decline": ["commands/invites.ts"],
  "invite ls": ["commands/invites.ts"],
  "invite open": ["commands/invites.ts"],
  "invite revoke": ["commands/invites.ts"],
  "device approve": ["commands/device-approve.ts", "confirm-page.ts"],
  "device join": [
    "commands/device-join.ts",
    "../cloud/join.ts",
    "../cloud/lan-join.ts",
    "../cloud/pair-join.ts",
    "secret-code-asked.ts",
    "../cloud/own-hub.ts",
  ],
  "device list": ["commands/device-list-revoke.ts"],
  "device revoke": ["commands/device-list-revoke.ts"],
  "device lines": ["commands/device-lines.ts", "cloud-lines.ts", "coming-along.ts"],
  "device lines add": ["commands/device-lines.ts", "cloud-lines.ts", "coming-along.ts"],
  doctor: [
    "commands/doctor.ts",
    "commands/doctor-probe.ts",
    "doctor-accounts.ts",
    "doctor-connections.ts",
    "doctor-lan.ts",
    "doctor-trust.ts",
    "hook-check.ts",
    "loaded-plugins.ts",
  ],
  // Not commands/guide.ts: what is written there a session reads. Its two sentences for a person,
  // of a wrong command line, are held to by cli-guide-page.test.ts.
  guide: ["guide-page.ts", "guide-parts.ts"],
  "hub start": ["commands/hub.ts"],
  "hub status": ["commands/hub.ts"],
  "hub stop": ["commands/hub.ts"],
  language: ["commands/language.ts"],
  "line share": ["commands/line-share.ts", "cloud-lines.ts", "proposal-wait.ts"],
  status: [
    "commands/status.ts",
    "line-words.ts",
    "ending-lines.ts",
    "for-you.ts",
    "joins-refused.ts",
    "reply-blocked.ts",
    "unclaimed-names.ts",
    "doctor-wildcard.ts",
    "../near-limit.ts",
  ],
  start: ["commands/start.ts", "commands/several.ts", "start-questions.ts", "allow-question.ts"],
};
/** Commands of such a file that are English still: each from where it begins to its end. */
const ENGLISH_STILL: Record<string, string[]> = {
  "commands/collaborators.ts": [
    "collaboratorLs",
    "collaboratorRmCommand",
    "lineLeaveCommand",
    "removal",
  ],
  "commands/device-lines.ts": ["deviceLines", "deviceLinesRemove"],
  // What send says.
  "../near-limit.ts": ["sentNotes"],
  "commands/status.ts": [
    "described",
    "showSeat",
    "usageText",
    "openText",
    "seatShow",
    "followSeat",
    "entryLine",
    "wait",
  ],
  "commands/hub.ts": [
    "hubUserReset",
    "hubAccept",
    "sayLeftBehind",
    "GONE_CONSEQUENCE",
    "STILL_PAUSED",
    "abandon",
    "handoverToMe",
  ],
};
const without = (source: string, names: readonly string[]) =>
  names.reduce((left, name) => {
    const begins = new RegExp(
      `^(?:export )?(?:async )?(?:const|function) ${name}\\b[\\s\\S]*?^(?:\\}|\\};|  ".*";)$`,
      "m",
    );
    assert.match(left, begins, name);
    return left.replace(begins, "");
  }, source);
const STAYS: RegExp[] = [
  // Only a session is told so, which reads English.
  /^batolin [a-z -]+ is for operators: /,
  /^\$\{command\} is for operators: /,
  // The error's own English: said by its key (cli/passphrase.ts keyTrouble).
  /^this device's confirm key is gone$/,
  /^\$\{what\} is for an operator: /,
  // Only where nobody reads at a terminal.
  /^not in a terminal: /,
  /^doctor --probe is for operators, not sessions$/,
  // Names in the code, never shown as they are; and what a command has in place of an address.
  /^the (?:hub|cloud)$/,
  /^<hub address>$/,
  // What was cut short, for the log: a person is told that it was interrupted.
  /^waiting for the confirmation$/,
  /^a code's prompt$/,
  /^the question$/,
  /^left pending: \$\{submitted\.proposal_id\}$/,
  // A command line to type, not a sentence.
  /^batolin [a-z -]+ (?:--lan )?\$\{[^ ]*$/,
  /^batolin [a-z -]+ --[a-z-]+$/,
  /^batolin hub user reset <name> --local --key \$\{\w+\}$/,
  /^batolin device join --lan \$\{.*\} --pair -$/,
  /^batolin device confirm-key reset --code -$/,
  /^batolin account add (?:<directory>$|--host \$\{)/,
  /^batolin device lines add \$\{wanted\./,
  /^batolin seat rebind \$\{seat\} /,
  // start: said to a session, or where no person reads at a terminal.
  /^--several asks in a terminal, /,
  /^\$\{SEVERAL\} is for an operator: /,
  /^batolin start needs --yes when /,
  /^batolin was disabled on purpose /,
  /^this computer's hub is a person's: /,
  /^default line: \$\{line\} \(its rules file is written with its first seat\)$/,
  // Said in each language, on either page.
  /^(?:English|中文)[:：] ?batolin language (?:en|zh)$/,
  // At the end of the text a session reads.
  /^Some things differ from host to host\. /,
  /^batolin [a-z -]+ --lan \$\{host\}/,
  // A command's name and usage, put together from its parts.
  /^(?:batolin )?device lines \$\{change\}/,
];

describe("a command said in Chinese is so whole (0054, 4)", () => {
  // Fails if a command is marked and nobody listed its files here, or the other way round.
  it("the commands marked are those listed", () => {
    const marked = COMMANDS.filter((c) => c.chinese === true).map((c) => c.name);
    assert.deepEqual(marked.sort(), Object.keys(SAID_BY).sort());
  });

  // Fails if such a command writes a sentence of its own, past the catalogue: it would be English
  // on a Chinese page.
  it("no sentence past the catalogue", () => {
    for (const file of new Set(Object.values(SAID_BY).flat())) {
      const whole = readFileSync(new URL(`../src/cli/${file}`, import.meta.url), "utf8");
      const source = without(whole, ENGLISH_STILL[file] ?? [])
        .replace(/\/\*[\s\S]*?\*\//g, "")
        // What goes into the run's log.
        .replace(/\brecorder\.(?:changed|failed)\([^;]*;/g, "")
        .replace(/^\s*(?:\/\/|import\b|\} from\b).*$/gm, "");
      const own = [...source.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)]
        .map((m) => (m[1] ?? m[2] ?? "").replace(/\\n$/, "").trim())
        .filter((s) => /[a-z]{2,} [a-z]{2,}/.test(s.replace(/\$\{[^}]*\}/g, "")))
        .filter((s) => ![...HELP].some((h) => h.includes(s)) && !new RegExp(`^${COMMAND}$`).test(s))
        .filter((s) => !STAYS.some((r) => r.test(s)));
      assert.deepEqual(own, [], file);
    }
  });
});

describe("what doctor may say, in both languages (0054)", () => {
  // Fails if a sentence changed in either language and its sample did not: read both, side by side.
  it("the samples are those kept (node test/doctor-samples.ts --write)", () => {
    for (const language of ["en", "zh"] as const)
      assert.equal(doctorSamples.drawnIn(language), doctorSamples.kept(language));
  });

  // Fails if a Chinese sentence is given an English one to go on from: half and half is harder to
  // read than either. Reasons from elsewhere are as they are, and commands, paths and names.
  it("no English sentence in a Chinese one", () => {
    const lines = doctorSamples.drawnIn("zh").split("\n");
    const left = (line: string) =>
      doctorSamples.REASONS.reduce((l, reason) => l.replaceAll(reason, ""), line)
        .replace(new RegExp(COMMAND, "g"), "")
        .replace(/"[^"]*"|\S*[/.<>=]\S*/g, "");
    const english = (line: string) => /[a-z]{2,}(?:,? [a-z]{2,}){2,}/i.test(left(line));
    assert.ok(english("this computer has used all 20 wake-ups：在那之前，消息叫不醒"), "told");
    assert.deepEqual(
      lines.filter((l) => !l.startsWith("#") && english(l)),
      [],
    );
  });
});

describe("what a hand-over waits for (5.11)", () => {
  // Fails if hub status says other than the hub's own code does (accept-record.ts), in English.
  it("the same words as nextStep's", () => {
    for (const stage of ["initialized", "transferred", "committing", "committed", "started", "x"]) {
      assert.equal(nextOf(stage, hub.hubWords("en")), nextStep(stage), stage);
    }
  });
});

describe("the page to confirm, in both languages (0054, 5.11)", () => {
  // Fails if a page changed in either language and its sample did not: read both, side by side.
  it("the pages are those kept (node test/confirm-samples.ts --write)", () => {
    assert.equal(drawnIn("en"), kept("en"));
    assert.equal(drawnIn("zh"), kept("zh"));
  });

  // Fails if the Chinese page has a line fewer or more, or one that leaves a value out.
  it("line for line, each with the same values", () => {
    // Codes, keys, names in quotes, users, times, JSON; not the words around them.
    const VALUES =
      /"(?:[^"\\]|\\.)*"|[\w-]{20,}|lan:\w+|\d{4}-\d\d-\d\d \d\d:\d\d|[\w]{5}-[\w]{5}|\[.*\]|\{.*\}/g;
    for (const s of SAMPLES) {
      const [en, zh] = (["en", "zh"] as const).map((l) => [
        ...confirmPage(contentOf(s), l),
        confirmSummary(contentOf(s), l),
      ]) as [string[], string[]];
      assert.equal(zh.length, en.length, s.what);
      en.forEach((line, i) => {
        const other = zh[i] as string;
        assert.equal(/^ */.exec(other)?.[0], /^ */.exec(line)?.[0], `${s.what}: ${line}`);
        assert.deepEqual(all(other, VALUES), all(line, VALUES), `${s.what}: ${line}`);
      });
    }
  });

  // Fails if a space inside a name or a value goes with those of the page's own words: the page
  // would show other than what is signed, and two names that differ in a space only would look alike.
  it("names and values with full-width brackets and spaces are shown as they are", () => {
    const name = "a （b） c ） （d";
    const rules = '{"version":4,"$comment":"（x） y （ z ）","names":["dev"]}';
    const content = (kind: string, params: object) => ({
      ...contentOf({ what: "", kind, params: params as Record<string, unknown> }),
      initiator: { user: "lan:alice", device: "x", device_name: name },
    });
    const line = { line: "team", previous: rules, rules, names_released: [] };
    const joining = { device: "x", name: "e （f） g" };
    for (const [c, values] of [
      [content("device.revoke", { device: "k （l） m", device_name: name }), ["k （l） m"]],
      [content("line.rules", line), [rules, rules]],
      [content("line.create", { name: "team", rules, joining }), [rules, '"e （f） g"']],
      [content("line.paint", { colour: "（red） or （ blue ）" }), ['"（red） or （ blue ）"']],
    ] as const) {
      for (const language of ["en", "zh"] as const) {
        const page = confirmPage(c, language).join("\n");
        for (const value of [`"${name}"`, ...values]) {
          const times = values.filter((v) => v === value).length || 1;
          assert.ok(page.split(value).length > times, `${language}: ${value} in\n${page}`);
        }
      }
    }
  });

  // Fails if what a hub gives for the names let go, no list of them, stops the page being drawn.
  it("names_released that is no list: the page without it", () => {
    const [sample] = SAMPLES.filter((x) => x.what === "names widened");
    assert.ok(sample !== undefined);
    for (const language of ["en", "zh"] as const) {
      const pageOf = (names_released: unknown): string[] =>
        confirmPage(
          contentOf({ ...sample, params: { ...sample.params, names_released } }),
          language,
        );
      for (const odd of [7, {}, "dev", null]) assert.deepEqual(pageOf(odd), pageOf([]));
    }
  });

  // Fails if a text of the page is drawn by no sample: nobody would have seen it in either language.
  it("every text is in a sample", () => {
    for (const [language, texts] of [
      ["en", Object.entries(page.en).flatMap(([k, e]) => textsOf(e).map((t) => [k, t]))],
      ["zh", Object.entries(page.zh).map(([k, [, t]]) => [k, t])],
    ] as const) {
      const drawn = drawnIn(language);
      const missing = (texts as [string, string][]).filter(([, t]) => {
        // The space next to what is given goes where that has a full-width bracket.
        const parts = t
          .split(/\{\w+\}/)
          .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/^ | $/g, " ?"));
        return !new RegExp(parts.join(".+?")).test(drawn);
      });
      assert.deepEqual(
        missing.map(([k]) => k),
        [],
        language,
      );
    }
  });

  // Fails if what may give more is not told from the rest in one of the languages: batolin ui
  // lists those lines apart, by their being the same as the page's.
  it("the lines that may give more are lines of the page", () => {
    for (const language of ["en", "zh"] as const) {
      for (const s of SAMPLES) {
        const lines = confirmPage(contentOf(s), language);
        const widens = wideningLines(contentOf(s), language);
        assert.ok(
          widens.every((l) => lines.includes(l)),
          s.what,
        );
      }
    }
    const more = SAMPLES.find((s) => s.what === "rules that may give more");
    assert.ok(more !== undefined && wideningLines(contentOf(more), "zh").length > 8);
  });

  // Fails if the page's words for a change are not those the cloud's page and batolin ui's give.
  it("a change of the rules is said in the same English as rules-diff's", () => {
    for (const s of SAMPLES.filter((x) => x.kind === "line.rules")) {
      let changes: ReturnType<typeof rulesChanges>;
      try {
        changes = rulesChanges(String(s.params["previous"]), String(s.params["rules"]));
      } catch {
        continue;
      }
      const lines = confirmPage(contentOf(s), "en");
      for (const c of [...changes.raising, ...changes.other]) {
        assert.ok(
          lines.some((l) => l.startsWith(`    ${c.what}: `)),
          c.what,
        );
      }
    }
  });
});
