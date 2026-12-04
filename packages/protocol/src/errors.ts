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
