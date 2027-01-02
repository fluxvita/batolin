// batolin status as a person reads it, whole, in both languages (0054): every note a seat can have,
// what is said before the seats and after them, and what --follow says.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { type CommandContext, UsageError } from "../src/cli/command.ts";
import { followPrinter, status } from "../src/cli/commands/status.ts";
import { width } from "../src/cli/picker.ts";
import type { Language } from "../src/cli/words/catalogue.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { LAN_PIN, Sandbox, TEST_HOME } from "./helpers.ts";

// Times are given by the clock here.
process.env["TZ"] = "UTC";

const AT = "2026-12-26T01:00:00.000Z";
const LATER = "2026-12-26T01:45:00.000Z";

const seat = (name: string, state: string, more: object = {}) => ({
  ...{ line: "team", seat: name, state, since: AT, instance: "1.1", undelivered: 0 },
  usage: [{ limit: "seat_hour", left: 198, max: 200 }],
  ...more,
});
const remote = (name: string, device_name: string | null, remote_reason: string | null) => {
  const known = remote_reason === null;
  const state = known ? "idle" : "unknown";
  return seat(name, state, {
    ...{ device_name, remote_reason, since: known ? AT : null, undelivered: null, usage: [] },
  });
};
const hour = (left: number) => [
  { limit: "seat_hour", left, max: 200, resets_at: LATER },
  { limit: "line_day", left: 20, max: 200, resets_at: LATER },
];
const backoff = { at: AT, code: "backoff", reason: "not_found", until: LATER };
const startFailed = { at: AT, code: "start_failed", reason: "not_found", retry: "none" };

const SEATS = [
  seat("dev", "idle", { title: "前端", about: "改首页和价格页", usage: hour(198) }),
  seat("test", "blocked", { waiting_for: "permission", undelivered: 3 }),
  seat("refused", "blocked", { attention: { reason: "account", since: AT, error: "account" } }),
  // Tried again by itself: stopped. Failed is what no longer is (4.8).
  seat("build", "stopped", { instance: null, launcher: backoff, undelivered: 1 }),
  seat("broken", "failed", { instance: null, launcher: startFailed, undelivered: 1 }),
  seat("near", "working", { usage: hour(12), unconfirmed: 2, failed_deliveries: 1 }),
  seat("used", "working", { usage: hour(0), same_name: [{ name: "used" }] }),
  seat("a", "idle", { name_mismatch: "Notes" }),
  seat("b", "idle", { name_mismatch: "team:c", follows_name: false }),
  seat("mute", "idle", { reply_blocked: "no_tool" }),
  seat("new", "idle", { waits_for: "first_words", undelivered: 1 }),
  seat("open", "idle", {
    asks: "never",
    mode: "full",
    opened_to: [{ user: "lan:ann", name: "Ann" }],
  }),
  // Nothing waits for the last: nothing is said.
  ...[
    { undelivered: 2, capabilities: { push: [], take: ["passive"], confirms: false } },
    { undelivered: 1, capabilities: { push: [], take: [], confirms: false } },
    { undelivered: 0 },
  ].map((o, i) => seat(`skips-${i}`, "idle", { push_off: "skips_confirmation", ...o })),
  seat("lost", "idle", { session_not_found: true, undelivered: 1 }),
  seat("odd", "idle", { reply_blocked: "newer", launcher: { code: "odd", n: 1 } }),
  seat("again", "working", { host_note: { note: "retrying", batches: 0 } }),
  seat("reads", "idle", { host_note: { note: "read_only_for_now", batches: 2 } }),
  seat("tool", "idle", { host: "opencode", reply_blocked: "collaborators" }),
  remote("there", "laptop", null),
  remote("other", null, null),
  ...["offline", "not_reported", "holder_offline", "source", "newer"].map((r, i) =>
    remote(`far-${i}`, "laptop", r),
  ),
  { line: "team", seat: "ci", state: "connected", since: AT, usage: [] },
];
const LOCAL = {
  for_you: { unread: 2, questions: 1 },
  not_delivered: {
    count: 5,
    messages: [
      { why: "seat_gone", body: "have a look at the login page\nand the footer" },
      { why: "too_long", body: "x".repeat(80) },
      { why: "newer", body: "\u001b[31mred" },
      { why: "left", body: "the fourth, counted alone" },
    ].map((m, i) => ({
      ...{ message_id: `${i}`, line: "team", seat: "ops" },
      ...{
        written: new Date(
          Date.now() - ([12, 8 * 24 * 60, 132, 192][i] ?? 0) * 60_000,
        ).toISOString(),
        at: AT,
        ...m,
      },
    })),
  },
  cloud: { confirmable: 1 },
  ending_lines: [{ line: "old", by: "laptop", clears_at: Date.parse(LATER) }],
  left_lines: [{ line: "ops", owner: "lan:bob", at: Date.parse(AT) / 1000 }],
  unclaimed_names: [{ host: "dsh", session_id: "s-2", name: "Team:X", reason: "bad_name" }],
  stopped_removals: [{ line: "gone", after: "cleared", why: "EACCES" }],
  undeclared_seats: [{ line: "team", seat: "was", queued: 2, drops_at: Date.parse("2999-01-01") }],
  joins_refused: [
    {
      ...{ host: "claude-code", session_id: "s-1", name: "notes" },
      ...{ line: "team", seat: "dev", reason: "superseded" },
    },
  ],
  wildcard_seats: [
    {
      ...{ prefix: "so", line: "team", kind: "claude-code", argv: ["claude"], cwd: "/w" },
      ...{ permission_mode: "plan", max_running: 3, max_names: 9, running: 1 },
      ...{ names: ["so-a"], hold: "refused", hold_problem: "x" },
    },
  ],
  remote_wildcard_seats: [{ line: "team", prefix: "qa" }],
};
const WORDS = { title: "官网改版", about: "The new home page." };

/** What `batolin status` prints in `language`. */
async function page(
  language: Language,
  o: { seats?: object[]; words?: object; local?: object; home?: string; hours?: object } = {},
): Promise<string> {
  let text = "";
  const client = {
    caller: { kind: "operator", line: "team" },
    request: async (op: string) =>
      op === "status.get"
        ? (o.seats ?? SEATS)
        : op === "local.status"
          ? (o.local ?? LOCAL)
          : op === "hours.get"
            ? (o.hours ?? { closed: false, waiting_long: [], ignored: [] })
            : (o.words ?? WORDS),
  };
  const ctx = {
    // Never the data directory of whoever runs this: what it is joined to is said on the page.
    env: { NO_COLOR: "1", BATOLIN_HOME: o.home ?? join(TEST_HOME, "not-joined") },
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    json: false,
    signal: new AbortController().signal,
    language: async () => language,
    connect: async () => client,
    emit: (_: unknown, say: () => string) => {
      text = say();
    },
  } as unknown as CommandContext;
  await status.run(ctx, { values: {}, positionals: [] });
  return text;
}

function followed(language: Language): string {
  const out: string[] = [];
  const write = (s: string) => {
    out.push(s);
    return true;
  };
  const ctx = { json: false, emit: () => {}, stdout: { write }, stderr: { write } };
  const print = followPrinter(ctx as never, "team", { out: language, err: language });
  print({ event: "synced" });
  for (const s of SEATS.slice(0, 4)) print({ event: "state", status: s });
  print({ event: "gone", seat: "dev", reason: "released" });
  print({ event: "lost", count: 3 });
  print({ event: "state", status: SEATS[1] });
  print({ event: "synced" });
  return out.join("");
}

describe("batolin status, in both languages", () => {
  // Fails if the page changes in either: read both, side by side (test/fixtures/status.*.txt;
  // BATOLIN_TEST_WRITE=1 writes them anew).
  it("the page and --follow, as kept", async (t) => {
    const lan = new Sandbox(t).home;
    writeCloudFile(lan, {
      ...{ origin: "https://127.0.0.1:7443", device_id: "D".repeat(43), device_name: "box" },
      ...{ ...LAN_PIN, network_id: Buffer.alloc(16, 0x5a).toString("base64url") },
    });
    for (const language of ["en", "zh"] as const) {
      const about = (n: number) => seat(`s${n}`, "idle", { about: "x" });
      const parts: [string, string][] = [
        ["the page", await page(language)],
        // The account is gone, or this computer: of what lines it is off, no word beside it (#987).
        ...(await Promise.all(
          [
            { what: "a computer the hub no longer takes", home: lan },
            { what: "one the cloud no longer takes", home: undefined },
          ].map(
            async ({ what, home }): Promise<[string, string]> => [
              what,
              await page(language, {
                ...{ seats: [], words: {} },
                local: { cloud: { state: "revoked" }, left_lines: LOCAL.left_lines },
                ...(home === undefined ? {} : { home }),
              }),
            ],
          ),
        )),
        [
          "the other reasons a message of one's own did not get there",
          await page(language, {
            ...{ seats: [], words: {} },
            local: {
              not_delivered: {
                count: 3,
                messages: ["not_allowed", "left", "refused"].map((why) => ({
                  ...{ ...LOCAL.not_delivered.messages[0], why, body: "hello" },
                })),
              },
            },
          }),
        ],
        ["a description alone", await page(language, { seats: [], words: { about: "Tools." } })],
        ["a name alone", await page(language, { seats: [], words: { title: "Tools" }, local: {} })],
        [
          "more than are listed",
          (
            await page(language, {
              ...{ seats: Array.from({ length: 22 }, (_, i) => about(i)), words: {}, local: {} },
            })
          )
            .split("\n")
            .slice(-2)
            .join("\n"),
        ],
        ["--follow", followed(language)],
      ];
      const text = parts.map(([title, t]) => `# ${title}\n${t.trimEnd()}\n`).join("\n");
      const file = new URL(`./fixtures/status.${language}.txt`, import.meta.url);
      if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, text);
      assert.equal(text, readFileSync(file, "utf8"), language);
    }
  });

  // Fails if one of the lines before the table or after it is not on the page: one made up wrong is
  // passed over in silence, and the page kept would show nothing of it. Or if one is English there.
  it("each line around the table is there, and in Chinese", async () => {
    const [en, zh] = [await page("en", { seats: [] }), await page("zh", { seats: [] })];
    for (const [english, chinese] of [
      [/^2 messages from your sessions/m, /^你的会话有 2 条消息/m],
      [/^1 thing waits for you to confirm/m, /^有 1 件事在等你确认/m],
      [
        /^wildcard seat so… on line team: .*refused: x/m,
        /^line team 上的通配席位 so…：.*被拒绝：x/m,
      ],
      [/^wildcard seat qa… .*on another device/m, /^line team 上的通配席位 qa…：在另一台电脑上/m],
      [/^removing line gone stopped half-way/m, /^删除 line gone 做到一半停下了/m],
      [/^line old was removed on your computer/m, /清掉：你在电脑 "laptop" 上删除了 line old/],
      [/^seat team:was is no longer in config\.json/m, /^config\.json 里已经没有席位 team:was/m],
      [/session “notes” is team:dev no more/, /会话 "notes" 不再是 team:dev/],
      [/session “Team:X” is no seat/, /会话 "Team:X" 不是席位/],
    ] as const) {
      assert.match(en, english);
      assert.match(zh, chinese);
      assert.doesNotMatch(zh, english);
    }
  });

  // Fails if what goes to standard error is in the language of standard output: with one of them a
  // file, Chinese would be written into it.
  it("a mistake, updates dropped, the stream's end: in the language of standard error", async () => {
    for (const [out, err, wrong, dropped, ended] of [
      ["en", "zh", "最多写一条 line", /漏掉了 3 次更新/, /状态不再更新了：gone/],
      [
        "zh",
        "en",
        "give at most one line",
        /3 updates were dropped/,
        /the status stream ended: gone/,
      ],
    ] as const) {
      let said = "";
      const stderr = {
        write: (s: string) => {
          said += s;
          return true;
        },
      };
      const client = {
        caller: { kind: "operator", line: "team" },
        stream: async (_: string, __: object, on: (e: object) => void) => {
          on({ event: "lost", count: 3 });
          return { ended: Promise.resolve({ reason: "gone" }), close: async () => {} };
        },
      };
      const ctx = {
        ...{ env: {}, json: false, stdout: new PassThrough(), stderr, emit: () => {} },
        signal: new AbortController().signal,
        language: async (stream: string) => (stream === "stdout" ? out : err),
        connect: async () => client,
      } as unknown as CommandContext;
      await assert.rejects(
        status.run(ctx, { values: {}, positionals: ["a", "b"] }) as Promise<unknown>,
        (e: unknown) => e instanceof UsageError && e.message === wrong,
      );
      await status.run(ctx, { values: { follow: true }, positionals: [] });
      assert.match(said, dropped);
      assert.match(said, ended);
    }
  });

  // Fails if it is not said, before the table and once, that this computer takes no work now; if a
  // seat closed by itself, or on another computer, does not say so in its note; or if what has
  // waited long is not said when the computer takes work again.
  it("a computer, and a seat, that takes no work now", async () => {
    const until = new Date();
    until.setHours(23, 59, 0, 0);
    const closed = { until: until.toISOString(), others_only: true };
    const seats = [{ ...SEATS[0], closed }];
    const long = [{ line: "team", seat: "ci", count: 2 }];
    const hours = { closed: true, until: closed.until, waiting: 3, waiting_long: [], ignored: [] };
    const whole = await page("zh", { seats, hours });
    const says = "这台电脑现在不接活，到 23:59；3 条在等。现在就接：batolin hours open";
    assert.equal(whole.split(says).length, 2, whole);
    assert.equal(whole.split("现在不接活").length, 2, "once");
    const one = await page("zh", {
      seats,
      hours: { closed: false, waiting_long: long, ignored: [] },
    });
    assert.match(one, /现在不接活，到 23:59/);
    assert.match(one, /^team:ci 有 2 条消息等了 7 天以上，因为一直不接活：batolin hours$/m);
    const away = { ...SEATS[0], closed: { ...closed, until: null }, device_name: "laptop" };
    assert.match(await page("en", { seats: [away], hours }), / takes no work now$/m);
  });

  // Fails if the columns do not stand under their headings: a Chinese character is two columns.
  it("the columns line up", async () => {
    const lines = (await page("zh")).split("\n");
    const at = lines.findIndex((l) => l.startsWith("席位 "));
    const column = (line: string, text: string) => width(line.slice(0, line.indexOf(text)));
    const head = lines[at] as string;
    for (const [heading, cell, row] of [
      ["状态", "blocked", 2],
      ["起始时间", AT, 1],
      ["未送达", "3", 2],
      ["备注", "在等 permission", 2],
    ] as const) {
      const line = lines[at + row] as string;
      const from = heading === "未送达" ? line.indexOf("1.1") + 3 : 0;
      const where = width(line.slice(0, line.indexOf(cell, from)));
      assert.equal(where, column(head, heading), `${heading}\n${head}\n${line}`);
    }
  });

  // Fails if a state's word is explained that is not on the page, or one that is there is not; or
  // if English, which needs none, is given any.
  it("the states' words: those there, in Chinese alone", async () => {
    const of = (...states: string[]) => page("zh", { seats: states.map((s) => seat("x", s)) });
    assert.match(await of("idle", "idle"), /^idle：空闲$/m);
    assert.match(
      await of("failed", "stopped", "blocked"),
      /^blocked：在等人，或者上一轮出错了；stopped：没有在运行；failed：已失败，不会自己再试$/m,
    );
    assert.doesNotMatch(await of("unknown"), /：空闲|：在干活|：在等人|：已失败/);
    assert.doesNotMatch(await page("en"), /idle: free|at work/);
  });
});
