import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "node:test";
import { handedOverLines, hubStatusLines } from "../src/cli/commands/hub.ts";
import type { Language } from "../src/cli/words/catalogue.ts";
import type { HubStatus } from "../src/hub/lan/control.ts";
import { VERSION } from "../src/version.ts";

// Times in sentences are this computer's (4.13).
process.env["TZ"] = "UTC";

const AT = 1_800_000_000;
const runs = {
  ...{ running: true, pid: 4242, version: "0.0.1", enabled: true, not_answering: null },
  ...{
    listen: ["127.0.0.1:7443", "192.168.1.8:7443"],
    port: 7443,
    fingerprint: "iJFCVn99Phil_YJtG5vRt5OJd6b0s1UTpy2aK2qsEPw",
  },
  ...{ network_id: "7Qd2kP0sAbCdEfGhIjKlMn", epoch: 2, admin: "lan:alice", storage_unread: false },
  ...{ allow_idle_sleep: false, idle_sleep: { state: "requested" }, online_devices: 2 },
  ...{
    pending_joins: 0,
    handover: null,
    moved_away: null,
    last_backup: null,
    others: [],
    log: "/home/alice/.batolin/hub/hub.log",
  },
};
const OTHER = {
  ...{ code: "7Q2M4-XK9TD-0B6HR-W3ENV", origin: "https://192.168.1.9:7443", at: AT },
  not_mine: false,
};
const moved = {
  ...{ device: "B".repeat(43), device_name: "mini", address: "192.168.1.9:7443", epoch: 3 },
  ...{ state: "moving", exp: null },
};
const off = { ...runs, running: false, pid: null, online_devices: null, pending_joins: null };
/** What hub status may find, each named. */
const FOUND: Record<string, object> = {
  running: runs,
  "running, an older one, joins waiting": {
    ...{ ...runs, version: null, pending_joins: 3, allow_idle_sleep: true },
    idle_sleep: { state: "allowed" },
  },
  "another made with its key, a person to say whose": { ...runs, others: [OTHER] },
  "the same, one said not to be theirs": {
    ...{ ...off, idle_sleep: null, waiting: true },
    others: [OTHER, { ...OTHER, not_mine: true }],
  },
  "one said not to be theirs, alone": { ...runs, others: [{ ...OTHER, not_mine: true }] },
  "backed up": { ...runs, last_backup: { at: "2026-12-26T01:00:00.000Z", current: true } },
  "backed up, of an earlier certificate": {
    ...runs,
    last_backup: { at: "2026-12-26T01:00:00.000Z", current: false },
  },
  "stopped by a person": { ...off, enabled: false, idle_sleep: null },
  "not running": { ...off, idle_sleep: null, allow_idle_sleep: true, admin: null },
  "there and silent": {
    ...{ ...off, not_answering: { pid: 4242 }, admin: null, storage_unread: true },
    idle_sleep: { state: "unavailable", reason: "caffeinate is not here" },
  },
  "handing over": { ...runs, moved_away: moved },
  "handed over": { ...runs, moved_away: { ...moved, state: "moved", exp: AT } },
  "handed over, no name nor address known": {
    ...runs,
    moved_away: { ...moved, device_name: null, address: null, state: "moved" },
  },
  "being taken here": { ...off, handover: { proposal_id: "p", stage: "committing", next: "x" } },
};
const gone = { epoch: 3, at: AT, exp: AT + 604_800, to: { device_name: "mini", address: "h:1" } };

/** All of it in `language`, as it is kept in test/fixtures to be read side by side. */
export const screens = (language: Language): string =>
  [
    ...Object.entries(FOUND).map(([what, s]) => [
      `# ${what}`,
      ...hubStatusLines(s as unknown as HubStatus, "/nowhere", language),
    ]),
    ["# retired here", ...handedOverLines(gone as never, language)],
    [
      "# retired here, whom to not known",
      ...handedOverLines({ ...gone, to: { device_name: null, address: null } } as never, language),
    ],
  ]
    .map((lines) => `${lines.join("\n")}\n`)
    .join("\n")
    // Not this batolin's own version: each release would change the screens kept.
    .replaceAll(VERSION, "<this>");

describe("batolin hub status, in both languages (0054)", () => {
  // Fails if a screen changed in either language and nobody read the two side by side
  // (BATOLIN_TEST_WRITE=1 writes them anew); or if one has a line fewer, or leaves a value out.
  it("the screens kept, line for line with the same values", () => {
    const [en, zh] = (["en", "zh"] as const).map((language) => {
      const file = new URL(`./fixtures/hub-status.${language}.txt`, import.meta.url);
      const drawn = screens(language);
      if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, drawn);
      assert.equal(drawn, readFileSync(file, "utf8"), language);
      return drawn.split("\n");
    }) as [string[], string[]];
    assert.equal(zh.length, en.length);
    en.forEach((line, i) => {
      const values = (s: string) =>
        [...new Set(s.match(/"[^"]*"|\d[\d.:TZ-]*\d|[\w]{22,}|\/home\S+|lan:\w+/g) ?? [])].sort();
      assert.deepEqual(values(zh[i] ?? ""), values(line), `${line}\n${zh[i]}`);
      if (line !== "" && !line.startsWith("# ")) assert.match(zh[i] ?? "", /\p{Script=Han}/u, line);
    });
  });
});
