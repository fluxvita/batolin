// The hello frame (specification 4.14, "version and handshake"). Validates shape only: what
// the fields mean (identifying the caller, the adapter's declarations) is decided elsewhere.

import { ProtocolError } from "./errors.ts";
import { SUPPORTED_VERSIONS } from "./limits.ts";
import { isName } from "./names.ts";

/** Delivery modes (4.6). */
export const DELIVERY_MODES = ["now", "turn", "passive", "hold"] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

export interface Capabilities {
  push: DeliveryMode[];
  take: DeliveryMode[];
  confirms: boolean;
}

export interface AdapterDeclaration {
  host: string;
  host_process?: { exe: string[]; exclude_args: string[] };
  session_env?: string[];
  default_capabilities?: Capabilities;
  host_tags?: string[];
  account_env?: string[];
  session_only_env?: string[];
}

export interface Hello {
  v: number;
  client: { kind: string; version?: string };
  pid?: number;
  session_hint?: { host: string; session_id: string };
  credential?: string;
  line?: string;
  adapter?: AdapterDeclaration;
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every(nonEmptyString)) {
    throw bad(`${field} must be an array of non-empty strings`);
  }
  return value;
}

function modes(value: unknown, field: string): DeliveryMode[] {
  if (!Array.isArray(value)) throw bad(`${field} must be an array of delivery modes`);
  for (const m of value) {
    if (!(DELIVERY_MODES as readonly unknown[]).includes(m)) {
      throw bad(`${field} has ${JSON.stringify(m)}, not one of ${DELIVERY_MODES.join(", ")}`);
    }
  }
  return value as DeliveryMode[];
}

export function parseCapabilities(value: unknown, field: string): Capabilities {
  if (!isObject(value)) throw bad(`${field} must be an object`);
  if (typeof value["confirms"] !== "boolean") throw bad(`${field}.confirms must be a boolean`);
  return {
    push: modes(value["push"], `${field}.push`),
    take: modes(value["take"], `${field}.take`),
    confirms: value["confirms"],
  };
}

function parseAdapter(value: unknown): AdapterDeclaration {
  if (!isObject(value)) throw bad("adapter must be an object when client.kind is adapter");
  const host = value["host"];
  if (!nonEmptyString(host)) throw bad("adapter.host must be a non-empty string");
  const out: AdapterDeclaration = { host };
  const hp = value["host_process"];
  if (hp !== undefined) {
    if (!isObject(hp)) throw bad("adapter.host_process must be an object");
    out.host_process = {
      exe: stringArray(hp["exe"], "adapter.host_process.exe"),
      exclude_args: stringArray(hp["exclude_args"] ?? [], "adapter.host_process.exclude_args"),
    };
  }
  for (const field of ["session_env", "host_tags", "account_env", "session_only_env"] as const) {
    if (value[field] !== undefined) out[field] = stringArray(value[field], `adapter.${field}`);
  }
  if (out.session_env !== undefined && out.session_only_env !== undefined) {
    const all = new Set(out.session_only_env);
    const missing = out.session_env.find((name) => !all.has(name));
    if (missing !== undefined) {
      throw bad(`adapter.session_env has ${missing}, which adapter.session_only_env does not list`);
    }
  }

  if (value["default_capabilities"] !== undefined) {
    out.default_capabilities = parseCapabilities(
      value["default_capabilities"],
      "adapter.default_capabilities",
    );
  }
  return out;
}

/**
 * Validates a hello frame. Throws ProtocolError: `bad_request` for a wrong shape (or an
 * adapter carrying a credential), `unsupported_version` with `supported` for an unknown
 * version. Unknown fields are ignored.
 */
export function parseHello(frame: Record<string, unknown>): Hello {
  if (frame["op"] !== "hello") throw bad("the first frame must be hello");
  const v = frame["v"];
  if (typeof v !== "number" || !Number.isInteger(v)) throw bad("v must be an integer");
  if (!SUPPORTED_VERSIONS.includes(v)) {
    throw new ProtocolError("unsupported_version", `protocol version ${v} is not supported`, {
      supported: [...SUPPORTED_VERSIONS],
    });
  }
  const client = frame["client"];
  if (!isObject(client) || !nonEmptyString(client["kind"])) {
    throw bad("client.kind must be a non-empty string");
  }
  const hello: Hello = { v, client: { kind: client["kind"] } };
  if (client["version"] !== undefined) {
    if (typeof client["version"] !== "string") throw bad("client.version must be a string");
    hello.client.version = client["version"];
  }
  const pid = frame["pid"];
  if (pid !== undefined) {
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
      throw bad("pid must be a positive integer");
    }
    hello.pid = pid;
  }
  const hint = frame["session_hint"];
  if (hint !== undefined) {
    if (!isObject(hint) || !nonEmptyString(hint["host"]) || !nonEmptyString(hint["session_id"])) {
      throw bad("session_hint must be {host, session_id} with non-empty strings");
    }
    hello.session_hint = { host: hint["host"], session_id: hint["session_id"] };
  }
  const credential = frame["credential"];
  if (credential !== undefined) {
    if (!nonEmptyString(credential)) throw bad("credential must be a non-empty string");
    hello.credential = credential;
  }
  const line = frame["line"];
  if (line !== undefined) {
    if (!isName(line)) throw bad("line must be a name: [a-z0-9_-]+, at most 64 bytes");
    hello.line = line;
  }
  if (hello.client.kind === "adapter") {
    if (hello.credential !== undefined)
      throw bad("an adapter connection cannot carry a credential");
    hello.adapter = parseAdapter(frame["adapter"]);
  }
  return hello;
}
