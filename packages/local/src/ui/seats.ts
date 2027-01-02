// Declaring a seat from the page, and taking a declaration away (4.13 "页面的接口", decision 0051):
// what the form offers (`seat.choices`), and seat.add and seat.remove as the page may make them.
//
// The limits are the local process's to hold (seat.add's `limited`, the ones a session has); here
// it is only seen to that the page cannot leave them out, and that nothing is written but what was
// looked at (`sha256`).

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { isCanonicalUlid, isName } from "@fluxvita/batolin-protocol/names.ts";
import { allowsBatolin } from "../adapters/claude-code/allow-batolin.ts";
import { RequestError } from "../client.ts";
import { DEFAULT_DSH_PROFILE, defaultArgv, isProfileName } from "../local/seat-defaults.ts";
import { BRIEF_MAX_BYTES, type HandoffMode } from "../local/seat-handoff.ts";
import { builtinSeatFacts, type SeatHostFacts } from "../local/seat-session.ts";
import type { Config } from "../protocol/config.ts";

/** The directories offered, at most (initial value). */
export const DIRECTORIES_MAX = 50;

/** An account a seat may run in. */
export interface AccountChoice {
  /** What to give as `account`; null: the host has one login, and none is given. */
  config_dir: string | null;
  /** The name it is shown by, or null. */
  label: string | null;
  /** Whether its sessions run batolin's commands unasked (Claude Code); null: not known. */
  allows_batolin: boolean | null;
  /** dsh: the profiles there, batolin's own first; null for another host. */
  profiles: string[] | null;
}

export interface HostChoice {
  host: string;
  accounts: AccountChoice[];
  /** What a seat declared here may be given; `mode_required`: one of them has to be. */
  permission_modes: string[];
  mode_required: boolean;
  /** What the form begins with; null: none written, the account's or profile's own default. */
  mode_default: string | null;
  /** The values other declared seats of the host have, by option. */
  options: Record<string, string[]>;
}

export interface SeatChoices {
  hosts: HostChoice[];
  directories: string[];
}

/** local.status, as far as the choices go by it. */
export interface StatusForChoices {
  configured_accounts?:
    | { host: string; config_dir: string | null; account_label?: string | null }[]
    | null;
  adapters?: ({ host: string; start_options?: readonly string[] } & SeatHostFacts)[];
}

/** The start.options a session or the page may set (4.14 seat.add `limited`). */
const SESSION_SAFE_OPTIONS = new Set(["provider", "model"]);

/** Fallback options by built-in host when `start_options` is not present on `facts`. */
const BUILTIN_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  dsh: ["provider", "model"],
  codex: ["model"],
};

function optionsForHost(
  host: string,
  facts: ({ start_options?: readonly string[] } & SeatHostFacts) | undefined,
): readonly string[] {
  const declared = Array.isArray(facts?.start_options)
    ? facts.start_options.filter((k) => typeof k === "string" && SESSION_SAFE_OPTIONS.has(k))
    : null;
  if (declared !== null && declared.length > 0) return declared;
  return BUILTIN_OPTIONS[host] ?? [];
}

function profilesIn(dshHome: string): string[] {
  try {
    const names = readdirSync(join(dshHome, "profiles"), { withFileTypes: true })
      .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && isProfileName(e.name))
      .map((e) => e.name);
    const first = (n: string) => (n === DEFAULT_DSH_PROFILE ? 0 : 1);
    return names.sort((a, b) => first(a) - first(b) || a.localeCompare(b));
  } catch {
    // None yet, or not readable: none to choose.
    return [];
  }
}

/** What the form for a new seat offers: only what is on this device already. */
export function seatChoices(status: StatusForChoices, config: Config | null): SeatChoices {
  const seats = [...(config?.seats ?? []), ...(config?.wildcards ?? [])];
  const hosts = new Map<string, HostChoice>();
  for (const a of status.configured_accounts ?? []) {
    // A host whose command is to be written out is declared in a terminal.
    if (defaultArgv(a.host, undefined, true) === null) continue;
    let h = hosts.get(a.host);
    if (h === undefined) {
      const facts = status.adapters?.find((x) => x.host === a.host) ?? builtinSeatFacts(a.host);
      const modes = [...(facts?.session_permission_modes ?? [])];
      const asks = modes.includes("manual");
      const optionKeys = optionsForHost(a.host, facts);
      const options = Object.fromEntries(
        optionKeys.map((k) => {
          const used = seats
            .filter((s) => s.kind === a.host)
            .map((s) => (s.start?.options as Record<string, unknown> | undefined)?.[k])
            .filter((v): v is string => typeof v === "string" && v !== "");
          return [k, [...new Set(used)]];
        }),
      );
      h = {
        ...{ host: a.host, accounts: [], permission_modes: modes },
        ...{ mode_required: asks, mode_default: asks ? "manual" : null, options },
      };
      hosts.set(a.host, h);
    }
    if (h.accounts.some((x) => x.config_dir === a.config_dir)) continue;
    const dir = a.config_dir;
    h.accounts.push({
      config_dir: dir,
      label: a.account_label ?? null,
      allows_batolin: a.host === "claude-code" && dir !== null ? allowsBatolin(dir) : null,
      profiles: a.host === "dsh" && dir !== null ? profilesIn(dir) : null,
    });
  }
  const dirs = seats.map((s) => s.start?.cwd).filter((d): d is string => typeof d === "string");
  return { hosts: [...hosts.values()], directories: [...new Set(dirs)].slice(0, DIRECTORIES_MAX) };
}

export interface SeatWrites {
  request(op: string, params: Record<string, unknown>): Promise<unknown>;
  /** config.json's path, for the record of the change; null: not known here. */
  file: string | null;
}

/**
 * seat.add or seat.remove for the page. Whatever it says of `limited`, a seat is declared with it;
 * a write brings the `sha256` of the check a person agreed to. The change is recorded first, as the
 * command line's is (setup.record).
 */
export async function writeSeat(
  o: SeatWrites,
  op: "seat.add" | "seat.remove",
  given: Record<string, unknown>,
): Promise<unknown> {
  const params = op === "seat.add" ? { ...given, limited: true } : given;
  if (given["check"] === true) return o.request(op, params);
  if (typeof given["sha256"] !== "string") {
    throw new RequestError({
      code: "bad_request",
      message: `${op} from the page: give the sha256 its check gave`,
    });
  }
  const record = async (more: object) => {
    if (o.file === null) return;
    const command = op === "seat.add" ? "seat add" : "seat rm";
    // An operator's change is made all the same when it cannot be recorded (4.14).
    await o.request("setup.record", { command, files: [o.file], ...more }).catch(() => {});
  };
  await record({});
  try {
    return await o.request(op, params);
  } catch (err) {
    await record({ outcome: "failed", message: "config.json was not changed" });
    throw err;
  }
}

const REBIND = ["line", "seat", "session_id", "expect_instance"] as const;

/**
 * seat.rebind as the page may ask it (4.13, decision 0057): these four, all of them, and nothing
 * else (no `create`, no `pid`), always with the page's limits; so that what was looked at is what
 * is done, whatever the page is made to say.
 */
export function rebindParams(given: Record<string, unknown>): {
  line: string;
  seat: string;
  session_id: string;
  expect_instance: string | null;
  limited: true;
} {
  const { line, seat, session_id, expect_instance } = given;
  if (
    Object.keys(given).some((k) => !(REBIND as readonly string[]).includes(k)) ||
    typeof line !== "string" ||
    typeof seat !== "string" ||
    typeof session_id !== "string" ||
    (expect_instance !== null && typeof expect_instance !== "string")
  ) {
    throw new RequestError({
      code: "bad_request",
      message: `seat.rebind from the page takes ${REBIND.join(", ")}: all of them, and nothing else`,
    });
  }
  return { line, seat, session_id, expect_instance, limited: true };
}

const HANDOFF = [
  "line",
  "seat",
  "mode",
  "expect_instance",
  "session_id",
  "send_brief",
  "brief",
] as const;

/**
 * seat.handoff as the page may ask it (decision 0057 parity): allowlisted fields only (never
 * `limited: false`, `create`, or `pid`), mandatory `expect_instance`, and always forced to
 * `limited: true` so hub and admin seats remain protected from the web UI.
 */
export function handoffParams(given: Record<string, unknown>): {
  line: string;
  seat: string;
  mode: HandoffMode;
  expect_instance: string | null;
  session_id?: string;
  send_brief?: boolean;
  brief?: string;
  limited: true;
} {
  const { line, seat, mode, expect_instance, session_id, send_brief, brief } = given;
  const unknown = Object.keys(given).some((k) => !(HANDOFF as readonly string[]).includes(k));
  const validMode = mode === "rebind" || mode === "fresh_start";
  const validExpect =
    Object.hasOwn(given, "expect_instance") &&
    (expect_instance === null || typeof expect_instance === "string");
  const validSession =
    mode === "rebind"
      ? typeof session_id === "string" && session_id !== ""
      : session_id === undefined;
  const validSendBrief = send_brief === undefined || typeof send_brief === "boolean";
  const validBrief =
    brief === undefined ||
    (send_brief !== false &&
      typeof brief === "string" &&
      brief.trim() !== "" &&
      Buffer.byteLength(brief) <= BRIEF_MAX_BYTES);
  if (
    unknown ||
    !isName(line) ||
    !isName(seat) ||
    !validMode ||
    !validExpect ||
    !validSession ||
    !validSendBrief ||
    !validBrief
  ) {
    throw new RequestError({
      code: "bad_request",
      message:
        "seat.handoff from the page takes line, seat, mode (rebind|fresh_start), expect_instance, optional send_brief/brief, and session_id for rebind only",
    });
  }
  return {
    line,
    seat,
    mode,
    expect_instance,
    ...(session_id === undefined ? {} : { session_id: session_id as string }),
    ...(send_brief === undefined ? {} : { send_brief }),
    ...(brief === undefined ? {} : { brief }),
    limited: true,
  };
}

const QUEUE_DROP = ["seat", "message_ids"] as const;

/**
 * queue.drop as the page may ask it (4.13, #966): `seat` and `message_ids` only, with one full
 * canonical message id at a time (never `--all`, never a prefix, never a multi-message batch), so a
 * page left open can only take out the single waiting message confirmed by the person.
 */
export function queueDropParams(given: Record<string, unknown>): {
  seat: string;
  message_ids: [string];
} {
  const { seat, message_ids } = given;
  if (
    Object.keys(given).some((k) => !(QUEUE_DROP as readonly string[]).includes(k)) ||
    !isName(seat) ||
    !Array.isArray(message_ids) ||
    message_ids.length !== 1 ||
    !isCanonicalUlid(message_ids[0])
  ) {
    throw new RequestError({
      code: "bad_request",
      message: "queue.drop from the page takes seat and one full message id in message_ids",
    });
  }
  return { seat, message_ids: [message_ids[0]] };
}
