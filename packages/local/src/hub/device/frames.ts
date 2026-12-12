// Frames on a device connection (5.10 "连接"): each WebSocket text message is one frame, a
// JSON object in UTF-8 (a trailing newline allowed), shaped as the local protocol's (4.14).
// A binary message or one over the frame limit is refused with `frame_too_large` and the
// connection ends; the cloud ends a connection with an error frame whose id is null, then
// closes it with code 1008. (ws itself refuses text that is not UTF-8, with 1007.)

import type { ErrorBody, ErrorCode } from "@fluxvita/batolin-protocol/errors.ts";
import { parseFrame } from "@fluxvita/batolin-protocol/frame.ts";
import { LIMITS } from "@fluxvita/batolin-protocol/limits.ts";

/** The WebSocket close code the cloud ends a connection with (5.10: policy violation). */
export const CLOSE_CODE = 1008;

/** Why the cloud ends a connection (5.10): an error code, or one of the connection's own. */
export type EndCode =
  | ErrorCode
  | "replaced"
  | "revoked"
  | "not_admitted"
  | "token_expired"
  | "reregister_required"
  /** A LAN hub stopping (`batolin hub stop`, 5.11): the device takes it as the hub offline. */
  | "shutdown";

/** A message as it came off the connection, read. */
export type Incoming =
  /** A frame: a JSON object. */
  | { kind: "frame"; frame: Record<string, unknown> }
  /** Not a frame; replied to with `bad_request` (id null), the connection goes on. */
  | { kind: "bad"; error: ErrorBody }
  /** The connection ends: binary, or over the limit. */
  | { kind: "end"; error: ErrorBody };

/** Reads one WebSocket message (text already checked as UTF-8 by ws). */
export function readMessage(
  data: Buffer | string,
  isBinary: boolean,
  maxBytes: number = LIMITS.frame,
): Incoming {
  if (isBinary) {
    return { kind: "end", error: body("frame_too_large", "frames are text messages") };
  }
  let text = typeof data === "string" ? data : data.toString("utf8");
  // A trailing newline is allowed and not counted.
  if (text.endsWith("\n")) text = text.slice(0, -1);
  if (Buffer.byteLength(text) > maxBytes) {
    return { kind: "end", error: body("frame_too_large", `frame exceeds ${maxBytes} bytes`) };
  }
  const frame = parseFrame(text);
  if (frame === null) {
    return { kind: "bad", error: body("bad_request", "a frame must be a JSON object") };
  }
  return { kind: "frame", frame };
}

/** The frame the cloud ends a connection with (5.10): an error with id null. */
export function endFrame(code: EndCode, message: string): string {
  return JSON.stringify({ id: null, ok: false, error: { code, message } });
}

function body(code: ErrorCode, message: string): ErrorBody {
  return { code, message };
}
