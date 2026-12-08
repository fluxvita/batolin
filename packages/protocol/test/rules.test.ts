// The rules file (specification 4.5, 4.15): validation into the model, every category of the
// closed rejection list, the notices, and the decisions made from the rules.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boundDevice,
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
  nameListed,
  type Problem,
  type Rules,
  route,
  type SeatDirectory,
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
    [{ version: 3 }, "/version"],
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
  assert.deepEqual(listsFor(r, "solo", "publish"), { allow: ["seat.*", "t.>"], deny: ["seat.*"] });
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
    reason: "foo.> matches no subject of the four forms of 4.3",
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
  const e = rejected({ version: 3, grants: { orch: "x" }, seats: [{ match: ["a"] }] });
  assert.deepEqual(
    e.map((p) => p.path),
    ["/version"],
  );
  assert.match(e[0]?.message ?? "", /version 3 is not supported .*reads versions 1 and 2/);
});
