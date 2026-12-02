// PLACEHOLDER. The specification has not defined the local protocol's requests, fields or
// error codes yet. What is here (a `hello` carrying a protocol version, a `ping`, and three
// error codes) exists only so the transport can be exercised end to end; it is replaced as a
// whole once the protocol is specified. Do not build on these names.

export const PROTOCOL_VERSION = 1;

export const ERROR_CODES = ["bad_request", "frame_too_large", "unsupported_version"] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type Request = Record<string, unknown> & { rid?: unknown; type?: unknown };
/** A reply body, or `undefined` when the reply is deferred. */
export type Reply = Record<string, unknown> | undefined;

export class ProtocolError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
