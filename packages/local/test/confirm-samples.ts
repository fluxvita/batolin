// One proposal of each kind and each case the page to confirm tells apart (5.10, 5.11), all of it
// made up; and the pages drawn of them in both languages, kept whole in test/fixtures so that a
// change to either is seen next to the other (decision 0054, 3). After a change that is meant:
//   node test/confirm-samples.ts --write    (in packages/local), and read what it changed.

import { readFileSync, writeFileSync } from "node:fs";
import { INITIAL_LIMITS } from "@fluxvita/batolin-protocol/rules.ts";
import { confirmPage, confirmSummary, proposalFrom } from "../src/cli/confirm-page.ts";
import type { Language } from "../src/cli/words/catalogue.ts";
import { defaultRulesText } from "../src/local/line-files.ts";

const D = "A".repeat(43);
const E = "B".repeat(43);
const F = "C".repeat(43);
const by = { user: "lan:alice", device: D, device_name: "laptop" };
const who = { device: E, device_name: "mini", account: "lan:alice", user: "lan:alice" };
const code = { confirm_key: "K".repeat(43), check_code: "7KQ2M-9XTRB" };
const shown = [
  { device: D, name: "laptop", revoked: false },
  { device: E, name: "mini", revoked: true },
];
const users = [{ user: "lan:bob", name: "Bob" }];
const rules = (o: object) => JSON.stringify({ version: 4, ...o });

interface Sample {
  what: string;
  kind: string;
  params: Record<string, unknown>;
  initiator?: Record<string, unknown>;
}

const changes = (what: string, previous: object, next: object, more: object = {}): Sample => ({
  what,
  kind: "line.rules",
  params: {
    line: "team",
    previous: rules(previous),
    rules: rules(next),
    names_released: [],
    devices_shown: shown,
    users_shown: users,
    ...more,
  },
});

const ADMITS = {
  ...{ join: 7, invite: "i", name: "bob", line: "team", prefix: "bob-", rules_version: "r" },
  ...{ device_name: "laptop", device: D, check_code: "7QK2M-9XWPA", source: "192.0.2.7" },
  asked: { device_name: "box", by_session: false, seat: null },
};

export const SAMPLES: readonly Sample[] = [
  { what: "a new device", kind: "device.approve", params: { ...who, ...code } },
  {
    what: "a device that joins again, somebody else's",
    kind: "device.approve",
    params: { ...who, ...code, account: "lan:bob", rejoin: true, on_behalf: true },
  },
  {
    what: "the hub handed over, to another account",
    kind: "hub.handover",
    params: { ...who, user: "lan:bob" },
  },
  { what: "the hub's certificate renewed", kind: "hub.rekey", params: {} },
  { what: "a device marked to join again", kind: "device.rejoin", params: who },
  { what: "a person added", kind: "user.add", params: { name: "bob" } },
  {
    what: "somebody let in who asked with an invitation",
    kind: "user.admit",
    params: { ...ADMITS, open: { match: ["main-desk"], to: "bob-desk", wake: true }, others: [] },
  },
  {
    what: "one of two let in, asked for by a session, no session woken",
    kind: "user.admit",
    params: {
      ...{ ...ADMITS, asked: { device_name: "box", by_session: true, seat: "dev" } },
      open: { match: ["api", { prefix: "qa-" }], to: "bob-desk", wake: false },
      others: [
        { device_name: "mini", check_code: "ABCDE-12345", address: "192.0.2.8", created: "" },
      ],
    },
  },
  {
    what: "a person added and invited at the same time",
    kind: "user.add",
    params: {
      name: "bob",
      invite: { line: "team", prefix: "bob-", expires_in: 86_400, open: null, replaces: null },
    },
  },
  {
    what: "a person given another code, a device of the last one never connected",
    kind: "user.add",
    params: { name: "bob", never_connected: [{ device: E, device_name: "mini" }] },
  },
  {
    what: "a person's confirm keys reset",
    kind: "user.reset",
    params: {
      name: "bob",
      devices: [
        { device: E, device_name: "mini" },
        { device: F, device_name: "desk" },
      ],
    },
  },
  {
    what: "somebody without a computer invited, in place of an earlier invitation",
    kind: "invite.create",
    params: {
      ...{ line: "team", bind: "lan:bob", prefix: "bob-", expires_in: 86_400, has_device: false },
      replaces: { prefix: "b-", created: 1_768_454_000 },
    },
  },
  {
    what: "somebody without a computer invited, seats to be opened that wake",
    kind: "invite.create",
    params: {
      ...{ line: "team", bind: "lan:bob", prefix: "bob-", expires_in: 86_400, has_device: false },
      ...{ open: { match: ["api", { prefix: "qa-" }], wake: true }, devices: [], replaces: null },
    },
  },
  {
    what: "somebody invited with computers nobody has checked, seats opened that do not wake",
    kind: "invite.create",
    params: {
      ...{ line: "team", bind: "lan:bob", prefix: "bob-", expires_in: 86_400, has_device: true },
      ...{ open: { match: ["api"], wake: false }, replaces: null },
      devices: [
        { device: E, name: "mini", joined: 1_768_454_000, known: false },
        { device: F, name: "desk", joined: 1_768_454_000, known: true },
      ],
    },
  },
  {
    what: "seats opened, once it is known whose computer it is",
    kind: "invite.open",
    params: {
      ...{ line: "team", user: "lan:bob", open: { match: ["api", "dev"], wake: true } },
      devices: [{ device: E, name: "mini", joined: 1_768_454_000 }],
    },
  },
  {
    what: "an invitation accepted that opens seats, the computer still to be confirmed",
    kind: "invite.accept",
    params: {
      ...{ line: "ops", prefix: "alice-", inviter: { user: "lan:bob" } },
      ...{ joining: { device: D, name: "laptop" }, open: { match: ["api"], wake: true } },
    },
  },
  {
    what: "an invitation accepted that opens seats at once, waking nobody",
    kind: "invite.accept",
    params: {
      ...{ line: "ops", prefix: "alice-", inviter: { user: "lan:bob" } },
      joining: { device: D, name: "laptop" },
      open: { match: ["api"], wake: false, at_once: true },
    },
  },
  changes(
    "rules that let in somebody whose computers nobody has checked",
    {},
    { rules: [{ from: [{ user: "lan:bob" }], to: ["api"], send: true }] },
    {
      unknown_devices_shown: [{ user: "lan:bob", device: E, name: "mini", joined: 1_768_454_000 }],
    },
  ),
  {
    what: "an invitation taken back",
    kind: "invite.revoke",
    params: { line: "team", user: "lan:bob" },
  },
  {
    what: "an invitation accepted, this computer taking part",
    kind: "invite.accept",
    params: {
      ...{ line: "ops", prefix: "alice-", inviter: { user: "lan:bob" } },
      joining: { device: D, name: "laptop" },
    },
  },
  {
    what: "an invitation accepted, this computer having a line of that name",
    kind: "invite.accept",
    params: { line: "ops", prefix: "alice-", inviter: { user: "lan:bob" }, joining: null },
  },
  {
    what: "a person removed, with lines, on lines of others, whose name is kept",
    kind: "user.remove",
    params: {
      name: "bob",
      devices: [{ device: E }, { device: F }],
      owns: [
        {
          line: "ops",
          collaborators: [
            { user: "lan:carol", devices: 1 },
            { user: "lan:dan", devices: 2 },
            { user: "lan:erin", devices: 0 },
          ],
        },
        { line: "notes", collaborators: [] },
      ],
      takes_part: [{ line: "team", owner: "lan:alice" }],
      name_kept: true,
    },
  },
  {
    what: "a person removed who had nothing",
    kind: "user.remove",
    params: { name: "bob", devices: [], owns: [], takes_part: [], name_kept: false },
  },
  {
    what: "a person taken off a line, with seats and a source there",
    kind: "collaborator.remove",
    params: {
      ...{ line: "ops", user: "lan:bob", name: "bob", prefix: "bob-", owner: "lan:alice" },
      names_released: [
        { name: "bob-dev", kind: "seat", device_name: null },
        { name: "bob-qa", kind: "seat", device_name: null },
        { name: "bob-ci", kind: "source", device_name: null },
      ],
    },
  },
  {
    what: "a person taken off a line, with nothing there",
    kind: "collaborator.remove",
    params: {
      ...{ line: "ops", user: "lan:bob", name: "bob", prefix: "bob-", owner: "lan:alice" },
      names_released: [],
    },
  },
  {
    what: "another person's line left, with a seat and a source there",
    kind: "collaborator.remove",
    params: {
      ...{ line: "ops", user: by.user, name: "alice", prefix: "alice-", owner: "lan:bob" },
      names_released: [
        { name: "alice-dev", kind: "seat", device_name: "laptop" },
        { name: "alice-ci", kind: "source", device_name: "laptop" },
      ],
    },
  },
  {
    what: "another person's line left, with nothing there",
    kind: "collaborator.remove",
    params: {
      ...{ line: "ops", user: by.user, name: "alice", prefix: "alice-", owner: "lan:bob" },
      names_released: [],
    },
  },
  {
    what: "a person taken off a line, by a hub that tells nobody (0.4.1)",
    kind: "collaborator.remove",
    params: {
      ...{ line: "ops", user: "lan:bob", name: "bob", prefix: "bob-" },
      names_released: [{ name: "bob-dev", kind: "seat", device_name: null }],
    },
  },
  {
    what: "another person's line left, by a hub that does not say whose (0.4.1)",
    kind: "collaborator.remove",
    params: {
      ...{ line: "ops", user: by.user, name: "alice", prefix: "alice-", owner: "" },
      names_released: [{ name: "alice-dev", kind: "seat", device_name: "laptop" }],
    },
  },
  { what: "a device revoked", kind: "device.revoke", params: who },
  {
    what: "a device with a long name, one that tries to pass for the page",
    kind: "device.revoke",
    params: { ...who, device_name: `mini"\n  its key: ${"x".repeat(60)}` },
  },
  {
    what: "a line shared with rules of its own",
    kind: "line.create",
    params: {
      name: "team",
      rules: rules({
        sources: {
          ci: { publish: ["t.build.>", "t.release.>"] },
          form: { publish: ["t.form.>"] },
          old: { publish: ["t.old.>"] },
        },
        star: { hub: "lead" },
        devices: [
          { device: D, match: ["ci", { prefix: "dev-" }] },
          { device: E, match: ["old"] },
          { device: F, match: ["x"] },
        ],
      }),
      devices_shown: shown,
      joining: { device: D, name: "laptop" },
    },
  },
  {
    what: "its hub bound to a device",
    kind: "line.create",
    params: {
      name: "team",
      rules: rules({ star: { hub: "lead" }, devices: [{ device: D, match: ["lead"] }] }),
      devices_shown: shown,
    },
  },
  {
    what: "a line shared with the default rules",
    kind: "line.create",
    params: { name: "team", rules: defaultRulesText(), joining: { device: D, name: "laptop" } },
  },
  {
    what: "a line whose rules give nothing by name",
    kind: "line.create",
    params: { name: "team", rules: rules({ names: ["dev"] }) },
  },
  {
    what: "a line whose rules do not read",
    kind: "line.create",
    params: { name: "team", rules: "{" },
  },
  changes(
    "an opening taken back, and no more",
    {
      open: [
        { from: { match: ["orch"] }, to: { user: "lan:bob", match: [{ prefix: "bob-" }] } },
        { from: { user: "lan:bob", match: [{ prefix: "bob-" }] }, to: { match: ["orch"] } },
      ],
    },
    { open: [] },
  ),
  changes(
    "rules that may give more",
    {
      devices: [
        { device: D, match: ["a"] },
        { device: E, match: ["b"] },
      ],
      grants: [{ user: "lan:bob" }, { user: "lan:carol" }],
      open: [{ from: { user: "lan:bob", match: ["bob-dev"] }, to: { match: ["orch"] } }],
      names: ["dev"],
      limits: { seat_hour: 60, line_day: 100 },
    },
    {
      devices: [
        { device: D, match: ["a", "c"] },
        { device: F, match: ["d"] },
      ],
      grants: [{ user: "lan:bob", limits: { seat_hour: 5 } }, { user: "lan:dave" }],
      open: [{ from: { match: ["orch"] }, to: { user: "lan:bob", match: ["bob-dev"] } }],
      limits: { seat_hour: 90 },
      star: { hub: "lead" },
    },
    {
      names_released: [
        { name: "b", kind: "seat" },
        { name: "ci", kind: "source" },
        { name: "z", kind: "other" },
      ],
    },
  ),
  changes("names widened", { names: ["dev"] }, { names: ["dev", "test"] }),
  changes(
    "rules that give no more",
    {
      names: ["dev", "test"],
      limits: { seat_hour: 60 },
      subscriptions: [{ seat: "dev", subject: "t.build.>" }],
    },
    { names: ["dev"], limits: { seat_hour: 30, line_day: INITIAL_LIMITS.line_day }, version: 3 },
  ),
  changes(
    "seats of the owner's opened to two people, and nothing else",
    {},
    {
      open: [
        { from: { user: "lan:bob", match: ["bob-dev"] }, to: { match: ["orch"] } },
        { from: { user: "lan:dave", match: ["dave-dev"] }, to: { match: ["orch"] } },
      ],
    },
  ),
  {
    what: "rules that cannot be compared",
    kind: "line.rules",
    params: { line: "team", previous: "{", rules: "{}", names_released: [] },
  },
  {
    what: "a device's lines",
    kind: "device.lines",
    params: { ...who, lines: ["team", "docs"], base: ["team", "old"] },
  },
  {
    what: "a device on no line any more, none left",
    kind: "device.lines",
    params: { ...who, lines: [], base: [] },
  },
  {
    what: "a line removed",
    kind: "line.remove",
    params: {
      line: "team",
      devices_shown: [{ device: D, name: "laptop" }],
      collaborators_shown: [
        { user: "lan:bob", name: "Bob", devices: 1, prefix: "bob-" },
        { user: "lan:carol", name: null, devices: 2, prefix: "carol-" },
      ],
      names_released: [{ name: "dev", kind: "seat" }],
    },
  },
  {
    what: "a line removed that nobody takes part in",
    kind: "line.remove",
    params: { line: "team" },
  },
  { what: "a kind this batolin does not know", kind: "line.paint", params: { colour: "blue" } },
];

export const contentOf = (s: Sample): Record<string, unknown> => ({
  proposal_id: "p".repeat(22),
  kind: s.kind,
  initiator: s.initiator ?? by,
  // A day that is never today, on which a time is said without its date (person-time.ts).
  created: 1_768_464_000,
  exp: 1_768_464_900,
  params: s.params,
});

/** All the pages, each with the line said again before the passphrase, and the list's hint. */
export const drawnIn = (language: Language): string =>
  `${SAMPLES.map((s) => {
    const content = contentOf(s);
    return [
      `# ${s.kind}: ${s.what}`,
      ...confirmPage(content, language),
      confirmSummary(content, language),
      proposalFrom(content, language),
    ].join("\n");
  }).join("\n\n")}\n`;

export const sampleFile = (language: Language) =>
  new URL(`./fixtures/confirm-page.${language}.txt`, import.meta.url);
export const kept = (language: Language) => readFileSync(sampleFile(language), "utf8");

if (process.argv[1] === import.meta.filename && process.argv[2] === "--write") {
  process.env["TZ"] = "UTC";
  for (const language of ["en", "zh"] as const)
    writeFileSync(sampleFile(language), drawnIn(language));
}
