// setup.record and the run log's setup events (4.13 "接入命令", 4.14). The command line reports
// each change a setup command (start, account add/rm, hook install/uninstall, line use) is
// about to make, and each that failed; the local process writes a `setup` event naming the
// caller as this connection was identified (4.2), never as the command line says. A guardrail:
// it shows afterwards what was changed by the rules, and stops nothing done around them.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import type { Conn, RequestContext, RequestHandler } from "./connections.ts";
import type { RunEvent, SetupAccount, SetupCaller } from "./store/store.ts";

export interface SetupOptions {
  /** Appends a run log event (the store's). */
  append: (event: RunEvent) => void;
  /** The session the connection was identified as (4.2), for an unclaimed caller. */
  sessionOf: SessionOf;
  now?: () => number;
}

/** The host session ID a connection was identified as (4.2), or null: never its hint alone. */
export type SessionOf = (conn: Conn) => string | null;

/**
 * The commands setup.record takes (4.13 "接入命令"). Not local.stop: the local process writes
 * that one itself, and a caller must not be able to make one look written by it.
 */
export const SETUP_COMMANDS: readonly string[] = [
  "start",
  "account add",
  "account rm",
  "account allow-batolin",
  "hook install",
  "hook uninstall",
  "statusline install",
  "statusline uninstall",
  "line use",
  "seat add",
  "seat rm",
];

/** A setup event's own fields, as JSON, at most this many bytes (one fits a log page). */
export const SETUP_MAX_BYTES = 64 * 1024;

const MAX_FILES = 64;
const MAX_TEXT = 4096;
const MAX_MESSAGE = 1024;

const bad = (message: string) => new ProtocolError("bad_request", message);

/** Who a setup event names, from the connection: never from what the command line reports. */
export function setupCaller(
  caller: Caller,
  conn: Conn,
  sessionOf: SessionOf,
): Exclude<SetupCaller, "batolin"> | null {
  if (caller.kind === "operator") return "operator";
  if (caller.kind === "seat") return { seat: caller.name, line: caller.line };
  // The session 4.2 identified (the process tree first), not what the hello hints.
  if (caller.kind === "unclaimed") return { session_id: sessionOf(conn) };
  return null;
}

/** Whether `e` is a setup event made by the caller this connection was identified as. */
export function ownSetupEvent(
  e: RunEvent,
  caller: Caller,
  conn: Conn,
  sessionOf: SessionOf,
): boolean {
  // One of batolin's own is nobody's who asks.
  if (e.caller === "batolin") return false;
  const mine = setupCaller(caller, conn, sessionOf);
  if (mine === null || e.caller === undefined) return false;
  if (mine === "operator" || e.caller === "operator") return mine === e.caller;
  if ("seat" in mine)
    return "seat" in e.caller && e.caller.seat === mine.seat && e.caller.line === mine.line;
  // An unclaimed session with no session marker sees none: null is no one's.
  return (
    mine.session_id !== null && "session_id" in e.caller && e.caller.session_id === mine.session_id
  );
}

function text(value: unknown, what: string, max = MAX_TEXT): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw bad(`${what} must be a non-empty string of at most ${max} characters`);
  }
  return value;
}

function accountsOf(value: unknown): SetupAccount[] {
  if (!Array.isArray(value) || value.length > MAX_FILES) {
    throw bad(`accounts must be an array of at most ${MAX_FILES} entries`);
  }
  return value.map((a, i) => {
    if (typeof a !== "object" || a === null || Array.isArray(a)) {
      throw bad(`accounts[${i}] must be {host, config_dir, action}`);
    }
    const o = a as Record<string, unknown>;
    const extra = Object.keys(o).filter((k) => !["host", "config_dir", "action"].includes(k));
    if (extra.length > 0) throw bad(`accounts[${i}] has unknown fields: ${extra.join(", ")}`);
    if (o["action"] !== "add" && o["action"] !== "remove") {
      throw bad(`accounts[${i}].action must be add or remove`);
    }
    const host = text(o["host"], `accounts[${i}].host`, 64);
    if (!isName(host)) throw bad(`accounts[${i}].host must be a host name: [a-z0-9_-]+`);
    return {
      host,
      config_dir: text(o["config_dir"], `accounts[${i}].config_dir`),
      action: o["action"],
    };
  });
}

export function setupHandlers(o: SetupOptions): [string, RequestHandler][] {
  const now = o.now ?? Date.now;
  return [
    [
      "setup.record",
      ({ caller, conn, request }: RequestContext) => {
        const who = setupCaller(caller, conn, o.sessionOf);
        if (who === null) {
          throw new ProtocolError(
            "not_allowed",
            "setup.record is for seats, sessions and operators",
          );
        }
        const p = request.frame;
        const command = p["command"];
        if (typeof command !== "string" || !SETUP_COMMANDS.includes(command)) {
          throw bad(`command must be one of ${SETUP_COMMANDS.join(", ")}`);
        }
        const files = p["files"];
        if (!Array.isArray(files) || files.length > MAX_FILES) {
          throw bad(`files must be an array of at most ${MAX_FILES} paths`);
        }
        const paths = files.map((f, i) => text(f, `files[${i}]`));
        const outcome = p["outcome"] ?? "intended";
        if (outcome !== "intended" && outcome !== "failed") {
          throw bad("outcome must be intended or failed");
        }
        const message = p["message"];
        if (message !== undefined && outcome !== "failed") {
          throw bad("message goes with outcome failed only");
        }
        const event: RunEvent = {
          ts: new Date(now()).toISOString(),
          type: "setup",
          caller: who,
          command,
          files: paths,
          ...(p["accounts"] === undefined ? {} : { accounts: accountsOf(p["accounts"]) }),
          outcome,
          ...(message === undefined ? {} : { message: text(message, "message", MAX_MESSAGE) }),
        };
        if (Buffer.byteLength(JSON.stringify(event)) > SETUP_MAX_BYTES) {
          throw bad(`a setup record is at most ${SETUP_MAX_BYTES} bytes as JSON`);
        }
        o.append(event);
        return {};
      },
    ],
  ];
}
