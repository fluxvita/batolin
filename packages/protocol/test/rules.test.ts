// The rules file (specification 4.5, 4.15): validation into the model, every category of the
// closed rejection list, the notices, and the decisions made from the rules.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boundDevice,
  byPrefix,
  ceiling,
  DEFAULT_RULES,
  deliverable,
  EMPTY_DIRECTORY,
  exists,
  explain,
  INITIAL_LIMITS,
  limitsFor,
  listsFor,
  mayAskExists,
  mayPublishByRules,
  maySubscribeByRules,
  NO_PARTIES,
  nameListed,
  openedCap,
  openedFor,
  openedTo,
  type Parties,
  type Problem,
  partyOf,
  type Rules,
  reachable,
  route,
  routeAcrossUsers,
  type SeatDirectory,
  type Subscription,
  validateRules,
} from "../src/rules.ts";
import type { Actor } from "../src/subjects.ts";

/** The example of 4.15, verbatim. */
const EXAMPLE = `{
  "version": 1,
  "names": ["orch", "dev", {"prefix": "worker-"}],
  "sources": {
    "github": {"publish": ["t.github.acme.>"]}
  },
  "star": {"hub": "orch"},
  "seats": [
    {
      "match": ["dev", {"prefix": "worker-"}],
      "publish": {"allow": ["seat.orch", "t.github.acme.>"]},
      "subscribe": {"allow": ["t.github.acme.>", "$sys.seat.*"], "deny": ["t.github.acme.app.secrets.>"]},
      "caps": {"t.github.>": "passive"},
      "limits": {"seat_hour": 20}
    }
  ],
  "subscriptions": [
    {"seat": "triage", "subject": "t.github.acme.>", "fallback": true}
  ],
  "limits": {
    "seat_hour": 30, "sender_seat_hour": 10, "line_external_day": 200, "line_day": 1000,
    "queue_messages": 1000, "queue_bytes": 33554432
  }
}`;

const FILE = "rules/default.json";

function check(doc: unknown, directory: SeatDirectory = EMPTY_DIRECTORY) {
  return validateRules(
    typeof doc === "string" ? doc : JSON.stringify(doc),
    "default",
    FILE,
    directory,
  );
}

function rules(doc: unknown, directory?: SeatDirectory): Rules {
  const v = check(doc, directory);
  assert.ok(v.rules, JSON.stringify(v.problems));
  return v.rules;
}

/** The errors of a document that must be rejected: [path, message fragment]. */
function rejected(doc: unknown, directory?: SeatDirectory): Problem[] {
  const v = check(doc, directory);
  assert.equal(v.rules, null, `adopted: ${JSON.stringify(doc)}`);
  const errors = v.problems.filter((p) => p.severity === "error");
  assert.ok(errors.length > 0);
  return errors;
}

const directory = (over: Partial<SeatDirectory>): SeatDirectory => ({
  ...EMPTY_DIRECTORY,
  ...over,
});

// ---- validation ----

test("the example of 4.15 is adopted, with the model it describes", () => {
  const v = check(EXAMPLE);
  assert.ok(v.rules);
  const r = v.rules;
  assert.deepEqual(r.names, [{ exact: "orch" }, { exact: "dev" }, { prefix: "worker-" }]);
  assert.deepEqual([...r.sources], [["github", ["t.github.acme.>"]]]);
  assert.deepEqual(r.star, { hub: "orch" });
  assert.equal(r.seats.length, 1);
  assert.deepEqual(r.subscriptions, [
    { seat: "triage", subject: "t.github.acme.>", fallback: true },
  ]);
  assert.equal(r.limits.queue_bytes, 33554432);
  // triage is not in names and not declared: a notice, not a rejection.
  assert.deepEqual(
    v.problems.map((p) => [p.severity, p.path]),
    [["warning", "/subscriptions/0/seat"]],
  );
});

test("the minimal file and $comment keys", () => {
  assert.deepEqual(rules({ version: 1 }), DEFAULT_RULES);
  rules({ version: 1, $comment: "x", "$comment-2": "y", seats: [{ $comment: "z", match: ["a"] }] });
  const e = rejected({ version: 1, $comment: 1 });
  assert.equal(e[0]?.path, "/$comment");
});

test("rejected: syntax errors, located by line and column", () => {
  const e = rejected('{\n  "version": 1,\n}');
  assert.deepEqual([e[0]?.line, e[0]?.column, e[0]?.path], [3, 1, ""]);
});

test("rejected: duplicate keys, located by JSON Pointer", () => {
  const e = rejected(
    '{"version": 1, "seats": [{"match": ["a"], "publish": {"deny": [], "deny": []}}]}',
  );
  assert.equal(e[0]?.path, "/seats/0/publish/deny");
});

test("rejected: unknown keys, missing required keys, wrong types, out-of-range numbers", () => {
  const cases: [unknown, string][] = [
    [{ version: 1, nams: [] }, "/nams"],
    [{ version: 1, seats: [{ match: ["a"], publish: { alow: [] } }] }, "/seats/0/publish/alow"],
    [{}, ""], // version is required
    [{ version: 5 }, "/version"],
    [{ version: "1" }, "/version"],
    [{ version: 1, star: {} }, "/star"],
    [{ version: 1, seats: [{}] }, "/seats/0"],
    [{ version: 1, sources: { github: {} } }, "/sources/github"],
    [{ version: 1, subscriptions: [{ seat: "a" }] }, "/subscriptions/0"],
    [{ version: 1, names: "orch" }, "/names"],
    [{ version: 1, seats: {} }, "/seats"],
    [
      { version: 1, subscriptions: [{ seat: "a", subject: "t.a.b", fallback: "yes" }] },
      "/subscriptions/0/fallback",
    ],
    [{ version: 1, limits: { seat_hour: -1 } }, "/limits/seat_hour"],
    [{ version: 1, limits: { seat_hour: 1.5 } }, "/limits/seat_hour"],
    [{ version: 1, limits: { queue_bytes: 0 } }, "/limits/queue_bytes"],
    [{ version: 1, limits: { line_day: 2 ** 60 } }, "/limits/line_day"],
    [{ version: 1, limits: { hourly: 1 } }, "/limits/hourly"],
    [
      { version: 1, seats: [{ match: ["a"], limits: { line_day: 1 } }] },
      "/seats/0/limits/line_day",
    ],
    [{ version: 1, seats: [{ match: ["a"], caps: { "t.a.>": "loud" } }] }, "/seats/0/caps/t.a.>"],
    [{ version: 1, manage: [] }, "/manage"],
  ];
  for (const [doc, path] of cases) {
    const e = rejected(doc);
    assert.ok(
      e.some((p) => p.path === path),
      `${JSON.stringify(doc)}: ${JSON.stringify(e)}`,
    );
  }
  // 0 is a valid count: "not once".
  assert.equal(rules({ version: 1, limits: { seat_hour: 0 } }).limits.seat_hour, 0);
});

// ---- devices (version 2) ----

/** Device identifiers as 5.10 has them: 43 base64url characters. */
const DEV_A = "A".repeat(42) + "a";
const DEV_B = "B".repeat(42) + "b";

// Fails if version 2 is not read, its devices are not in the model, a file without devices is
// not the same at either version, or boundDevice does not say which device a name is bound to
// (exact names and prefixes; none for a name no entry matches).
test("version 2: devices bound by exact name and by prefix", () => {
  assert.deepEqual(rules({ version: 2 }), { ...DEFAULT_RULES, version: 2 });
  const r = rules({
    version: 2,
    star: { hub: "orch" },
    devices: [
      { device: DEV_A, match: ["orch", { prefix: "build-" }], $comment: "the laptop" },
      { device: DEV_B, match: ["github"] },
    ],
  });
  assert.equal(r.version, 2);
  assert.deepEqual(r.devices, [
    { device: DEV_A, match: [{ exact: "orch" }, { prefix: "build-" }] },
    { device: DEV_B, match: [{ exact: "github" }] },
  ]);
  assert.equal(boundDevice(r, "orch"), DEV_A);
  assert.equal(boundDevice(r, "build-7"), DEV_A);
  assert.equal(boundDevice(r, "github"), DEV_B);
  assert.equal(boundDevice(r, "dev"), null);
  assert.equal(boundDevice(DEFAULT_RULES, "orch"), null);
});

// Fails if devices is taken at version 1, or any malformed entry (no device, no match, an empty
// match, a device that is not a 43-character base64url identifier, a bad name, an unknown key)
// is adopted, or the error does not point at the entry.
test("rejected: devices at version 1, and malformed entries", () => {
  const cases: [unknown, string][] = [
    [{ version: 1, devices: [] }, "/devices"],
    [{ version: 2, devices: {} }, "/devices"],
    [{ version: 2, devices: [{ match: ["a"] }] }, "/devices/0"],
    [{ version: 2, devices: [{ device: DEV_A }] }, "/devices/0"],
    [{ version: 2, devices: [{ device: DEV_A, match: [] }] }, "/devices/0/match"],
    [{ version: 2, devices: [{ device: "short", match: ["a"] }] }, "/devices/0/device"],
    [{ version: 2, devices: [{ device: `${DEV_A}=`, match: ["a"] }] }, "/devices/0/device"],
    [
      { version: 2, devices: [{ device: `${"A".repeat(42)}+`, match: ["a"] }] },
      "/devices/0/device",
    ],
    [{ version: 2, devices: [{ device: 7, match: ["a"] }] }, "/devices/0/device"],
    // Only the length wrong, every character allowed: 42 and 44.
    [{ version: 2, devices: [{ device: "A".repeat(42), match: ["a"] }] }, "/devices/0/device"],
    [{ version: 2, devices: [{ device: "A".repeat(44), match: ["a"] }] }, "/devices/0/device"],
    [{ version: 2, devices: [{ device: DEV_A, match: ["A b"] }] }, "/devices/0/match/0"],
    [{ version: 2, devices: [{ device: DEV_A, match: ["a"], seats: [] }] }, "/devices/0/seats"],
  ];
  for (const [doc, path] of cases) {
    const e = rejected(doc);
    assert.ok(
      e.some((p) => p.path === path),
      `${JSON.stringify(doc)}: ${JSON.stringify(e)}`,
    );
  }
  assert.match(rejected({ version: 1, devices: [] })[0]?.message ?? "", /needs version 2/);
  // One error each: an empty prefix is not also an empty match; no version is not also "needs 2".
  assert.deepEqual(
    rejected({ version: 2, devices: [{ device: DEV_A, match: [{ prefix: "" }] }] }).map(
      (p) => p.path,
    ),
    ["/devices/0/match/0/prefix"],
  );
  assert.deepEqual(
    rejected({ devices: [{ device: DEV_A, match: ["a"] }] }).map((p) => p.path),
    [""],
  );
});

// Fails if a device written twice, or a name two devices' entries could both match (the same
// exact name, an exact name another's prefix matches, one prefix starting with another, either
// way round), is adopted; or entries that cannot meet (one device's overlapping entries, prefixes
// that only share a start) are refused.
test("rejected: a device twice, and a name two devices could both match", () => {
  const two = (a: unknown[], b: unknown[], first = DEV_A) => ({
    version: 2,
    devices: [
      { device: first, match: a },
      { device: DEV_B, match: b },
    ],
  });
  const cases: [unknown, string][] = [
    [two(["a"], ["b"], DEV_B), "/devices/1/device"],
    [two(["orch"], ["orch"]), "/devices/1/match/0"],
    [two([{ prefix: "build-" }], ["build-7"]), "/devices/1/match/0"],
    [two(["build-7"], [{ prefix: "build-" }]), "/devices/1/match/0"],
    [two([{ prefix: "build-" }], [{ prefix: "build-x" }]), "/devices/1/match/0"],
    [two([{ prefix: "build-x" }], [{ prefix: "build-" }]), "/devices/1/match/0"],
    [two(["a", { prefix: "w" }], ["b", "worker"]), "/devices/1/match/1"],
  ];
  for (const [doc, path] of cases) {
    const e = rejected(doc);
    assert.ok(
      e.some((p) => p.path === path),
      `${JSON.stringify(doc)}: ${JSON.stringify(e)}`,
    );
  }
  assert.match(rejected(two(["orch"], ["orch"]))[0]?.message ?? "", /two devices/);
  // A third entry that meets only the second: every earlier entry is compared, not the first.
  const DEV_C = `${"C".repeat(42)}c`;
  const third = rejected({
    version: 2,
    devices: [
      { device: DEV_A, match: ["a"] },
      { device: DEV_B, match: ["b"] },
      { device: DEV_C, match: ["c", "b"] },
    ],
  });
  assert.deepEqual(
    third.map((p) => p.path),
    ["/devices/2/match/1"],
  );
  // Not meeting: the same device's entries may overlap; prefixes that only share a start differ.
  rules({ version: 2, devices: [{ device: DEV_A, match: ["orch", { prefix: "or" }] }] });
  rules(two([{ prefix: "build-a" }], [{ prefix: "build-b" }]));
  rules(two(["build"], [{ prefix: "build-" }]));
});

// Fails if devices written for a line only on this device is not pointed out (it binds names on
// the cloud only), is pointed out for a line on the cloud (the default), or the warning stops the
// file from being adopted.
test("devices on a line only on this device: a warning, adopted", () => {
  const doc = JSON.stringify({ version: 2, devices: [{ device: DEV_A, match: ["orch"] }] });
  const here = validateRules(doc, "default", FILE, EMPTY_DIRECTORY, { localOnly: true });
  assert.ok(here.rules);
  assert.deepEqual(
    here.problems.map((p) => [p.severity, p.path]),
    [["warning", "/devices"]],
  );
  assert.match(here.problems[0]?.message ?? "", /no effect here/);
  assert.deepEqual(validateRules(doc, "default", FILE).problems, []);
  const none = validateRules('{"version": 2}', "default", FILE, EMPTY_DIRECTORY, {
    localOnly: true,
  });
  assert.deepEqual(none.problems, [], "no devices, nothing to say");
});

test("rejected: names, prefixes and subjects that are not well formed", () => {
  const cases: [unknown, string][] = [
    [{ version: 1, names: ["Orch"] }, "/names/0"],
    [{ version: 1, names: [{ prefix: "" }] }, "/names/0/prefix"],
    [{ version: 1, names: [{ prefix: "w", other: 1 }] }, "/names/0/other"],
    [{ version: 1, names: [{ prefix: "worker-*" }] }, "/names/0/prefix"],
    [{ version: 1, star: { hub: "a b" } }, "/star/hub"],
    [{ version: 1, sources: { GitHub: { publish: ["t.a.b"] } } }, "/sources/GitHub"],
    [
      { version: 1, seats: [{ match: ["a"], publish: { allow: ["t.>.x"] } }] },
      "/seats/0/publish/allow/0",
    ],
    [
      { version: 1, seats: [{ match: ["a"], publish: { allow: ["foo.>"] } }] },
      "/seats/0/publish/allow/0",
    ],
    [
      { version: 1, seats: [{ match: ["a"], subscribe: { deny: ["t.github"] } }] },
      "/seats/0/subscribe/deny/0",
    ],
  ];
  for (const [doc, path] of cases) {
    const e = rejected(doc);
    assert.ok(
      e.some((p) => p.path === path),
      `${JSON.stringify(doc)}: ${JSON.stringify(e)}`,
    );
  }
});

test("rejected: what 4.15 marks as rejected", () => {
  const cases: [unknown, string][] = [
    // Publish lists cannot name $sys; subscribe lists cannot name seat. or $sys.notice.
    [
      { version: 1, seats: [{ match: ["a"], publish: { allow: ["$sys.seat.*"] } }] },
      "/seats/0/publish/allow/0",
    ],
    [
      { version: 1, seats: [{ match: ["a"], publish: { deny: ["$sys.notice.a"] } }] },
      "/seats/0/publish/deny/0",
    ],
    [
      { version: 1, seats: [{ match: ["a"], subscribe: { allow: ["seat.a"] } }] },
      "/seats/0/subscribe/allow/0",
    ],
    [
      { version: 1, seats: [{ match: ["a"], subscribe: { deny: ["$sys.notice.*"] } }] },
      "/seats/0/subscribe/deny/0",
    ],
    // A cap on another seat's inbox.
    [
      { version: 1, seats: [{ match: ["a"], caps: { "seat.orch": "hold" } }] },
      "/seats/0/caps/seat.orch",
    ],
    // A source publishes to Threads that can have three segments.
    [{ version: 1, sources: { gh: { publish: ["t.github"] } } }, "/sources/gh/publish/0"],
    [{ version: 1, sources: { gh: { publish: ["t.*"] } } }, "/sources/gh/publish/0"],
    [{ version: 1, sources: { gh: { publish: ["seat.dev"] } } }, "/sources/gh/publish/0"],
    // A source named like a name names matches (exactly or by prefix).
    [{ version: 1, names: ["gh"], sources: { gh: { publish: ["t.gh.>"] } } }, "/sources/gh"],
    [
      { version: 1, names: [{ prefix: "g" }], sources: { gh: { publish: ["t.gh.>"] } } },
      "/sources/gh",
    ],
    // A static subscription that does not pass the subscription check, or is written twice.
    [
      {
        version: 1,
        seats: [{ match: ["a"], subscribe: { allow: ["t.x.>"] } }],
        subscriptions: [{ seat: "a", subject: "t.y.z" }],
      },
      "/subscriptions/0/subject",
    ],
    [{ version: 1, subscriptions: [{ seat: "a", subject: "seat.b" }] }, "/subscriptions/0/subject"],
    [
      {
        version: 1,
        subscriptions: [
          { seat: "a", subject: "t.x.>" },
          { seat: "a", subject: "t.x.>", fallback: true },
        ],
      },
      "/subscriptions/1",
    ],
  ];
  for (const [doc, path] of cases) {
    const e = rejected(doc);
    assert.ok(
      e.some((p) => p.path === path),
      `${JSON.stringify(doc)}: ${JSON.stringify(e)}`,
    );
  }
  // t.> is a valid source pattern: it can match three segments.
  rules({ version: 1, sources: { gh: { publish: ["t.>", "t.gh.>", "t.gh.a.b"] } } });
  // A cap on its own inbox, or on $sys, is fine.
  rules({
    version: 1,
    seats: [{ match: ["a"], caps: { "seat.*": "turn", "$sys.seat.*": "hold" } }],
  });
});

test("rejected: cross-file conflicts with declared and registered seats", () => {
  const doc = { version: 1, sources: { gh: { publish: ["t.gh.>"] } } };
  assert.ok(
    rejected(doc, directory({ isDeclared: (l, n) => l === "default" && n === "gh" })).some(
      (p) => p.path === "/sources/gh",
    ),
  );
  assert.ok(
    rejected(doc, directory({ isRegistered: (_l, n) => n === "gh" })).some(
      (p) => p.path === "/sources/gh",
    ),
  );
  // Another line's declared seat is no conflict.
  rules(doc, directory({ isDeclared: (l, n) => l === "other" && n === "gh" }));
});

test("notices: reported, never a reason to reject", () => {
  const v = check({
    version: 1,
    names: ["orch", "dev"],
    star: { hub: "boss" },
    seats: [
      { match: ["dev", "ghost", { prefix: "zz-" }], publish: { allow: ["seat.qa", "t.>"] } },
      { match: ["dev"], caps: { "t.x.>": "now", "seat.*": "now", ">": "turn" } },
    ],
    subscriptions: [{ seat: "nobody", subject: "t.a.>" }],
  });
  assert.ok(v.rules);
  assert.ok(v.problems.every((p) => p.severity === "warning"));
  const paths = v.problems.map((p) => p.path).sort();
  assert.deepEqual(paths, [
    "/seats/0/match/1", // ghost: names never allows it
    "/seats/0/match/2", // zz-: no name names allows starts with it
    "/seats/0/publish/allow/0", // overridden by the star preset
    "/seats/1/caps/>", // above the passive default for Threads
    "/seats/1/caps/t.x.>",
    "/star/hub", // boss is outside names
    "/subscriptions/0/seat",
  ]);
  // A declared seat silences the names notices.
  const declared = check(
    { version: 1, names: [], seats: [{ match: ["dev"] }], star: { hub: "dev" } },
    directory({ isDeclared: (_l, n) => n === "dev" }),
  );
  assert.deepEqual(declared.problems, []);
});

// ---- decisions ----

const seat = (name: string): Actor => ({ kind: "seat", name });
const ok = (v: { ok: boolean }) => v.ok;

test("publish: defaults, unions across matched entries, deny first, allow: []", () => {
  const none = rules({ version: 1 });
  assert.equal(ok(mayPublishByRules(none, seat("a"), "seat.b")), true);
  assert.equal(ok(mayPublishByRules(none, seat("a"), "t.x.y")), true);
  const r = rules({
    version: 1,
    seats: [
      { match: [{ prefix: "w-" }], publish: { allow: ["t.a.>"] } },
      { match: ["w-1"], publish: { allow: ["seat.boss"], deny: ["t.a.secret.>"] } },
      { match: ["mute"], publish: { allow: [] } },
      { match: ["solo"], publish: { deny: ["seat.*"] } },
    ],
  });
  assert.equal(ok(mayPublishByRules(r, seat("w-1"), "t.a.b")), true);
  assert.equal(ok(mayPublishByRules(r, seat("w-1"), "seat.boss")), true, "union of allows");
  assert.equal(ok(mayPublishByRules(r, seat("w-2"), "seat.boss")), false);
  assert.equal(ok(mayPublishByRules(r, seat("w-1"), "t.a.secret.x")), false, "deny wins");
  assert.equal(ok(mayPublishByRules(r, seat("mute"), "seat.x")), false, "allow: [] allows nothing");
  assert.equal(
    ok(mayPublishByRules(r, seat("solo"), "seat.x")),
    false,
    "deny with the default allow",
  );
  assert.equal(ok(mayPublishByRules(r, seat("solo"), "t.x.y")), true);
  assert.deepEqual(listsFor(r, "solo", "publish"), {
    allow: ["seat.*", "t.>", "person.*"],
    deny: ["seat.*"],
  });
});

test("publish: the star preset, the hard-coded rules, sources", () => {
  const r = rules({
    version: 1,
    star: { hub: "orch" },
    seats: [{ match: ["orch"], publish: { allow: ["seat.*"] } }],
    sources: { gh: { publish: ["t.gh.acme.>"] } },
  });
  assert.equal(ok(mayPublishByRules(r, seat("dev"), "seat.orch")), true);
  assert.equal(ok(mayPublishByRules(r, seat("dev"), "seat.qa")), false);
  assert.equal(ok(mayPublishByRules(r, seat("dev"), "t.x.y")), true);
  assert.equal(
    ok(mayPublishByRules(r, seat("orch"), "seat.qa")),
    true,
    "the hub is not bound by star",
  );
  assert.equal(
    ok(mayPublishByRules(r, seat("orch"), "t.x.y")),
    false,
    "but by its own publish list",
  );
  assert.equal(ok(mayPublishByRules(r, seat("dev"), "$sys.seat.dev")), false);
  assert.equal(ok(mayPublishByRules(r, { kind: "local" }, "$sys.seat.dev")), true);
  assert.equal(ok(mayPublishByRules(r, { kind: "source", name: "gh" }, "t.gh.acme.app")), true);
  assert.equal(ok(mayPublishByRules(r, { kind: "source", name: "gh" }, "t.gh.other.app")), false);
  assert.equal(
    ok(mayPublishByRules(r, { kind: "source", name: "unlisted" }, "t.gh.acme.app")),
    false,
  );
  assert.equal(ok(mayPublishByRules(r, { kind: "source", name: "gh" }, "seat.dev")), false);
});

test("subscribe: containment by a single allow, deny containment vs intersection, bypass, bad_request", () => {
  const r = rules({
    version: 1,
    seats: [
      {
        match: ["dev"],
        subscribe: {
          allow: ["t.github.acme.>", "t.other.a"],
          deny: ["t.github.acme.app.secrets.>"],
        },
      },
    ],
  });
  const sub = (p: string) => maySubscribeByRules(r, "dev", p);
  assert.equal(ok(sub("t.github.acme.>")), true, "intersects the deny only: established");
  assert.equal(ok(sub("t.github.acme.app.secrets.>")), false, "contained in the deny");
  assert.equal(ok(sub("t.github.>")), false, "no single allow contains it");
  assert.equal(ok(sub("$sys.seat.orch")), false, "the default is gone once allow is written");
  assert.equal(ok(sub("seat.dev")), true, "its own inbox bypasses the lists");
  assert.equal(ok(sub("$sys.notice.dev")), true);
  assert.equal(ok(sub("seat.orch")), false, "another seat's inbox, whatever allow says");
  assert.deepEqual(sub("foo.>"), {
    ok: false,
    code: "bad_request",
    reason: "foo.> matches no subject of the five forms of 4.3",
  });
  const open = rules({ version: 1, seats: [{ match: ["dev"], subscribe: { allow: [">"] } }] });
  assert.equal(
    ok(maySubscribeByRules(open, "dev", "seat.orch")),
    false,
    "> does not reach other inboxes",
  );
  assert.equal(
    ok(maySubscribeByRules(open, "dev", "$sys.seat.orch")),
    false,
    "> does not contain $ segments",
  );
  const defaults = rules({ version: 1 });
  assert.equal(ok(maySubscribeByRules(defaults, "dev", "$sys.seat.*")), true);
  assert.equal(ok(maySubscribeByRules(defaults, "dev", "t.>")), true);
  // deny's > does not hold back $sys.seat.*; it has to be written out.
  const d = rules({ version: 1, seats: [{ match: ["dev"], subscribe: { deny: [">"] } }] });
  assert.equal(ok(maySubscribeByRules(d, "dev", "$sys.seat.orch")), true);
  assert.equal(ok(maySubscribeByRules(d, "dev", "t.a.b")), false);
});

test("routing: deny-filtered matches do not count; fallback only when no normal subscription matches", () => {
  const r = rules({
    version: 1,
    seats: [{ match: ["dev"], subscribe: { allow: ["t.>"], deny: ["t.gh.secret.>"] } }],
  });
  const subs = [
    { seat: "dev", subject: "t.gh.>", fallback: false },
    { seat: "triage", subject: "t.gh.>", fallback: true },
    { seat: "author", subject: "t.gh.mine.>", fallback: false },
  ];
  assert.deepEqual(route(r, "t.gh.issue.1", subs, null), ["dev"]);
  assert.deepEqual(
    route(r, "t.gh.secret.x", subs, null),
    ["triage"],
    "filtered by deny: not a match",
  );
  assert.deepEqual(route(r, "t.gh.mine.x", subs, "author").sort(), ["author", "dev"]);
  assert.deepEqual(
    route(
      r,
      "t.gh.mine.x",
      [subs[1] as (typeof subs)[number], subs[2] as (typeof subs)[number]],
      "author",
    ).sort(),
    ["author", "triage"],
    "the publisher's own subscription does not count against the fallback",
  );
  assert.equal(deliverable(r, "dev", "t.gh.secret.x"), false);
  assert.equal(deliverable(r, "dev", "seat.dev"), true);
});

test("sub.exists: who may ask, and the answer for subjects and patterns", () => {
  const r = rules({
    version: 1,
    sources: { gh: { publish: ["t.gh.acme.>"] } },
    seats: [{ match: ["dev"], subscribe: { allow: ["t.>"], deny: ["t.gh.acme.secret.>"] } }],
  });
  assert.equal(ok(mayAskExists(r, "gh", "t.gh.acme.issue.*")), true);
  assert.equal(ok(mayAskExists(r, "gh", "t.gh.>")), false);
  assert.equal(ok(mayAskExists(r, "nobody", "t.gh.acme.x")), false);
  const subs = [
    { seat: "dev", subject: "t.gh.acme.>", fallback: false },
    { seat: "triage", subject: "t.gh.other.>", fallback: true },
  ];
  assert.equal(exists(r, "t.gh.acme.issue", subs), true);
  assert.equal(
    exists(r, "t.gh.acme.secret.x", subs),
    false,
    "a concrete subject: deny-filtered does not count",
  );
  assert.equal(
    exists(r, "t.gh.acme.secret.*", subs),
    true,
    "a pattern: intersection, deny not considered",
  );
  assert.equal(exists(r, "t.gh.other.x", subs), false, "fallback subscriptions do not count");
});

test("the delivery ceiling: rule caps tighten only; cap.set may go above the default, never above a rule cap", () => {
  const r = rules({
    version: 1,
    seats: [
      {
        match: ["dev"],
        caps: { "t.gh.>": "passive", "$sys.seat.*": "hold", "seat.*": "turn", "t.loud.>": "now" },
      },
    ],
  });
  const c = (subject: string, input: Parameters<typeof ceiling>[3]) =>
    ceiling(r, "dev", subject, input);
  assert.equal(
    c("seat.dev", { deliver: "now", origin: "session" }),
    "turn",
    "a rule cap tightens seat.*",
  );
  assert.equal(
    c("t.x.y", { deliver: "now", origin: "session" }),
    "passive",
    "the default for Threads",
  );
  assert.equal(
    c("t.x.y", { deliver: "now", origin: "session", capSet: [{ pattern: "t.x.>", mode: "now" }] }),
    "now",
    "cap.set goes above the default",
  );
  assert.equal(
    c("t.gh.a", {
      deliver: "now",
      origin: "external",
      capSet: [{ pattern: "t.gh.>", mode: "now" }],
    }),
    "passive",
    "but not above a rule cap",
  );
  assert.equal(
    c("t.loud.a", { deliver: "now", origin: "external" }),
    "passive",
    "a rule cap above the default has no effect",
  );
  assert.equal(c("$sys.seat.qa", { deliver: "passive", origin: "system" }), "hold");
  assert.equal(
    c("seat.dev", { deliver: "hold", origin: "session" }),
    "hold",
    "the sender's deliver",
  );
  assert.equal(
    c("t.x.y", {
      deliver: "now",
      origin: "session",
      capSet: [
        { pattern: "t.>", mode: "now" },
        { pattern: "t.x.>", mode: "hold" },
      ],
    }),
    "hold",
    "the least intrusive matching cap.set entry",
  );
});

test("limits: seat entries only tighten the two per-seat limits", () => {
  const r = rules({
    version: 1,
    limits: { seat_hour: 30, line_day: 1000 },
    seats: [
      { match: ["dev"], limits: { seat_hour: 50, sender_seat_hour: 5 } },
      { match: ["dev"], limits: { seat_hour: 20 } },
    ],
  });
  assert.deepEqual(limitsFor(r, "dev"), {
    ...INITIAL_LIMITS,
    seat_hour: 20,
    line_day: 1000,
    sender_seat_hour: 5,
  });
  assert.deepEqual(limitsFor(r, "qa"), { ...INITIAL_LIMITS, seat_hour: 30, line_day: 1000 });
  // An entry only tightens: above the initial value (no line limit written), it has no effect.
  const loose = rules({
    version: 1,
    seats: [{ match: ["dev"], limits: { seat_hour: 100, sender_seat_hour: 3 } }],
  });
  assert.equal(limitsFor(loose, "dev").seat_hour, 30);
  assert.equal(limitsFor(loose, "dev").sender_seat_hour, 3);
  assert.deepEqual(limitsFor(rules({ version: 1 }), "dev"), INITIAL_LIMITS);
});

test("names and explain", () => {
  const r = rules(EXAMPLE);
  assert.equal(nameListed(r, "worker-3"), true);
  assert.equal(nameListed(r, "qa"), false);
  assert.equal(nameListed(rules({ version: 1 }), "anything"), true);
  assert.equal(nameListed(rules({ version: 1, names: [] }), "anything"), false);
  const text = explain(r, "default", "worker-3");
  assert.match(text, /^Rules for seat worker-3 on line default:\n/);
  assert.match(text, /may publish to: seat\.orch, t\.github\.acme\.>/);
  assert.match(text, /star preset: among seat subjects, only seat\.orch/);
  assert.match(text, /except those contained in: t\.github\.acme\.app\.secrets\.>/);
  assert.match(text, /limits: .*seat_hour 20/);
  assert.ok(text.endsWith("\n"));
});

// Fails if a file of a version this implementation does not read is reported for its keys (a
// later version's `devices` taken for an unknown key) rather than as a version not supported
// (4.15: the version is read first; such a file is not adopted, the last good one stays).
test("a later version: not supported, whatever keys it has", () => {
  const e = rejected({ version: 5, future: { orch: "x" }, seats: [{ match: ["a"] }] });
  assert.deepEqual(
    e.map((p) => p.path),
    ["/version"],
  );
  assert.match(e[0]?.message ?? "", /version 5 is not supported .*reads versions 1, 2, 3 and 4\)/);
});

// ---- grants and open (version 3, 4.15, 6.2) ----

const ALICE = "github:583231";
const BOB = "feishu:tk_1:ou_2";
/** A line with two collaborators: alice's names start with a-, bob's with b-. */
const PARTIES: Parties = {
  collaborators: [
    { user: ALICE, prefix: "a-" },
    { user: BOB, prefix: "b-" },
  ],
};

// Fails if version 3 is not read with its grants and open in the model (a user with a colon in
// its account, as feishu's, kept whole; deliver passive by default), or grants and open are taken
// below version 3.
test("version 3: grants and open read; not below 3", () => {
  const r = rules({
    version: 3,
    grants: [
      {
        user: ALICE,
        publish: { allow: ["seat.*", "t.a.>"] },
        limits: { seat_hour: 5 },
        sources: { "a-gh": { publish: ["t.a.gh.>"] } },
      },
      { user: BOB },
    ],
    open: [
      { from: { match: ["orch"] }, to: { user: ALICE, match: [{ prefix: "a-" }] } },
      { from: { user: ALICE, match: ["a-dev"] }, to: { match: ["orch"] }, deliver: "turn" },
    ],
  });
  assert.equal(r.version, 3);
  assert.deepEqual(
    r.grants.map((g) => [g.user, g.publish.allow, g.limits, [...g.sources.keys()]]),
    [
      [ALICE, ["seat.*", "t.a.>"], { seat_hour: 5 }, ["a-gh"]],
      [BOB, null, {}, []],
    ],
  );
  assert.deepEqual(r.open, [
    {
      from: { user: null, match: [{ exact: "orch" }] },
      to: { user: ALICE, match: [{ prefix: "a-" }] },
      deliver: "passive",
    },
    {
      from: { user: ALICE, match: [{ exact: "a-dev" }] },
      to: { user: null, match: [{ exact: "orch" }] },
      deliver: "turn",
    },
  ]);
  for (const key of ["grants", "open"]) {
    const e = rejected({ version: 2, [key]: [] });
    assert.deepEqual(
      e.map((p) => [p.path, p.message]),
      [[`/${key}`, `${key} needs version 3`]],
    );
  }
});

// Fails if a malformed grants or open entry is taken: a user without a provider id or with
// spaces, a user written twice, an unknown key, a bad source, an open side without match or with
// an empty one, both sides the same user (the owner twice too), an unknown deliver.
test("rejected: malformed grants and open", () => {
  const cases: [unknown, string][] = [
    [{ version: 3, grants: [{}] }, "/grants/0"],
    [{ version: 3, grants: [{ user: "583231" }] }, "/grants/0/user"],
    [{ version: 3, grants: [{ user: "github: 1" }] }, "/grants/0/user"],
    [{ version: 3, grants: [{ user: "github:1\u0000" }] }, "/grants/0/user"],
    [{ version: 3, grants: [{ user: "github:\u001b[31m1" }] }, "/grants/0/user"],
    [{ version: 3, grants: [{ user: "github:1\u202e" }] }, "/grants/0/user"],
    [{ version: 3, grants: [{ user: `github:${"1".repeat(300)}` }] }, "/grants/0/user"],
    [{ version: 3, grants: [{ user: "feishu::ou_1" }] }, "/grants/0/user"],
    [{ version: 3, grants: [{ user: "feishu:t1:" }] }, "/grants/0/user"],
    [{ version: 3, grants: [{ user: ALICE }, { user: ALICE }] }, "/grants/1/user"],
    [{ version: 3, grants: [{ user: ALICE, star: {} }] }, "/grants/0/star"],
    [
      { version: 3, grants: [{ user: ALICE, sources: { "a-x": { publish: ["seat.x"] } } }] },
      "/grants/0/sources/a-x/publish/0",
    ],
    [{ version: 3, open: [{ from: { match: ["a"] } }] }, "/open/0"],
    [
      { version: 3, open: [{ from: { match: [] }, to: { user: ALICE, match: ["a-x"] } }] },
      "/open/0/from/match",
    ],
    [{ version: 3, open: [{ from: { match: ["o"] }, to: { match: ["p"] } }] }, "/open/0"],
    [
      {
        version: 3,
        open: [{ from: { user: ALICE, match: ["a-x"] }, to: { user: ALICE, match: ["a-y"] } }],
      },
      "/open/0",
    ],
    [
      {
        version: 3,
        open: [{ from: { match: ["o"] }, to: { user: ALICE, match: ["a-x"] }, deliver: "loud" }],
      },
      "/open/0/deliver",
    ],
  ];
  for (const [doc, path] of cases) {
    const e = rejected(doc);
    assert.ok(
      e.some((p) => p.path === path),
      `${JSON.stringify(doc)}: ${JSON.stringify(e)}`,
    );
  }
});

// Fails if a collaborator's name is judged by the owner's keys (here a star and an open names
// list that would let it publish anywhere) instead of its grants entry alone; if it may publish to
// a Thread without its entry saying so (the default is seat.* only); if its entry's allow is not
// used; if an owner's name stops being judged by the owner's keys; or without parties (no
// collaborators) anything changes.
test("rulesFor: a collaborator's name by its grants entry; the owner's by the owner's keys", () => {
  const r = rules({
    version: 3,
    star: { hub: "orch" },
    seats: [{ match: [{ prefix: "a" }], publish: { allow: ["t.>"] } }],
    grants: [{ user: BOB, publish: { allow: ["seat.*", "t.b.>"] } }],
  });
  const pub = (name: string, subject: string, parties = PARTIES) =>
    mayPublishByRules(r, { kind: "seat", name }, subject, parties).ok;
  // alice has no entry: every default, publishing to seats only.
  assert.equal(pub("a-dev", "seat.orch"), true);
  assert.equal(pub("a-dev", "seat.other"), true, "not in the owner's star");
  assert.equal(pub("a-dev", "t.x.y"), false, "no Thread without the owner's word");
  // bob's entry gives him one Thread.
  assert.equal(pub("b-dev", "t.b.x"), true);
  assert.equal(pub("b-dev", "t.x.y"), false);
  // An entry's deny is kept: allow t.>, deny t.a.>.
  const denied = rules({
    version: 3,
    grants: [{ user: BOB, publish: { allow: ["t.>"], deny: ["t.a.>"] } }],
  });
  assert.equal(
    mayPublishByRules(denied, { kind: "seat", name: "b-dev" }, "t.x.y", PARTIES).ok,
    true,
  );
  assert.equal(
    mayPublishByRules(denied, { kind: "seat", name: "b-dev" }, "t.a.b", PARTIES).ok,
    false,
    "the grant's deny",
  );
  // The owner's names: the owner's keys (the star, the seats entry matching "a…").
  assert.equal(pub("archive", "t.x.y"), true);
  assert.equal(pub("worker", "seat.other"), false, "the star");
  assert.equal(pub("a-dev", "seat.other", NO_PARTIES), false, "no collaborators: the owner's");
  assert.equal(partyOf("a-dev", PARTIES), ALICE);
  assert.equal(partyOf("orch", PARTIES), null);
  // Limits: the grants entry's, never above the top-level ones.
  const lim = rules({
    version: 3,
    limits: { seat_hour: 4 },
    grants: [{ user: ALICE, limits: { seat_hour: 9, sender_seat_hour: 2 } }],
  });
  assert.equal(limitsFor(lim, "a-dev", PARTIES).seat_hour, 4);
  assert.equal(limitsFor(lim, "a-dev", PARTIES).sender_seat_hour, 2);
  // A collaborator's source: listed in its grants entry, not the owner's sources.
  const src = rules({
    version: 3,
    grants: [{ user: ALICE, sources: { "a-gh": { publish: ["t.a.gh.>"] } } }],
  });
  assert.equal(
    mayPublishByRules(src, { kind: "source", name: "a-gh" }, "t.a.gh.x", PARTIES).ok,
    true,
  );
  assert.equal(mayPublishByRules(src, { kind: "source", name: "a-gh" }, "t.a.gh.x").ok, false);
});

// Fails if a collaborator's view lets a name it does not see do anything (the owner's names
// there have no rules, which is not "every default"), or its own names are not judged by its
// entry.
test("a collaborator's view: its own names by its entry; nothing for names it does not see", () => {
  const view = validateRules(
    JSON.stringify({ version: 3, grants: [{ user: ALICE, publish: { allow: ["seat.*"] } }] }),
    "team",
    FILE,
    EMPTY_DIRECTORY,
    { view: "collaborator" },
  ).rules;
  assert.ok(view);
  assert.equal(view.view, "collaborator");
  const mine: Parties = { collaborators: [{ user: ALICE, prefix: "a-" }] };
  assert.equal(
    mayPublishByRules(view, { kind: "seat", name: "a-dev" }, "seat.orch", mine).ok,
    true,
  );
  assert.equal(
    mayPublishByRules(view, { kind: "seat", name: "orch" }, "seat.a-dev", mine).ok,
    false,
  );
  assert.equal(maySubscribeByRules(view, "orch", "t.x.y", mine).ok, false);
  assert.equal(deliverable(view, "a-dev", "t.x.y", mine), true);
});

// Fails if openedFor opens a message the entries do not (another user, another name, the other
// direction), or of several matching entries does not give the most intrusive deliver.
test("openedFor: by user then name, one direction, the most intrusive", () => {
  const r = rules({
    version: 3,
    open: [
      { from: { match: ["orch"] }, to: { user: ALICE, match: [{ prefix: "a-" }] } },
      { from: { match: ["orch"] }, to: { user: ALICE, match: ["a-dev"] }, deliver: "now" },
      { from: { user: ALICE, match: ["a-dev"] }, to: { match: ["orch"] }, deliver: "turn" },
    ],
  });
  const owner = (name: string) => ({ user: null, name });
  const alice = (name: string) => ({ user: ALICE, name });
  assert.equal(openedFor(r, owner("orch"), alice("a-dev")), "now", "the most intrusive");
  assert.equal(openedFor(r, owner("orch"), alice("a-qa")), "passive");
  assert.equal(
    openedFor(r, alice("a-dev"), owner("orch")),
    "turn",
    "the other direction is its own",
  );
  assert.equal(openedFor(r, alice("a-qa"), owner("orch")), null);
  assert.equal(openedFor(r, owner("other"), alice("a-dev")), null);
  assert.equal(openedFor(r, owner("orch"), { user: BOB, name: "a-dev" }), null, "by user first");
});

// Fails if a person it is open to is missed, for having no name yet that matches too, or is told of
// twice; if a less intrusive entry hides a more intrusive one; or if whom it may write to, or
// another's seat of the same name, counts.
test("openedTo: each other user once, by the most intrusive", () => {
  const r = rules({
    version: 3,
    open: [
      { from: { user: ALICE, match: ["a-dev"] }, to: { match: [{ prefix: "de" }] } },
      { from: { user: ALICE, match: ["a-later"] }, to: { match: ["dev"] }, deliver: "turn" },
      { from: { user: BOB, match: [{ prefix: "b-" }] }, to: { match: ["dev"] } },
      { from: { match: ["qa"] }, to: { user: ALICE, match: ["a-dev"] }, deliver: "now" },
    ],
  });
  assert.deepEqual(openedTo(r, { user: null, name: "dev" }), [
    { user: ALICE, deliver: "turn" },
    { user: BOB, deliver: "passive" },
  ]);
  assert.deepEqual(openedTo(r, { user: null, name: "desk" }), [
    { user: ALICE, deliver: "passive" },
  ]);
  assert.deepEqual(openedTo(r, { user: null, name: "qa" }), []);
  assert.deepEqual(openedTo(r, { user: BOB, name: "dev" }), []);
  assert.deepEqual(openedTo(r, { user: ALICE, name: "a-dev" }), [{ user: null, deliver: "now" }]);
});

// Fails if grants or open written for a line only on this device are not pointed out (they are
// about collaborators on the cloud), or block adoption.
test("grants and open on a line only on this device: warnings", () => {
  const v = validateRules(
    JSON.stringify({
      version: 3,
      grants: [{ user: ALICE }],
      open: [{ from: { match: ["o"] }, to: { user: ALICE, match: ["a-x"] } }],
    }),
    "default",
    FILE,
    EMPTY_DIRECTORY,
    { localOnly: true },
  );
  assert.ok(v.rules);
  assert.deepEqual(
    v.problems.map((p) => [p.severity, p.path]),
    [
      ["warning", "/grants"],
      ["warning", "/open"],
    ],
  );
});

// Fails if whose a name is comes from anything but the resolver when one is given (the prefixes
// say otherwise here, both ways); if without one it is not by the prefixes as before; or if a
// collaborator's name is judged by their grant only when it is in a prefix the caller knows.
test("ownerOf: whose a name is by the resolver when given, else by the prefixes", () => {
  const r = rules({
    version: 3,
    seats: [{ match: ["a-y"], publish: { allow: ["t.>"] } }],
    grants: [
      { user: ALICE, publish: { allow: ["seat.*", "t.a.>"] } },
      { user: BOB, publish: { allow: ["seat.*", "t.b.>"] } },
    ],
  });
  // The resolver: b-x is alice's, a-y the owner's, zed bob's (in no prefix at all).
  const said: Record<string, string | null> = { "b-x": ALICE, "a-y": null, zed: BOB };
  const resolved: Parties = { ...PARTIES, ownerOf: (n) => said[n] ?? null };
  assert.equal(partyOf("b-x", resolved), ALICE);
  assert.equal(partyOf("a-y", resolved), null);
  assert.equal(partyOf("zed", resolved), BOB);
  const pub = (name: string, subject: string, parties: Parties) =>
    mayPublishByRules(r, { kind: "seat", name }, subject, parties).ok;
  assert.equal(pub("b-x", "t.a.1", resolved), true, "alice's grant");
  assert.equal(pub("b-x", "t.b.1", resolved), false, "not bob's");
  assert.equal(pub("a-y", "t.x.1", resolved), true, "the owner's keys");
  assert.equal(pub("zed", "t.b.1", resolved), true, "bob's grant, without a prefix");
  // Without a resolver: by the prefixes, as before.
  assert.equal(partyOf("b-x", PARTIES), BOB);
  assert.equal(pub("b-x", "t.b.1", PARTIES), true);
  assert.equal(pub("a-y", "t.x.1", PARTIES), false, "alice's grant: no t.x");
  // byPrefix: by where a name starts, the first prefix listed that it starts with; nothing
  // listed, nothing a collaborator's.
  const b = byPrefix([{ user: BOB, prefix: "b-" }]);
  assert.equal(b("b-1"), BOB);
  assert.equal(b("a-b-1"), null, "a prefix in the middle is not one");
  assert.equal(b("b"), null);
  const overlapping = byPrefix([
    { user: ALICE, prefix: "x-" },
    { user: BOB, prefix: "x-y" },
  ]);
  assert.equal(overlapping("x-y1"), ALICE, "the first listed");
  assert.equal(byPrefix([])("b-1"), null);
  assert.equal(byPrefix([])("anything"), null);
  // A user the resolver gives who is not listed, on full rules (not a view): judged as a
  // collaborator without a grant, by the defaults (seat.* only), never by the owner's keys.
  const stranger: Parties = { ...PARTIES, ownerOf: () => "github:999" };
  assert.equal(partyOf("a-y", stranger), "github:999");
  assert.equal(pub("a-y", "seat.x", stranger), true, "the default: seat.*");
  assert.equal(pub("a-y", "t.x.1", stranger), false, "not the owner's t.>");
  // A resolver that throws: its error, as it is.
  const broken: Parties = {
    ...PARTIES,
    ownerOf: () => {
      throw new Error("no cache");
    },
  };
  assert.throws(() => partyOf("a-y", broken), /no cache/);
  assert.throws(() => pub("a-y", "seat.x", broken), /no cache/);
});

// Fails if, in a collaborator's view, a name the resolver gives to another collaborator (one the
// view does not list) is judged by the defaults instead of allowing nothing.
test("ownerOf in a view: another collaborator's name allows nothing", () => {
  const view = validateRules(
    JSON.stringify({ version: 3, grants: [{ user: ALICE, publish: { allow: ["seat.*"] } }] }),
    "team",
    "cloud:team",
  ).rules as Rules;
  const viewed = { ...view, view: "collaborator" as const };
  const mine: Parties = {
    collaborators: [{ user: ALICE, prefix: "a-" }],
    ownerOf: (n) => (n.startsWith("a-") ? ALICE : n.startsWith("b-") ? BOB : null),
  };
  const pub = (name: string) =>
    mayPublishByRules(viewed, { kind: "seat", name }, "seat.x", mine).ok;
  assert.equal(pub("a-dev"), true, "its own, by its grant");
  assert.equal(pub("b-dev"), false, "another collaborator's: nothing");
  assert.equal(pub("orch"), false, "the owner's: nothing");
});

// Fails if a message across users is reachable without an open entry for it (either way), or
// not with one; if the same user's is not reachable whatever open says; or if openedCap is not
// null for the same user, or not the most intrusive deliver of the entries matching both ends.
test("reachable and openedCap: the same user, or what open opens", () => {
  const r = rules({
    version: 3,
    grants: [{ user: BOB }],
    open: [
      { from: { match: ["orch"] }, to: { user: BOB, match: ["b-1"] }, deliver: "hold" },
      { from: { match: [{ prefix: "o" }] }, to: { user: BOB, match: ["b-1"] }, deliver: "turn" },
    ],
  });
  const p: Parties = { collaborators: [{ user: BOB, prefix: "b-" }] };
  assert.equal(reachable(r, p, "orch", "ops"), true, "the owner's own");
  assert.equal(reachable(r, p, "b-1", "b-2"), true, "bob's own");
  assert.equal(openedCap(r, p, "orch", "ops"), null);
  assert.equal(openedCap(r, p, "b-1", "b-2"), null);
  assert.equal(reachable(r, p, "orch", "b-1"), true);
  assert.equal(openedCap(r, p, "orch", "b-1"), "turn", "the more intrusive of hold and turn");
  assert.equal(reachable(r, p, "orch", "b-2"), false, "b-2 not opened");
  assert.equal(openedCap(r, p, "orch", "b-2"), null);
  assert.equal(reachable(r, p, "b-1", "orch"), false, "one way only");
  assert.equal(reachable(r, p, "ops", "b-1"), true, "by the prefix entry");
  assert.equal(openedCap(r, p, "ops", "b-1"), "turn");
});

// Fails if a Thread across users reaches a seat no open entry lets it reach; if the publisher's
// own subscription is routed to it or counts as a normal one; if one user's normal subscription
// keeps another user's fallback from getting it, or a user's own normal one does not; or if a
// normal subscription its deny filters counts as matching.
test("routeAcrossUsers: reachable seats only, fallback for each user apart", () => {
  const r = rules({
    version: 3,
    grants: [{ user: BOB, subscribe: { deny: ["t.a.secret"] } }],
    open: [{ from: { match: ["orch"] }, to: { user: BOB, match: ["b-1", "b-2"] } }],
  });
  const p: Parties = { collaborators: [{ user: BOB, prefix: "b-" }] };
  const sub = (seat: string, subject: string, fallback = false): Subscription => ({
    seat,
    subject,
    fallback,
  });
  const go = (
    subs: Subscription[],
    subject = "t.a.x",
    from = "orch",
    publisher: string | null = from,
  ) => routeAcrossUsers(r, subject, subs, from, publisher, p).sort();
  // The owner's normal one does not take bob's fallback.
  assert.deepEqual(go([sub("ops", "t.a.>"), sub("b-1", "t.a.>", true)]), ["b-1", "ops"]);
  // Bob's own normal one does: his fallback stays quiet.
  assert.deepEqual(go([sub("b-2", "t.a.>"), sub("b-1", "t.a.>", true)]), ["b-2"]);
  // The publisher's own normal subscription neither gets it nor counts.
  assert.deepEqual(go([sub("orch", "t.a.>"), sub("ops", "t.a.>", true)]), ["ops"]);
  // A source (no publishing seat) of the same name: its seat's subscription is another seat's.
  assert.deepEqual(go([sub("orch", "t.a.>")], "t.a.x", "orch", null), ["orch"]);
  // Not reached: from ops, nothing is opened to bob.
  assert.deepEqual(go([sub("b-1", "t.a.>")], "t.a.x", "ops"), []);
  // Filtered by deny: not a match, so the same user's fallback gets it (here the owner's: ops
  // may not take t.a.secret, orch's fallback does; from a source, no publishing seat).
  const denied = rules({
    version: 3,
    seats: [{ match: ["ops"], subscribe: { deny: ["t.a.secret"] } }],
  });
  assert.deepEqual(
    routeAcrossUsers(
      denied,
      "t.a.secret",
      [sub("ops", "t.a.>"), sub("orch", "t.>", true)],
      "gh",
      null,
      p,
    ),
    ["orch"],
  );
});

// Fails if explain, given the parties, judges a name otherwise than the other checks do: in a
// collaborator's view, its own name not by its grant (the broker's way round was to rewrite the
// view as full rules), another's or the owner's as anything but not allowed; on the full rules,
// a collaborator's name by the owner's keys.
test("explain with parties: as rulesFor judges the name", () => {
  const doc = {
    version: 3,
    limits: { seat_hour: 9 },
    grants: [
      { user: ALICE, publish: { allow: ["seat.*", "t.a.>"] }, subscribe: { allow: ["t.a.>"] } },
    ],
  };
  const view = { ...rules(doc), view: "collaborator" as const };
  const mine: Parties = {
    collaborators: [{ user: ALICE, prefix: "a-" }],
    ownerOf: (n) => (n.startsWith("a-") ? ALICE : n.startsWith("b-") ? BOB : null),
  };
  const own = explain(view, "team", "a-dev", mine);
  assert.match(
    own,
    new RegExp(`a name of the collaborator ${ALICE}: judged by their grants entry`),
  );
  assert.match(own, /may publish to: seat\.\*, t\.a\.>/);
  assert.match(own, /may subscribe to patterns contained in: t\.a\.>/);
  assert.match(own, /limits: .*seat_hour 9/);
  for (const other of ["b-dev", "orch"]) {
    const text = explain(view, "team", other, mine);
    assert.match(text, /not covered by this collaborator's view of the rules: nothing is allowed/);
    assert.doesNotMatch(text, /may publish to/);
  }
  // On the full rules (the owner's device), a collaborator's name by their grant too.
  const full = explain(
    rules({ ...doc, seats: [{ match: ["orch"], publish: { allow: ["t.>"] } }] }),
    "team",
    "a-dev",
    PARTIES,
  );
  assert.match(full, /may publish to: seat\.\*, t\.a\.>/);
  assert.doesNotMatch(full, /matched seats\[\] entries/);
});

// Fails if system is taken as a seat or source name written out anywhere in the rules, the
// problem does not say it is reserved, or a prefix or pattern that could match system is
// refused (it only matches no real seat).
test("the reserved name system (4.3): refused written out; a prefix that would match it is fine", () => {
  for (const doc of [
    { version: 1, names: ["system"] },
    { version: 1, sources: { system: { publish: ["t.a.b.>"] } } },
    { version: 1, seats: [{ match: ["system"] }] },
    { version: 1, subscriptions: [{ seat: "system", subject: "t.a" }] },
    { version: 1, star: { hub: "system" }, seats: [{ match: ["system"] }] },
    // source too, as a seat's name (0037: `From source <name>` names a source).
    { version: 1, names: ["source"] },
    { version: 1, seats: [{ match: ["source"] }] },
    { version: 1, subscriptions: [{ seat: "source", subject: "t.a" }] },
  ]) {
    const errors = rejected(doc);
    assert.ok(
      errors.some((p) => /reserved/.test(p.message)),
      `${JSON.stringify(doc)}: ${JSON.stringify(errors)}`,
    );
  }
  rules({ version: 1, names: [{ prefix: "s" }], seats: [{ match: [{ prefix: "sys" }] }] });
  // A source may be named source: only a seat's name is read as `From <seat>`.
  rules({ version: 1, sources: { source: { publish: ["t.a.b.>"] } } });
});

// Fails if what version 4 added (0042) is taken in a file of an earlier version, which a batolin of
// that time would refuse; is not taken in one of version 4; or does not do what it says.
test("version 4: people in publish lists, and their limit", () => {
  const doc = (version: number, more: object) => ({ version, ...more });
  const entry = { match: ["dev"] };
  for (const [path, more] of [
    ["/limits/person_seat_hour", { limits: { person_seat_hour: 5 } }],
    [
      "/seats/0/limits/person_seat_hour",
      { seats: [{ ...entry, limits: { person_seat_hour: 5 } }] },
    ],
    ["/seats/0/publish/allow/0", { seats: [{ ...entry, publish: { allow: ["person.*"] } }] }],
    ["/seats/0/publish/deny/0", { seats: [{ ...entry, publish: { deny: ["person.local"] } }] }],
  ] as const) {
    for (const version of [1, 2, 3]) {
      const [e, ...rest] = rejected(doc(version, more));
      assert.deepEqual([e?.path, rest], [path, []], `${version} ${path}`);
      assert.match(e?.message ?? "", /needs version 4/);
    }
    rules(doc(4, more));
  }
  const grant = { user: BOB, publish: { allow: ["person.*"] }, limits: { person_seat_hour: 1 } };
  assert.equal(rejected(doc(3, { grants: [grant] })).length, 2);
  rules(doc(4, { grants: [grant] }));
  const r = rules(
    doc(4, {
      limits: { person_seat_hour: 20 },
      seats: [
        {
          match: ["dev"],
          publish: { allow: ["seat.*", "person.*"] },
          limits: { person_seat_hour: 5 },
        },
        { match: ["qa"], publish: { allow: ["seat.*"] }, limits: { person_seat_hour: 50 } },
        { match: ["ops"], publish: { deny: ["person.*"] } },
      ],
    }),
  );
  const answers = (name: string) => mayPublishByRules(r, { kind: "seat", name }, "person.local").ok;
  assert.deepEqual(["dev", "qa", "ops", "other"].map(answers), [true, false, false, true]);
  assert.equal(limitsFor(r, "dev").person_seat_hour, 5);
  assert.equal(limitsFor(r, "qa").person_seat_hour, 20, "an entry only tightens");
});
