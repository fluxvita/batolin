// Antigravity's quota from `agy usage` (adapters/antigravity/usage.ts; 4.11, research §9). The
// output here is made up in the recorded shape: no real account's numbers. `runUsage` runs a fake
// `agy` (a Node script), never the real one.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { levelOf, parseUsage, runUsage } from "../src/adapters/antigravity/usage.ts";

const NOW = new Date("2026-12-18T09:00:00Z");
const OUTPUT = [
  "Gemini Models\tWeekly Limit Remaining\t87%\t2026-12-21T00:00:00Z",
  "Gemini Models\tFive Hour Limit Remaining\t100%\t",
  "Claude and GPT models\tWeekly Limit Remaining\t15%\t2026-12-20T08:30:00Z",
  "Claude and GPT models\tFive Hour Limit Remaining\t40%\t2026-12-18T12:00:00Z",
  "",
].join("\n");

// Fails if a line is not read into its group, window, used percentage (100 minus what is left)
// and reset time (null while the window has not started, the trailing tab there or not), or the
// level is not the tightest window's.
test("parseUsage: the four windows, used from left; empty resets null", () => {
  const q = parseUsage(OUTPUT, NOW);
  assert.deepEqual(q, {
    state: "known",
    windows: [
      {
        group: "Gemini Models",
        name: "weekly",
        used_percent: 13,
        resets_at: "2026-12-21T00:00:00.000Z",
      },
      { group: "Gemini Models", name: "five_hour", used_percent: 0, resets_at: null },
      {
        group: "Claude and GPT models",
        name: "weekly",
        used_percent: 85,
        resets_at: "2026-12-20T08:30:00.000Z",
      },
      {
        group: "Claude and GPT models",
        name: "five_hour",
        used_percent: 60,
        resets_at: "2026-12-18T12:00:00.000Z",
      },
    ],
    level: "near",
    source: "agy_usage",
    observed_at: "2026-12-18T09:00:00.000Z",
  });
  const noTab = OUTPUT.replace("100%\t\n", "100%\n");
  assert.equal(parseUsage(noTab, NOW).state, "known");
});

// Fails if the level is not ok below the line, near past it, at 100.
test("levelOf: ok, near past 80, at 100", () => {
  const w = (used: number) => [{ group: "g", name: "weekly", used_percent: used, resets_at: null }];
  assert.equal(levelOf(w(80)), "ok");
  assert.equal(levelOf(w(81)), "near");
  assert.equal(levelOf(w(100)), "at");
});

// Fails if output not shaped as recorded is read as anything but unknown (a guess would show a
// person a quota that is not theirs).
test("parseUsage: anything not shaped so is unknown as a whole", () => {
  const bad = [
    "",
    "Gemini Models\tWeekly Limit Remaining\t87%\t2026-12-21T00:00:00Z\textra",
    "Gemini Models\tMonthly Limit Remaining\t87%\t",
    "Gemini Models\tWeekly Limit Remaining\t87 %\t",
    "Gemini Models\tWeekly Limit Remaining\t187%\t",
    "Gemini Models\tWeekly Limit Remaining\tabout half\t",
    "Gemini Models\tWeekly Limit Remaining\t87%\tnext Monday",
    "\tWeekly Limit Remaining\t87%\t",
    '{"quota": 87}',
  ];
  for (const out of bad) {
    const q = parseUsage(`${OUTPUT}${out}\n`, NOW);
    if (out === "") continue;
    assert.equal(q.state, "unknown", out);
  }
  assert.equal(parseUsage("", NOW).state, "unknown");
});

/** A fake agy: prints `out` for `usage`, optionally writes its pid, then exits after `delayMs`. */
function fake(t: TestContext, out: string, code = 0, delayMs = 0, pidFile?: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-agyusage-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, "agy");
  const recordPid =
    pidFile === undefined
      ? ""
      : `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");\n`;
  writeFileSync(
    script,
    `#!${process.execPath}
if (process.argv[2] !== "usage" || process.argv.length !== 3) process.exit(9);
${recordPid}process.stdout.write(${JSON.stringify(out)});
setTimeout(() => process.exit(${code}), ${delayMs});
`,
    { mode: 0o755 },
  );
  return script;
}

// Fails if `agy usage` is not run as just that (no other argument), its output not given back,
// a failure or one that takes too long not given as null (and ended).
test("runUsage: the output; null when it fails or takes too long", async (t) => {
  assert.equal(await runUsage(fake(t, OUTPUT), { PATH: process.env["PATH"] ?? "" }), OUTPUT);
  assert.equal(await runUsage(fake(t, OUTPUT, 1), {}), null);
  const pidDir = realpathSync(mkdtempSync(join(tmpdir(), "bl-agyusage-pid-")));
  t.after(() => rmSync(pidDir, { recursive: true, force: true }));
  const pidFile = join(pidDir, "agy.pid");
  const realSetTimeout = globalThis.setTimeout;
  let childPid: number | null = null;
  t.after(() => {
    if (childPid === null) return;
    try {
      process.kill(childPid, "SIGKILL");
    } catch {}
  });
  // Hold setTimeout so only advancing the timeout timer can end the slow child.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pending = runUsage(fake(t, OUTPUT, 0, 60_000, pidFile), {}, 300);
    while (childPid === null) {
      try {
        const raw = readFileSync(pidFile, "utf8");
        if (raw.endsWith("\n")) childPid = Number(raw.trim());
      } catch {}
      if (childPid === null) await new Promise((r) => realSetTimeout(r, 10));
    }
    t.mock.timers.tick(300);
    assert.equal(await pending, null);
    for (;;) {
      try {
        process.kill(childPid, 0);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ESRCH") break;
        throw err;
      }
      await new Promise((r) => realSetTimeout(r, 10));
    }
  } finally {
    t.mock.timers.reset();
  }
  assert.equal(await runUsage("/nonexistent/agy", {}), null);
});
