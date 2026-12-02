// Shapes of requests, replies and events (specification 4.14, "requests, replies and events").

import type { ErrorBody } from "./errors.ts";
import { ProtocolError } from "./errors.ts";
import type { Limits } from "./limits.ts";

/** A request as sent: `{"id": <string>, "op": <name>, …params}`. */
export interface Request {
  id: string;
  op: string;
  /** The frame itself; parameters are its other fields. */
  frame: Record<string, unknown>;
}

/**
 * Reads `id` and `op` from a request frame. Throws ProtocolError(bad_request) if either is
 * missing or not a non-empty string; the error then has no id to reply to.
 */
export function parseRequest(frame: Record<string, unknown>): Request {
  const { id, op } = frame;
  if (typeof id !== "string" || id === "") {
    throw new ProtocolError("bad_request", "a request needs an id: a non-empty string");
  }
  if (typeof op !== "string" || op === "") {
    throw new ProtocolError("bad_request", "a request needs an op: a non-empty string");
  }
  return { id, op, frame };
}

/** The caller as hello identifies it (4.14, "callers"). */
export type Caller =
  | { kind: "operator"; line: string }
  | { kind: "seat"; line: string; name: string; instance: string }
  | { kind: "source"; line: string; name: string }
  | { kind: "unclaimed"; line: string }
  | { kind: "adapter"; host: string };

export function okReply(id: string | null, result: unknown): Record<string, unknown> {
  return { id, ok: true, result };
}

export function errorReply(id: string | null, error: ErrorBody): Record<string, unknown> {
  return { id, ok: false, error };
}

export function helloReply(v: number, caller: Caller, limits: Limits): Record<string, unknown> {
  return { id: null, ok: true, v, caller, limits };
}

/** An event on a stream: `{"event": <name>, "stream": <id of the request that opened it>, …}`. */
export function streamEvent(
  stream: string,
  event: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return { ...fields, event, stream };
}
