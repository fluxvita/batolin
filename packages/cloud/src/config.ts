// The cloud process's deployment configuration (decision 0009): a strict JSON file named by
// `--config`, with unknown keys refused.
//
//   {"version": 1, "data_dir": "/var/lib/batolin-cloud",
//    "listen": {"host": "127.0.0.1", "port": 8080}}
//
// The data directory has no default: it is always given. Plain HTTP only, so `listen.host` must
// be a loopback address; how TLS is terminated in front of it is not decided yet.

import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import { parseJson } from "@batolin/protocol/json-strict.ts";

export interface CloudConfig {
  /** Absolute path of the cloud's data directory. */
  dataDir: string;
  /** A loopback address. */
  host: string;
  /** 0 picks a free port (tests). */
  port: number;
}

/** The configuration cannot be used: a refusal to start, with the reason. */
export class ConfigError extends Error {}

const VERSION = 1;

/** Whether `host` is a loopback address literal: 127.0.0.0/8 or ::1 (no zone id). */
export function isLoopback(host: string): boolean {
  if (host.includes("%")) return false;
  if (isIP(host) === 4) return host.split(".")[0] === "127";
  // Any spelling of ::1, normalised as a URL host.
  if (isIP(host) === 6) return new URL(`http://[${host}]/`).hostname === "[::1]";
  return false;
}

/** Parses and checks the configuration file's text; throws ConfigError, naming `file`. */
export function parseConfig(text: string, file: string): CloudConfig {
  const parsed = parseJson(text);
  if (!parsed.ok) {
    const e = parsed.error;
    const where = e.kind === "syntax" ? `line ${e.line}, column ${e.column}` : e.pointer;
    throw new ConfigError(`${file}: ${where}: ${e.message}`);
  }
  const fail = (path: string, message: string): never => {
    throw new ConfigError(`${file}: ${path}: ${message}`);
  };
  const root = object(parsed.value, "", ["version", "data_dir", "listen"], fail);
  if (root["version"] !== VERSION) {
    fail("/version", `must be ${VERSION}, not ${JSON.stringify(root["version"])}`);
  }
  const dataDir = root["data_dir"];
  if (typeof dataDir !== "string" || !isAbsolute(dataDir)) {
    fail("/data_dir", "must be an absolute path");
  }
  const listen = object(root["listen"], "/listen", ["host", "port"], fail);
  const host = listen["host"];
  if (typeof host !== "string" || !isLoopback(host)) {
    fail(
      "/listen/host",
      `must be a loopback address (127.0.0.1 or ::1): the cloud process speaks plain HTTP only, not ${JSON.stringify(host)}`,
    );
  }
  const port = listen["port"];
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
    fail("/listen/port", "must be an integer from 0 to 65535");
  }
  return { dataDir: dataDir as string, host: host as string, port: port as number };
}

/** `value` as an object with exactly the keys `keys` (all required). */
function object(
  value: unknown,
  path: string,
  keys: readonly string[],
  fail: (path: string, message: string) => never,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fail(path || "/", "must be an object");
  }
  const o = value as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!keys.includes(k)) fail(`${path}/${k}`, `unknown key ${JSON.stringify(k)}`);
  }
  for (const k of keys) if (!Object.hasOwn(o, k)) fail(`${path}/${k}`, "is missing");
  return o;
}
