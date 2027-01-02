// Joining a LAN hub with one text (5.11 "一段话加入", decision record 0063), as far as the hub and the
// computer that joins must have it alike: the invitation as it is written and read, the check code
// of such a join, the requests' parameters and answers, and how long and how many. Nothing here
// asks a hub or a store. One copy for both sides: they cannot drift apart.
//
// An invitation is text out of a chat. Whoever reads one looks at every part before anything of it
// is used or shown: a sentence in `from` would stand at the top of the page the person agrees on.

import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { b64url } from "../hub/jws.ts";
import { LAN_NAME } from "../hub/lan/account-name.ts";
import { isPrivateIPv4 } from "../hub/lan/addresses.ts";
import { CheckCodeError, crockford50 } from "../hub/lan/join-check-code.ts";

/** What an invitation begins with: its form's version, for one that comes after. */
export const INVITE_TAG = "batolin-invite-1.";
/** The longest one taken, in characters (5.11, initial value). */
export const INVITE_CHARS_MAX = 4096;

// 5.11's initial values.
/** An invitation is good for this long; and nobody waits longer, whatever it says. */
export const ADMISSION_MS = 24 * 3600_000;
/** One for another computer of one's own (0069): both are at hand. */
export const OWN_ADMISSION_MS = 3600_000;
/** That one is over once so many were turned away with it: one in three is guessed right. */
export const OWN_REFUSED_MAX = 2;
/** How often a computer asks whether it was let in. */
export const ADMISSION_POLL_S = 30;
/** A session may have the page opened once in this time, whichever invitation it has. */
export const ADMISSION_PAGE_MS = 5 * 60_000;
/** Unused invitations of a line; joins waiting on one, and on all of them (guardrails). */
export const ADMISSIONS_PER_LINE = 10;
export const JOINS_PER_ADMISSION = 3;
export const ADMISSION_JOINS_MAX = 32;

/** The seats of the owner's that are opened: a name, or all that begin so (4.15 `match`). */
export type AdmissionMatch = string | { prefix: string };

/**
 * What is opened between the two as somebody is let in: the owner's seats that match, and on the
 * other side one name alone, never all that begin with the prefix.
 */
export interface AdmissionOpen {
  match: AdmissionMatch[];
  to: string;
  wake: boolean;
}

export interface Invitation {
  /** 128 random bits, base64url: which one it is. No secret: with it one can only ask. */
  id: string;
  /** Where the hub is: https://<address>:<port>, on a private network or this computer. */
  origin: string;
  /** The SHA-256 of the hub's certificate, base64url: the connection is pinned to it. */
  fingerprint: string;
  /** The administrator's account name, as the text says. Nothing vouches for it. */
  from: string;
  /** What the person is called there. */
  name: string;
  line: string;
  /** What the names of their seats begin with. */
  prefix: string;
  open: AdmissionOpen;
  /** Unix ms. */
  expires: number;
}

/** The name the session that joins gets, and the only one opened to (5.11). */
export const deskOf = (prefix: string): string => `${prefix}desk`;

/** What is not right with an invitation; the text itself is not given: it may say anything. */
export type InviteProblem = "form" | "too_long" | "keys" | keyof Invitation;

export class InviteError extends Error {
  readonly problem: InviteProblem;
  constructor(problem: InviteProblem) {
    super(`not an invitation: ${problem}`);
    this.problem = problem;
  }
}

const isId = (v: unknown, bytes: number): v is string => {
  try {
    return typeof v === "string" && b64url(v).length === bytes;
  } catch {
    return false;
  }
};

/** 100.64.0.0/10 (RFC 6598): Tailscale's and the like. Nothing on the internet is there. */
const isShared = (ip: string): boolean => {
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 100 && b >= 64 && b <= 127;
};

/** A hub's address of a local network or of this computer, written in the one way there is. */
export function isLocalOrigin(v: unknown): v is string {
  if (typeof v !== "string") return false;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return false;
  }
  const host = url.hostname;
  // Compared with the text: another spelling of an address, or anything beside it, is not taken.
  // The port stands there even where it is https's own.
  if (v !== `https://${host}:${url.port === "" ? 443 : url.port}`) return false;
  if (host === "[::1]") return true;
  return isIPv4(host) && (isPrivateIPv4(host) || isShared(host) || host.startsWith("127."));
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const hasKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** A prefix that leaves room for the name it is for. */
export const isAdmissionPrefix = (v: unknown): v is string => isName(v) && isName(deskOf(v));

const isMatch = (v: unknown): v is AdmissionMatch =>
  isName(v) || (isObject(v) && hasKeys(v, ["prefix"]) && isName(v["prefix"]));

/** `open` for somebody whose names begin with `prefix`: on their side `<prefix>desk` and no other. */
export function isAdmissionOpen(v: unknown, prefix: string): v is AdmissionOpen {
  if (!isObject(v) || !hasKeys(v, ["match", "to", "wake"])) return false;
  const { match, to, wake } = v;
  return (
    Array.isArray(match) &&
    match.length > 0 &&
    match.every(isMatch) &&
    to === deskOf(prefix) &&
    typeof wake === "boolean"
  );
}

const CHECKS: { [K in keyof Invitation]: (v: unknown, all: Record<string, unknown>) => boolean } = {
  id: (v) => isId(v, 16),
  origin: isLocalOrigin,
  fingerprint: (v) => isId(v, 32),
  from: (v) => typeof v === "string" && LAN_NAME.test(v),
  name: (v) => typeof v === "string" && LAN_NAME.test(v),
  line: isName,
  prefix: isAdmissionPrefix,
  open: (v, all) => isAdmissionOpen(v, String(all["prefix"])),
  expires: (v) => typeof v === "number" && Number.isSafeInteger(v) && v > 0,
};
const KEYS = Object.keys(CHECKS) as (keyof Invitation)[];

/** Every part looked at; throws InviteError with the first that is not right. */
function checked(v: unknown): Invitation {
  if (!isObject(v)) throw new InviteError("form");
  if (!hasKeys(v, KEYS)) throw new InviteError("keys");
  for (const key of KEYS) if (!CHECKS[key](v[key], v)) throw new InviteError(key);
  return v as unknown as Invitation;
}

/** `invitation` as it goes into the text for a colleague. Throws for one that nobody would take. */
export function writeInvite(invitation: Invitation): string {
  const { id, origin, fingerprint, from, name, line, prefix, open, expires } = checked(invitation);
  const json = JSON.stringify({
    ...{ id, origin, fingerprint, from, name, line, prefix, open, expires },
  });
  const text = `${INVITE_TAG}${Buffer.from(json, "utf8").toString("base64url")}`;
  if (text.length > INVITE_CHARS_MAX) throw new InviteError("too_long");
  return text;
}

/** An invitation as it was pasted. Throws InviteError; whether its time is over is not looked at. */
export function readInvite(text: string): Invitation {
  // First: nothing long is so much as decoded.
  if (text.length > INVITE_CHARS_MAX) throw new InviteError("too_long");
  if (!text.startsWith(INVITE_TAG)) throw new InviteError("form");
  let json: string;
  try {
    const bytes = b64url(text.slice(INVITE_TAG.length));
    json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new InviteError("form");
  }
  const parsed = parseJson(json);
  if (!parsed.ok) throw new InviteError("form");
  return checked(parsed.value);
}

/** Until when a computer waits that asked at `asked`: as the invitation says, 24 hours at most. */
export const waitsUntil = (i: Pick<Invitation, "expires">, asked: number): number =>
  Math.min(i.expires, asked + ADMISSION_MS);

/**
 * Whom an invitation is for: somebody else, who gets an account of their own, or another computer
 * of the administrator's own (0069). The check code is of another domain for each: taken for the
 * other kind, the two codes differ.
 */
export type AdmissionKind = "person" | "own";

const ADMIT_DOMAIN: Readonly<Record<AdmissionKind, string>> = {
  person: "batolin-lan-admit-v1",
  own: "batolin-lan-own-v1",
};

/** What goes into the check code of a join with an invitation; all but `invite` 32 bytes. */
export interface AdmitCheckInputs {
  /** The device key's JWK thumbprint (its device id). */
  device: string;
  /** The invitation's id. */
  invite: string;
  /** The hub certificate's DER SHA-256. */
  certificate: string;
  /** The device's random value, revealed after the hub's; and the hub's. */
  nD: string;
  nH: string;
}

/**
 * The SHA-256 its check code is the start of. A domain of its own, and a byte 0x00 where a join has
 * its confirm key: there is none. The one can never be taken for the other. Throws CheckCodeError.
 */
export function admitCheckDigest(i: AdmitCheckInputs, kind: AdmissionKind = "person"): Buffer {
  const bytes = (name: string, value: string, length: number) => {
    if (!isId(value, length)) throw new CheckCodeError(`${name} is ${length} bytes in base64url`);
    return b64url(value);
  };
  return createHash("sha256")
    .update(
      Buffer.concat([
        ...[Buffer.from(ADMIT_DOMAIN[kind], "utf8"), Buffer.from([0])],
        ...[bytes("the device thumbprint", i.device, 32), Buffer.from([0])],
        bytes("the invitation's id", i.invite, 16),
        bytes("the certificate fingerprint", i.certificate, 32),
        bytes("n_d", i.nD, 32),
        bytes("n_h", i.nH, 32),
      ]),
    )
    .digest();
}

export const admitCheckCode = (i: AdmitCheckInputs, kind: AdmissionKind = "person"): string =>
  crockford50(admitCheckDigest(i, kind));

// The requests on the control channel, and what the endpoints say besides (5.11).

/** `admission.create`; `by_session` and `seat` are the local process's to say, no command's. */
export interface AdmissionCreate {
  name: string;
  line: string;
  prefix?: string;
  open?: AdmissionOpen;
  by_session?: boolean;
  /** The seat that asks for it: with `by_session` alone, and always then. */
  seat?: string;
}

/** Its answer: all of an invitation but where the hub is, which the computer knows. */
export type AdmissionCreated = Omit<Invitation, "origin">;

/** Whose message a session had before it as it asked. */
export interface Because {
  kind: "seat" | "source" | "person";
  name: string;
}
/** At most so many of them are kept and shown. */
export const BECAUSE_MAX = 5;

/** `admission.create` for a computer of one's own (0069). */
export interface OwnAdmissionCreate {
  kind: "own";
  line: string;
  by_session?: boolean;
  seat?: string;
  /** With `by_session` alone; left out: not known. The local process's to say. */
  because?: Because[];
}

/** Its answer: what goes into the text for that computer but where the hub is. */
export interface OwnAdmissionCreated {
  kind: "own";
  id: string;
  expires: number;
  line: string;
  fingerprint: string;
  from: string;
}

/** One of `admission.list`'s. */
export interface AdmissionListed {
  id: string;
  /** Only of one for a computer of one's own; `name` is the administrator's then. */
  kind?: "own";
  name: string;
  line: string;
  created: number;
  expires: number;
  by_session: boolean;
  /** The seat that asked for it, or null: a person did. */
  seat: string | null;
  /** The device it was asked for on. */
  device_name: string;
  /** How many joins wait on it. */
  asking: number;
}

/** What a join.list entry has besides when it came with an invitation: for the administrator. */
export interface AdmissionAsking {
  admission: { id: string; kind?: "own"; name: string; line: string };
  check_code: string;
}

/**
 * What the token's answer has besides for a computer that was let in: compared with what that
 * computer kept of what its person agreed to. Not there, or anything different: they are asked.
 */
export interface Admitted {
  name: string;
  line: string;
  prefix: string;
  open: AdmissionOpen;
  /** The account's devices that are not revoked. */
  devices: number;
}

/** As that, of a computer of the administrator's own: `name` is whose it is now. */
export interface AdmittedOwn {
  kind: "own";
  name: string;
  line: string;
}

/** Why a join with an invitation ended (`batolin_error` with `access_denied`): these words alone. */
export const ADMISSION_ENDS = [
  "not_them",
  "invite_cancelled",
  "another_admitted",
  "hub_changed",
] as const;
export type AdmissionEnd = (typeof ADMISSION_ENDS)[number];

export const isAdmissionEnd = (v: unknown): v is AdmissionEnd =>
  (ADMISSION_ENDS as readonly unknown[]).includes(v);
