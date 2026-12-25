// Error codes of the local protocol (specification 4.14, "error codes").

export const ERROR_CODES = [
  "bad_request",
  "unknown_op",
  "unsupported_version",
  "frame_too_large",
  "body_too_large",
  "bad_credential",
  "caller_changed",
  "not_allowed",
  "unknown_name",
  "not_found",
  "taken",
  "queue_full",
  "limit_reached",
  "timeout",
  "delivery_failed",
  "delivery_unconfirmed",
  "internal",
  // 5.0, 5.10: what the cloud must decide while it cannot be reached; a declared seat the
  // control plane has not registered yet.
  "offline",
  "not_registered",
  // 4.14: the name is another device's on a line on the cloud (with `device` for the same user).
  "name_taken",
  // 4.14, 5.10 line.rules: the rules version a rule change is based on is not the cloud's now.
  "rules_changed",
  // 4.2, 4.14 adapter.claim: the session is another seat's instance already (one seat at a time).
  "session_held",
  // 4.14 seat.rebind with expect_instance: the seat has another instance now (decision 0057).
  "instance_changed",
  // 5.10, 5.11: a LAN hub handing over takes no change (until it is handed over, or unfrozen);
  // its hand-over's transfer failed (hub.transfer.commit after it was unfrozen, or not the
  // target's).
  "hub_moving",
  "transfer_failed",
  "schema_mismatch",
  // 4.14 rules.write: the rules file changed since it was read (base_hash does not match).
  "file_changed",
  // 4.14 cloud.leave (decision record 0035): this device does not take part in that line on the
  // cloud (5.10's code for the same).
  "not_joined",
  // 4.6 "短 id" (decision record 0037): a prefix or suffix of a message id that is more than one
  // of the caller's messages; `candidates` lists whole ids.
  "ambiguous",
  // 4.14 seat.transcript.follow (decision record 0036): the seat is on another device; it has no
  // instance now; its host's adapter does not read records (or is not online).
  "not_local",
  "no_instance",
  "not_available",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

/** The error object carried by a failed reply: `{code, message, …extra fields}`. */
export interface ErrorBody {
  code: ErrorCode;
  message: string;
  [extra: string]: unknown;
}

/**
 * A request failed with a protocol error. Thrown by request handlers; the local process
 * turns it into an error reply. `extra` adds fields to the error object (e.g. `supported`
 * for `unsupported_version`).
 */
export class ProtocolError extends Error {
  readonly code: ErrorCode;
  readonly extra: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }

  body(): ErrorBody {
    return { ...this.extra, code: this.code, message: this.message };
  }
}
