// The cloud process's deployment configuration (decision 0009): a strict JSON file named by
// `--config`, with unknown keys refused.
//
//   {"version": 1, "data_dir": "/var/lib/batolin-cloud",
//    "listen": {"host": "127.0.0.1", "port": 8080},
//    "origin": "https://batolin.example.com",
//    "providers": [{"id": "corp", "kind": "oidc", "issuer": "https://idp.example.com",
//                   "client_id": "batolin", "client_secret_env": "BATOLIN_OIDC_CORP_SECRET"}],
//    "admission": [{"provider": "corp", "org": "engineering"}, {"email": "a@example.com"}]}
//
// The data directory has no default: it is always given. Plain HTTP only, so `listen.host` must
// be a loopback address; `origin` is the https address people's browsers reach it at, through
// whatever terminates TLS in front of it (5.10: the cloud's address is https only). Identity
// providers (5.1): any OIDC provider, GitHub, Feishu; a client secret is never in the file, the
// file names the environment variable holding it. `admission` is the deployment's admission list
// (5.1, 5.10): without it anyone a provider knows may log in (the process warns at start).

import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";

export interface CloudConfig {
  /** Absolute path of the cloud's data directory. */
  dataDir: string;
  /** A loopback address. */
  host: string;
  /** 0 picks a free port (tests). */
  port: number;
  /** The address browsers reach the cloud at: `https://host[:port]`, no path. */
  origin: string;
  providers: ProviderConfig[];
  /** null: no admission list (anyone may log in). */
  admission: AdmissionEntry[] | null;
  /**
   * The request header a reverse proxy writes the source address into (lower case), its last
   * value taken; null: the connection's address. Trusted only because the deployer says so.
   */
  clientIpHeader: string | null;
}

export type ProviderKind = "oidc" | "github" | "feishu";

export interface ProviderConfig {
  /** The provider's name in this deployment (routes, admission entries): `[a-z0-9_-]{1,32}`. */
  id: string;
  kind: ProviderKind;
  /**
   * The issuer, kept exactly as written (OIDC compares it with the discovery document's and the
   * ID token's `iss`; it is half of a user's identity). OIDC: the configured one, whose discovery
   * document is at `/.well-known/openid-configuration`; GitHub and Feishu: fixed (5.10).
   */
  issuer: string;
  clientId: string;
  /** The environment variable that holds the client secret. */
  clientSecretEnv: string;
  /** OIDC only: the ID token claim that lists the user's organisations, matched by `org`. */
  orgClaim: string | null;
}

/** The fixed issuers of the providers that are not OIDC (5.10). */
export const FIXED_ISSUERS: Readonly<Record<"github" | "feishu", string>> = {
  github: "https://github.com",
  feishu: "https://open.feishu.cn",
};

/**
 * One entry of the admission list (5.10), matched on stable identifiers: an account of a
 * provider; an organisation of a provider (GitHub: the organisation's numeric id; OIDC: a value
 * of the provider's `org_claim`); a Feishu tenant (its tenant_key); an email address, matched only
 * when the provider says it is verified, at one provider or (without `provider`) at any.
 */
export type AdmissionEntry =
  | { provider: string; account: string }
  | { provider: string; org: string }
  | { provider: string; tenant: string }
  | { provider: string | null; email: string };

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
  const root = object(
    parsed.value,
    "",
    ["version", "data_dir", "listen", "origin", "providers"],
    fail,
    ["admission", "client_ip_header"],
  );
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
  const origin = parseOrigin(root["origin"], fail);
  const providers = parseProviders(root["providers"], fail);
  const admission =
    root["admission"] === undefined ? null : parseAdmission(root["admission"], providers, fail);
  const header = root["client_ip_header"];
  if (header !== undefined && (typeof header !== "string" || !/^[a-z0-9-]{1,64}$/.test(header))) {
    fail("/client_ip_header", "must be a request header's name in lower case");
  }
  return {
    dataDir: dataDir as string,
    host: host as string,
    port: port as number,
    origin,
    providers,
    admission,
    clientIpHeader: (header as string | undefined) ?? null,
  };
}

type Fail = (path: string, message: string) => never;

/** An https origin with nothing after the host and port; returned in its normal form. */
function parseOrigin(value: unknown, fail: Fail): string {
  if (typeof value !== "string") return fail("/origin", "must be a string");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail("/origin", `is not an address: ${JSON.stringify(value)}`);
  }
  if (url.protocol !== "https:") fail("/origin", "must be an https address (5.10)");
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    fail("/origin", "must be only https://host[:port], with no path, query or credentials");
  }
  return url.origin;
}

/**
 * An address the cloud fetches from (a provider's): https, or http on a loopback address given as
 * an IP literal (127.0.0.0/8, ::1; not `localhost`), for tests and development as `listen` is.
 * Kept exactly as written.
 */
function parseFetchUrl(value: unknown, path: string, fail: Fail): string {
  if (typeof value !== "string") return fail(path, "must be a string");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail(path, `is not an address: ${JSON.stringify(value)}`);
  }
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  const ok = url.protocol === "https:" || (url.protocol === "http:" && isLoopback(host));
  if (!ok) fail(path, "must be an https address (http only on a loopback address)");
  if (url.username || url.password || url.search || url.hash) {
    fail(path, "must have no query, fragment or credentials");
  }
  return value;
}

const PROVIDER_ID = /^[a-z0-9_-]{1,32}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KINDS: readonly ProviderKind[] = ["oidc", "github", "feishu"];

function parseProviders(value: unknown, fail: Fail): ProviderConfig[] {
  if (!Array.isArray(value)) return fail("/providers", "must be an array");
  const seen = new Set<string>();
  const issuers = new Set<string>();
  return value.map((v, i) => {
    const path = `/providers/${i}`;
    const kind = (v as Record<string, unknown> | null)?.["kind"];
    if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) {
      return fail(`${path}/kind`, `must be one of ${KINDS.join(", ")}`);
    }
    const oidc = kind === "oidc";
    const o = object(
      v,
      path,
      oidc
        ? ["id", "kind", "issuer", "client_id", "client_secret_env"]
        : ["id", "kind", "client_id", "client_secret_env"],
      fail,
      oidc ? ["org_claim"] : ["issuer"],
    );
    const id = o["id"];
    if (typeof id !== "string" || !PROVIDER_ID.test(id)) {
      fail(`${path}/id`, "must match [a-z0-9_-]{1,32}");
    }
    if (seen.has(id as string)) fail(`${path}/id`, `${JSON.stringify(id)} is used twice`);
    seen.add(id as string);
    const clientId = o["client_id"];
    if (typeof clientId !== "string" || clientId === "") {
      fail(`${path}/client_id`, "must be a non-empty string");
    }
    const secretEnv = o["client_secret_env"];
    if (typeof secretEnv !== "string" || !ENV_NAME.test(secretEnv)) {
      fail(`${path}/client_secret_env`, "must be an environment variable name");
    }
    const orgClaim = o["org_claim"];
    if (orgClaim !== undefined && (typeof orgClaim !== "string" || orgClaim === "")) {
      fail(`${path}/org_claim`, "must be a non-empty string");
    }
    let issuer: string;
    if (oidc) {
      issuer = parseFetchUrl(o["issuer"], `${path}/issuer`, fail);
    } else {
      issuer = FIXED_ISSUERS[kind as "github" | "feishu"];
      if (o["issuer"] !== undefined && o["issuer"] !== issuer) {
        fail(`${path}/issuer`, `is always ${JSON.stringify(issuer)} for ${kind}`);
      }
    }
    // Two providers with the same issuer would share users while each counted as its own.
    if (issuers.has(issuer)) {
      fail(`${path}/issuer`, `${JSON.stringify(issuer)} is the issuer of another provider`);
    }
    issuers.add(issuer);
    return {
      id: id as string,
      kind: kind as ProviderKind,
      issuer,
      clientId: clientId as string,
      clientSecretEnv: secretEnv as string,
      orgClaim: (orgClaim as string | undefined) ?? null,
    };
  });
}

function parseAdmission(value: unknown, providers: readonly ProviderConfig[], fail: Fail) {
  if (!Array.isArray(value)) return fail("/admission", "must be an array");
  const byId = new Map(providers.map((p) => [p.id, p]));
  return value.map((v, i): AdmissionEntry => {
    const path = `/admission/${i}`;
    const raw = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    const which = ["account", "org", "tenant", "email"].filter((k) => Object.hasOwn(raw, k));
    if (which.length !== 1) {
      return fail(path, "must have exactly one of account, org, tenant, email");
    }
    const key = which[0] as "account" | "org" | "tenant" | "email";
    const o = object(v, path, key === "email" ? [key] : ["provider", key], fail, ["provider"]);
    const providerId = o["provider"];
    const provider = typeof providerId === "string" ? byId.get(providerId) : undefined;
    if (providerId !== undefined && provider === undefined) {
      fail(`${path}/provider`, "must name a provider of this configuration");
    }
    const text = o[key];
    if (typeof text !== "string" || text === "")
      fail(`${path}/${key}`, "must be a non-empty string");
    // An entry that can never match is a mistake: refused rather than silently ignored.
    if (
      key === "org" &&
      !(provider?.kind === "github" || (provider?.kind === "oidc" && provider.orgClaim !== null))
    ) {
      fail(`${path}/org`, "is for a GitHub provider, or an OIDC provider with org_claim");
    }
    if (key === "tenant" && provider?.kind !== "feishu") {
      fail(`${path}/tenant`, "is for a Feishu provider");
    }
    const p = providerId as string;
    switch (key) {
      case "email":
        return { provider: provider?.id ?? null, email: (text as string).toLowerCase() };
      case "account":
        return { provider: p, account: text as string };
      case "org":
        return { provider: p, org: text as string };
      default:
        return { provider: p, tenant: text as string };
    }
  });
}

/**
 * Each provider's client secret, from the environment variable its configuration names. A
 * missing or empty one is a refusal to start.
 */
export function providerSecrets(config: CloudConfig, env: NodeJS.ProcessEnv): Map<string, string> {
  const secrets = new Map<string, string>();
  for (const p of config.providers) {
    const value = env[p.clientSecretEnv];
    if (value === undefined || value === "") {
      throw new ConfigError(
        `provider ${p.id}: the environment variable ${p.clientSecretEnv} (its client secret) is not set`,
      );
    }
    secrets.set(p.id, value);
  }
  return secrets;
}

/** `value` as an object with the keys `keys` (required) and `optional`, and no other. */
function object(
  value: unknown,
  path: string,
  keys: readonly string[],
  fail: (path: string, message: string) => never,
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fail(path || "/", "must be an object");
  }
  const o = value as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!keys.includes(k) && !optional.includes(k)) {
      fail(`${path}/${k}`, `unknown key ${JSON.stringify(k)}`);
    }
  }
  for (const k of keys) if (!Object.hasOwn(o, k)) fail(`${path}/${k}`, "is missing");
  return o;
}
