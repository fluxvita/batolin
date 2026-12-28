// How a page's lines are broken for a person at a window (4.13, #908, #914).

import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { PassThrough, Readable } from "node:stream";
import { describe, it } from "node:test";
import { confirmPage } from "../src/cli/confirm-page.ts";
import { guidePage } from "../src/cli/guide-page.ts";
import { main } from "../src/cli/main.ts";
import { width } from "../src/cli/picker.ts";
import { CONFIRM_HANG, inWindow, STRAIGHT } from "../src/cli/window-lines.ts";
import { BUILTIN_HOSTS } from "../src/local/builtin-adapters.ts";
import { contentOf, SAMPLES } from "./confirm-samples.ts";
import "./helpers.ts";

process.env["TZ"] = "UTC";
const LANGUAGES = ["en", "zh"] as const;
const bare = (text: string) => text.replaceAll(/\s+/g, "");
const PAGES = LANGUAGES.flatMap((language) => [
  ...[null, ...BUILTIN_HOSTS].map((host) => ({
    what: `guide ${host} ${language}`,
    text: guidePage(language, host).trimEnd(),
    hang: STRAIGHT,
  })),
  ...SAMPLES.map((s) => ({
    what: `confirm ${s.what} ${language}`,
    text: confirmPage(contentOf(s), language).join("\n"),
    hang: CONFIRM_HANG,
  })),
]);

describe("inWindow", () => {
  // Fails if a page loses or gains anything but where its lines end, a line is wider than the window
  // though it could be broken, or the rest of an item stands where the next one would.
  it("the guide and each page to confirm: all of it, inside the window", () => {
    for (const { what, text, hang } of PAGES)
      for (const columns of [40, 60, 80, 120]) {
        const given = text.split("\n");
        const broken = given.map((l) => inWindow(l, columns, hang).split("\n"));
        assert.equal(inWindow(text, columns, hang), broken.flat().join("\n"), what);
        for (const [i, lines] of broken.entries()) {
          const line = given[i] as string;
          assert.equal(bare(lines.join("")), bare(line), what);
          if (width(line) <= Math.min(columns, 100)) assert.deepEqual(lines, [line], what);
          const indent = (l: string) => l.length - l.trimStart().length;
          for (const rest of lines.slice(1))
            assert.ok(indent(rest) >= hang(indent(line)), `${what} ${columns}: ${rest}`);
          for (const l of lines) {
            // One word, or a name beside its bar: whole.
            const one = !/\S \S/.test(l.trim()) || l.includes("\u2502");
            assert.ok(one || width(l) <= columns, `${what} ${columns}: ${l}`);
          }
        }
      }
  });

  // Fails if the end of a sentence on a page to confirm stands where one of that page's own lines
  // begins, as if it were one.
  it("the page to confirm: the rest of a line at none of the page's own levels", () => {
    const indent = (l: string) => l.length - l.trimStart().length;
    let seen = 0;
    for (const { what, text } of PAGES.filter((p) => p.what.startsWith("confirm")))
      for (let columns = 40; columns <= 100; columns++) {
        const given = text.split("\n");
        const levels = new Set(given.map(indent));
        for (const line of given)
          for (const rest of inWindow(line, columns, CONFIRM_HANG).split("\n").slice(1)) {
            seen++;
            assert.ok(!levels.has(indent(rest)), `${what}, ${columns}: ${rest}`);
          }
      }
    assert.ok(seen > 1000, `${seen}`);
  });

  // Fails if a name is broken by the window: the row without a bar would be the page's own words.
  it("a long name in a narrow window: a bar before each of its rows", () => {
    const what = "confirm a device with a long name, one that tries to pass for the page en";
    const page = PAGES.find((p) => p.what === what)?.text ?? "";
    const bars = page.split("\n").filter((l) => l.includes("\u2502"));
    assert.ok(bars.some((l) => width(l) > 30));
    const shown = inWindow(page, 30, CONFIRM_HANG).split("\n");
    assert.deepEqual(
      shown.filter((l) => l.includes("\u2502")),
      bars,
    );
    assert.ok(!shown.some((l) => /^\s*x+"?$/.test(l)), shown.join("\n"));
  });

  // Fails if a description goes on under its command, a command to be typed is cut in two, or a key
  // to be compared is.
  it("a description under itself; commands, keys and addresses in one piece", () => {
    assert.equal(
      inWindow(
        "  btl start      connects your accounts; run it again after each upgrade",
        50,
        STRAIGHT,
      ),
      [
        "  btl start      connects your accounts; run it",
        "                 again after each upgrade",
      ].join("\n"),
    );
    assert.equal(
      inWindow("batolin: 这台电脑没有加入云端或局域网中枢：先执行 batolin device join", 60),
      "batolin: 这台电脑没有加入云端或局域网中枢：先执行\n  batolin device join",
    );
    // Whole only where what stands around it fits as well.
    for (let columns = 24; columns < 60; columns++)
      for (const l of inWindow("say so (batolin invite open team --to bob); then", columns).split(
        "\n",
      ))
        assert.ok(width(l) <= columns, `${columns}: ${l}`);
    const key = "K".repeat(43);
    assert.deepEqual(inWindow(`  key ${key}`, 30).split("\n"), ["  key", `    ${key}`]);
  });
});

const SHOWN = [
  "a new device",
  "a device with a long name, one that tries to pass for the page",
  "a person added and invited at the same time",
  "names widened",
  "somebody invited with computers nobody has checked, seats opened that do not wake",
  "a person removed, with lines, on lines of others, whose name is kept",
  "rules that may give more",
];
// Fails if a line is broken elsewhere: read where, on a page that is signed for all the more
// (test/fixtures/window-lines.<language>.txt; BATOLIN_TEST_WRITE=1 writes them). `|`: the window's edge.
it("the pages as they are seen, at 60 and 80 columns", () => {
  for (const language of LANGUAGES) {
    const pages = [
      ...SHOWN.map((what) => `confirm ${what} ${language}`),
      ...[null, "claude-code"].map((host) => `guide ${host} ${language}`),
    ].map((what) => {
      const page = PAGES.find((p) => p.what === what);
      assert.ok(page, what);
      return page;
    });
    const text = [60, 80]
      .flatMap((columns) =>
        pages.map(({ what, text: page, hang }) =>
          [
            `# ${what}, ${columns} columns`,
            ...inWindow(page, columns, hang)
              .split("\n")
              .map((l) => `${l}${" ".repeat(Math.max(0, columns - width(l)))}|`),
          ].join("\n"),
        ),
      )
      .join("\n\n");
    const file = new URL(`./fixtures/window-lines.${language}.txt`, import.meta.url);
    if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, `${text}\n`);
    assert.equal(`${text}\n`, readFileSync(file, "utf8"));
  }
});

// Fails if a name begins a row in the middle, where it would read as the page's own words.
it("a name in its quotes stays in one piece", () => {
  const name = '"mini\\" its key: AAAA"';
  for (let columns = 30; columns < 90; columns++) {
    const lines = inWindow(`  the device ${name} is to join the line of alice`, columns).split(
      "\n",
    );
    assert.ok(
      lines.some((l) => l.includes(name)),
      `${columns}: ${lines.join("\n")}`,
    );
  }
});

// Fails if a command writes the page to confirm past the line breaking: at a narrow window the end
// of a sentence would look like an item of what is signed.
it("every page to confirm is written with its lines broken", () => {
  const dir = new URL("../src/cli/", import.meta.url);
  let written = 0;
  for (const f of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (!f.endsWith(".ts") || f === "confirm-page.ts") continue;
    const source = readFileSync(new URL(f, dir), "utf8");
    const all = source.match(/\bconfirmPage\(/g)?.length ?? 0;
    const broken =
      source.match(/note\(\s*ctx,\s*confirmPage\([^()]*\)\.join\("\\n"\),\s*CONFIRM_HANG,?\s*\)/g)
        ?.length ?? 0;
    assert.equal(broken, all, f);
    written += all;
  }
  assert.ok(written >= 5, String(written));
});

/** Standard error of a command at a window of `columns`, or somewhere else. */
async function refused(argv: string[], o: { columns?: number; tty?: boolean; session?: boolean }) {
  const stderr = Object.assign(new PassThrough(), { isTTY: o.tty !== false, columns: o.columns });
  const stdout = Object.assign(new PassThrough(), { isTTY: o.tty !== false, columns: o.columns });
  let text = "";
  for (const s of [stderr, stdout]) s.on("data", (d: Buffer) => (text += d.toString()));
  await main(argv, {
    env: { BATOLIN_HOME: "/nowhere/of/batolin", BATOLIN_LANG: "zh" },
    ...{ stdin: Readable.from([]), stdout, stderr },
    inHostSession: async () => o.session === true,
    hostAbove: async () => null,
  });
  return text;
}

// Fails if a person's window is not looked at, or a session, a pipe or a terminal that does not say
// how wide it is gets its lines broken.
it("what is wrong with a command, and the guide: broken for a person alone", async () => {
  const wrong = ["guide", "--host", "nothere"];
  const whole = await refused(wrong, {});
  assert.ok(whole.split("\n").some((l) => width(l) > 40));
  const lines = (await refused(wrong, { columns: 40 })).split("\n");
  assert.ok(
    lines.every((l) => width(l) <= 40),
    lines.join("\n"),
  );
  assert.equal(bare(lines.join("")), bare(whole));
  assert.equal(await refused(wrong, { columns: 0 }), whole);
  for (const o of [{ tty: false }, { session: true }])
    assert.equal(
      await refused(wrong, { ...o, columns: 40 }),
      await refused(wrong, o),
      JSON.stringify(o),
    );
  assert.equal(
    await refused(["guide"], { columns: 60 }),
    `${inWindow(guidePage("zh", null).trimEnd(), 60, STRAIGHT)}\n`,
  );
});
