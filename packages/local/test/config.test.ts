// The local configuration (specification 4.15): validation, every format constraint, the
// host-dependent checks, and the instance environment as an allowlist.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Problem } from "@fluxvita/batolin-protocol/rules.ts";
import {
  BASE_VARIABLES,
  CONFIG_DEFAULTS,
  type Config,
  checkAgainstAdapter,
  defaultConfig,
  hostEnvOf,
  hostsWithoutAdapter,
  instanceEnv,
  type Start,
  validateConfig,
  WILDCARD_LIMITS,
  WILDCARDS_PER_LINE,
  wildcardMatches,
} from "../src/protocol/config.ts";

/** The example of 4.15, verbatim. */
const EXAMPLE = `{
  "version": 1,
  "seats": [
    {
      "line": "default",
      "name": "dev",
      "kind": "claude-code",
      "run": "on_message",
      "restart": "transient",
      "start": {
        "argv": ["claude"],
        "cwd": "/home/alice/projects/app",
        "permission_mode": "auto",
        "prompt": "You are the dev seat. Wait for tasks from orch.",
        "env": {"CLAUDE_CONFIG_DIR": "/home/alice/.claude-work"},
        "env_pass": ["HTTPS_PROXY", "SSH_AUTH_SOCK"],
        "requires": ["/home/alice/projects/app/.git"]
      }
    }
  ],
  "adapters": {
    "claude-code": {"builtin": true, "env": {}}
  },
  "launcher": {"max_instances": 8, "starts_per_hour": 30, "recheck_seconds": 60, "launch_timeout_seconds": 60},
  "retention": {"dedup_days": 14, "log_days": 14, "history_messages": 200, "history_days": 14},
  "delivery": {"truncate_bytes": 4096}
}`;

function config(doc: unknown): Config {
  const v = validateConfig(typeof doc === "string" ? doc : JSON.stringify(doc));
  assert.ok(v.config, JSON.stringify(v.problems));
  return v.config;
}

function rejected(doc: unknown): Problem[] {
  const v = validateConfig(typeof doc === "string" ? doc : JSON.stringify(doc));
  assert.equal(v.config, null, `adopted: ${JSON.stringify(doc)}`);
  return v.problems.filter((p) => p.severity === "error");
}

const SEAT = {
  name: "dev",
  kind: "claude-code",
  run: "always",
  start: { argv: ["claude"], cwd: "/srv/app" },
};
const withSeat = (over: Record<string, unknown> = {}, start: Record<string, unknown> = {}) => ({
  version: 1,
  seats: [{ ...SEAT, ...over, start: { ...SEAT.start, ...start } }],
});

test("the example of 4.15 is adopted, with the model it describes", () => {
  const c = config(EXAMPLE);
  assert.deepEqual(JSON.parse(JSON.stringify(c.seats)), [
    {
      line: "default",
      name: "dev",
      kind: "claude-code",
      run: "on_message",
      restart: "transient",
      start: {
        argv: ["claude"],
        cwd: "/home/alice/projects/app",
        permission_mode: "auto",
        prompt: "You are the dev seat. Wait for tasks from orch.",
        env: { CLAUDE_CONFIG_DIR: "/home/alice/.claude-work" },
        env_pass: ["HTTPS_PROXY", "SSH_AUTH_SOCK"],
        requires: ["/home/alice/projects/app/.git"],
        options: {},
      },
    },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify([...c.adapters])), [
    ["claude-code", { builtin: true, env: {}, envGiven: true, scan: [] }],
  ]);
});

test("defaults: line, restart, builtin, and the settings not written", () => {
  const c = config({
    version: 1,
    seats: [{ name: "a", kind: "claude-code", run: "manual" }],
    adapters: { x: {} },
  });
  assert.equal(c.seats[0]?.line, "default");
  assert.equal(c.seats[0]?.restart, "transient");
  assert.equal(c.seats[0]?.start, null, "start may be left out when run is manual");
  assert.deepEqual(JSON.parse(JSON.stringify(c.adapters.get("x"))), {
    builtin: true,
    env: {},
    scan: [],
  });
  assert.deepEqual(c.launcher, CONFIG_DEFAULTS.launcher);
  assert.deepEqual(c.retention, CONFIG_DEFAULTS.retention);
  assert.deepEqual(c.delivery, CONFIG_DEFAULTS.delivery);
  assert.equal(config({ version: 1, launcher: { max_instances: 0 } }).launcher.max_instances, 0);
});

test("rejected: syntax, duplicate keys, unknown and missing keys, types, enumerations, ranges", () => {
  const cases: [unknown, string][] = [
    ['{"version": 1,}', ""],
    ['{"version": 1, "version": 1}', "/version"],
    [{}, ""],
    [{ version: 2 }, "/version"],
    [{ version: 1, sets: [] }, "/sets"],
    [{ version: 1, seats: [{ kind: "k", run: "always" }] }, "/seats/0"],
    [{ version: 1, seats: [{ name: "a", run: "always", start: SEAT.start }] }, "/seats/0"],
    [withSeat({ run: "sometimes" }), "/seats/0/run"],
    [withSeat({ restart: "always" }), "/seats/0/restart"],
    [{ version: 1, seats: [{ name: "a", kind: "k", run: "always" }] }, "/seats/0"], // start required
    [withSeat({}, { argv: "claude" }), "/seats/0/start/argv"],
    [withSeat({}, { args: [] }), "/seats/0/start/args"],
    [withSeat({}, { prompt: 3 }), "/seats/0/start/prompt"],
    [{ version: 1, adapters: { k: { builtin: "yes" } } }, "/adapters/k/builtin"],
    [{ version: 1, adapters: { k: { extra: 1 } } }, "/adapters/k/extra"],
    [{ version: 1, launcher: { recheck_seconds: 0 } }, "/launcher/recheck_seconds"],
    [{ version: 1, launcher: { max_instances: -1 } }, "/launcher/max_instances"],
    [{ version: 1, retention: { log_days: 1.5 } }, "/retention/log_days"],
    [{ version: 1, delivery: { truncate_bytes: 0 } }, "/delivery/truncate_bytes"],
    [{ version: 1, delivery: { other: 1 } }, "/delivery/other"],
    [{ version: 1, templates: [] }, "/templates"],
  ];
  for (const [doc, path] of cases) {
    const e = rejected(doc);
    assert.ok(
      e.some((p) => p.path === path),
      `${JSON.stringify(doc)}: ${JSON.stringify(e)}`,
    );
  }
});

test("rejected: the format constraints (names, non-empty, absolute paths, variable names, NUL, duplicates)", () => {
  const cases: [unknown, string][] = [
    [withSeat({ name: "Dev" }), "/seats/0/name"],
    [withSeat({ line: "a b" }), "/seats/0/line"],
    [withSeat({ kind: "" }), "/seats/0/kind"],
    [{ version: 1, adapters: { "Claude Code": {} } }, "/adapters/Claude Code"],
    [withSeat({}, { argv: [] }), "/seats/0/start/argv"],
    [withSeat({}, { argv: [""] }), "/seats/0/start/argv/0"],
    [withSeat({}, { argv: ["claude", "a\u0000b"] }), "/seats/0/start/argv/1"],
    [withSeat({}, { cwd: "relative/dir" }), "/seats/0/start/cwd"],
    [withSeat({}, { cwd: "" }), "/seats/0/start/cwd"],
    [withSeat({}, { cwd: "/a\u0000b" }), "/seats/0/start/cwd"],
    [withSeat({}, { prompt: "a\u0000" }), "/seats/0/start/prompt"],
    [withSeat({}, { env: { "1X": "v" } }), "/seats/0/start/env/1X"],
    [withSeat({}, { env: { "A-B": "v" } }), "/seats/0/start/env/A-B"],
    [withSeat({}, { env: { A: "v\u0000" } }), "/seats/0/start/env/A"],
    [withSeat({}, { env: { A: 1 } }), "/seats/0/start/env/A"],
    [withSeat({}, { env_pass: ["A B"] }), "/seats/0/start/env_pass/0"],
    [withSeat({}, { env_pass: ["A", "A"] }), "/seats/0/start/env_pass/1"],
    [withSeat({}, { requires: ["rel"] }), "/seats/0/start/requires/0"],
    [{ version: 1, adapters: { k: { env: { "bad name": "x" } } } }, "/adapters/k/env/bad name"],
    // BATOLIN_ variables are batolin's, and env and env_pass cannot both name a variable.
    [withSeat({}, { env: { BATOLIN_SEAT: "x" } }), "/seats/0/start/env/BATOLIN_SEAT"],
    [withSeat({}, { env_pass: ["BATOLIN_CREDENTIAL"] }), "/seats/0/start/env_pass/0"],
    [
      withSeat({}, { env: { HTTPS_PROXY: "x" }, env_pass: ["HTTPS_PROXY"] }),
      "/seats/0/start/env_pass/0",
    ],
  ];
  for (const [doc, path] of cases) {
    const e = rejected(doc);
    assert.ok(
      e.some((p) => p.path === path),
      `${JSON.stringify(doc)}: ${JSON.stringify(e)}`,
    );
  }
  // A (line, name) declared twice; the same name on another line is fine.
  const twice = { version: 1, seats: [SEAT, { ...SEAT, kind: "other" }] };
  assert.ok(rejected(twice).some((p) => p.path === "/seats/1/name"));
  config({ version: 1, seats: [SEAT, { ...SEAT, line: "ops" }] });
  // An argument may be an empty string; a prompt may be empty; env values may be empty.
  config(withSeat({}, { argv: ["claude", ""], prompt: "", env: { A: "" } }));
});

test("notices: restart with run manual", () => {
  const v = validateConfig(
    JSON.stringify({
      version: 1,
      seats: [{ name: "a", kind: "k", run: "manual", restart: "permanent" }],
    }),
  );
  assert.ok(v.config);
  assert.deepEqual(
    v.problems.map((p) => [p.severity, p.path]),
    [["warning", "/seats/0/restart"]],
  );
});

test("rejected: variables that belong to a host session, in env or env_pass (4.11)", () => {
  for (const k of [
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDECODE",
    "AI_AGENT",
  ]) {
    assert.ok(
      rejected(withSeat({}, { env: { [k]: "x" } })).some(
        (p) => p.path === `/seats/0/start/env/${k}`,
      ),
      k,
    );
    assert.ok(
      rejected(withSeat({}, { env_pass: [k] })).some((p) => p.path === "/seats/0/start/env_pass/0"),
      k,
    );
  }
});

test("env keys such as __proto__ and constructor are plain variable names", () => {
  const c = config(
    '{"version": 1, "seats": [{"name": "dev", "kind": "claude-code", "run": "always", "start": {"argv": ["claude"], "cwd": "/srv", "env": {"__proto__": "a", "constructor": "b"}, "env_pass": ["toString"]}}]}',
  );
  const env = c.seats[0]?.start?.env ?? {};
  assert.equal(Object.getPrototypeOf(env), null);
  assert.deepEqual(Object.entries(env), [
    ["__proto__", "a"],
    ["constructor", "b"],
  ]);
});

// Fails if start.options takes a value that is not a string, one with NUL, or an empty name; or
// if a name the adapter does not declare (4.14 start_options) is not an error of that host.
test("start.options: names to strings, checked against the adapter's start_options (4.15)", () => {
  const ok = config(
    withSeat({}, { options: { provider: "deepseek", model: "m-1", approvals: "" } }),
  );
  assert.deepEqual(
    { ...ok.seats[0]?.start?.options },
    {
      provider: "deepseek",
      model: "m-1",
      approvals: "",
    },
  );
  assert.deepEqual({ ...config(withSeat({}, {})).seats[0]?.start?.options }, {});
  for (const bad of [{ model: 1 }, { model: "a\u0000b" }, { "": "x" }, ["model"]]) {
    const problems = rejected(withSeat({}, { options: bad }));
    assert.ok(
      problems.some((x) => x.path.startsWith("/seats/0/start/options")),
      JSON.stringify(bad),
    );
  }
  const facts = (start_options: string[]) => ({
    account_env: [],
    session_env: [],
    session_only_env: [],
    permission_modes: null,
    start_options,
  });
  assert.deepEqual(
    checkAgainstAdapter(ok, "claude-code", facts(["provider", "model", "approvals"])),
    [],
  );
  assert.deepEqual(
    checkAgainstAdapter(ok, "claude-code", facts(["provider", "model"])).map((x) => x.path),
    ["/seats/0/start/options/approvals"],
  );
});

test("an empty permission mode is not a rejection: the adapter judges it", () => {
  const c = config(withSeat({}, { permission_mode: "" }));
  assert.equal(c.seats[0]?.start?.permission_mode, "");
  const facts = {
    account_env: [],
    session_env: [],
    session_only_env: [],
    permission_modes: ["auto"],
    start_options: [],
  };
  assert.deepEqual(
    checkAgainstAdapter(c, "claude-code", facts).map((p) => p.path),
    ["/seats/0/start/permission_mode"],
  );
});

test("host-dependent checks: account_env, permission modes, session_only_env; reported per host", () => {
  const c = config({
    version: 1,
    seats: [
      {
        ...SEAT,
        start: {
          ...SEAT.start,
          permission_mode: "yolo",
          env: { MY_HOST_MARKER: "x" },
          env_pass: ["MY_HOST_ID", "HTTPS_PROXY"],
        },
      },
      {
        name: "other",
        kind: "dsh",
        run: "always",
        start: { argv: ["dsh"], cwd: "/srv", permission_mode: "yolo" },
      },
    ],
    adapters: { "claude-code": { env: { CLAUDE_CONFIG_DIR: "/c", HOME: "/h" } } },
  });
  const facts = {
    account_env: ["CLAUDE_CONFIG_DIR"],
    session_env: ["MY_HOST_ID"],
    session_only_env: ["MY_HOST_MARKER"],
    permission_modes: ["auto", "manual"],
    start_options: [],
  };
  const p = checkAgainstAdapter(c, "claude-code", facts);
  assert.ok(p.every((x) => x.severity === "error"));
  assert.deepEqual(p.map((x) => x.path).sort(), [
    "/adapters/claude-code/env/HOME",
    "/seats/0/start/env/MY_HOST_MARKER",
    "/seats/0/start/env_pass/0",
    "/seats/0/start/permission_mode",
  ]);
  assert.deepEqual(
    checkAgainstAdapter(c, "dsh", {
      account_env: [],
      session_env: [],
      session_only_env: [],
      permission_modes: null,
      start_options: [],
    }),
    [],
  );
  assert.deepEqual(
    hostsWithoutAdapter(c, (h) => h === "claude-code"),
    ["dsh"],
  );
});

const START: Start = {
  argv: ["claude"],
  cwd: "/srv",
  permission_mode: null,
  prompt: null,
  env: { CLAUDE_CONFIG_DIR: "/c", PATH: "/opt/bin" },
  env_pass: ["HTTPS_PROXY", "MISSING"],
  requires: [],
  options: {},
};
const LOCAL = {
  HOME: "/home/alice",
  USER: "alice",
  PATH: "/usr/bin",
  LANG: "en_US.UTF-8",
  LC_ALL: "C",
  LC_TIME: "C",
  HTTPS_PROXY: "http://proxy",
  AWS_SECRET_ACCESS_KEY: "secret",
  CLAUDE_CODE_SESSION_ID: "the session that started the local process",
  BATOLIN_CREDENTIAL: "someone else's",
  SSH_AUTH_SOCK: "/tmp/agent",
  LD_PRELOAD: "/tmp/evil.so",
  lc_x: "lowercase is not LC_",
};
const INTEGRATION = {
  line: "default",
  seat: "dev",
  socket: "/home/alice/.batolin/batolin.sock",
  credential: "c-1",
};

test("the instance environment is an allowlist, in the order of 4.15", () => {
  const env = instanceEnv(START, LOCAL, INTEGRATION);
  assert.deepEqual(
    { ...env },
    {
      HOME: "/home/alice",
      USER: "alice",
      PATH: "/opt/bin", // env overrides the base variable
      LANG: "en_US.UTF-8",
      LC_ALL: "C",
      LC_TIME: "C",
      HTTPS_PROXY: "http://proxy", // env_pass: present in the local process
      CLAUDE_CONFIG_DIR: "/c",
      BATOLIN: "1",
      BATOLIN_LINE: "default",
      BATOLIN_SEAT: "dev",
      BATOLIN_SOCKET: "/home/alice/.batolin/batolin.sock",
      BATOLIN_CREDENTIAL: "c-1", // never the local process's own
    },
  );
  // An account variable with an empty value is one not written, wherever it comes from (4.11);
  // another variable's empty value is handed on.
  const blank = { ...START, env: { A: "", ACCOUNT: "" }, env_pass: ["PASSED"] };
  const local = { ...LOCAL, PASSED: "" };
  const made = instanceEnv(blank, local, INTEGRATION, [], ["ACCOUNT", "PASSED"]);
  assert.deepEqual([made["A"], "ACCOUNT" in made, "PASSED" in made], ["", false, false]);
  // Nothing else of the local process reaches the instance.
  for (const k of [
    "AWS_SECRET_ACCESS_KEY",
    "CLAUDE_CODE_SESSION_ID",
    "SSH_AUTH_SOCK",
    "MISSING",
    "LD_PRELOAD",
    "lc_x",
  ]) {
    assert.equal(k in env, false, k);
  }
  assert.deepEqual(BASE_VARIABLES, [
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "PATH",
    "LANG",
    "TERM",
    "TMPDIR",
  ]);
});

test("host_env keeps only the account variables, an empty value meaning the default", () => {
  assert.deepEqual(
    { ...hostEnvOf({ CLAUDE_CONFIG_DIR: "/c", HOME: "/h" }, ["CLAUDE_CONFIG_DIR"]) },
    {
      CLAUDE_CONFIG_DIR: "/c",
    },
  );
  assert.deepEqual({ ...hostEnvOf({ CLAUDE_CONFIG_DIR: "" }, ["CLAUDE_CONFIG_DIR"]) }, {});
  assert.deepEqual({ ...hostEnvOf({}, ["CLAUDE_CONFIG_DIR"]) }, {});
});

test("the instance environment: BATOLIN_* last, session variables never, inherited keys never", () => {
  // start.env is validated, but instanceEnv does not rely on it: batolin's variables come last,
  // and session-only variables are never taken.
  const start: Start = {
    ...START,
    env: { BATOLIN_CREDENTIAL: "forged", CLAUDE_CODE_CHILD_SESSION: "1" },
    env_pass: ["CLAUDE_CODE_SESSION_ID", "constructor", "toString"],
  };
  const env = instanceEnv(start, LOCAL, INTEGRATION);
  assert.equal(env["BATOLIN_CREDENTIAL"], "c-1");
  assert.equal("CLAUDE_CODE_CHILD_SESSION" in env, false);
  assert.equal("CLAUDE_CODE_SESSION_ID" in env, false);
  assert.equal(Object.hasOwn(env, "constructor"), false);
  assert.equal(Object.hasOwn(env, "toString"), false);
  assert.equal(Object.getPrototypeOf(env), null);
  assert.deepEqual(
    hostEnvOf({ constructor: undefined } as Record<string, string | undefined>, [
      "constructor",
      "toString",
    ]),
    Object.create(null),
  );
});

// Fails if a config.json of a version this implementation does not read is reported for its
// keys (a later version's) rather than as a version not supported (4.15: the version is read
// first; such a file is not adopted).
test("a later version: not supported, whatever keys it has", () => {
  const e = rejected({ version: 2, accounts: { work: {} }, seats: [SEAT] });
  assert.deepEqual(
    e.map((p) => p.path),
    ["/version"],
  );
  assert.match(e[0]?.message ?? "", /version 2 is not supported/);
});

// Fails if adapters.<host>.scan is not taken as a list of environments shaped like env (4.15),
// or a scan that is not a list, an entry that is not an environment, or a bad variable name in
// one is not refused at its place.
test("adapters.<host>.scan: a list of account environments", () => {
  const c = config({
    version: 1,
    adapters: {
      "claude-code": {
        env: { CLAUDE_CONFIG_DIR: "/home/alice/.claude" },
        scan: [{ CLAUDE_CONFIG_DIR: "/home/alice/.claude-work" }, {}],
      },
    },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(c.adapters.get("claude-code")?.scan)), [
    { CLAUDE_CONFIG_DIR: "/home/alice/.claude-work" },
    {},
  ]);
  for (const [scan, path] of [
    [{ CLAUDE_CONFIG_DIR: "/x" }, "/adapters/k/scan"],
    [["/x"], "/adapters/k/scan/0"],
    [[{}, { "bad name": "x" }], "/adapters/k/scan/1/bad name"],
    [[{ A: 1 }], "/adapters/k/scan/0/A"],
  ] as const) {
    assert.deepEqual(
      rejected({ version: 1, adapters: { k: { scan } } }).map((p) => p.path),
      [path],
      JSON.stringify(scan),
    );
  }
});

// Fails if a scan entry using a variable outside the adapter's account_env is not an error at
// its place, as for env (4.15's host-dependent checks), or a good one is.
test("host-dependent check: scan entries take only account variables", () => {
  const c = config({
    version: 1,
    adapters: {
      "claude-code": {
        scan: [{ CLAUDE_CONFIG_DIR: "/w" }, { CLAUDE_CONFIG_DIR: "/v", HOME: "/h" }],
      },
    },
  });
  const facts = {
    account_env: ["CLAUDE_CONFIG_DIR"],
    session_env: [],
    session_only_env: [],
    permission_modes: null,
    start_options: [],
  };
  assert.deepEqual(
    checkAgainstAdapter(c, "claude-code", facts).map((p) => p.path),
    ["/adapters/claude-code/scan/1/HOME"],
  );
});

// Fails if a seat may be declared by the reserved name system, or the problem does not say so.
test("the reserved name system (4.3): a declared seat named system is refused", () => {
  const errors = rejected({ version: 1, seats: [{ ...SEAT, name: "system" }] });
  assert.ok(
    errors.some((p) => /reserved/.test(p.message)),
    JSON.stringify(errors),
  );
});

// Fails if a seat named source (reserved by 0037) is used, is not an error pointing at its
// entry, or stops the rest of the file being used (a file valid before the upgrade would leave
// every declared seat down); or a wildcard prefix that could make source is not used as written.
test("the reserved name source (0037): only its entry is left out, as an error", () => {
  const v = validateConfig(
    JSON.stringify({
      version: 1,
      seats: [
        { ...SEAT, name: "source" },
        { ...SEAT, name: "dev" },
        { ...WILD, name: { prefix: "so" } },
        WILD,
      ],
    }),
  );
  assert.deepEqual(
    v.config?.seats.map((s) => s.name),
    ["dev"],
  );
  assert.deepEqual(
    v.config?.wildcards.map((w) => w.prefix),
    ["so", "dev"],
  );
  assert.deepEqual(
    v.problems.filter((p) => p.severity === "error").map((p) => p.path),
    ["/seats/0/name"],
  );
  assert.ok(v.problems.every((p) => /reserved/.test(p.message)));
});

// ---- wildcard seats (4.8, 4.15, decision 0031) ----

const WILD = {
  line: "team",
  name: { prefix: "dev" },
  kind: "claude-code",
  run: "on_message",
  start: { argv: ["claude"], cwd: "/srv/app", prompt: "You are {seat}." },
};
const withWild = (...seats: Record<string, unknown>[]) => ({ version: 1, seats });

test("a wildcard seat: adopted apart from the seats, with its limits", () => {
  const v = validateConfig(
    JSON.stringify(
      withWild(WILD, { ...WILD, name: { prefix: "qa" }, max_running: 32, max_names: 256 }, SEAT),
    ),
  );
  assert.ok(v.config, JSON.stringify(v.problems));
  assert.deepEqual(
    v.config.seats.map((s) => s.name),
    ["dev"],
    "only the plain seat among seats (a wildcard is no seat)",
  );
  assert.deepEqual(
    v.config.wildcards.map((w) => [w.line, w.prefix, w.max_running, w.max_names, w.index]),
    [
      ["team", "dev", WILDCARD_LIMITS.max_running.default, WILDCARD_LIMITS.max_names.default, 0],
      ["team", "qa", 32, 256, 1],
    ],
  );
  assert.equal(v.config.wildcards[0]?.start.prompt, "You are {seat}.", "{seat} kept as written");
  assert.deepEqual(
    [WILDCARD_LIMITS.max_running.default, WILDCARD_LIMITS.max_names.default],
    [2, 8],
  );
  // restart transient written: taken.
  assert.ok(validateConfig(JSON.stringify(withWild({ ...WILD, restart: "transient" }))).config);
});

test("a wildcard seat rejected: prefix, run, restart, start, limits, overlaps, reserved names", () => {
  const cases: [unknown, string][] = [
    [withWild({ ...WILD, name: { prefix: "d" } }), "/seats/0/name/prefix"],
    [withWild({ ...WILD, name: { prefix: "Dev" } }), "/seats/0/name/prefix"],
    [withWild({ ...WILD, name: { prefix: "dev", other: 1 } }), "/seats/0/name/other"],
    [withWild({ ...WILD, name: {} }), "/seats/0/name"],
    // system starts with "sy": a reserved name would match.
    [withWild({ ...WILD, name: { prefix: "sy" } }), "/seats/0/name/prefix"],
    [withWild({ ...WILD, run: "always" }), "/seats/0/run"],
    [withWild({ ...WILD, restart: "permanent" }), "/seats/0/restart"],
    [withWild({ ...WILD, start: undefined }), "/seats/0"],
    [withWild({ ...WILD, max_running: 0 }), "/seats/0/max_running"],
    [withWild({ ...WILD, max_running: 33 }), "/seats/0/max_running"],
    [withWild({ ...WILD, max_names: 257 }), "/seats/0/max_names"],
    [withWild({ ...WILD, max_names: 1.5 }), "/seats/0/max_names"],
    // A plain seat has no limits of these.
    [withSeat({ max_running: 2 }), "/seats/0/max_running"],
    // Two of a line overlapping (one prefix starts the other); on another line, taken (below).
    [withWild(WILD, { ...WILD, name: { prefix: "devx" } }), "/seats/1/name/prefix"],
    [withWild(WILD, { ...WILD, name: { prefix: "dev" } }), "/seats/1/name/prefix"],
  ];
  for (const [doc, path] of cases) {
    const e = rejected(doc);
    assert.ok(
      e.some((p) => p.path === path),
      `${JSON.stringify(doc)}: ${JSON.stringify(e)}`,
    );
  }
  assert.ok(
    validateConfig(
      JSON.stringify(withWild(WILD, { ...WILD, line: "ops", name: { prefix: "devx" } })),
    ).config,
    "overlapping on two lines: taken",
  );
});

test("a wildcard seat's names: its prefix and at least one character more", () => {
  const w = { prefix: "dev" };
  assert.equal(wildcardMatches(w, "dev002"), true);
  assert.equal(wildcardMatches(w, "dev"), false, "the prefix alone is not one");
  assert.equal(wildcardMatches(w, "de"), false);
  assert.equal(wildcardMatches(w, "qadev1"), false);
  // A reserved name is never one (0037): "so" makes solo and sort, not source.
  assert.equal(wildcardMatches({ prefix: "so" }, "solo"), true);
  assert.equal(wildcardMatches({ prefix: "so" }, "source"), false);
  assert.equal(wildcardMatches({ prefix: "sourc" }, "source"), false);
  assert.equal(wildcardMatches({ prefix: "source" }, "sources"), true);
});

test("at most 32 wildcard seats on a line (4.8: as many prefixes as a hub lets a device hold)", () => {
  const many = (n: number, line = "team") =>
    Array.from({ length: n }, (_, i) => ({
      ...WILD,
      line,
      name: { prefix: `w${String(i).padStart(2, "0")}x` },
    }));
  assert.ok(validateConfig(JSON.stringify(withWild(...many(32)))).config, "32: taken");
  const e = rejected(withWild(...many(33)));
  assert.ok(
    e.some((p) => p.path === "/seats/32/name"),
    JSON.stringify(e),
  );
  // Counted per line: 32 here and some on another line are taken.
  assert.ok(validateConfig(JSON.stringify(withWild(...many(32), ...many(2, "ops")))).config);
  assert.equal(WILDCARDS_PER_LINE, 32);
});

// Fails if adapters.<host>.enabled (4.15, a host with one login) is not taken as written, is
// added where it was not written (every host's settings would change shape), or a value that is
// not a boolean is not refused at its place.
test("adapters.<host>.enabled: a boolean, absent unless written", () => {
  const c = config({
    version: 1,
    adapters: { antigravity: { enabled: true }, "claude-code": {} },
  });
  assert.equal(c.adapters.get("antigravity")?.enabled, true);
  assert.equal(Object.hasOwn(c.adapters.get("claude-code") ?? {}, "enabled"), false);
  assert.equal(
    config({ version: 1, adapters: { antigravity: { enabled: false } } }).adapters.get(
      "antigravity",
    )?.enabled,
    false,
  );
  assert.deepEqual(
    rejected({ version: 1, adapters: { antigravity: { enabled: "yes" } } }).map((p) => p.path),
    ["/adapters/antigravity/enabled"],
  );
});

// Fails if adapters.<host>.claim is not read (named or launched, any host), is set when not
// written (named is the default), or another value is not refused at its place.
test("adapters.<host>.claim: named or launched, absent unless written", () => {
  const c = config({
    version: 1,
    adapters: {
      antigravity: { enabled: true, claim: "launched" },
      "claude-code": { claim: "named" },
    },
  });
  assert.equal(c.adapters.get("antigravity")?.claim, "launched");
  assert.equal(c.adapters.get("claude-code")?.claim, "named");
  const none = config({ version: 1, adapters: { "claude-code": {} } });
  assert.equal(Object.hasOwn(none.adapters.get("claude-code") ?? {}, "claim"), false);
  assert.deepEqual(
    rejected({ version: 1, adapters: { antigravity: { claim: "all" } } }).map((p) => p.path),
    ["/adapters/antigravity/claim"],
  );
});

// Fails if ui.primary (4.15) is not read as <line>:<seat> pairs, or one not of that form (or with
// a name that is not one) is taken instead of refused at its path.
test("ui.primary: <line>:<seat> pairs", () => {
  const v = validateConfig(
    JSON.stringify({ version: 1, ui: { primary: ["team:orch", "default:lead"] } }),
  );
  assert.deepEqual(v.config?.ui.primary, [
    { line: "team", seat: "orch" },
    { line: "default", seat: "lead" },
  ]);
  assert.deepEqual(defaultConfig().ui.primary, []);
  for (const bad of ["orch", "team:orch:x", "Team:orch", "team:", 7]) {
    const errors = rejected({ version: 1, ui: { primary: [bad] } });
    assert.ok(
      errors.some((p) => p.path === "/ui/primary/0"),
      `${JSON.stringify(bad)}: ${JSON.stringify(errors)}`,
    );
  }
  assert.ok(rejected({ version: 1, ui: { other: 1 } }).some((p) => p.path === "/ui/other"));
});

// Fails if the hours without work (4.15 `hours`) are not read as written, a day is taken twice or
// out of order, or a mistake in one is passed over: the whole file is refused, not work taken by
// surprise.
test("hours: spans, whom they hold back, and seats of their own", () => {
  const span = { days: ["sun", "mon", "mon"], from: "22:00", to: "08:00" };
  const seats = [{ line: "team", seat: "ci", closed: [{ ...span, days: ["sat"] }] }];
  const v = validateConfig(
    JSON.stringify({ version: 1, hours: { closed: [span], own_seats: true, seats } }),
  );
  assert.deepEqual(v.config?.hours, {
    closed: [{ days: ["mon", "sun"], from: "22:00", to: "08:00" }],
    own_seats: true,
    tell_others: false,
    seats,
  });
  assert.deepEqual(defaultConfig().hours, {
    ...{ closed: [], own_seats: false, tell_others: false, seats: [] },
  });
  const wrong: [object, string][] = [
    [{ closed: [{ ...span, from: "24:00" }] }, "/hours/closed/0/from"],
    [{ closed: [{ ...span, to: "8:00" }] }, "/hours/closed/0/to"],
    [{ closed: [{ ...span, to: "22:00" }] }, "/hours/closed/0"],
    [{ closed: [{ ...span, days: [] }] }, "/hours/closed/0/days"],
    [{ closed: [{ ...span, days: ["monday"] }] }, "/hours/closed/0/days"],
    [{ closed: [{ from: "22:00", to: "08:00" }] }, "/hours/closed/0"],
    [{ closed: {} }, "/hours/closed"],
    [{ closed: Array.from({ length: 33 }, () => span) }, "/hours/closed"],
    [{ own_seats: "yes" }, "/hours/own_seats"],
    [{ seats: [...seats, ...seats] }, "/hours/seats/1"],
    [{ seats: [{ ...seats[0], seat: "C I" }] }, "/hours/seats/0/seat"],
    [{ open: [] }, "/hours/open"],
  ];
  for (const [hours, path] of wrong) {
    const at = rejected({ version: 1, hours }).map((p) => p.path);
    assert.ok(at.includes(path), `${JSON.stringify(hours)}: ${at.join(", ")}`);
  }
});
