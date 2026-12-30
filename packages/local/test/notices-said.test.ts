// What happened to a person's account, as they read it before any command's own output, in both
// languages (0054): every notice, of a hub and of a cloud. A warning that comes to say less in one of
// them is seen beside the other. BATOLIN_TEST_WRITE=1 writes the samples anew.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { Language } from "../src/cli/language.ts";
import { noticesText, slowStart } from "../src/cli/notices.ts";

// A time in a sentence is by the clock here.
process.env["TZ"] = "UTC";
const at = 1_798_279_200;
const HUB = [
  { action: "device.added", at, device: "desk", reason: "device_code" },
  { action: "device.added", at, device: "desk", reason: "pair_code" },
  { action: "pair_code.used", at, account: "lan:bob", device: "desk", check_code: "7KQ2M-9XTRB" },
  { action: "reset_code.used", at, account: "lan:bob", device: "desk", check_code: "7KQ2M-9XTRB" },
  {
    ...{ action: "reset_code.spoilt", at, account: "lan:bob" },
    ...{ device: "desk", check_code: "7KQ2M-9XTRB" },
  },
  { action: "confirm_key.added", at, device: "desk", how: "reset_code" },
  ...[true, undefined].map((admin) => ({
    ...{ action: "confirm_key.first", at, account: "lan:bob", device: "desk", admin },
    check_code: "7KQ2M-9XTRB",
  })),
  { action: "device.added", at, device: "desk", reason: "join_key", restored: true },
  { action: "confirm_key.added", at, device: "desk", restored: true },
  { action: "device.added", at, device: "desk", reason: "newer" },
  { action: "confirm_key.added", at, device: "desk", reason: "laptop" },
  { action: "confirm_key.added", at, device: "desk" },
  { action: "confirm_key.revoked", at, device: "desk", reason: "laptop" },
  { action: "user.reset", at, reason: "laptop" },
  { action: "user.reset", at },
  { action: "line.removed", at, line: "team", device: "laptop" },
  { action: "line.removed", at, line: "team" },
  {
    ...{ action: "hub.superseded", at, since: at - 3600 },
    ...{ reason: "7Q2M4-XK9TD-0B6HR-W3ENV", address: "https://192.0.2.8:7443" },
  },
  { action: "line.removed", at, line: "team", account: "lan:bob" },
  { action: "user.removed", at, account: "lan:bob", lines: null, reason: "laptop" },
  { action: "newer.kind", at },
];
const INVITES = ["waiting", "accepted", "declined", "expired"].map((what) => ({
  ...{ action: `invite.${what}`, at, account: "lan:bob", line: "ops" },
}));
const ACCEPTED = { action: "invite.accepted", at, account: "lan:bob", line: "ops" };
const [MINI, DESK] = ["mini", "desk"].map((d) => ({ device_name: d, check_code: "7KQ2M-9XTRB" }));
// A day that is never today, on which a time is said without its date (person-time.ts).
const LONG_AGO = Date.UTC(2026, 0, 2, 10);
const OPENED = [
  ...[true, false].map((woken) => ({
    ...{ action: "join_seated", at, line: "ops", seat: "bob-desk", session: "work", woken },
  })),
  ...["never", "other"].map((why) => ({
    ...{ action: "join_not_seated", at, line: "ops", seat: "bob-desk", session: "work", why },
  })),
  { action: "collaborator.left", at, account: "lan:bob", line: "ops" },
  { action: "collaborator.removed", at, account: "lan:carol", line: "ops" },
  { action: "user.removed", at, account: "lan:carol", lines: ["ops", "team"] },
  {
    ...{ action: "seat_stopped_asking", at, line: "ops", seat: "dev" },
    users: ["Ann", "Bob"].map((name) => ({ user: `lan:${name.toLowerCase()}`, name })),
  },
  { ...ACCEPTED, action: "invite.opened" },
  { ...ACCEPTED, action: "admission.asked" },
  { ...ACCEPTED, action: "admission.crowded" },
  { ...ACCEPTED, opens: "now", match: ["api", { prefix: "qa-" }] },
  ...["waiting", "opened", "lapsed", "gone", null].flatMap((opening) => [
    { ...ACCEPTED, opens: "waiting", opening },
    { ...ACCEPTED, opens: "waiting", opening, devices: [MINI] },
    { ...ACCEPTED, opens: "waiting", opening, devices: [MINI, DESK], until: LONG_AGO },
  ]),
];
const CLOUD = [
  ...["passkey.added", "passkey.removed", "passkey.reset", "passkey.counter_regressed"].map(
    (action) => ({ action, at }),
  ),
  { action: "device.added", at, device: "desk", reason: "device_code" },
  { action: "device.added", at, device: "desk", reason: "join_key" },
];

test("every notice, line for line", () => {
  const drawn = (["en", "zh"] as const).map((language) => {
    const text = `${noticesText(HUB, "the hub", language)}\n${noticesText([...INVITES, ...OPENED], "the hub", language)}\n${noticesText(CLOUD, "the cloud", language)}`;
    const file = new URL(`fixtures/notices.${language}.txt`, import.meta.url);
    if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, text);
    assert.equal(text, readFileSync(file, "utf8"), language);
    return text.split("\n");
  });
  assert.equal(drawn[0]?.length, drawn[1]?.length);
  for (const l of drawn[1] ?? []) assert.ok(l === "" || l.startsWith("batolin: !! "), l);
});

// Fails if somebody told of another person's computer is sent to revoke it, which they cannot; or if
// that is not said, once, where one of several notices is of their own account.
test("what to do if it was not you: after what is of one's own account only", () => {
  const of = (action: string, more = {}) => ({
    action,
    at,
    account: "lan:bob",
    line: "ops",
    ...more,
  });
  const others = [
    of("pair_code.used", { device: "desk", check_code: "7KQ2M-9XTRB" }),
    of("reset_code.used", { device: "desk", check_code: "7KQ2M-9XTRB" }),
    of("reset_code.spoilt", { device: "desk", check_code: "7KQ2M-9XTRB" }),
    of("line.removed"),
    of("user.removed", { lines: ["ops"] }),
    of("invite.declined"),
    of("collaborator.left"),
    of("collaborator.removed"),
  ];
  const times = (ns: Record<string, unknown>[], l: Language) =>
    noticesText(ns, "the hub", l).split("batolin device revoke <name>").length - 1;
  for (const l of ["en", "zh"] as const) {
    for (const n of others) assert.equal(times([n], l), 0, n.action);
    assert.equal(times(others, l), 0);
    for (const own of [
      { action: "device.added", at, device: "desk" },
      { action: "user.reset", at, reason: "laptop" },
    ])
      assert.equal(times([...others, own, own], l), 1, own.action);
  }
});

// Fails if a name goes to the terminal as it came in one language and not in the other.
test("a device's and a line's name: made visible in both", () => {
  const evil = "x\u001b[2J\u202ey";
  const notices = [
    { action: "device.added", at, device: evil, reason: "device_code" },
    { action: "confirm_key.revoked", at, device: evil, reason: evil },
    { action: "line.removed", at, line: evil, device: evil },
    { action: evil, at },
  ];
  for (const language of ["en", "zh"] as const) {
    const text = noticesText(notices, "the hub", language);
    for (const hidden of ["\u001b", "\u202e"]) assert.equal(text.includes(hidden), false, language);
    assert.ok(text.includes("“x?[2J?y”"), language);
  }
});

test("long in starting: in the person's language, English when that is not to be told", async () => {
  const said = async (language: () => Promise<Language>) => {
    const err = Object.assign(new PassThrough(), { isTTY: true });
    slowStart(err, false, undefined, language).onSlowStart?.(1500);
    await new Promise((r) => setImmediate(r));
    return String(err.read());
  };
  assert.equal(await said(async () => "zh"), "batolin 还在启动，最多再等 2 秒\n");
  const en = "batolin is still starting; waiting for it, 2 seconds more at most\n";
  assert.equal(await said(async () => "en"), en);
  assert.equal(await said(() => Promise.reject(new Error("no"))), en);
});
