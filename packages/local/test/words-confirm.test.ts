// The page to confirm, kept in both languages (0054).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { confirmPage, confirmSummary, wideningLines } from "../src/cli/confirm-page.ts";
import * as page from "../src/cli/words/confirm-page.ts";
import { rulesChanges } from "../src/hub/proposals/rules-diff.ts";
import { contentOf, drawnIn, kept, SAMPLES } from "./confirm-samples.ts";
import { all, textsOf } from "./words-list.ts";

// The pages give times by the clock here.
process.env["TZ"] = "UTC";

describe("the page to confirm, in both languages (0054, 5.11)", () => {
  // Fails if a space is left next to a full-width bracket of the page's own.
  it("no space next to a full-width bracket", () => {
    for (const line of drawnIn("zh").split("\n")) {
      assert.doesNotMatch(
        line.trimStart().replace(/"(?:[^"\\]|\\.)*"/g, '""'),
        / （|） (?!$)/,
        line,
      );
    }
  });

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

  // Fails if a page says again, further down, what its first line says.
  it("what it does is said once", () => {
    for (const s of SAMPLES) {
      for (const language of ["en", "zh"] as const) {
        const [first = "", ...rest] = confirmPage(contentOf(s), language);
        const again = rest.filter((l) => l.trim().toLowerCase() === first.toLowerCase());
        assert.deepEqual(again, [], s.what);
      }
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
