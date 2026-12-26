// What `batolin doctor` may say, all of it made up, in both languages: a page whole, and each of
// its sentences with what it is filled with, kept in test/fixtures so that a change to either
// language is seen next to the other (decision 0054, 3). After a change that is meant:
//   node test/doctor-samples.ts --write    (in packages/local), and read what it changed.

import { readFileSync, writeFileSync } from "node:fs";
import type { Check } from "../src/checks.ts";
import { doctorPage } from "../src/cli/commands/doctor.ts";
import { inARow, type Language, ours } from "../src/cli/words/catalogue.ts";
import { doctorWords, en } from "../src/cli/words/doctor.ts";
import { VERSION } from "../src/version.ts";

type Key = keyof typeof en;
/** What a text is given: a value, several in a row, or another text by its key. */
type Given = Record<string, string | number | string[] | { key: Key; with?: Given }>;

const HOME = "/Users/alice";
/** What a name in braces is filled with, where nothing else is said below. */
const USUAL: Given = {
  ...{ seat: "dev", line: "team", host: "claude-code", other: "dsh", pid: "4242", uid: "501" },
  ...{ dir: `${HOME}/proj`, file: `${HOME}/.claude/settings.json`, home: `${HOME}/.dsh` },
  ...{ path: `${HOME}/.batolin/bin/batolin`, account: `${HOME}/.claude-work`, profile: "work" },
  ...{ time: "2026-12-26T01:00:00.000Z", was: "0.3.0", version: "0.4.0", code: "1", n: 3 },
  ...{ name: "laptop", hub: "https://192.0.2.7:7443", why: "permission denied", id: "3f2a" },
  ...{ command: "batolin account add --host codex", variable: "CLAUDE_CONFIG_DIR", seconds: "42" },
  ...{ env: `CLAUDE_CONFIG_DIR=${HOME}/.claude-work`, open: "205", max: "256", batches: "8" },
  ...{ restarts: "5", minutes: "10", address: "192.0.2.7", interface: "en0", step: "turn" },
  ...{ paths: `${HOME}/proj/bin`, rules: "command(batolin)", what: "it runs version 0.3.0" },
  ...{ state: "running", origin: "https://192.0.2.7:7443", adapter: "claude-code 2.1.0" },
  ...{
    text: "…",
    names: "dev",
    events: "SessionStart",
    accounts: `${HOME}/.claude`,
    list: "a1b2…",
  },
  ...{ day: "this computer has used all 20 wake-ups of the last 24 hours on line team" },
  where: { key: "where" },
  seats: ["api", "qa-1"],
  upstream: { key: "the_hub" },
  fix: { key: "run_start" },
  how: "",
  holders: "",
  others: { key: "none_taken_in" },
  which: { key: "plugin_profile", with: { host: "dsh" } },
  holder: { key: "another_device" },
  when: { key: "never_connected" },
  who: { key: "operator_who" },
  past: { key: "operator_then" },
  kind: { key: "kind_seat" },
  after: { key: "no_thread_yet", with: { when: { key: "next_connection" } } },
  waiting: { key: "proposals_wait" },
  errors: { key: "n_errors", with: { n: 0 } },
  warnings: { key: "n_warnings", with: { n: 1 } },
};

const NODE: Given = { command: "node poll.js" };
const REJOIN = "batolin device join --lan 192.0.2.7";
/** The holders of connections, as the warning ends with them. */
const held = (who: Given[string]): Given[string] => ({
  key: "holders",
  with: { list: { key: "holds", with: { who, open: "24" } } },
});

/** The sentences with another beginning, middle or end than the usual, by the text they are of. */
const MORE: Partial<Record<Key, Given[]>> = {
  hub_is: [{ state: { key: "state_at", with: { state: "connected" } } }],
  cloud_is: [{ state: { key: "not_joined" } }, { state: { key: "cloud_unknown" } }],
  builtin_down: ["builtin_gone", "builtin_not_on_path", "builtin_exited"].map((key) => ({
    why: { key: key as Key },
  })),
  unlisted: [{}, { env: { key: "default_env" } }],
  resident_also: [
    { names: { key: "session_variable", with: { name: "TERM" } } },
    { how: { key: "resident_best_effort" } },
  ],
  lookup_failed: [{}, { why: { key: "ps_failed" } }],
  plugin_refused: [{}, { which: { key: "plugin_home", with: { host: "dsh" } } }],
  not_taken_in: [{ others: { key: "those_taken_in" } }, { account: { key: "default_account" } }],
  other_name: [{ fix: { key: "variable_out" } }, { fix: { key: "variable_set" } }],
  hook_missing: [
    {},
    { fix: { key: "hook_link" } },
    { fix: { key: "hook_unreadable", with: { why: "Unexpected end of JSON input" } } },
  ],
  entry_gone: [{ what: "Node.js" }, { what: { key: "entry_file" } }],
  entry_temporary: [{ what: "Node.js" }],
  agy_rules: [{ rules: ["command(batolin)", "unsandboxed(batolin)"] }],
  batches_full: [{ fix: { key: "stop_and_start" } }, { fix: { key: "open_again" } }],
  failed_deliveries: [{ n: 1 }, {}],
  name_mismatch: [{ name: "team:api" }, { name: "team:api", upstream: { key: "the_cloud" } }],
  cannot_start_yet: [
    {
      why: { key: "untrusted_default" },
      fix: { key: "trust_command", with: { command: `cd '${HOME}/proj' && claude` } },
    },
    { why: { key: "untrusted_account" }, fix: { key: "trust_look" } },
  ],
  untrusted_failed: [
    { why: { key: "host_untrusted" }, fix: { key: "trust_host" } },
    {
      why: { key: "host_untrusted", with: { dir: { key: "its_directory" } } },
      fix: { key: "trust_host" },
    },
  ],
  mode_in_argv: [{ seat: "team:dev" }],
  connections: [
    {},
    {
      ...{ who: { key: "sessions_who" }, past: { key: "sessions_then" } },
      holders: held({ key: "a_session" }),
    },
    {
      ...{ who: { key: "sessions_who" }, past: { key: "sessions_then" } },
      holders: held({
        key: "a_session",
        with: { host: { key: "a_host" }, id: { key: "id_unknown" } },
      }),
    },
    { who: { key: "adapters_who" }, past: { key: "adapters_then" } },
    { who: { key: "waiting_who" }, past: { key: "waiting_then" } },
  ],
  reserved: [{ why: { key: "too_many" } }],
  refused: [{ why: "too many connections: yours outside sessions (at most 256)" }],
  holders: [
    { list: { key: "holds", with: { who: { key: "a_process" } } } },
    { list: { key: "holds", with: { who: { key: "a_process_named", with: NODE } } } },
  ],
  key_unusable: [{}, { why: { key: "unknown" } }],
  name_not_registered: [
    { code: "offline" },
    { kind: { key: "kind_source" }, name: "gh", code: "not_allowed", after: { key: "unbound" } },
    {
      kind: { key: "kind_source" },
      ...{ name: "gh", code: "offline" },
      after: { key: "no_sending_yet", with: { when: { key: "at_time" } } },
    },
  ],
  revoked: [{ command: REJOIN }],
  reregister: [{ command: REJOIN }],
  declared_elsewhere: [{}, { holder: { key: "your_device", with: { name: '"mini"' } } }],
  hub_offline: [
    { which: { key: "hub_at" } },
    { which: { key: "hub_at" }, when: { key: "last_connected" } },
  ],
  hub_offline_long: [{ which: { key: "hub_nowhere" } }],
  proposals_expire: [{ waiting: { key: "proposals_wait", with: { n: 1 } } }, {}],
  hub_address_lost: [{}, { interface: { key: "its_interface" } }],
  probe_failed: [
    { step: "version", why: { key: "probe_no_version" } },
    { step: "version", why: { key: "probe_interrupted" } },
  ],
  probe_failed_on: [
    { why: { key: "probe_out_of_time" } },
    { step: "record", why: { key: "probe_not_recorded" } },
  ],
  warning: [{ text: { key: "probe_not_cleaned" } }],
};

/**
 * Texts around what another file says that has no Chinese yet: doctor gives them in English whole,
 * marked so, till then.
 */
const ENGLISH_YET = new Set<Key>([
  ...(["day_used", "day_near", "where_is", "where_does"] as const),
  ...(["hub_left_running", "hub_left_enabled", "hub_says"] as const),
]);

/** Reasons the samples give, as the system, a host or the local process has them: in English. */
export const REASONS = [
  "permission denied",
  "Unexpected end of JSON input",
  "too many connections: yours outside sessions (at most 256)",
];

/** Every text of the catalogue, by its key: on a line of its own, or within those it is part of. */
function sentences(language: Language): string[] {
  const sayIn = (l: Language) =>
    doctorWords(l) as (key: Key, given: Record<string, unknown>) => string;
  const say = sayIn(language);
  const within = new Set<Key>();
  const names = (key: Key) =>
    [...JSON.stringify(en[key]).matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string);
  const drawn = (key: Key, given: Given, l = language): string => {
    const filled = names(key).map((name) => {
      const value = given[name] ?? USUAL[name];
      if (value === undefined) throw new Error(`${key}: nothing for {${name}}`);
      if (Array.isArray(value)) return [name, inARow(value, l)];
      if (typeof value !== "object") return [name, value];
      within.add(value.key);
      return [name, ours(drawn(value.key, value.with ?? {}, l))];
    });
    return sayIn(l)(key, Object.fromEntries(filled));
  };
  const whole = (key: Key, given: Given) =>
    language === "zh" && ENGLISH_YET.has(key)
      ? say("in_english", { text: drawn(key, given, "en") })
      : drawn(key, given);
  const all = (Object.keys(en) as Key[]).map((key) => ({
    key,
    lines: (MORE[key] ?? [{}]).map((given) => whole(key, given)),
  }));
  return all.flatMap(({ key, lines }) => (within.has(key) ? [] : [`# ${key}`, ...lines]));
}

/** A page as a person with one computer may see it. */
function page(language: Language): string {
  const say = doctorWords(language);
  const [seat, line] = ["dev", "default"];
  const found = (level: Check["level"], code: string, message: string): Check => ({
    ...{ level, code, message },
  });
  return doctorPage(language, {
    local: {
      ...{ data_dir: `${HOME}/.batolin`, pid: 4242, version: "0.4.0" },
      started_at: "2026-12-26T01:00:00.000Z",
      adapters: [
        {
          ...{ host: "claude-code", version: "2.1.0", builtin: true },
          online_since: "2026-12-26T01:00:01.000Z",
        },
      ],
      builtin_adapters: [
        { host: "claude-code", state: "running", pid: 4250 },
        { host: "codex", state: "unavailable", pid: null },
      ],
    },
    device: { kind: "absent" },
    cloud: { state: "none", origin: null },
    rules: { ok: true, problems: [] },
    checks: [
      found("error", "connections", say("reserved", { why: say("too_many", { max: "256" }) })),
      found(
        "warning",
        "host_untrusted",
        say("cannot_start_yet", {
          where: say("where", { seat, line }),
          why: say("untrusted_default", { dir: `${HOME}/proj` }),
          fix: say("trust_command", { command: `cd '${HOME}/proj' && claude` }),
        }),
      ),
      found(
        "info",
        "hook_older",
        say("hook_older", {
          events: inARow(["SessionStart", "Stop"], language),
          file: `${HOME}/.claude/settings.json`,
        }),
      ),
    ],
    notes: [say("resident_unread", { host: "claude-code", pid: "4300" })],
  }).replaceAll(VERSION, "0.4.0");
}

export const drawnIn = (language: Language): string =>
  `# The page\n${page(language)}\n\n${sentences(language).join("\n")}\n`;

const sampleFile = (language: Language) =>
  new URL(`./fixtures/doctor.${language}.txt`, import.meta.url);
export const kept = (language: Language) => readFileSync(sampleFile(language), "utf8");

if (process.argv[1] === import.meta.filename && process.argv[2] === "--write") {
  for (const language of ["en", "zh"] as const)
    writeFileSync(sampleFile(language), drawnIn(language));
}
