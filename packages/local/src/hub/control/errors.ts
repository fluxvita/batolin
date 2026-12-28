// The control plane's errors (5.10 "错误码"): the local protocol's codes (4.14) apply here too,
// with those the device-cloud protocol adds. Thrown by the control plane; the connection layer
// turns them into error replies (`{code, message, …extra}`), as ProtocolError is for the local
// protocol.

import type { ErrorCode } from "@fluxvita/batolin-protocol/errors.ts";

/** The codes 5.10 adds. */
export const CONTROL_ERROR_CODES = [
  "not_joined",
  "name_taken",
  "not_owner",
  "snapshot_changed",
  "line_taken",
  "rules_changed",
  // 5.10 device.lines: the device's lines changed since the proposal was made (a reason).
  "lines_changed",
  "name_kept",
  // 5.11 "放开": the person has a computer that was not on the page confirmed (a reason).
  "devices_changed",
  "invite_invalid",
  "token_expired",
  "revoked",
  "reregister_required",
  "not_admitted",
  "replaced",
] as const;
export type ControlErrorCode = ErrorCode | (typeof CONTROL_ERROR_CODES)[number];

export class ControlError extends Error {
  readonly code: ControlErrorCode;
  readonly extra: Record<string, unknown>;
  constructor(code: ControlErrorCode, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }

  body(): { code: ControlErrorCode; message: string; [extra: string]: unknown } {
    return { ...this.extra, code: this.code, message: this.message };
  }
}
