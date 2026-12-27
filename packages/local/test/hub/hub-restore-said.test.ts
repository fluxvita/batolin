// What a person reads and is asked as they restore a LAN hub from its backup, whole, in both
// languages (0054): kept in test/fixtures/hub-restore.*.txt, to be read side by side. Whoever reads
// it has just lost a computer. BATOLIN_TEST_WRITE=1 writes the samples anew.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import type { CommandContext } from "../../src/cli/command.ts";
import { refuseUnfinished } from "../../src/cli/commands/hub-remove.ts";
import { hubRestoreHooks, restoredLines } from "../../src/cli/commands/hub-restore.ts";
import { inARow, type Language } from "../../src/cli/words/catalogue.ts";
import { saysWhy } from "../../src/cli/words/hub-backup.ts";
import * as catalogue from "../../src/cli/words/hub-restore.ts";
import type { AdvisedError } from "../../src/client.ts";
import { type AcceptRecord, writeAcceptRecord } from "../../src/hub/lan/accept-record.ts";
import { BackupError } from "../../src/hub/lan/backup-says.ts";
import { type HubStatus, hubDir } from "../../src/hub/lan/control.ts";
import { VERSION } from "../../src/version.ts";
import { Sandbox } from "../helpers.ts";
import { freePort } from "./ports.ts";
import { admin, another, device, member, type Place, place, REAL } from "./restore-place.ts";

process.env["TZ"] = "UTC";
const BOX = "D".repeat(43);

/** bob with a line and a laptop, the administrator's tablet and box, where the hub was. */
function people(db: DatabaseSync): void {
  db.prepare("INSERT INTO users (id, created) VALUES ('u-bob', '2026-01-01')").run();
  db.prepare(
    "INSERT INTO lan_accounts (user_id, name, created) VALUES ('u-bob', 'bob', '2026-01-01')",
  ).run();
  db.prepare(
    "INSERT INTO lines (name, owner, version, created) VALUES ('docs', 'u-bob', 1, '2026-01-01')",
  ).run();
  for (const [id, name, user, seen] of [
    ["B".repeat(43), "bobs", "u-bob", null],
    ["C".repeat(43), "tablet", admin(db), Date.UTC(2026, 0, 2, 10)],
    [BOX, "mini", admin(db), null],
  ] as const) {
    device(db, id, user);
    db.prepare("UPDATE devices SET name = ?, last_seen = ? WHERE id = ?").run(name, seen, id);
  }
}

type Asked =
  | "is_it_lost"
  | "is_it_gone"
  | "is_that_right"
  | "whose_hands"
  | "is_one_yours"
  | "clock_go_on";

/** One screen: the command run in `language`, each question where it was asked, with its answer. */
async function screen(
  t: TestContext,
  language: Language,
  o: {
    args?: string[];
    /** By the question's key in the catalogue; else no. */
    yes?: Asked[];
    typed?: string[];
    before?: (p: Place) => void;
  },
): Promise<string> {
  Object.assign(hubRestoreHooks, REAL);
  const p = place(t, people, () => BOX);
  o.before?.(p);
  // Each question by its words before what is filled in.
  const { en, zh } = catalogue;
  const wanted = (o.yes ?? []).map(
    (k) => (language === "en" ? en[k] : zh[k][1]).split("{")[0] as string,
  );
  const typed = [...(o.typed ?? [])];
  Object.assign(hubRestoreHooks, {
    interactive: () => true,
    yes: async (ctx: CommandContext, question: string) => {
      const yes = wanted.some((w) => question.startsWith(w));
      ctx.stderr.write(`? ${question} [${yes ? "yes" : "no"}]\n`);
      return yes;
    },
    line: async (ctx: CommandContext, question: string) => {
      const answer = typed.shift() ?? null;
      ctx.stderr.write(`? ${question}[${answer ?? "given up"}]\n`);
      return answer;
    },
  });
  const { err } = await p.run(o.args, { BATOLIN_LANG: language, NO_COLOR: "1" }, true);
  // The code of an error stands in the line in English, and in one of its own in Chinese.
  return (
    err
      .replace(/^错误码：\w+\n/m, "")
      .replace(/^batolin: not_allowed: /m, "batolin: ")
      .replaceAll(p.backup.hub.network_id, "<network>")
      .replaceAll(p.spare, "<home>")
      .replaceAll(VERSION, "<version>")
      .replaceAll(String(free), "7443")
      .replace(/[0-9A-Z]{5}(-[0-9A-Z]{5}){3}/g, "7Q2M4-XK9TD-0B6HR-W3ENV")
      // Now, and with its seconds where they are said.
      .replace(/\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?/g, (_, s) => `2026-12-26 10:05${s ? ":30" : ""}`)
  );
}

const SCREENS: [string, Parameters<typeof screen>[2]][] = [
  [
    "box lost: every question, then given up at the last",
    { yes: ["is_it_lost", "is_that_right"], typed: ["1 lan:zoe"] },
  ],
  ["the old hub said to be gone, and nobody removed since", { yes: ["is_it_gone"], typed: [""] }],
  [
    "the old hub runs, and is not in other hands",
    { before: (p) => p.net.set("https://192.0.2.7:7443", { certificate: p.backup.der }) },
  ],
  [
    "the old hub runs, in other hands",
    {
      yes: ["whose_hands"],
      before: (p) => p.net.set("https://192.0.2.7:7443", { certificate: p.backup.der }),
    },
  ],
  [
    "another made with its key, theirs",
    { yes: ["is_one_yours"], before: (p) => void another(ANOTHER.t as TestContext, p) },
  ],
  [
    "another made with its key, not theirs",
    { before: (p) => void another(ANOTHER.t as TestContext, p) },
  ],
  [
    "the network has had a later hub",
    { before: (p) => member(p, { epoch: p.backup.hub.epoch + 1 }) },
  ],
  [
    "this computer is with another hub",
    { before: (p) => member(p, { network_id: "A".repeat(22) }) },
  ],
  ["a clock behind the backup", { before: (p) => behind(p) }],
];
const ANOTHER: { t: TestContext | null } = { t: null };
/** A port that is free on this computer, where the address is not one it has. */
let free = 0;
const behind = (p: Place) =>
  void Object.assign(hubRestoreHooks, { now: () => new Date(p.backup.at.getTime() - 60_000) });

const params = {
  ...{ name: "bob", devices: [{ device: "B".repeat(43), check_code: "7KQ2M-9XTRB" }] },
  ...{ owns: [{ line: "docs", collaborators: [] }], takes_part: [], name_kept: true },
};
const DONE: Parameters<typeof restoredLines>[0] = {
  ...{ address: "192.0.2.7", port: 7443, epoch: 2, code: "7Q2M4-XK9TD-0B6HR-W3ENV" },
  ...{
    aside: "<home>/hub.removed-1",
    from: null,
    revoked: [],
    removed: [],
    unknown: [],
    noLine: [],
  },
  ...{ others: ["laptop", "tablet"], taken: false, toStop: null },
};
const ENDS: [string, (language: Language) => Partial<typeof DONE>][] = [
  ["done, on the computer it was on", () => ({})],
  [
    "done, on a new computer, the old hub in other hands",
    (language) => ({
      ...{ aside: null, taken: true, toStop: "mini", unknown: ["zoe"], revoked: ["mini"] },
      removed: [[params, { devices: 1, owned: ["docs"], left: [] }]],
      noLine: [
        catalogue.restoreWords(language)("no_lines_more", {
          names: inARow(["team", "ops"], language),
          count: "2",
        }),
      ],
    }),
  ],
  [
    "done, from the hub put aside, no other device",
    () => ({ from: "<home>/hub.superseded-1", others: [] }),
  ],
];

// Fails if a hub that is on its way here, or away, is refused in English on a Chinese terminal: hub
// restore and hub superseded say it by the same words.
it("a hand-over under way: refused in the person's language", (t) => {
  const sb = new Sandbox(t);
  const dir = hubDir(sb.home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const away = { moved_away: { state: "moving", device: "B".repeat(43), device_name: "mini" } };
  const said = (language: Language, s: object | null) => {
    try {
      refuseUnfinished(dir, s as HubStatus | null, language);
    } catch (err) {
      const e = err as AdvisedError;
      return [e.message, ...e.advice];
    }
    return [];
  };
  assert.deepEqual(said("en", away), [
    'the hub is being handed over to "mini": nothing changed',
    'On "mini": batolin hub accept finishes it, or gives it up with --abandon',
  ]);
  assert.deepEqual(said("zh", away), [
    '中枢正在移交到 "mini"：什么都没有变',
    '到 "mini" 上执行 batolin hub accept 就做完；要放弃，加上 --abandon',
  ]);
  const record: AcceptRecord = {
    ...{ v: 1, proposal_id: "P".repeat(22), stage: "committing", port: 7443, old_epoch: 1 },
    ...{ address: "https://192.0.2.7:7443", fingerprint: "F".repeat(43), old_certificate: "" },
  };
  writeAcceptRecord(dir, record);
  const [zh, how] = said("zh", null);
  assert.match(zh ?? "", /^这台电脑正在接收一个中枢（P{22}，committing）：什么都没有变$/);
  assert.match(how ?? "", /^最后一步已经发出去/);
});

// Fails if what the hub's own code refuses is said in English on a Chinese terminal, or with what it
// is about left out.
it("a backup of no use: refused in the person's language", async (t) => {
  const p = place(t);
  writeFileSync(p.files.pass, "not the passphrase it has\n", { mode: 0o600 });
  const { err } = await p.run([], { BATOLIN_LANG: "zh", NO_COLOR: "1" }, true);
  assert.match(err, /^batolin: 这不是这份备份的口令，或者文件被改过$/m);
  const newer = new BackupError("newer_by", { version: "9.0.0" });
  assert.match(newer.message, /newer batolin \(9\.0\.0\)/);
  assert.match(saysWhy(newer, "zh"), /更新的 batolin（9\.0\.0）/);
});

// Fails if a screen changed in either language and nobody read the two side by side; if one has a
// line fewer or leaves a value out; or if a sentence of the Chinese is English.
it("the whole restore, line for line", { timeout: 120_000 }, async (t) => {
  ANOTHER.t = t;
  free = await freePort("127.0.0.1");
  const busy = ["--old-hub-gone", "--same-user", "--listen", `192.0.2.7:${free}`];
  const screens: typeof SCREENS = [
    ...SCREENS,
    ["an address this computer has not", { args: busy, typed: ["", ""] }],
  ];
  const drawn: string[][] = [];
  for (const language of ["en", "zh"] as const) {
    const parts: string[] = [];
    for (const [what, o] of screens) parts.push(`# ${what}\n${await screen(t, language, o)}`);
    for (const [what, o] of ENDS) {
      parts.push(`# ${what}\n${restoredLines({ ...DONE, ...o(language) }, language).join("\n")}\n`);
    }
    const text = parts.join("\n");
    const file = new URL(`../fixtures/hub-restore.${language}.txt`, import.meta.url);
    if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, text);
    assert.equal(text, readFileSync(file, "utf8"), language);
    drawn.push(text.split("\n"));
  }
  const [en, zh] = drawn as [string[], string[]];
  assert.equal(zh.length, en.length);
  en.forEach((line, i) => {
    const other = zh[i] ?? "";
    const values = (s: string) =>
      [
        ...new Set(
          s.match(/"[^"]*"|lan:[a-z]+|--[a-z][a-z-]*|<\w+>|https:\S+?(?=[,，。. ]|$)/g) ?? [],
        ),
      ].sort();
    assert.deepEqual(values(other), values(line), `${line}\n${other}`);
    if (/[a-z]{3,} [a-z]{3,}/.test(line) && !line.startsWith("# ")) {
      assert.match(other, /\p{Script=Han}/u, line);
    }
  });
});
