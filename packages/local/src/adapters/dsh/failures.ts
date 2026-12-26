// Why a turn of dsh's ended in an error, by the code dsh gives with it (its `turn/end` has
// `reason: {kind: "error", error: {message, code, status?}}`; the codes seen from 0.3.0-rc.5 run
// against a stand-in model, the others from its source). Its message is kept nowhere, not even in
// the log: a provider's words about a key may have some of the key in them.

import type { HostErrorClass } from "../../local/states.ts";

/** The code of the error a turn ended in; empty when dsh gave none. */
export interface TurnError {
  code: string;
}

/** A code as dsh writes them: anything else is no code. */
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

const CLASSES: Readonly<Record<string, HostErrorClass>> = {
  MISSING_CREDENTIAL: "account",
  ACCOUNT_SIGN_IN_REQUIRED: "account",
  ACCOUNT_TOKEN_INVALID: "account",
  INVALID_CREDENTIAL: "account",
  AUTH: "account",
  QUOTA: "quota",
  ACCOUNT_QUOTA: "quota",
  RATE_LIMIT: "transient",
  SERVER: "transient",
  TIMEOUT: "transient",
  TRANSPORT: "transient",
  INVALID_REQUEST: "request",
  UNKNOWN_MODEL: "request",
  CONTEXT_WINDOW_EXCEEDED: "request",
};

/** The class of 4.16 `error`; `unknown` for a code not listed, never guessed at. */
export function errorClass(error: TurnError | null): HostErrorClass {
  return error !== null && Object.hasOwn(CLASSES, error.code)
    ? (CLASSES[error.code] as HostErrorClass)
    : "unknown";
}

/**
 * What a person does about a seat that has no way to a model (4.14 `not_logged_in`), or null when
 * the turn failed for another reason. batolin signs in nowhere and stores no key.
 */
export function signInReason(error: TurnError | null): string | null {
  switch (error?.code) {
    case "MISSING_CREDENTIAL":
      return "dsh has no API key for this seat's provider: store it in dsh (dsh web, Models)";
    case "ACCOUNT_SIGN_IN_REQUIRED":
    case "ACCOUNT_TOKEN_INVALID":
      return "dsh is not signed in to DeepSeek: sign in with dsh";
    case "INVALID_CREDENTIAL":
    case "AUTH":
      return "dsh's API key was refused: put in one that works";
    default:
      return null;
  }
}

/** The error of a `turn/end` reason, or null when it ended in none. */
export function turnErrorOf(reason: unknown): TurnError | null {
  const r = reason as { kind?: unknown; error?: { code?: unknown } } | null;
  if (r?.kind !== "error") return null;
  const code = r.error?.code;
  return { code: typeof code === "string" && CODE.test(code) ? code : "" };
}
