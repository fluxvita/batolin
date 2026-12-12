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
  RESERVED_REASON,
} from "@fluxvita/batolin-protocol/names.ts";
import type { Problem } from "@fluxvita/batolin-protocol/rules.ts";
import { BASE_VARIABLES, SESSION_VARIABLES, VARIABLE_NAME } from "../env.ts";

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
}

export interface DeclaredSeat {
  line: string;
  name: string;
  kind: string;
  run: Run;
  restart: Restart;
  /** Null only when `run` is `manual` and no `start` is written. */
  start: Start | null;
}

export interface AdapterSettings {
  builtin: boolean;
  /** The default account environment for this host's commands (4.11). */
  env: Record<string, string>;
  /** Further account environments to list sessions in, each shaped like `env` (4.14 `scan`). */
  scan: Record<string, string>[];
}

export interface Config {
  seats: DeclaredSeat[];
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
}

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

/** The configuration when there is no file and none was ever adopted. */
export function defaultConfig(): Config {
  return {
    seats: [],
    adapters: new Map(),
    launcher: { ...CONFIG_DEFAULTS.launcher },
    retention: { ...CONFIG_DEFAULTS.retention },
    delivery: { ...CONFIG_DEFAULTS.delivery },
  };
}

// ---- validation ----

const VAR = VARIABLE_NAME;
const RUN: readonly Run[] = ["always", "on_message", "manual"];
const RESTART: readonly Restart[] = ["permanent", "transient", "temporary"];

type Path = (string | number)[];

class Checker {
  readonly problems: Problem[] = [];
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

  get failed(): boolean {
    return this.problems.some((p) => p.severity === "error");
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

const TOP_KEYS = ["version", "seats", "adapters", "launcher", "retention", "delivery", "templates"];
const START_KEYS = ["argv", "cwd", "permission_mode", "prompt", "env", "env_pass", "requires"];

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
  };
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
      c.error([...path, "env", k], "BATOLIN_ variables are set by batolin (4.14)");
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
      c.error([...path, "env_pass", i], "BATOLIN_ variables are set by batolin (4.14)");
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
    c.error(["templates"], "templates (4.9) are not supported by this version");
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
        ["line", "name", "kind", "run", "restart", "start"],
        ["name", "kind", "run"],
      );
      if (o === null) continue;
      const line = o["line"] === undefined ? DEFAULT_LINE : c.name(o["line"], [...path, "line"]);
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

  if (top["adapters"] !== undefined) {
    const adapters = c.object(top["adapters"], ["adapters"], null);
    for (const [host, spec] of Object.entries(adapters ?? {})) {
      const path = ["adapters", host];
      if (!isName(host)) {
        c.error(path, "a host must be a name: [a-z0-9_-]+, at most 64 bytes");
        continue;
      }
      const o = c.object(spec, path, ["builtin", "env", "scan"]);
      if (o === null) continue;
      const settings: AdapterSettings = { builtin: true, env: {}, scan: [] };
      if (o["builtin"] !== undefined)
        settings.builtin = c.bool(o["builtin"], [...path, "builtin"]) ?? true;
      if (o["env"] !== undefined) settings.env = c.env(o["env"], [...path, "env"]);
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

  return { config: c.failed ? null : config, problems: c.problems };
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

// ---- environments ----

export { BASE_VARIABLES };

/** The integration convention's variables (4.14). */
export interface Integration {
  line: string;
  seat: string;
  socket: string;
  credential: string;
}

/**
 * An instance's environment, as an allowlist (4.11, 4.15): the base variables (and `LC_*`) from
 * the local process, then `env_pass` from the local process (those it has), then `start.env`,
 * then the `BATOLIN_*` variables; later ones override earlier ones. Nothing else of the local
 * process's environment reaches the instance. Never a session-only variable (4.11): the built-in
 * list's, nor `sessionOnly` (what the adapters declared).
 */
export function instanceEnv(
  start: Start,
  local: Readonly<Record<string, string | undefined>>,
  integration: Integration,
  sessionOnly: readonly string[] = [],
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
  out["BATOLIN"] = "1";
  out["BATOLIN_LINE"] = integration.line;
  out["BATOLIN_SEAT"] = integration.seat;
  out["BATOLIN_SOCKET"] = integration.socket;
  out["BATOLIN_CREDENTIAL"] = integration.credential;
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
