// The hello frame (specification 4.14, "version and handshake"). Validates shape only: what
// the fields mean (identifying the caller, the adapter's declarations) is decided elsewhere.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { SUPPORTED_VERSIONS } from "@fluxvita/batolin-protocol/limits.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { sessionOnlyRefusal, VARIABLE_NAME } from "../env.ts";
import { hostNamed, isHostAlias } from "../host-aliases.ts";

/** The longest session_hint.host and session_id hello takes (4.14). */
export const SESSION_HINT_HOST_MAX = 64;
export const SESSION_ID_MAX = 256;

/** Delivery modes (4.6). */
export const DELIVERY_MODES = ["now", "turn", "passive", "hold"] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

/**
 * The modes a capability may list (4.14 `capabilities`): `hold` is not one, since it is never
 * handed over.
 */
export const CAPABILITY_MODES = ["now", "turn", "passive"] as const;
export type CapabilityMode = (typeof CAPABILITY_MODES)[number];

/**
 * What an instance can do (4.14): `push` and `take` hold only now, turn and passive, each at most
 * once (hold is not a capability).
 */
export interface Capabilities {
  push: CapabilityMode[];
  take: CapabilityMode[];
  confirms: boolean;
}

/**
 * An adapter's declaration in hello (4.14 `adapter`): every field is required, and a list may be
 * empty (this host really has none of that kind).
 */
export interface AdapterDeclaration {
  host: string;
  /**
   * `resident_args`: what marks, among the processes `exclude_args` leaves out, the host's
   * resident process that serves sessions and passes them its environment (4.11, decision 0008).
   */
  host_process: {
    exe: string[];
    exclude_args: string[];
    resident_args: string[];
    /**
     * 4.14 `exe_paths`, optional: the ends of paths its program is at (`claude/versions/*`), for one
     * whose name is not the host's. Matching either this or `exe` is enough.
     */
    exe_paths?: string[];
    /**
     * 4.14 `include_args`, optional: when non-empty, a process of `exe` counts as this host's only
     * if its arguments hold one of these (a host run by a general interpreter, dsh under `node`).
     * Kept absent when the declaration leaves it out.
     */
    include_args?: string[];
    /**
     * 4.14 `scripts`, optional: interpreter (one of `exe`) → scripts. It counts as this host's only
     * when the script it runs is one of them, by the end of its path; `include_args` is then
     * ignored (kept for an older local process, which knows only that).
     */
    scripts?: Record<string, string[]>;
    /**
     * 4.14 `multi_session_args`, optional, each in `exclude_args`: marks a process that is no one
     * session's own but runs sessions, so a command under it is a session's (4.2).
     */
    multi_session_args?: string[];
  };
  session_env: string[];
  session_only_env: string[];
  default_capabilities: Capabilities;
  permission_modes: string[];
  skip_permission_modes: string[];
  /**
   * 4.14 `asks`, optional, each in `permission_modes` and in one of the two at most: the modes in
   * which a session runs commands without asking a person, and those in which its host decides
   * whether to ask (5.11). Absent: not known of any. Kept absent when the declaration leaves it out.
   */
  asks?: { never: string[]; host_decides: string[] };
  /**
   * 4.14 `read_only_permission_modes`, optional, each in `permission_modes`: a seat batolin
   * started in one of them does not change batolin's configuration (4.13). Absent means none;
   * kept absent when the declaration leaves it out.
   */
  read_only_permission_modes?: string[];
  /**
   * 4.14 `seat_socket_modes`, optional, each in `permission_modes`: the modes whose sandbox keeps a
   * session from batolin's endpoint, and can let it reach one of its own.
   */
  seat_socket_modes?: string[];
  /**
   * 4.14 `seat_socket_for`, optional: why those modes have one. `sandbox`: the host's sandbox lets it
   * through, which was seen on macOS only. `tool`: the session has no other way than batolin's tool,
   * which no sandbox holds. Absent means `sandbox`; kept absent when left out.
   */
  seat_socket_for?: "sandbox" | "tool";
  /**
   * 4.14 `sandbox_write_modes`, optional, each in `permission_modes`: those that are a sandbox which
   * can write the working directory (4.8). Absent means none; kept absent when left out.
   */
  sandbox_write_modes?: string[];
  /**
   * 4.14 `guarded_write_modes`, optional, each in `permission_modes`: those without a sandbox whose
   * rules let a session change files in its working directory and nowhere else (4.8). Absent means
   * none; kept absent when left out.
   */
  guarded_write_modes?: string[];
  /**
   * 4.14 `default_permission_mode`, optional, one of `permission_modes`: the mode the host runs in
   * when a seat writes none. Kept absent when the declaration leaves it out.
   */
  default_permission_mode?: string;
  /**
   * 4.14 `session_permission_modes`, optional: the modes a session may declare a seat with (4.13
   * "声明一个席位"): each asks as much as the default, or more. Absent means none: a session then
   * leaves the mode out. Kept absent when the declaration leaves it out.
   */
  session_permission_modes?: string[];
  host_tags: string[];
  account_env: string[];
  /**
   * How to open a session the host's own way: an argv template with one placeholder,
   * `{session_id}` or `{host_id}`, exactly once (it may sit inside an element), filled in
   * literally, never through a shell; null when the host has no such way (4.14).
   */
  open_command: string[] | null;
  /**
   * How to enter a running session (4.14 `attach_command`, optional): an argv template with
   * `{host_id}` exactly once, filled in literally, never through a shell. Absent when the host
   * has no such way; kept absent when the declaration leaves it out.
   */
  attach_command?: string[] | null;
  /**
   * How the host keeps accounts (4.14 `accounts`): one per configuration directory, chosen by
   * `account_env` (`config_dir`, the default), or one login with no such choice (`single`).
   * Absent means `config_dir`; kept absent when the declaration leaves it out.
   */
  accounts?: "config_dir" | "single";
  /**
   * What an instance is to the host (4.14 `instances`): a session process that keeps running
   * (`resident`, the default), or a conversation run one batch per process (`per_batch`): it has
   * no process between batches, so it is known by its session id alone (4.7, 4.8). Absent means
   * `resident`; kept absent when the declaration leaves it out.
   */
  instances?: "resident" | "per_batch";
  /**
   * 4.14 `session_start_hint`: whether the hook can bring the hint into a session as it starts.
   * Absent means true; false (Antigravity) has the local process send each new instance a
   * claimed notice instead (4.6). Kept absent when the declaration leaves it out.
   */
  session_start_hint?: boolean;
  /**
   * 4.14 `transcript`: whether the adapter reads its sessions' records (`seat.transcript.follow`,
   * decision 0036). Absent means false; kept absent when the declaration leaves it out.
   */
  transcript?: boolean;
  /**
   * 4.14 `start_options`: the keys this host takes in a seat's `start.options` (4.15). Absent
   * means none; kept absent when the declaration leaves it out.
   */
  start_options?: string[];
  /**
   * 4.14 `default_account`: `explicit` when the host's default account counts only once a person
   * takes it in (adapters.<host>.env written). Absent means implicit; kept absent when left out.
   */
  default_account?: "implicit" | "explicit";
  /**
   * 4.14 `install_dirs`: where the host's own installer puts its executable (`~` for the home
   * directory), looked at by `batolin start`. Kept absent when the declaration leaves it out.
   */
  install_dirs?: string[];
  /**
   * 4.14 `open_by_status`: whether a session of this host with no process of its own is open is
   * told by its `status` (null: not open); absent, being listed is all there is (4.2 "开着").
   */
  open_by_status?: boolean;
  /**
   * 4.14 `lists_some_sessions`: its lists leave out some of the host's sessions, and it is asked
   * for one that joins or registers (`look_for`); false if absent.
   */
  lists_some_sessions?: boolean;
  /**
   * 4.14 `session_titles`: its lists leave out the titles of ordinary sessions, and it gives them
   * when a person lists the sessions; false if absent.
   */
  session_titles?: boolean;
}

/** Whether instances of the host this declaration is for are known by their session id alone. */
export function perBatch(declaration: AdapterDeclaration | undefined): boolean {
  return declaration?.instances === "per_batch";
}

export interface Hello {
  v: number;
  client: {
    kind: string;
    version?: string;
    /** It calls for an agent (4.2, decision 0056): never an operator, and nothing it inherits counts. */
    agent?: true;
    /** Whether it shows the person what the hub tells them (4.14); absent: an earlier client. */
    notices?: boolean;
  };
  pid?: number;
  session_hint?: { host: string; session_id: string };
  credential?: string;
  line?: string;
  adapter?: AdapterDeclaration;
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** An optional list of non-empty, distinct strings: undefined when the key is absent. */
function optionalStrings(
  object: Record<string, unknown>,
  key: string,
  field: string,
): string[] | undefined {
  if (!Object.hasOwn(object, key)) return undefined;
  const list = stringArray(object[key], field);
  if (new Set(list).size !== list.length) throw bad(`${field} lists a value twice`);
  return list;
}

/** The most `exe_paths`, and how long each may be: a guardrail. */
const EXE_PATHS_MAX = 8;
const EXE_PATH_BYTES = 256;

/**
 * adapter.host_process.exe_paths (4.14): each the last few steps of a path, two of them at least
 * named, `*` for any one.
 */
function exePathsOf(hp: Record<string, unknown>): string[] | undefined {
  const field = "adapter.host_process.exe_paths";
  const paths = optionalStrings(hp, "exe_paths", field);
  if (paths === undefined) return undefined;
  if (paths.length > EXE_PATHS_MAX) throw bad(`${field} has more than ${EXE_PATHS_MAX}`);
  const wrong = paths.find((path) => {
    const steps = path.split("/");
    return (
      Buffer.byteLength(path) > EXE_PATH_BYTES ||
      steps.some((s) => ["", ".", ".."].includes(s) || (s.includes("*") && s !== "*")) ||
      steps.filter((s) => s !== "*").length < 2
    );
  });
  if (wrong !== undefined) {
    throw bad(
      `${field} has ${echo(wrong)}: the last steps of a path, two of them named at least, * for any one`,
    );
  }
  return paths;
}

/** adapter.host_process.scripts (4.14): each key one of `exe`, each with its scripts. */
function scriptsOf(
  hp: Record<string, unknown>,
  exe: readonly string[],
): Record<string, string[]> | undefined {
  const field = "adapter.host_process.scripts";
  if (!Object.hasOwn(hp, "scripts")) return undefined;
  const value = hp["scripts"];
  if (!isObject(value)) throw bad(`${field} must be an object of script lists`);
  const names = Object.keys(value);
  const unknown = names.find((n) => !exe.includes(n));
  if (unknown !== undefined) {
    throw bad(`${field} has ${echo(unknown)}, which adapter.host_process.exe does not list`);
  }
  return Object.fromEntries(names.map((n) => [n, stringArray(value[n], `${field}.${n}`)]));
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every(nonEmptyString)) {
    throw bad(`${field} must be an array of non-empty strings`);
  }
  return value;
}

/** At most this many characters of a client's value are echoed in an error message. */
const ECHO_MAX = 64;

/**
 * A value the client sent, for an error message: as JSON (no raw newlines or control
 * characters), and cut to ECHO_MAX characters with an ellipsis.
 */
function echo(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > ECHO_MAX ? `${text.slice(0, ECHO_MAX)}…` : text;
}

/** A capability list: now, turn and passive only, each at most once (4.14). */
function modes(value: unknown, field: string): CapabilityMode[] {
  if (!Array.isArray(value)) throw bad(`${field} must be an array of delivery modes`);
  const seen = new Set<unknown>();
  for (const m of value) {
    if (!(CAPABILITY_MODES as readonly unknown[]).includes(m)) {
      throw bad(`${field} has ${echo(m)}, not one of ${CAPABILITY_MODES.join(", ")}`);
    }
    if (seen.has(m)) throw bad(`${field} lists ${echo(m)} twice`);
    seen.add(m);
  }
  return value as CapabilityMode[];
}

export function parseCapabilities(value: unknown, field: string): Capabilities {
  if (!isObject(value)) throw bad(`${field} must be an object`);
  if (typeof value["confirms"] !== "boolean") throw bad(`${field}.confirms must be a boolean`);
  return {
    push: modes(value["push"], `${field}.push`),
    take: modes(value["take"], `${field}.take`),
    confirms: value["confirms"],
  };
}

/** A part of the capabilities (4.14 seat.report): only the items present, each checked. */
export function parseCapabilityParts(value: unknown, field: string): Partial<Capabilities> {
  if (!isObject(value)) throw bad(`${field} must be an object`);
  const part: Partial<Capabilities> = {};
  if (value["push"] !== undefined) part.push = modes(value["push"], `${field}.push`);
  if (value["take"] !== undefined) part.take = modes(value["take"], `${field}.take`);
  if (value["confirms"] !== undefined) {
    if (typeof value["confirms"] !== "boolean") throw bad(`${field}.confirms must be a boolean`);
    part.confirms = value["confirms"];
  }
  if (Object.keys(part).length === 0) throw bad(`${field} names none of push, take, confirms`);
  return part;
}

/** The lists of an adapter's declaration (4.14): required, possibly empty. */
const DECLARATION_LISTS = [
  "session_env",
  "session_only_env",
  "permission_modes",
  "skip_permission_modes",
  "host_tags",
  "account_env",
] as const;

const PLACEHOLDERS = ["{session_id}", "{host_id}"] as const;

/**
 * adapter.open_command (4.14): required; null, or an argv template holding one placeholder,
 * {session_id} or {host_id}, exactly once in all its elements together.
 */
function openCommand(value: unknown, present: boolean): string[] | null {
  const field = "adapter.open_command";
  if (!present) throw bad(`${field} is required: an argv template, or null`);
  if (value === null) return null;
  if (!Array.isArray(value) || value.length === 0 || !value.every((a) => typeof a === "string")) {
    throw bad(`${field} must be null or a non-empty array of strings, not ${echo(value)}`);
  }
  if (value[0] === "") throw bad(`${field} must not start with an empty string: ${echo(value)}`);
  const count = value.reduce(
    (n: number, a: string) => n + PLACEHOLDERS.reduce((k, p) => k + a.split(p).length - 1, 0),
    0,
  );
  if (count !== 1) {
    throw bad(
      `${field} must hold one of ${PLACEHOLDERS.join(", ")} exactly once, not ${count}: ${echo(value)}`,
    );
  }
  return [...value];
}

/**
 * adapter.attach_command (4.14): optional; null, or an argv template holding `{host_id}` exactly
 * once in all its elements together, and no `{session_id}` (an instance has a host id to be
 * entered by, whoever started it). Undefined when absent.
 */
function attachCommand(value: unknown, present: boolean): string[] | null | undefined {
  const field = "adapter.attach_command";
  if (!present) return undefined;
  if (value === null) return null;
  if (!Array.isArray(value) || value.length === 0 || !value.every((a) => typeof a === "string")) {
    throw bad(`${field} must be null or a non-empty array of strings, not ${echo(value)}`);
  }
  if (value[0] === "") throw bad(`${field} must not start with an empty string: ${echo(value)}`);
  // Its first word is the program: never an option (batolin ui runs it, 4.13 "进入").
  if ((value[0] as string).startsWith("-")) {
    throw bad(`${field} must start with a program, not an option: ${echo(value)}`);
  }
  const count = (p: string) => value.reduce((n: number, a: string) => n + a.split(p).length - 1, 0);
  if (count("{host_id}") !== 1 || count("{session_id}") !== 0) {
    throw bad(`${field} must hold {host_id} exactly once and no {session_id}: ${echo(value)}`);
  }
  return [...value];
}

/** An optional declaration field with a fixed set of values; undefined when absent. */
function oneOf<T extends string>(
  value: unknown,
  field: string,
  values: readonly T[],
): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !(values as readonly string[]).includes(value)) {
    throw bad(`adapter.${field} must be one of ${values.join(", ")}, not ${echo(value)}`);
  }
  return value as T;
}

function asksIn(value: unknown, modes: readonly string[]): AdapterDeclaration["asks"] {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw bad("adapter.asks must be an object with never and host_decides");
  const asks = {
    never: stringArray(value["never"], "adapter.asks.never"),
    host_decides: stringArray(value["host_decides"], "adapter.asks.host_decides"),
  };
  for (const [part, list] of Object.entries(asks)) {
    const unknown = list.find((mode) => !modes.includes(mode));
    if (unknown !== undefined)
      throw bad(
        `adapter.asks.${part} has ${echo(unknown)}, which adapter.permission_modes does not list`,
      );
  }
  const both = asks.never.find((mode) => asks.host_decides.includes(mode));
  if (both !== undefined) throw bad(`adapter.asks has ${echo(both)} in never and in host_decides`);
  return asks;
}

/**
 * An adapter's declaration (4.14 `adapter`), strictly: every field required (`bad_request`
 * names the first one missing or malformed); `host` non-empty; `host_process` with `exe`,
 * `exclude_args` and `resident_args` (within `exclude_args`); `default_capabilities` with
 * `push`, `take` and `confirms`; the lists may be empty; `skip_permission_modes` within
 * `permission_modes` and `session_env` within `session_only_env`; variable names in
 * `account_env` and `session_env`, and in `session_only_env` none a base or batolin variable;
 * `open_command` null or a template with one placeholder (`{session_id}` or `{host_id}`)
 * exactly once; `accounts` and `instances` optional, each one of its values (absent: the
 * first, and left absent). Also reads a declaration back from the store.
 */
export function parseAdapter(value: unknown): AdapterDeclaration {
  if (!isObject(value)) throw bad("adapter must be an object when client.kind is adapter");
  const host = value["host"];
  if (!nonEmptyString(host)) throw bad("adapter.host must be a non-empty string");
  if (isHostAlias(host)) throw bad(`adapter.host: ${host} is a short name of ${hostNamed(host)}`);
  const hp = value["host_process"];
  if (!isObject(hp)) {
    throw bad("adapter.host_process must be an object with exe, exclude_args and resident_args");
  }
  const hostProcess = {
    exe: stringArray(hp["exe"], "adapter.host_process.exe"),
    exclude_args: stringArray(hp["exclude_args"], "adapter.host_process.exclude_args"),
    resident_args: stringArray(hp["resident_args"], "adapter.host_process.resident_args"),
  };
  const includeArgs = optionalStrings(hp, "include_args", "adapter.host_process.include_args");
  const scripts = scriptsOf(hp, hostProcess.exe);
  const exePaths = exePathsOf(hp);
  const multi = optionalStrings(
    hp,
    "multi_session_args",
    "adapter.host_process.multi_session_args",
  );
  const excluded = new Set(hostProcess.exclude_args);
  for (const [field, list] of [
    ["resident_args", hostProcess.resident_args],
    ["multi_session_args", multi ?? []],
  ] as const) {
    const notExcluded = list.find((a) => !excluded.has(a));
    if (notExcluded !== undefined) {
      throw bad(
        `adapter.host_process.${field} has ${echo(notExcluded)}, which adapter.host_process.exclude_args does not list`,
      );
    }
  }
  const lists = {} as Record<(typeof DECLARATION_LISTS)[number], string[]>;
  for (const field of DECLARATION_LISTS)
    lists[field] = stringArray(value[field], `adapter.${field}`);
  const within = (
    part: "session_env" | "skip_permission_modes",
    whole: "session_only_env" | "permission_modes",
  ) => {
    const all = new Set(lists[whole]);
    const missing = lists[part].find((name) => !all.has(name));
    if (missing !== undefined)
      throw bad(`adapter.${part} has ${echo(missing)}, which adapter.${whole} does not list`);
  };
  // Variable names (4.15); the session-only ones are cleared from the local process's own
  // environment at every start, so none of those may be a variable it needs (4.11).
  for (const field of ["account_env", "session_env"] as const) {
    const wrong = lists[field].find((name) => !VARIABLE_NAME.test(name));
    if (wrong !== undefined)
      throw bad(`adapter.${field} has ${echo(wrong)}: a variable name is [A-Za-z_][A-Za-z0-9_]*`);
  }
  for (const name of lists.session_only_env) {
    const refusal = sessionOnlyRefusal(name);
    if (refusal !== null) throw bad(`adapter.session_only_env has ${echo(name)}: ${refusal}`);
  }
  within("session_env", "session_only_env");
  within("skip_permission_modes", "permission_modes");
  const asks = asksIn(value["asks"], lists.permission_modes);
  const socketModes = optionalStrings(value, "seat_socket_modes", "adapter.seat_socket_modes");
  const notOne = socketModes?.find((mode) => !lists.permission_modes.includes(mode));
  if (notOne !== undefined) {
    throw bad(
      `adapter.seat_socket_modes has ${echo(notOne)}, which adapter.permission_modes does not list`,
    );
  }
  const socketFor = value["seat_socket_for"];
  if (socketFor !== undefined && socketFor !== "sandbox" && socketFor !== "tool") {
    throw bad('adapter.seat_socket_for is "sandbox" or "tool"');
  }
  const readOnly = optionalStrings(
    value,
    "read_only_permission_modes",
    "adapter.read_only_permission_modes",
  );
  const unknown = readOnly?.find((mode) => !lists.permission_modes.includes(mode));
  if (unknown !== undefined) {
    throw bad(
      `adapter.read_only_permission_modes has ${echo(unknown)}, which adapter.permission_modes does not list`,
    );
  }
  const sessionModes = optionalStrings(
    value,
    "session_permission_modes",
    "adapter.session_permission_modes",
  );
  for (const mode of sessionModes ?? []) {
    const wrong = !lists.permission_modes.includes(mode)
      ? "which adapter.permission_modes does not list"
      : lists.skip_permission_modes.includes(mode)
        ? "which adapter.skip_permission_modes lists: it skips the asking"
        : null;
    if (wrong !== null) throw bad(`adapter.session_permission_modes has ${echo(mode)}, ${wrong}`);
  }
  const accounts = oneOf(value["accounts"], "accounts", ["config_dir", "single"] as const);
  const instances = oneOf(value["instances"], "instances", ["resident", "per_batch"] as const);
  const defaultAccount = oneOf(value["default_account"], "default_account", [
    "implicit",
    "explicit",
  ] as const);
  const hint = value["session_start_hint"];
  if (hint !== undefined && typeof hint !== "boolean") {
    throw bad(`adapter.session_start_hint must be true or false, not ${echo(hint)}`);
  }
  const writeModes = optionalStrings(value, "sandbox_write_modes", "adapter.sandbox_write_modes");
  const strange = writeModes?.find((mode) => !lists.permission_modes.includes(mode));
  if (strange !== undefined) {
    throw bad(
      `adapter.sandbox_write_modes has ${echo(strange)}, which adapter.permission_modes does not list`,
    );
  }
  const guardedModes = optionalStrings(value, "guarded_write_modes", "adapter.guarded_write_modes");
  const other = guardedModes?.find((mode) => !lists.permission_modes.includes(mode));
  if (other !== undefined) {
    throw bad(
      `adapter.guarded_write_modes has ${echo(other)}, which adapter.permission_modes does not list`,
    );
  }
  const usual = value["default_permission_mode"];
  if (
    usual !== undefined &&
    (typeof usual !== "string" || !lists.permission_modes.includes(usual))
  ) {
    throw bad(
      `adapter.default_permission_mode must be one of adapter.permission_modes, not ${echo(usual)}`,
    );
  }
  const startOptions = optionalStrings(value, "start_options", "adapter.start_options");
  const installDirs = optionalStrings(value, "install_dirs", "adapter.install_dirs");
  const transcript = value["transcript"];
  if (transcript !== undefined && typeof transcript !== "boolean") {
    throw bad(`adapter.transcript must be true or false, not ${echo(transcript)}`);
  }
  const listsSome = value["lists_some_sessions"];
  if (listsSome !== undefined && typeof listsSome !== "boolean") {
    throw bad(`adapter.lists_some_sessions must be true or false, not ${echo(listsSome)}`);
  }
  const titles = value["session_titles"];
  if (titles !== undefined && typeof titles !== "boolean") {
    throw bad(`adapter.session_titles must be true or false, not ${echo(titles)}`);
  }
  const openByStatus = value["open_by_status"];
  if (openByStatus !== undefined && typeof openByStatus !== "boolean") {
    throw bad(`adapter.open_by_status must be true or false, not ${echo(openByStatus)}`);
  }
  // One login (4.14): no variable chooses an account, so every instance's host_env is {}.
  if (accounts === "single" && lists.account_env.length > 0) {
    throw bad(`adapter.account_env must be empty when adapter.accounts is single`);
  }
  return {
    host,
    host_process: {
      ...hostProcess,
      ...(exePaths === undefined ? {} : { exe_paths: exePaths }),
      ...(includeArgs === undefined ? {} : { include_args: includeArgs }),
      ...(scripts === undefined ? {} : { scripts }),
      ...(multi === undefined ? {} : { multi_session_args: multi }),
    },
    default_capabilities: parseCapabilities(
      value["default_capabilities"],
      "adapter.default_capabilities",
    ),
    ...lists,
    ...(readOnly === undefined ? {} : { read_only_permission_modes: readOnly }),
    ...(asks === undefined ? {} : { asks }),
    ...(socketModes === undefined ? {} : { seat_socket_modes: socketModes }),
    ...(socketFor === undefined ? {} : { seat_socket_for: socketFor }),
    ...(writeModes === undefined ? {} : { sandbox_write_modes: writeModes }),
    ...(guardedModes === undefined ? {} : { guarded_write_modes: guardedModes }),
    ...(usual === undefined ? {} : { default_permission_mode: usual }),
    open_command: openCommand(value["open_command"], Object.hasOwn(value, "open_command")),
    ...attachField(value),
    ...(accounts === undefined ? {} : { accounts }),
    ...(instances === undefined ? {} : { instances }),
    ...(hint === undefined ? {} : { session_start_hint: hint }),
    ...(transcript === undefined ? {} : { transcript }),
    ...(startOptions === undefined ? {} : { start_options: startOptions }),
    ...(sessionModes === undefined ? {} : { session_permission_modes: sessionModes }),
    ...(defaultAccount === undefined ? {} : { default_account: defaultAccount }),
    ...(installDirs === undefined ? {} : { install_dirs: installDirs }),
    ...(openByStatus === undefined ? {} : { open_by_status: openByStatus }),
    ...(listsSome === undefined ? {} : { lists_some_sessions: listsSome }),
    ...(titles === undefined ? {} : { session_titles: titles }),
  };
}

/** The declaration's attach_command, as a field to spread: none when absent. */
function attachField(value: Record<string, unknown>): { attach_command?: string[] | null } {
  const attach = attachCommand(value["attach_command"], Object.hasOwn(value, "attach_command"));
  return attach === undefined ? {} : { attach_command: attach };
}

/**
 * Validates a hello frame. Throws ProtocolError: `bad_request` for a wrong shape (or an
 * adapter carrying a credential), `unsupported_version` with `supported` for an unknown
 * version. Unknown fields are ignored.
 */
export function parseHello(frame: Record<string, unknown>): Hello {
  if (frame["op"] !== "hello") throw bad("the first frame must be hello");
  const v = frame["v"];
  if (typeof v !== "number" || !Number.isInteger(v)) throw bad("v must be an integer");
  if (!SUPPORTED_VERSIONS.includes(v)) {
    throw new ProtocolError("unsupported_version", `protocol version ${v} is not supported`, {
      supported: [...SUPPORTED_VERSIONS],
    });
  }
  const client = frame["client"];
  if (!isObject(client) || !nonEmptyString(client["kind"])) {
    throw bad("client.kind must be a non-empty string");
  }
  const hello: Hello = { v, client: { kind: client["kind"] } };
  if (client["version"] !== undefined) {
    if (typeof client["version"] !== "string") throw bad("client.version must be a string");
    hello.client.version = client["version"];
  }
  const agent = client["agent"];
  if (agent !== undefined) {
    if (typeof agent !== "boolean") throw bad("client.agent must be true or false");
    if (agent) hello.client.agent = true;
  }
  const notices = client["notices"];
  if (notices !== undefined) {
    if (typeof notices !== "boolean") throw bad("client.notices must be true or false");
    hello.client.notices = notices;
  }
  const pid = frame["pid"];
  if (pid !== undefined) {
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
      throw bad("pid must be a positive integer");
    }
    hello.pid = pid;
  }
  const hint = frame["session_hint"];
  if (hint !== undefined) {
    if (!isObject(hint) || !nonEmptyString(hint["host"]) || !nonEmptyString(hint["session_id"])) {
      throw bad("session_hint must be {host, session_id} with non-empty strings");
    }
    // Bounded: it may be recorded as a session's (4.2) and named in run log events (4.14).
    if (hint["host"].length > SESSION_HINT_HOST_MAX || hint["session_id"].length > SESSION_ID_MAX) {
      throw bad(
        `session_hint: host at most ${SESSION_HINT_HOST_MAX} characters, session_id at most ${SESSION_ID_MAX}`,
      );
    }
    hello.session_hint = { host: hint["host"], session_id: hint["session_id"] };
  }
  const credential = frame["credential"];
  if (credential !== undefined) {
    if (!nonEmptyString(credential)) throw bad("credential must be a non-empty string");
    hello.credential = credential;
  }
  const line = frame["line"];
  if (line !== undefined) {
    if (!isName(line)) throw bad("line must be a name: [a-z0-9_-]+, at most 64 bytes");
    hello.line = line;
  }
  if (hello.client.agent === true) {
    if (hello.credential !== undefined || hello.client.kind === "adapter")
      throw bad("client.agent goes with no credential, and with no adapter");
    // Inherited, it may be an outer session's.
    delete hello.session_hint;
  }
  if (hello.client.kind === "adapter") {
    if (hello.credential !== undefined)
      throw bad("an adapter connection cannot carry a credential");
    hello.adapter = parseAdapter(frame["adapter"]);
  }
  return hello;
}
