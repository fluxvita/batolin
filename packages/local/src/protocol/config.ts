// The local configuration, `<data directory>/config.json` (specification 4.15): strict
// validation into a model, the checks that need an adapter's declaration, and the two
// environments built from it: an instance's environment (an allowlist, 4.11) and its account
// environment (`host_env`, 4.14).
//
// Pure: no node:net, no node:fs. Reading the file is in src/local/config-store.ts.

import { type JsonValue, parseJson, pointerOf } from "@fluxvita/batolin-protocol/json-strict.ts";
import {
  DEFAULT_LINE,
  isName,
  isReservedName,
  isReservedSeatName,
  RESERVED_REASON,
} from "@fluxvita/batolin-protocol/names.ts";
import type { Problem } from "@fluxvita/batolin-protocol/rules.ts";
import { BASE_VARIABLES, SESSION_VARIABLES, VARIABLE_NAME } from "../env.ts";
import { DAYS, type Day, type Span } from "./hours.ts";

export type Run = "always" | "on_message" | "manual";
export type Restart = "permanent" | "transient" | "temporary";

export interface Start {
  argv: string[];
  cwd: string;
  permission_mode: string | null;
  prompt: string | null;
  env: Record<string, string>;
  env_pass: string[];
  requires: string[];
  /** 4.15 `start.options`: host-specific strings, keys checked against the adapter's. */
  options: Record<string, string>;
}

export interface DeclaredSeat {
  line: string;
  name: string;
  kind: string;
  run: Run;
  restart: Restart;
  /** Null only when `run` is `manual` and no `start` is written. */
  start: Start | null;
  /** A seat a wildcard seat made of a name (4.8): its prefix and max_running. */
  wildcard?: { prefix: string; max_running: number };
}

/**
 * A wildcard seat (4.8, decision 0031): a family of names starting with `prefix`, each started
 * on a message with this one `start` (its prompt's `{seat}` the name); run on_message, restart
 * transient.
 */
export interface WildcardSeat {
  line: string;
  prefix: string;
  kind: string;
  start: Start;
  /** Its seats' instances running at once (1–32, 2 by default). */
  max_running: number;
  /** Its names registered at once (1–256, 8 by default). */
  max_names: number;
  /** Its index in `seats`, for what is said of it. */
  index: number;
}

/** 4.15: a wildcard seat's limits and their bounds. */
export const WILDCARD_LIMITS = {
  max_running: { default: 2, max: 32 },
  max_names: { default: 8, max: 256 },
} as const;

/** The most wildcard seats on one line (4.8: as many prefixes as a device holds on a line). */
export const WILDCARDS_PER_LINE = 32;

/** The shortest wildcard prefix (4.15). */
export const WILDCARD_PREFIX_MIN = 2;

/** Whether `name` is one of the wildcard seat's: its prefix and at least one character more. */
export function wildcardMatches(w: Pick<WildcardSeat, "prefix">, name: string): boolean {
  // A reserved name is never one of its names (4.8, 0037): a prefix such as "so" still makes
  // solo and sort, never source.
  return name.length > w.prefix.length && name.startsWith(w.prefix) && !isReservedSeatName(name);
}

export interface AdapterSettings {
  builtin: boolean;
  /**
   * For a host with one login (4.14 `accounts: single`, 4.15): whether batolin looks for its
   * sessions at all. Absent (as written) means false; `env` and `scan` do not apply to such a
   * host.
   */
  enabled?: boolean;
  /**
   * What this host's adapter claims (4.15 `adapters`): `named`, the default (absent), also the
   * sessions a person opened by their name; `launched`, only the instances batolin started, and a
   * person's sessions are not seen at all (a test on a real host's data).
   */
  claim?: "named" | "launched";
  /** The default account environment for this host's commands (4.11). */
  env: Record<string, string>;
  /**
   * Whether `env` is written (even as {}). For dsh it says whether the default account (~/.dsh)
   * is taken in at all (4.11 "dsh"): unwritten, only the accounts of `scan` are.
   */
  envGiven?: boolean;
  /** Further account environments to list sessions in, each shaped like `env` (4.14 `scan`). */
  scan: Record<string, string>[];
}

export interface Config {
  seats: DeclaredSeat[];
  /** The wildcard seats (4.8): `seats` entries whose name is `{"prefix": …}`. */
  wildcards: WildcardSeat[];
  adapters: Map<string, AdapterSettings>;
  launcher: {
    max_instances: number;
    starts_per_hour: number;
    recheck_seconds: number;
    launch_timeout_seconds: number;
  };
  retention: {
    dedup_days: number;
    log_days: number;
    history_messages: number;
    history_days: number;
  };
  delivery: { truncate_bytes: number };
  /** batolin ui (4.13, 4.15 `ui`): the seats its board puts first, as written. */
  ui: { primary: { line: string; seat: string }[] };
  /** When this computer, or one of its seats, takes no work (4.13, decision 0061). */
  hours: Hours;
}

/** 4.15 `hours`: the spans without work, and whom they hold back. */
export interface Hours {
  /** The whole computer's. */
  closed: Span[];
  /** Holds back what comes from the owner's own seats and sources as well. */
  own_seats: boolean;
  /** Other users are told until when. */
  tell_others: boolean;
  /** Seats with spans of their own, besides the computer's. */
  seats: { line: string; seat: string; closed: Span[] }[];
}

/** The most spans in one list: more than anybody writes, and few enough to go through each time. */
export const MAX_SPANS = 32;

/** The initial values of the settings (4.8, 4.6, 4.12, 4.14; the example of 4.15). */
export const CONFIG_DEFAULTS = {
  launcher: {
    max_instances: 8,
    starts_per_hour: 30,
    recheck_seconds: 60,
    launch_timeout_seconds: 60,
  },
  retention: { dedup_days: 14, log_days: 14, history_messages: 200, history_days: 14 },
  delivery: { truncate_bytes: 4096 },
} as const;

/** None written: work is taken at any time. */
export function noHours(): Hours {
  return { closed: [], own_seats: false, tell_others: false, seats: [] };
}

/** The configuration when there is no file and none was ever adopted. */
export function defaultConfig(): Config {
  return {
    seats: [],
    wildcards: [],
    adapters: new Map(),
    launcher: { ...CONFIG_DEFAULTS.launcher },
    retention: { ...CONFIG_DEFAULTS.retention },
    delivery: { ...CONFIG_DEFAULTS.delivery },
    ui: { primary: [] },
    hours: noHours(),
  };
}

// ---- validation ----

const VAR = VARIABLE_NAME;
const RUN: readonly Run[] = ["always", "on_message", "manual"];
const RESTART: readonly Restart[] = ["permanent", "transient", "temporary"];

type Path = (string | number)[];

class Checker {
  readonly problems: Problem[] = [];
  /** Errors that leave out only their own entry (dropEntry): the rest is still used. */
  private readonly dropped = new Set<Problem>();
  private readonly file: string;
  constructor(file: string) {
    this.file = file;
  }

  error(path: Path, message: string): void {
    this.problems.push({ file: this.file, severity: "error", path: pointerOf(path), message });
  }

  warn(path: Path, message: string): void {
    this.problems.push({ file: this.file, severity: "warning", path: pointerOf(path), message });
  }

  /**
   * An error that leaves out only the entry it is in, the caller skipping that entry: the rest
   * of the file is still used. For a name a later version reserves, so a file valid before does
   * not stop every declared seat once upgraded (a `seats` entry named source, 0037).
   */
  dropEntry(path: Path, message: string): void {
    const p: Problem = { file: this.file, severity: "error", path: pointerOf(path), message };
    this.problems.push(p);
    this.dropped.add(p);
  }

  get failed(): boolean {
    return this.problems.some((p) => p.severity === "error" && !this.dropped.has(p));
  }

  /** Members minus `$comment…` (strings); unknown keys and missing required keys are errors. */
  object(
    value: JsonValue | undefined,
    path: Path,
    known: readonly string[] | null,
    required: readonly string[] = [],
  ): Record<string, JsonValue> | null {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      this.error(path, "must be an object");
      return null;
    }
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith("$comment")) {
        if (typeof v !== "string") this.error([...path, k], "a $comment must be a string");
        continue;
      }
      if (known !== null && !known.includes(k)) {
        this.error([...path, k], `unknown key ${JSON.stringify(k)}`);
        continue;
      }
      Object.defineProperty(out, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    for (const k of required) {
      if (!Object.hasOwn(out, k)) this.error(path, `missing the key ${JSON.stringify(k)}`);
    }
    return out;
  }

  array(value: JsonValue | undefined, path: Path): JsonValue[] | null {
    if (!Array.isArray(value)) {
      this.error(path, "must be an array");
      return null;
    }
    return value;
  }

  /** A string without NUL; non-empty unless `empty` is allowed. */
  text(value: JsonValue | undefined, path: Path, empty = false): string | null {
    if (typeof value !== "string") {
      this.error(path, "must be a string");
      return null;
    }
    if (value.includes("\u0000")) {
      this.error(path, "must not contain NUL");
      return null;
    }
    if (!empty && value === "") {
      this.error(path, "must not be empty");
      return null;
    }
    return value;
  }

  name(value: JsonValue | undefined, path: Path): string | null {
    if (typeof value !== "string" || !isName(value)) {
      this.error(path, "must be a name: [a-z0-9_-]+, at most 64 bytes");
      return null;
    }
    return value;
  }

  absolute(value: JsonValue | undefined, path: Path): string | null {
    const s = this.text(value, path);
    if (s === null) return null;
    if (!s.startsWith("/")) {
      this.error(path, "must be an absolute path");
      return null;
    }
    return s;
  }

  variable(value: string, path: Path): boolean {
    if (!VAR.test(value)) {
      this.error(path, "a variable name is [A-Za-z_][A-Za-z0-9_]*");
      return false;
    }
    return true;
  }

  count(value: JsonValue | undefined, path: Path, positive: boolean): number | null {
    const min = positive ? 1 : 0;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
      this.error(path, positive ? "must be a positive integer" : "must be a non-negative integer");
      return null;
    }
    return value;
  }

  bool(value: JsonValue | undefined, path: Path): boolean | null {
    if (typeof value !== "boolean") {
      this.error(path, "must be true or false");
      return null;
    }
    return value;
  }

  /** An environment object: variable names to strings without NUL. */
  env(value: JsonValue | undefined, path: Path): Record<string, string> {
    const o = this.object(value, path, null);
    // Null prototype: a key such as __proto__ or constructor is a plain variable name here.
    const out: Record<string, string> = Object.create(null);
    for (const [k, v] of Object.entries(o ?? {})) {
      if (!this.variable(k, [...path, k])) continue;
      const s = this.text(v, [...path, k], true);
      if (s !== null) out[k] = s;
    }
    return out;
  }
}

const TOP_KEYS = [
  "version",
  "seats",
  "adapters",
  "launcher",
  "retention",
  "delivery",
  "ui",
  "hours",
  "templates",
];
const START_KEYS = [
  "argv",
  "cwd",
  "permission_mode",
  "prompt",
  "env",
  "env_pass",
  "requires",
  "options",
];

function start(c: Checker, value: JsonValue | undefined, path: Path): Start | null {
  const o = c.object(value, path, START_KEYS, ["argv", "cwd"]);
  if (o === null) return null;
  const out: Start = {
    argv: [],
    cwd: "",
    permission_mode: null,
    prompt: null,
    env: Object.create(null) as Record<string, string>,
    env_pass: [],
    requires: [],
    options: Object.create(null) as Record<string, string>,
  };
  if (o["options"] !== undefined) {
    // 4.15: names to strings, without NUL; which names the adapter takes is checked against its
    // hello (checkAgainstAdapter).
    const opts = c.object(o["options"], [...path, "options"], null, []);
    for (const [k, v] of Object.entries(opts ?? {})) {
      const where = [...path, "options", k];
      if (k === "" || k.includes("\u0000")) {
        c.error(where, "an option's name must be a non-empty string without NUL");
        continue;
      }
      const s = c.text(v, where, true);
      if (s !== null) out.options[k] = s;
    }
  }
  if (o["argv"] !== undefined) {
    const argv = c.array(o["argv"], [...path, "argv"]);
    if (argv !== null && argv.length === 0) c.error([...path, "argv"], "must not be empty");
    for (const [i, a] of (argv ?? []).entries()) {
      // The command must be named; its arguments may be empty strings.
      const s = c.text(a, [...path, "argv", i], i > 0);
      if (s !== null) out.argv.push(s);
    }
  }
  if (o["cwd"] !== undefined) out.cwd = c.absolute(o["cwd"], [...path, "cwd"]) ?? "";
  if (o["permission_mode"] !== undefined) {
    // An empty or unknown mode is the adapter's to judge (checkAgainstAdapter), not a rejection.
    out.permission_mode = c.text(o["permission_mode"], [...path, "permission_mode"], true);
  }
  if (o["prompt"] !== undefined) out.prompt = c.text(o["prompt"], [...path, "prompt"], true);
  if (o["env"] !== undefined) out.env = c.env(o["env"], [...path, "env"]);
  if (o["env_pass"] !== undefined) {
    const list = c.array(o["env_pass"], [...path, "env_pass"]) ?? [];
    for (const [i, v] of list.entries()) {
      const where = [...path, "env_pass", i];
      if (typeof v !== "string") {
        c.error(where, "must be a variable name");
        continue;
      }
      if (!c.variable(v, where)) continue;
      if (out.env_pass.includes(v)) {
        c.error(where, `${v} is listed twice`);
        continue;
      }
      out.env_pass.push(v);
    }
  }
  for (const k of Object.keys(out.env)) {
    if (k.startsWith("BATOLIN_"))
      c.error([...path, "env", k], "BATOLIN_ variables are set by batolin");
  }
  // Variables that belong to one host session never reach an instance (4.11): a child-session
  // marker would hide it from the host's session list, a session id would forge the hint.
  for (const k of Object.keys(out.env)) {
    if (SESSION_VARIABLES.includes(k))
      c.error([...path, "env", k], `${k} belongs to a host session and cannot be set`);
  }
  for (const [i, k] of out.env_pass.entries()) {
    if (SESSION_VARIABLES.includes(k)) {
      c.error([...path, "env_pass", i], `${k} belongs to a host session and cannot be passed`);
    }
  }
  for (const [i, k] of out.env_pass.entries()) {
    if (k.startsWith("BATOLIN_"))
      c.error([...path, "env_pass", i], "BATOLIN_ variables are set by batolin");
    if (Object.hasOwn(out.env, k)) c.error([...path, "env_pass", i], `${k} is also in env`);
  }
  if (o["requires"] !== undefined) {
    const list = c.array(o["requires"], [...path, "requires"]) ?? [];
    for (const [i, v] of list.entries()) {
      const p = c.absolute(v, [...path, "requires", i]);
      if (p !== null) out.requires.push(p);
    }
  }
  return out;
}

export interface ValidatedConfig {
  config: Config | null;
  problems: Problem[];
}

/**
 * Validates the text of `config.json` (4.15). `config` is null when any problem is an error.
 * The checks that need an adapter's declaration are not done here (checkAgainstAdapter).
 */
export function validateConfig(text: string, file = "config.json"): ValidatedConfig {
  const parsed = parseJson(text);
  if (!parsed.ok) {
    const e = parsed.error;
    const problem: Problem =
      e.kind === "syntax"
        ? { file, severity: "error", path: "", line: e.line, column: e.column, message: e.message }
        : { file, severity: "error", path: e.pointer, message: e.message };
    return { config: null, problems: [problem] };
  }
  const c = new Checker(file);
  // 4.15: the version first. A file of a version this implementation does not read is reported
  // as such, not for keys a later version added; it is not adopted.
  const v = parsed.value;
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    const version = (v as Record<string, unknown>)["version"];
    if (version !== undefined && version !== 1) {
      c.error(
        ["version"],
        `version ${JSON.stringify(version)} is not supported (this implementation reads version 1)`,
      );
      return { config: null, problems: c.problems };
    }
  }
  const top = c.object(parsed.value, [], TOP_KEYS, ["version"]);
  if (top === null) return { config: null, problems: c.problems };
  if (top["templates"] !== undefined) {
    c.error(["templates"], "templates are not supported by this version");
  }
  const config = defaultConfig();

  if (top["seats"] !== undefined) {
    const items = c.array(top["seats"], ["seats"]) ?? [];
    const seen = new Set<string>();
    for (const [i, item] of items.entries()) {
      const path = ["seats", i];
      const o = c.object(
        item,
        path,
        ["line", "name", "kind", "run", "restart", "start", "max_running", "max_names"],
        ["name", "kind", "run"],
      );
      if (o === null) continue;
      const line = o["line"] === undefined ? DEFAULT_LINE : c.name(o["line"], [...path, "line"]);
      // {"prefix": …}: a wildcard seat (4.8), checked on its own.
      const rawName = o["name"];
      if (rawName !== null && typeof rawName === "object" && !Array.isArray(rawName)) {
        const w = wildcard(c, o, path, line, i);
        if (w !== null) config.wildcards.push(w);
        continue;
      }
      for (const k of ["max_running", "max_names"]) {
        if (o[k] !== undefined)
          c.error([...path, k], 'only a wildcard seat ({"prefix": …}) has it');
      }
      // source and person (reserved by 0037, 0042): this entry is not used, the others are.
      if (o["name"] === "source" || o["name"] === "person") {
        c.dropEntry(
          [...path, "name"],
          `must not be a reserved name, so not used: ${LATER_RESERVED[o["name"]]}`,
        );
        continue;
      }
      let name = o["name"] === undefined ? null : c.name(o["name"], [...path, "name"]);
      if (name !== null && isReservedName(name)) {
        c.error([...path, "name"], `must not be a reserved name: ${RESERVED_REASON}`);
        name = null;
      }
      const kind = o["kind"] === undefined ? null : c.name(o["kind"], [...path, "kind"]);
      let run: Run | null = null;
      if (o["run"] !== undefined) {
        if (typeof o["run"] === "string" && (RUN as readonly string[]).includes(o["run"]))
          run = o["run"] as Run;
        else c.error([...path, "run"], `must be one of ${RUN.join(", ")}`);
      }
      let restart: Restart = "transient";
      if (o["restart"] !== undefined) {
        if (
          typeof o["restart"] === "string" &&
          (RESTART as readonly string[]).includes(o["restart"])
        ) {
          restart = o["restart"] as Restart;
          if (run === "manual") c.warn([...path, "restart"], "has no effect when run is manual");
        } else {
          c.error([...path, "restart"], `must be one of ${RESTART.join(", ")}`);
        }
      }
      let s: Start | null = null;
      if (o["start"] !== undefined) s = start(c, o["start"], [...path, "start"]);
      else if (run !== null && run !== "manual")
        c.error(path, 'missing the key "start" (required unless run is manual)');
      if (line === null || name === null || kind === null || run === null) continue;
      const key = `${line}\u0000${name}`;
      if (seen.has(key)) {
        c.error([...path, "name"], `the seat ${name} on line ${line} is declared twice`);
        continue;
      }
      seen.add(key);
      config.seats.push({ line, name, kind, run, restart, start: s });
    }
  }

  // More wildcard seats on a line than its hub lets a device hold prefixes (4.8, 5.10): refused,
  // the first past the bound said.
  const perLine = new Map<string, number>();
  for (const w of config.wildcards) {
    const n = (perLine.get(w.line) ?? 0) + 1;
    perLine.set(w.line, n);
    if (n === WILDCARDS_PER_LINE + 1) {
      c.error(
        ["seats", w.index, "name"],
        `line ${w.line} has more than ${WILDCARDS_PER_LINE} wildcard seats`,
      );
    }
  }
  // Two wildcard seats of a line whose prefixes overlap (one is the other's prefix): refused.
  for (const [n, w] of config.wildcards.entries()) {
    for (const v of config.wildcards.slice(0, n)) {
      if (v.line !== w.line) continue;
      if (w.prefix.startsWith(v.prefix) || v.prefix.startsWith(w.prefix)) {
        c.error(
          ["seats", w.index, "name", "prefix"],
          `overlaps the wildcard seat ${v.prefix} on line ${w.line} (one prefix starts the other)`,
        );
      }
    }
  }

  if (top["adapters"] !== undefined) {
    const adapters = c.object(top["adapters"], ["adapters"], null);
    for (const [host, spec] of Object.entries(adapters ?? {})) {
      const path = ["adapters", host];
      if (!isName(host)) {
        c.error(path, "a host must be a name: [a-z0-9_-]+, at most 64 bytes");
        continue;
      }
      const o = c.object(spec, path, ["builtin", "enabled", "env", "scan", "claim"]);
      if (o === null) continue;
      const settings: AdapterSettings = { builtin: true, env: {}, scan: [] };
      if (o["builtin"] !== undefined)
        settings.builtin = c.bool(o["builtin"], [...path, "builtin"]) ?? true;
      if (o["enabled"] !== undefined) {
        const enabled = c.bool(o["enabled"], [...path, "enabled"]);
        if (enabled !== null) settings.enabled = enabled;
      }
      if (o["env"] !== undefined) {
        settings.env = c.env(o["env"], [...path, "env"]);
        settings.envGiven = true;
      }
      if (o["claim"] !== undefined) {
        const claim = o["claim"];
        if (claim === "named" || claim === "launched") settings.claim = claim;
        else c.error([...path, "claim"], 'must be "named" or "launched"');
      }
      if (o["scan"] !== undefined) {
        const list = c.array(o["scan"], [...path, "scan"]) ?? [];
        settings.scan = list.map((e, i) => c.env(e, [...path, "scan", i]));
      }
      config.adapters.set(host, settings);
    }
  }

  const section = <K extends "launcher" | "retention" | "delivery">(
    key: K,
    positive: Record<keyof Config[K] & string, boolean>,
  ) => {
    if (top[key] === undefined) return;
    const o = c.object(top[key], [key], Object.keys(positive));
    for (const [k, isPositive] of Object.entries(positive) as [
      keyof Config[K] & string,
      boolean,
    ][]) {
      if (o?.[k] === undefined) continue;
      const n = c.count(o[k], [key, k], isPositive);
      if (n !== null) (config[key] as Record<string, number>)[k] = n;
    }
  };
  // Limits and counts may be 0 ("not once"); days, seconds and bytes are positive (4.15).
  section("launcher", {
    max_instances: false,
    starts_per_hour: false,
    recheck_seconds: true,
    launch_timeout_seconds: true,
  });
  section("retention", {
    dedup_days: true,
    log_days: true,
    history_messages: false,
    history_days: true,
  });
  section("delivery", { truncate_bytes: true });

  // 4.15 `ui`: `primary`, the seats batolin ui's board puts first, `<line>:<seat>` each. Only how
  // this device's page is laid out; no right comes with it.
  if (top["ui"] !== undefined) {
    const o = c.object(top["ui"], ["ui"], ["primary"]);
    if (o?.["primary"] !== undefined) {
      const list = c.array(o["primary"], ["ui", "primary"]) ?? [];
      for (const [i, item] of list.entries()) {
        const at = ["ui", "primary", i];
        const parts = typeof item === "string" ? item.split(":") : [];
        if (parts.length !== 2 || !isName(parts[0]) || !isName(parts[1])) {
          c.error(at, "must be <line>:<seat>, each a name: [a-z0-9_-]+, at most 64 bytes");
          continue;
        }
        config.ui.primary.push({ line: parts[0] as string, seat: parts[1] as string });
      }
    }
  }

  if (top["hours"] !== undefined) {
    const o = c.object(top["hours"], ["hours"], ["closed", "own_seats", "tell_others", "seats"]);
    if (o?.["closed"] !== undefined) {
      config.hours.closed = spans(c, o["closed"], ["hours", "closed"]);
    }
    for (const key of ["own_seats", "tell_others"] as const) {
      if (o?.[key] !== undefined) config.hours[key] = c.bool(o[key], ["hours", key]) ?? false;
    }
    if (o?.["seats"] !== undefined) {
      const list = c.array(o["seats"], ["hours", "seats"]) ?? [];
      for (const [i, item] of list.entries()) {
        const at = ["hours", "seats", i];
        const keys = ["line", "seat", "closed"];
        const e = c.object(item, at, keys, keys);
        if (e === null) continue;
        const { line, seat } = e;
        if (!isName(line)) c.error([...at, "line"], NOT_A_NAME);
        if (!isName(seat)) c.error([...at, "seat"], NOT_A_NAME);
        const closed = spans(c, e["closed"], [...at, "closed"]);
        if (!isName(line) || !isName(seat)) continue;
        if (config.hours.seats.some((s) => s.line === line && s.seat === seat)) {
          c.error(at, `${line}:${seat} is written twice`);
          continue;
        }
        config.hours.seats.push({ line, seat, closed });
      }
    }
  }

  return { config: c.failed ? null : config, problems: c.problems };
}

const NOT_A_NAME = "must be a name: [a-z0-9_-]+, at most 64 bytes";
const HHMM = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

/** One list of spans (4.15 `hours`). */
function spans(c: Checker, value: JsonValue | undefined, path: Path): Span[] {
  const list = c.array(value, path) ?? [];
  if (list.length > MAX_SPANS) c.error(path, `at most ${MAX_SPANS} spans`);
  const out: Span[] = [];
  for (const [i, item] of list.slice(0, MAX_SPANS).entries()) {
    const at = [...path, i];
    const o = c.object(item, at, ["days", "from", "to"], ["days", "from", "to"]);
    if (o === null) continue;
    const { from, to } = o;
    const days = c.array(o["days"], [...at, "days"]) ?? [];
    const known = days.filter((d): d is Day => (DAYS as readonly unknown[]).includes(d));
    if (known.length === 0 || known.length !== days.length) {
      c.error([...at, "days"], `must be some of ${DAYS.join(", ")}`);
    }
    const timed = (v: JsonValue | undefined, key: string): v is string => {
      if (typeof v === "string" && HHMM.test(v)) return true;
      c.error([...at, key], "must be a time of day, HH:MM, from 00:00 to 23:59");
      return false;
    };
    const both = [timed(from, "from"), timed(to, "to")].every(Boolean);
    if (both && from === to) c.error(at, "from and to must not be the same time");
    // As written once each, in the order of the week.
    const week = DAYS.filter((d) => known.includes(d));
    if (both) out.push({ days: week, from: from as string, to: to as string });
  }
  return out;
}

// ---- the checks that need an adapter's declaration ----

/** What these checks need from an adapter's `hello` declaration (4.14). */
export interface AdapterFacts {
  account_env: readonly string[];
  session_env: readonly string[];
  /** Every variable that belongs to one session (4.11); session_env is a subset. */
  session_only_env: readonly string[];
  /** The permission modes the host knows; null when the adapter does not declare them. */
  permission_modes: readonly string[] | null;
  /** The names the host takes in `start.options` (4.14 `start_options`; none when absent). */
  start_options: readonly string[];
}

/**
 * The host-dependent checks of 4.15 for `host`, once its adapter has declared itself in hello:
 * `adapters.<host>.env` uses only `account_env` variables; each seat's `permission_mode` is one
 * the adapter declares; `env` and `env_pass` do not touch `session_env` or `session_only_env`
 * (the session hint would be forged, the variable dropped from the instance). The problems are
 * errors that make this host's declarations and settings not used (its seats fail), while the
 * file stays adopted and the names stay declared.
 */
export function checkAgainstAdapter(
  config: Config,
  host: string,
  facts: AdapterFacts,
  file = "config.json",
): Problem[] {
  const sessionOnly = new Set([...facts.session_env, ...facts.session_only_env]);
  const problems: Problem[] = [];
  const err = (path: Path, message: string) =>
    problems.push({ file, severity: "error", path: pointerOf(path), message });
  const settings = config.adapters.get(host);
  const accountOnly = (env: Record<string, string>, path: Path) => {
    for (const k of Object.keys(env)) {
      if (!facts.account_env.includes(k)) {
        err(
          [...path, k],
          `the ${host} adapter takes only its account variables here (${facts.account_env.join(", ") || "none"})`,
        );
      }
    }
  };
  accountOnly(settings?.env ?? {}, ["adapters", host, "env"]);
  // 4.15 adapters.<host>.scan: each entry shaped like env, with the same host-dependent check.
  for (const [i, env] of (settings?.scan ?? []).entries()) {
    accountOnly(env, ["adapters", host, "scan", i]);
  }
  for (const [i, seat] of config.seats.entries()) {
    if (seat.kind !== host || seat.start === null) continue;
    const s = seat.start;
    if (
      s.permission_mode !== null &&
      facts.permission_modes !== null &&
      !facts.permission_modes.includes(s.permission_mode)
    ) {
      err(
        ["seats", i, "start", "permission_mode"],
        `the ${host} adapter does not know the permission mode ${s.permission_mode}`,
      );
    }
    for (const k of Object.keys(s.options)) {
      if (!facts.start_options.includes(k)) {
        err(
          ["seats", i, "start", "options", k],
          `the ${host} adapter does not take the option ${k}`,
        );
      }
    }
    for (const k of Object.keys(s.env)) {
      if (sessionOnly.has(k))
        err(["seats", i, "start", "env", k], `${k} belongs to a host session and cannot be set`);
    }
    for (const [j, k] of s.env_pass.entries()) {
      if (sessionOnly.has(k))
        err(
          ["seats", i, "start", "env_pass", j],
          `${k} belongs to a host session and cannot be passed`,
        );
    }
  }
  return problems;
}

/** The hosts no adapter has declared yet, for the seats that name them (reported by doctor). */
export function hostsWithoutAdapter(config: Config, known: (host: string) => boolean): string[] {
  return [...new Set(config.seats.map((s) => s.kind))].filter((h) => !known(h)).sort();
}

// ---- wildcard seats ----

/**
 * A wildcard seat's entry (4.15 `name` {"prefix": …}, 4.8): the prefix a name of at least 2
 * characters, matching no reserved name; run on_message, restart transient (or not written);
 * start required; max_running 1–32, max_names 1–256. Null when it is not one (said in `c`).
 */
function wildcard(
  c: Checker,
  o: Record<string, JsonValue>,
  path: Path,
  line: string | null,
  index: number,
): WildcardSeat | null {
  const n = c.object(o["name"], [...path, "name"], ["prefix"], ["prefix"]);
  let prefix = n === null ? null : c.name(n["prefix"], [...path, "name", "prefix"]);
  if (prefix !== null && prefix.length < WILDCARD_PREFIX_MIN) {
    c.error([...path, "name", "prefix"], `must be at least ${WILDCARD_PREFIX_MIN} characters`);
    prefix = null;
  }
  if (prefix !== null && RESERVED_FOR_WILDCARDS.some((r) => r.startsWith(prefix as string))) {
    prefix = reservedPrefix(c, path);
  }
  const kind = o["kind"] === undefined ? null : c.name(o["kind"], [...path, "kind"]);
  if (o["run"] !== "on_message") {
    c.error([...path, "run"], "a wildcard seat's run must be on_message");
  }
  if (o["restart"] !== undefined && o["restart"] !== "transient") {
    c.error([...path, "restart"], "a wildcard seat's restart must be transient (or not written)");
  }
  let s: Start | null = null;
  if (o["start"] !== undefined) s = start(c, o["start"], [...path, "start"]);
  else c.error(path, 'missing the key "start" (a wildcard seat is started on a message)');
  const limit = (key: "max_running" | "max_names"): number | null => {
    const v = o[key];
    if (v === undefined) return WILDCARD_LIMITS[key].default;
    const max = WILDCARD_LIMITS[key].max;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > max) {
      c.error([...path, key], `must be an integer from 1 to ${max}`);
      return null;
    }
    return v;
  };
  const maxRunning = limit("max_running");
  const maxNames = limit("max_names");
  if (
    line === null ||
    prefix === null ||
    kind === null ||
    s === null ||
    o["run"] !== "on_message" ||
    (o["restart"] !== undefined && o["restart"] !== "transient") ||
    maxRunning === null ||
    maxNames === null
  ) {
    return null;
  }
  return { line, prefix, kind, start: s, max_running: maxRunning, max_names: maxNames, index };
}

/**
 * The names a wildcard prefix may not match (4.8, 4.3): system, the whole file refused. A prefix
 * that could make source (reserved later, 0037) is used as written: wildcardMatches never makes
 * source, and doctor says so.
 */
const RESERVED_FOR_WILDCARDS: readonly string[] = ["system"];

/** Seat names reserved only after they could be taken (0037, 0042), and why. */
const LATER_RESERVED = {
  source: "source is reserved: `From source <name>` in a session's text names a source",
  person: "person is reserved: `From person <user>` in a session's text names a person",
};

function reservedPrefix(c: Checker, path: Path): null {
  c.error([...path, "name", "prefix"], `must not match a reserved name: ${RESERVED_REASON}`);
  return null;
}

// ---- environments ----

export { BASE_VARIABLES };

/** The integration convention's variables (4.14). */
export interface Integration {
  line: string;
  seat: string;
  socket: string;
  /** Absent for a per_batch instance's later batches: a credential is not issued again (4.14). */
  credential?: string;
}

/**
 * An instance's environment, as an allowlist (4.11, 4.15): the base variables (and `LC_*`) from
 * the local process, then `env_pass` from the local process (those it has), then `start.env`,
 * then the `BATOLIN_*` variables; later ones override earlier ones. Nothing else of the local
 * process's environment reaches the instance. Never a session-only variable (4.11): the built-in
 * list's, nor `sessionOnly` (what the adapters declared). A variable of `accountEnv` (the
 * adapter's account_env) with an empty value is one not written (4.11): left out.
 */
export function instanceEnv(
  start: Start,
  local: Readonly<Record<string, string | undefined>>,
  integration: Integration,
  sessionOnly: readonly string[] = [],
  accountEnv: readonly string[] = [],
): Record<string, string> {
  // Null prototype, and only own string values of the local environment: an inherited key such
  // as constructor never becomes a variable.
  const out: Record<string, string> = Object.create(null);
  const session = new Set<string>([...SESSION_VARIABLES, ...sessionOnly]);
  const take = (k: string) => {
    if (!Object.hasOwn(local, k)) return;
    const v = local[k];
    if (typeof v === "string") out[k] = v;
  };
  for (const k of BASE_VARIABLES) take(k);
  for (const k of Object.keys(local).sort()) if (k.startsWith("LC_")) take(k);
  // Session-only variables are never taken, even if a configuration slipped them in (4.11).
  for (const k of start.env_pass) if (!session.has(k)) take(k);
  for (const [k, v] of Object.entries(start.env)) if (!session.has(k)) out[k] = v;
  for (const k of accountEnv) if (out[k] === "") delete out[k];
  out["BATOLIN"] = "1";
  out["BATOLIN_LINE"] = integration.line;
  out["BATOLIN_SEAT"] = integration.seat;
  out["BATOLIN_SOCKET"] = integration.socket;
  if (integration.credential !== undefined) out["BATOLIN_CREDENTIAL"] = integration.credential;
  return out;
}

/**
 * An account environment (4.14 `host_env`): only the adapter's `account_env` variables of `env`,
 * an empty value meaning the default and so left out.
 */
export function hostEnvOf(
  env: Readonly<Record<string, string | undefined>>,
  accountEnv: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const k of accountEnv) {
    if (!Object.hasOwn(env, k)) continue;
    const v = env[k];
    if (typeof v === "string" && v !== "") out[k] = v;
  }
  return out;
}
